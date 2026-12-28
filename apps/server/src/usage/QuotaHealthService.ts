import {
  DEFAULT_QUOTA_CRUNCH_POLICY,
  isDelegatedAppThread,
  type OrchestrationV2AppThread,
  type ProviderInstanceId,
  type ProviderQuotaGroupSnapshot,
  type ProviderQuotaSnapshot,
  type QuotaCrunchPolicy,
  type QuotaFailureKind,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type ServerProviderUsageWindow,
  type UsageLimitSourceSnapshot,
} from "@deva/contracts";
import {
  resolveEffectiveEnvironmentTemplate,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { usageReports } from "@deva/provider-core/server/usageLimits";
import {
  hubRoutes,
  instanceHubs,
  planUsageWindows,
  windowLimitsModel,
} from "@deva/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hash from "effect/Hash";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";

interface FailureSignal {
  readonly kind: QuotaFailureKind;
  readonly recordedAtMs: number;
  readonly resetsAt: string | null;
}

export interface LimitWindow {
  readonly id: string;
  readonly resetsAtMs: number;
  readonly healthyAtMs: number;
}

export class QuotaHealthService extends Context.Service<
  QuotaHealthService,
  {
    readonly getSnapshots: Effect.Effect<ReadonlyArray<ProviderQuotaSnapshot>>;
    readonly getProviderSnapshot: (
      id: ProviderInstanceId,
      model?: string | null,
    ) => Effect.Effect<ProviderQuotaSnapshot | null>;
    readonly isFallbackAvailable: (id: ProviderInstanceId, model: string) => Effect.Effect<boolean>;
    /** The windows that limit this model, with the time of the last complete healthy reading. */
    readonly limitWindows: (
      id: ProviderInstanceId,
      model: string,
    ) => Effect.Effect<ReadonlyArray<LimitWindow>>;
    readonly recordFailureSignal: (
      id: ProviderInstanceId,
      kind: QuotaFailureKind,
      resetsAt?: string | null,
      model?: string | null,
    ) => Effect.Effect<void>;
    readonly clearFailureSignal: (id: ProviderInstanceId) => Effect.Effect<void>;
    readonly coordinatorHeaderForThread: (
      thread: OrchestrationV2AppThread,
    ) => Effect.Effect<string | undefined>;
    readonly formatCoordinatorAvailabilityHeader: (input?: {
      crunchActiveOnly?: boolean;
    }) => Effect.Effect<string | undefined>;
    readonly streamChanges: Stream.Stream<void>;
  }
>()("deva/usage/QuotaHealthService") {}

export const AVAILABILITY_HEADER_BYTES = 240;

function windowGroup(window: ServerProviderUsageWindow) {
  return /^(gemini|3p)-/.exec(window.id)?.[1];
}

function activeLimits(
  driver: string,
  limits: ServerProviderUsageLimits,
  now: number,
  model: string | null,
  group?: string,
) {
  const windows = planUsageWindows(driver, limits.windows);
  const claudePlan =
    driver === "claudeAgent" && windows.some((w) => w.id === "five_hour" || w.id === "seven_day");
  return {
    ...limits,
    windows: windows.filter(
      (w) =>
        !(claudePlan && w.id === "monthly_spend") &&
        !(Date.parse(w.resetsAt ?? "") <= now) &&
        (!group || !windowGroup(w) || windowGroup(w) === group) &&
        windowLimitsModel(w, model) &&
        (!model ||
          ((!w.modelIds || w.modelIds.includes(model)) &&
            (!w.providerIds || w.providerIds.includes(model.split("/")[0] ?? "")))),
    ),
  };
}

function remaining(limits: ServerProviderUsageLimits) {
  if (limits.zeroSpendCap) return 0;
  if (limits.unavailable || !limits.windows.length) return null;
  return 100 - Math.max(...limits.windows.map((w) => w.usedPercent));
}

function earliestReset(
  windows: ReadonlyArray<ServerProviderUsageWindow>,
  threshold: number,
  poolReset: string | null,
) {
  const resets = windows
    .filter((w) => w.usedPercent >= 100 || 100 - w.usedPercent < threshold)
    .map((w) => Date.parse(w.resetsAt ?? ""))
    .filter(Number.isFinite);
  if (poolReset) resets.push(Date.parse(poolReset));
  return resets.length ? DateTime.formatIso(DateTime.makeUnsafe(Math.min(...resets))) : null;
}

function measure(
  provider: ServerProvider,
  hubs: ReadonlyArray<UsageLimitSourceSnapshot>,
  policy: QuotaCrunchPolicy,
  now: number,
  model: string | null,
  group?: string,
): Omit<ProviderQuotaGroupSnapshot, "group"> {
  const direct =
    provider.usageLimits && activeLimits(provider.driver, provider.usageLimits, now, model, group);
  const filtered = hubs.map((source) => ({
    ...source,
    accounts: source.accounts.map((account) => ({
      ...account,
      usageLimits: activeLimits(account.driver, account.usageLimits, now, model, group),
    })),
  }));
  const accounts = filtered.flatMap((source) =>
    source.accounts.map((account) => account.usageLimits),
  );
  const totalPoolAccounts = accounts.length;
  const healthyPoolAccounts = accounts.filter(
    (account) => !account.unavailable && !account.zeroSpendCap && remaining(account) !== 0,
  ).length;
  const directPct = direct ? remaining(direct) : null;
  const percentages = accounts.flatMap((account) => {
    const value = account.unavailable ? 0 : remaining(account);
    return value === null ? [] : [value];
  });
  const poolPct = percentages.length
    ? percentages.reduce((sum, pct) => sum + pct, 0) / percentages.length
    : null;
  // The direct allowance and routed pool can each block a request.
  const remainingPct =
    directPct === null ? poolPct : poolPct === null ? directPct : Math.min(directPct, poolPct);
  const creditsEmpty =
    direct?.zeroSpendCap ||
    (totalPoolAccounts > 0 && accounts.every((account) => account.zeroSpendCap));
  const quotaStatus = creditsEmpty
    ? "credits_empty"
    : remainingPct === 0 || (totalPoolAccounts > 0 && !healthyPoolAccounts)
      ? "exhausted"
      : remainingPct !== null && remainingPct < policy.thresholdPct
        ? "low"
        : remainingPct !== null || healthyPoolAccounts > 0
          ? "healthy"
          : "unknown";
  const poolReset = UsageLimitSources.hubPoolResetAt(filtered, provider.driver, model, now);
  const resetsAt =
    quotaStatus === "low" || quotaStatus === "exhausted"
      ? earliestReset(
          [...(direct?.windows ?? []), ...(poolReset ? [] : accounts.flatMap((a) => a.windows))],
          policy.thresholdPct,
          poolReset,
        )
      : null;
  return { remainingPct, quotaStatus, healthyPoolAccounts, totalPoolAccounts, resetsAt };
}

function modelKey(provider: ServerProvider, model: string | null) {
  const name = model?.replace(/\[1m\]$/i, "") ?? null;
  return provider.models.find((m) => name && m.aliases?.includes(name))?.slug ?? name;
}

function modelFamily(slug: string | null) {
  if (slug?.startsWith("gemini-")) return "gemini";
  return slug && /^(claude|gpt|3p)-/.test(slug) ? "3p" : undefined;
}

// An instance-wide refresh cannot confirm that a model-specific cooldown ended.
function hasFreshModelProbe(
  provider: ServerProvider,
  hubs: ReadonlyArray<UsageLimitSourceSnapshot>,
  model: string,
  after: number,
) {
  const direct = provider.usageLimits;
  if (
    direct &&
    Date.parse(direct.checkedAt) > after &&
    direct.windows.some(
      (window) =>
        window.modelIds?.includes(model) ||
        (windowLimitsModel(window, model) && !windowLimitsModel(window, null)),
    )
  )
    return true;
  return instanceHubs(provider, hubs).some((hub) =>
    hub.accounts.some(
      (account) =>
        account.models?.includes(model) && Date.parse(account.usageLimits.checkedAt) > after,
    ),
  );
}

function snapshot(
  provider: ServerProvider,
  sources: ReadonlyArray<UsageLimitSourceSnapshot>,
  policy: QuotaCrunchPolicy,
  now: number,
  model: string | null,
): ProviderQuotaSnapshot {
  const matching = instanceHubs(provider, sources);
  const routes = hubRoutes(matching, provider.driver, model);
  const hubs = matching
    .map((source) => ({ ...source, accounts: source.accounts.filter(routes) }))
    .filter((s) => s.accounts.length);
  const accounts = hubs.flatMap((s) => s.accounts);
  const limits = [
    ...(provider.usageLimits ? [provider.usageLimits] : []),
    ...accounts.map((a) => a.usageLimits),
  ];
  const groups: ProviderQuotaGroupSnapshot[] = [];
  if (provider.driver === "antigravity") {
    for (const group of ["gemini", "3p"]) {
      if (limits.some((l) => l.windows.some((w) => windowGroup(w) === group))) {
        groups.push({ group, ...measure(provider, hubs, policy, now, null, group) });
      }
    }
  }
  const slug = modelKey(provider, model);
  const family = modelFamily(slug);
  const selected = family
    ? groups.find((g) => g.group === family)
    : groups.toSorted((a, b) => (b.remainingPct ?? -1) - (a.remainingPct ?? -1))[0];
  const reading = selected ?? measure(provider, hubs, policy, now, slug, family);
  const { quotaStatus, remainingPct, resetsAt, healthyPoolAccounts } = reading;
  return {
    providerInstanceId: provider.instanceId,
    driverKind: provider.driver,
    displayName: provider.displayName ?? null,
    source: accounts.length
      ? provider.usageLimits
        ? "combined"
        : "cliproxy"
      : provider.usageLimits
        ? "direct"
        : "unknown",
    quotaStatus,
    remainingPct,
    groups,
    resetsAt,
    healthyPoolAccounts,
    totalPoolAccounts: reading.totalPoolAccounts,
    crunchActive: policy.enabled && remainingPct !== null && remainingPct < policy.thresholdPct,
    checkedAt: limits.length
      ? DateTime.formatIso(
          DateTime.makeUnsafe(
            Math.max(0, ...limits.map((l) => Date.parse(l.checkedAt)).filter(Number.isFinite)),
          ),
        )
      : provider.checkedAt,
  };
}

function withFailure(
  probe: ProviderQuotaSnapshot,
  signal: FailureSignal,
  policy: QuotaCrunchPolicy,
): ProviderQuotaSnapshot {
  const blocked = signal.kind !== "transient_overload";
  const quotaStatus =
    signal.kind === "credits_exhausted" || probe.quotaStatus === "credits_empty"
      ? "credits_empty"
      : blocked
        ? "exhausted"
        : probe.quotaStatus;
  return {
    ...probe,
    quotaStatus,
    remainingPct: blocked ? 0 : probe.remainingPct,
    resetsAt: signal.resetsAt ?? probe.resetsAt,
    healthyPoolAccounts: signal.kind === "pool_saturated" ? 0 : probe.healthyPoolAccounts,
    crunchActive: blocked ? policy.enabled && policy.thresholdPct > 0 : probe.crunchActive,
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(signal.recordedAtMs)),
  };
}

const signalDeadline = (signal: FailureSignal) =>
  signal.resetsAt
    ? Date.parse(signal.resetsAt)
    : signal.recordedAtMs + (signal.kind === "transient_overload" ? 15 : 60) * 60000;

const make = Effect.gen(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const sources = Option.getOrUndefined(
    yield* Effect.serviceOption(UsageLimitSources.UsageLimitSources),
  );
  const settings = yield* ServerSettings.ServerSettingsService;
  const signals = yield* Ref.make(new Map<ProviderInstanceId, Map<string | null, FailureSignal>>());
  const changes = yield* PubSub.sliding<boolean>(1);
  const recordFailureSignal = Effect.fn("QuotaHealthService.recordFailureSignal")(function* (
    id: ProviderInstanceId,
    kind: QuotaFailureKind,
    resetsAt: string | null = null,
    model: string | null = null,
  ) {
    const recordedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    yield* Ref.update(signals, (current) => {
      const scopes = new Map(current.get(id));
      scopes.set(model, {
        kind,
        recordedAtMs,
        resetsAt: Number.isFinite(Date.parse(resetsAt ?? "")) ? resetsAt : null,
      });
      return new Map(current).set(id, scopes);
    });
    yield* PubSub.publish(changes, true);
  });
  const clearFailureSignal = Effect.fn("QuotaHealthService.clearFailureSignal")(function* (
    id: ProviderInstanceId,
  ) {
    yield* Ref.update(signals, (current) => {
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    yield* PubSub.publish(changes, true);
  });
  const crunchPolicy = settings.getSettings.pipe(
    Effect.map((s) => s.quotaCrunchPolicy),
    Effect.orElseSucceed(() => DEFAULT_QUOTA_CRUNCH_POLICY),
  );
  const read = Effect.fn("QuotaHealthService.read")(function* (
    id?: ProviderInstanceId,
    model: string | null = null,
  ) {
    const providers = yield* registry.getProviders;
    const hubs = sources ? yield* sources.current : [];
    const policy = yield* crunchPolicy;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    return yield* Ref.modify(signals, (current) => {
      const next = new Map(current);
      const results = providers
        .filter((p) => p.enabled && (!id || p.instanceId === id))
        .map((provider) => {
          const key = provider.instanceId;
          const probe = snapshot(provider, hubs, policy, now, model);
          const scopes = current.get(key);
          if (!scopes) return probe;
          const active = new Map(scopes);
          const requested = modelKey(provider, model);
          const groups = [...probe.groups];
          let result = probe;
          for (const [scope, signal] of scopes) {
            if (signalDeadline(signal) <= now) {
              active.delete(scope);
              continue;
            }
            const keyModel = modelKey(provider, scope);
            if (keyModel && requested && keyModel !== requested) continue;
            const scoped =
              keyModel === requested ? probe : snapshot(provider, hubs, policy, now, keyModel);
            if (
              scoped.quotaStatus === "healthy" &&
              Date.parse(scoped.checkedAt) > signal.recordedAtMs &&
              (!keyModel || hasFreshModelProbe(provider, hubs, keyModel, signal.recordedAtMs))
            ) {
              active.delete(scope);
              continue;
            }
            if (scope === null || model !== null) {
              result = withFailure(result, signal, policy);
            } else {
              const reading = withFailure(scoped, signal, policy);
              groups.push({
                group: scope,
                quotaStatus: reading.quotaStatus,
                remainingPct: reading.remainingPct,
                resetsAt: reading.resetsAt,
                healthyPoolAccounts: reading.healthyPoolAccounts,
                totalPoolAccounts: reading.totalPoolAccounts,
              });
            }
          }
          if (!active.size) next.delete(key);
          else next.set(key, active);
          return { ...result, groups };
        });
      return [results, next];
    });
  });
  // Watch every model window, even when a different window sets the visible provider status.
  const waitForExpiry = Effect.gen(function* () {
    const providers = yield* registry.getProviders;
    const hubs = sources ? yield* sources.current : [];
    const current = yield* Ref.get(signals);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    let next = Infinity;
    const consider = (time: number) => {
      if (time > now && time < next) next = time;
    };
    for (const scopes of current.values()) {
      for (const signal of scopes.values()) consider(signalDeadline(signal));
    }
    for (const provider of providers) {
      if (!provider.enabled) continue;
      for (const window of provider.usageLimits?.windows ?? [])
        consider(Date.parse(window.resetsAt ?? ""));
    }
    for (const hub of hubs) {
      for (const account of hub.accounts) {
        for (const window of account.usageLimits.windows)
          consider(Date.parse(window.resetsAt ?? ""));
      }
    }
    yield* Number.isFinite(next) ? Effect.sleep(next - now) : Effect.never;
  });
  const getSnapshots = read();
  const formatCoordinatorAvailabilityHeader: QuotaHealthService["Service"]["formatCoordinatorAvailabilityHeader"] =
    Effect.fn("QuotaHealthService.formatCoordinatorAvailabilityHeader")(function* (input) {
      const entries: string[] = [];
      for (const provider of yield* getSnapshots) {
        if (
          input?.crunchActiveOnly &&
          !provider.crunchActive &&
          !provider.groups.some((g) => g.quotaStatus === "exhausted" || g.quotaStatus === "low")
        )
          continue;
        // Antigravity derives its provider status from family groups. Other drivers can be
        // exhausted instance-wide while one model also cools down, so keep both lines.
        const readings =
          provider.driverKind === "antigravity" &&
          provider.groups.some((group) => group.quotaStatus === provider.quotaStatus)
            ? provider.groups
            : [provider, ...provider.groups];
        for (const reading of readings) {
          if (reading.quotaStatus === "healthy" || reading.quotaStatus === "unknown") continue;
          const label =
            provider.providerInstanceId +
            ("group" in reading
              ? "/" + reading.group.replace(/[^a-zA-Z0-9._:@/+[\]()-]/g, "_")
              : "");
          const detail =
            reading.quotaStatus === "low" && reading.remainingPct !== null
              ? " " + Math.floor(reading.remainingPct) + "%"
              : reading.resetsAt
                ? " (resets " + reading.resetsAt.slice(11, 16) + " UTC)"
                : "";
          entries.push(label + ": " + reading.quotaStatus + detail);
        }
      }
      if (!entries.length) return undefined;
      const header = "[Provider Availability] " + entries.join(" | ");
      return header.length > AVAILABILITY_HEADER_BYTES
        ? header.slice(0, AVAILABILITY_HEADER_BYTES - 3) + "..."
        : header;
    });
  return QuotaHealthService.of({
    getSnapshots,
    recordFailureSignal,
    clearFailureSignal,
    streamChanges: Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.make(false),
          Stream.mergeAll(
            [
              Stream.fromSubscription(subscription),
              registry.streamChanges.pipe(Stream.as(true)),
              sources?.streamChanges.pipe(Stream.as(true)) ?? Stream.empty,
            ],
            { concurrency: "unbounded" },
          ),
        ).pipe(
          Stream.switchMap((changed) =>
            Stream.concat(
              changed ? Stream.make(undefined) : Stream.empty,
              Stream.fromEffectRepeat(waitForExpiry),
            ),
          ),
        );
      }),
    ),
    isFallbackAvailable: Effect.fn("QuotaHealthService.isFallbackAvailable")(function* (id, model) {
      const [snapshot] = yield* read(id, model);
      if (snapshot?.quotaStatus === "unknown") {
        const scopes = (yield* Ref.get(signals)).get(id);
        return !scopes?.has(null) && !scopes?.has(model);
      }
      return snapshot?.quotaStatus === "healthy" || snapshot?.quotaStatus === "low";
    }),
    limitWindows: Effect.fn("QuotaHealthService.limitWindows")(function* (id, model) {
      const [current] = yield* read(id, model);
      const provider = (yield* registry.getProviders).find((p) => p.instanceId === id);
      if (!provider) return [];
      const slug = modelKey(provider, model) ?? model;
      const group = modelFamily(slug);
      // Without a family, nothing tells which windows limit the model.
      if (provider.driver === "antigravity" && !group) return [];
      const policy = yield* crunchPolicy;
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const hubs = instanceHubs(provider, sources ? yield* sources.current : []);
      const routes = hubRoutes(hubs, provider.driver, model);
      // An update between two complete reads names windows, but it proves nothing.
      const login = [provider.auth.email, provider.auth.workspaceId];
      const own = usageReports(provider).map((report) => ({ ...report, account: login }));
      const lists = (id: string) => id === slug || slug.startsWith(`${id}(`);
      const pool = hubs
        .flatMap((hub) => hub.accounts.filter(routes))
        .map((a) => ({ ...a, account: [a.id, a.models?.some(lists)], partial: false }));
      return [...own, ...pool].flatMap(({ account, driver, usageLimits, partial }) => {
        if (!account[0] || !usageLimits) return [];
        const reading = measure({ ...provider, driver, usageLimits }, [], policy, now, slug, group);
        const healthy = [reading, current].every((r) => r?.quotaStatus === "healthy");
        return activeLimits(driver, usageLimits, now, slug, group).windows.map((w) => ({
          // An account id can hold an email address, and clients receive the stored ids.
          id: String(Hash.string(JSON.stringify([account, w.id, w.kind, w.windowDurationMins]))),
          resetsAtMs: Date.parse(w.resetsAt ?? ""),
          healthyAtMs: healthy && !partial ? Date.parse(usageLimits.checkedAt) : NaN,
        }));
      });
    }),
    getProviderSnapshot: Effect.fn("QuotaHealthService.getProviderSnapshot")(function* (id, model) {
      return (yield* read(id, model))[0] ?? null;
    }),
    formatCoordinatorAvailabilityHeader,
    coordinatorHeaderForThread: Effect.fn("QuotaHealthService.coordinatorHeaderForThread")(
      function* (thread) {
        const preferences = yield* settings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
        if (!preferences) return undefined;
        const template = resolveEffectiveEnvironmentTemplate(
          preferences,
          thread.projectId,
          thread.toolOverrides,
        );
        if (
          resolveTemplateToolkitVisibility(template).orchestrator === "hidden" ||
          (isDelegatedAppThread(thread) && template.id !== "orchestrator")
        )
          return undefined;
        return yield* formatCoordinatorAvailabilityHeader();
      },
    ),
  });
});

export const layer = Layer.effect(QuotaHealthService, make);
