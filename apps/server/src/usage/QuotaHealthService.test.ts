import { expect, it } from "@effect/vitest";
import {
  DEFAULT_QUOTA_CRUNCH_POLICY,
  RunId,
  ThreadId,
  ProviderDriverKind,
  ProviderInstanceId,
  UsageLimitSourceId,
  type ServerProvider,
  type ServerProviderUsageLimits,
  type UsageLimitSourceSnapshot,
} from "@deva/contracts";
import { applyUsageLimitsUpdate } from "@deva/provider-core/server/usageLimits";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { quotaObservation } from "../orchestration-v2/usageLimitRecovery.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageLimitSources from "./UsageLimitSources.ts";
import * as QuotaHealthService from "./QuotaHealthService.ts";

const checkedAt = "2026-01-01T00:00:00.000Z";
const resetsAt = "2026-01-01T01:00:00.000Z";
const endpoint = "https://pool.example.test";
const driver = ProviderDriverKind.make("codex");
const id = ProviderInstanceId.make("codex");
const windowFor = (usedPercent: number, windowId = "primary") => ({
  id: windowId,
  label: windowId,
  kind: "session" as const,
  usedPercent,
  resetsAt,
});
const limits = (usedPercent: number) => ({ checkedAt, windows: [windowFor(usedPercent)] });
const provider = (usageLimits?: ServerProviderUsageLimits): ServerProvider => ({
  instanceId: id,
  driver,
  enabled: true,
  installed: true,
  status: "ready",
  auth: { status: "authenticated" },
  version: null,
  models: [],
  skills: [],
  slashCommands: [],
  checkedAt,
  usageLimits,
});
const hub = (...accounts: ServerProviderUsageLimits[]): UsageLimitSourceSnapshot => ({
  id: UsageLimitSourceId.make("hub"),
  kind: "cliproxy",
  label: "Hub",
  origin: endpoint,
  checkedAt,
  accounts: accounts.map((usageLimits, i) => ({ id: String(i), driver, usageLimits })),
});

function testLayer(providers: ServerProvider[], hubs?: UsageLimitSourceSnapshot[]) {
  const registry = Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.gen(function* () {
      const empty = yield* ProviderRegistry.ProviderRegistry;
      return { ...empty, getProviders: Effect.sync(() => providers) };
    }),
  ).pipe(Layer.provide(ProviderRegistry.layerEmpty));
  const sources = hubs
    ? Layer.succeed(UsageLimitSources.UsageLimitSources, {
        current: Effect.succeed(hubs),
        refresh: Effect.void,
        streamChanges: Stream.empty,
        consumeResetCredit: () => Effect.die("unexpected reset"),
      })
    : Layer.empty;
  return QuotaHealthService.layer.pipe(
    Layer.provide(Layer.mergeAll(registry, ServerSettings.layerTest(), sources)),
  );
}

it.effect.each(["signal", "direct", "pool"] as const)(
  "wakes subscribers at %s expiry without a refresh",
  (kind) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(checkedAt));
      const health = yield* QuotaHealthService.QuotaHealthService;
      if (kind === "signal") yield* health.recordFailureSignal(id, "pool_saturated");
      expect((yield* health.getProviderSnapshot(id))?.quotaStatus).toBe("exhausted");
      const wake = yield* health.streamChanges.pipe(Stream.runHead, Effect.forkChild);
      yield* TestClock.adjust("59 minutes");
      expect(wake.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust("1 minute");
      yield* Fiber.join(wake);
      expect((yield* health.getProviderSnapshot(id))?.quotaStatus).not.toBe("exhausted");
    }).pipe(
      Effect.provide(
        testLayer(
          [
            kind === "direct"
              ? provider(limits(100))
              : kind === "pool"
                ? { ...provider(), auth: { status: "authenticated", endpoint } }
                : provider(),
          ],
          kind === "pool" ? [hub(limits(100))] : undefined,
        ),
      ),
    ),
);

it.effect("keeps a spent hub's reading through a check that could not read the endpoint", () => {
  const known: ServerProvider = { ...provider(), auth: { status: "authenticated", endpoint } };
  const failed: ServerProvider = { ...provider(), status: "error", auth: { status: "unknown" } };
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const health = yield* QuotaHealthService.QuotaHealthService;
    expect(yield* health.getProviderSnapshot(id)).toMatchObject({
      quotaStatus: "exhausted",
      totalPoolAccounts: 1,
    });
    expect(yield* health.isFallbackAvailable(id, "gpt-test")).toBe(false);
  }).pipe(
    Effect.provide(
      testLayer([ProviderRegistry.mergeProviderSnapshot(known, failed)], [hub(limits(100))]),
    ),
  );
});

it.effect("reschedules expiry when a signal arrives after subscription", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const health = yield* QuotaHealthService.QuotaHealthService;
    const reported = yield* Deferred.make<void>();
    const changes = yield* health.streamChanges.pipe(
      Stream.mapEffect(() => health.getProviderSnapshot(id)),
      Stream.tap(() => Deferred.succeed(reported, undefined)),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("1 second");
    yield* health.recordFailureSignal(id, "pool_saturated", resetsAt);
    yield* Deferred.await(reported);
    yield* TestClock.adjust("1 hour");
    expect((yield* Fiber.join(changes)).map((snapshot) => snapshot?.quotaStatus)).toEqual([
      "exhausted",
      "unknown",
    ]);
  }).pipe(Effect.provide(testLayer([provider()]))),
);

const routed = hub(
  limits(20),
  limits(100),
  { ...limits(0), zeroSpendCap: true },
  { ...limits(0), unavailable: { reason: "probeFailed" } },
);

it.effect(
  "merges only routed accounts, excludes unavailable and zero-cap accounts, and honors direct limits",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(checkedAt));
      const service = yield* QuotaHealthService.QuotaHealthService;
      expect(yield* service.getProviderSnapshot(id)).toMatchObject({
        source: "combined",
        quotaStatus: "low",
        remainingPct: 20,
        healthyPoolAccounts: 1,
        totalPoolAccounts: 4,
        resetsAt,
        crunchActive: true,
      });
      expect(yield* service.getProviderSnapshot(id, "gpt")).toMatchObject({
        remainingPct: 40,
        totalPoolAccounts: 1,
        quotaStatus: "healthy",
        resetsAt: null,
      });
    }).pipe(
      Effect.provide(
        testLayer(
          [{ ...provider(limits(60)), auth: { status: "authenticated", endpoint } }],
          [
            {
              ...routed,
              accounts: routed.accounts.map((account, i) => ({
                ...account,
                models: [i === 0 ? "gpt" : "other"],
              })),
            },
            { ...hub(limits(0)), origin: "https://unrelated.example.test" },
          ],
        ),
      ),
    ),
);

// The server names an http source by its endpoint only. It never sets an origin on one.
const { origin: _origin, ...withoutOrigin } = hub(limits(10));

it.effect.each([
  {
    name: "a direct instance without a reading of its own",
    own: undefined,
    pool: hub(limits(10)),
    expected: { source: "unknown", quotaStatus: "unknown", remainingPct: null, resetsAt: null },
  },
  {
    name: "a direct instance with room beside a spent pool",
    own: limits(60),
    pool: hub(limits(100)),
    expected: { source: "direct", quotaStatus: "healthy", remainingPct: 40, resetsAt: null },
  },
  {
    name: "a direct instance that is low beside a healthy pool",
    own: { checkedAt, windows: [{ ...windowFor(95), resetsAt: "2026-01-01T03:00:00.000Z" }] },
    pool: hub(limits(10)),
    expected: {
      source: "direct",
      quotaStatus: "low",
      remainingPct: 5,
      resetsAt: "2026-01-01T03:00:00.000Z",
    },
  },
  {
    name: "an instance whose endpoint an http source shares",
    own: undefined,
    auth: { status: "authenticated" as const, endpoint },
    pool: { ...withoutOrigin, kind: "http" as const, endpoint },
    expected: { source: "unknown", quotaStatus: "unknown", remainingPct: null, resetsAt: null },
  },
])("reads no pool account for $name", ({ own, auth, pool, expected }) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    expect(yield* service.getProviderSnapshot(id)).toMatchObject({
      ...expected,
      healthyPoolAccounts: 0,
      totalPoolAccounts: 0,
    });
  }).pipe(Effect.provide(testLayer([{ ...provider(own), ...(auth && { auth }) }], [pool]))),
);

it.effect("reports the first routed account to refill when all are spent", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    expect(yield* service.getProviderSnapshot(id)).toMatchObject({
      source: "cliproxy",
      quotaStatus: "exhausted",
      remainingPct: 0,
      healthyPoolAccounts: 0,
      totalPoolAccounts: 2,
      resetsAt,
    });
  }).pipe(
    Effect.provide(
      testLayer(
        [{ ...provider(), auth: { status: "authenticated", endpoint } }],
        [
          hub(limits(100), {
            checkedAt,
            windows: [{ ...windowFor(100), resetsAt: "2026-01-01T02:00:00.000Z" }],
          }),
        ],
      ),
    ),
  ),
);

it.effect("separates Gemini and third-party quota and ignores expired windows", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    expect(yield* service.getProviderSnapshot(id, "claude-opus")).toMatchObject({
      source: "direct",
      quotaStatus: "exhausted",
      resetsAt,
      groups: [
        { group: "gemini", remainingPct: 75 },
        { group: "3p", remainingPct: 0 },
      ],
    });
    expect(yield* service.getProviderSnapshot(id, "gemini-4")).toMatchObject({
      quotaStatus: "healthy",
      remainingPct: 75,
    });
    expect(yield* service.formatCoordinatorAvailabilityHeader()).toContain("codex/3p: exhausted");
    yield* TestClock.adjust("1 hour");
    expect((yield* service.getProviderSnapshot(id, "claude-opus"))?.quotaStatus).toBe("unknown");
  }).pipe(
    Effect.provide(
      testLayer([
        {
          ...provider({
            checkedAt,
            windows: [windowFor(25, "gemini-5h"), windowFor(100, "3p-5h")],
          }),
          driver: ProviderDriverKind.make("antigravity"),
        },
      ]),
    ),
  ),
);

it.effect("reports a model cooldown consistently across probes, fallbacks and the header", () => {
  const providers = [provider(limits(10))];
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    const opus = "claude-opus-5-5";
    const sonnet = "claude-sonnet-4-6";
    yield* service.recordFailureSignal(id, "pool_saturated", resetsAt, opus);
    yield* TestClock.adjust("1 second");
    providers[0] = provider({ ...limits(5), checkedAt: "2026-01-01T00:00:01Z" });
    expect(yield* service.isFallbackAvailable(id, sonnet)).toBe(true);
    expect(yield* service.isFallbackAvailable(id, opus)).toBe(false);
    expect(yield* service.isFallbackAvailable(id, opus + "[1m]")).toBe(false);
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("healthy");
    expect(yield* service.formatCoordinatorAvailabilityHeader()).toBe(
      "[Provider Availability] codex/claude-opus-5-5: exhausted (resets 01:00 UTC)",
    );
    providers[0] = provider({
      checkedAt: "2026-01-01T00:00:01Z",
      windows: [{ ...windowFor(10), modelIds: [opus] }],
    });
    expect(yield* service.isFallbackAvailable(id, opus)).toBe(true);
    expect(yield* service.formatCoordinatorAvailabilityHeader()).toBeUndefined();
    yield* service.recordFailureSignal(id, "pool_saturated", resetsAt);
    expect(yield* service.isFallbackAvailable(id, opus)).toBe(false);
    expect(yield* service.isFallbackAvailable(id, sonnet)).toBe(false);
  }).pipe(Effect.provide(testLayer(providers)));
});

it.effect("keeps the instance line when a model cooldown and an instance outage overlap", () => {
  const providers = [provider(limits(10))];
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    yield* service.recordFailureSignal(id, "pool_saturated", resetsAt, "claude-opus-5-5");
    yield* service.recordFailureSignal(id, "pool_saturated", resetsAt);
    const header = yield* service.formatCoordinatorAvailabilityHeader();
    expect(header).toContain("codex: exhausted");
    expect(header).toContain("codex/claude-opus-5-5: exhausted");
  }).pipe(Effect.provide(testLayer(providers)));
});

it.effect("expires signals by time or a fresh healthy probe and supports explicit clear", () => {
  const providers = [provider(limits(0))];
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    yield* service.recordFailureSignal(id, "credits_exhausted");
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("credits_empty");
    providers[0] = provider({ ...limits(10), checkedAt: "2026-01-01T00:00:01Z" });
    yield* TestClock.adjust("1 second");
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("healthy");
    yield* service.recordFailureSignal(id, "pool_saturated", resetsAt);
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("exhausted");
    yield* TestClock.adjust("1 hour");
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("unknown");
    yield* service.recordFailureSignal(id, "credits_exhausted");
    yield* TestClock.adjust("60 minutes");
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("unknown");
    yield* service.recordFailureSignal(id, "credits_exhausted");
    yield* service.clearFailureSignal(id);
    expect((yield* service.getProviderSnapshot(id))?.quotaStatus).toBe("unknown");
  }).pipe(Effect.provide(testLayer(providers)));
});

it.effect(
  "keeps a direct instance's model cooldown through a fresh probe of a pool account",
  () => {
    const model = "gpt-5.5";
    const providers = [provider(limits(10))];
    const probed = hub({ ...limits(10), checkedAt: "2026-01-01T00:00:01Z" });
    const hubs = [
      { ...probed, accounts: probed.accounts.map((account) => ({ ...account, models: [model] })) },
    ];
    return Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(checkedAt));
      const service = yield* QuotaHealthService.QuotaHealthService;
      yield* service.recordFailureSignal(id, "pool_saturated", resetsAt, model);
      yield* TestClock.adjust("1 second");
      // The own reading is fresh and healthy, so only the pool probe could end the cooldown.
      providers[0] = provider({ ...limits(5), checkedAt: "2026-01-01T00:00:01Z" });
      expect((yield* service.getProviderSnapshot(id, model))?.quotaStatus).toBe("exhausted");
      providers[0] = { ...providers[0]!, auth: { status: "authenticated", endpoint } };
      expect((yield* service.getProviderSnapshot(id, model))?.quotaStatus).toBe("healthy");
    }).pipe(Effect.provide(testLayer(providers, hubs)));
  },
);

it.effect("only warns coordinators with delegation tools when quota is constrained", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    const thread = makeThread(ThreadId.make("owner"), yield* DateTime.now);
    expect(yield* service.coordinatorHeaderForThread(thread)).toBeUndefined();
    yield* service.recordFailureSignal(id, "quota_window_exhausted", resetsAt);
    expect(yield* service.coordinatorHeaderForThread(thread)).toBe(
      "[Provider Availability] codex: exhausted (resets 01:00 UTC)",
    );
    const child = {
      ...thread,
      lineage: {
        ...thread.lineage,
        relationshipToParent: "subagent" as const,
        parentThreadId: thread.id,
      },
    };
    expect(yield* service.coordinatorHeaderForThread(child)).toBeUndefined();
    expect(
      yield* service.coordinatorHeaderForThread({
        ...child,
        toolOverrides: { templateId: "orchestrator" },
      }),
    ).toContain("exhausted");
    expect(
      yield* service.coordinatorHeaderForThread({
        ...thread,
        toolOverrides: { templateId: "coder" },
      }),
    ).toBeUndefined();
  }).pipe(Effect.provide(testLayer([provider(limits(10))]))),
);

it.effect("bounds the header and omits unknown and disabled providers", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(checkedAt));
    const service = yield* QuotaHealthService.QuotaHealthService;
    const header = yield* service.formatCoordinatorAvailabilityHeader({ crunchActiveOnly: true });
    expect(header).toMatch(/^\[Provider Availability\] codex: credits_empty/);
    expect(header?.length).toBeLessThanOrEqual(240);
    expect(header).not.toMatch(/\n|unknown|disabled|healthy/);
  }).pipe(
    Effect.provide(
      testLayer([
        provider({ ...limits(0), zeroSpendCap: true }),
        { ...provider(), instanceId: ProviderInstanceId.make("unknown") },
        {
          ...provider(limits(100)),
          instanceId: ProviderInstanceId.make("disabled"),
          enabled: false,
        },
        { ...provider(limits(10)), instanceId: ProviderInstanceId.make("healthy") },
        ...Array.from({ length: 20 }, (_, i) => ({
          ...provider(limits(90)),
          instanceId: ProviderInstanceId.make("low" + i),
        })),
      ]),
    ),
  ),
);

const model = "gpt-5.5";
const before = "2025-12-31T23:59:59.000Z";
const after = "2026-01-01T00:00:01.000Z";
const at = (time: string, usedPercent: number, windowId = "primary", resets = resetsAt) => ({
  checkedAt: time,
  windows: [{ ...windowFor(usedPercent, windowId), resetsAt: resets }],
});
const direct = (
  usageLimits?: ServerProviderUsageLimits,
  auth: Partial<ServerProvider["auth"]> = { email: "user@example.test", workspaceId: "one" },
): ServerProvider => ({
  ...provider(usageLimits),
  auth: { status: "authenticated", ...auth },
});
const viaHub: ServerProvider = {
  ...provider(),
  auth: { status: "authenticated", endpoint },
};
const grouped = (time: string, usedPercent: number, windowId: string): ServerProvider => ({
  ...direct(at(time, usedPercent, windowId)),
  driver: ProviderDriverKind.make("antigravity"),
});
const pool = (...accounts: Array<ServerProviderUsageLimits & { models?: string[] }>) => {
  const source = hub(...accounts);
  return {
    ...source,
    accounts: source.accounts.map((account, i) => ({ ...account, models: accounts[i]?.models })),
  };
};
const laterReset = "2026-01-01T09:00:00.000Z";
const lasting = (time: string, usedPercent: number, windowDurationMins: number) => ({
  checkedAt: time,
  windows: [{ ...windowFor(usedPercent), windowDurationMins }],
});
const spent = direct(at(before, 100));

interface Reading {
  readonly provider: ServerProvider;
  readonly hub?: UsageLimitSourceSnapshot;
}
it.effect.each<{
  name: string;
  returned: boolean;
  first: Reading;
  next: Reading;
  model?: string;
  signal?: true;
}>([
  {
    name: "a new healthy reading",
    returned: true,
    first: { provider: spent },
    next: { provider: direct(at(after, 10)) },
  },
  {
    name: "no new reading",
    returned: false,
    first: { provider: spent },
    next: { provider: direct() },
  },
  {
    name: "an old healthy reading",
    returned: false,
    first: { provider: spent },
    next: { provider: direct(at(checkedAt, 10)) },
  },
  {
    name: "a new low reading",
    returned: false,
    first: { provider: spent },
    next: { provider: direct(at(after, 95)) },
  },
  {
    name: "a token tick on an old reading",
    returned: false,
    first: { provider: spent },
    next: {
      provider: direct(
        applyUsageLimitsUpdate({
          previous: at(before, 80),
          update: { windows: [windowFor(5)] },
          checkedAt: after,
        }),
      ),
    },
  },
  {
    name: "a new reading without the window that ran out",
    returned: false,
    first: { provider: direct(at(before, 100, "secondary")) },
    next: { provider: direct(at(after, 10, "primary")) },
  },
  {
    name: "an update that adds the window after a complete reading without it",
    returned: false,
    first: { provider: direct(at(before, 100, "secondary")) },
    next: {
      provider: direct(
        applyUsageLimitsUpdate({
          previous: at(after, 10),
          update: { windows: [windowFor(5, "secondary")] },
          checkedAt: "2026-01-01T00:00:02.000Z",
        }),
      ),
    },
  },
  {
    name: "a shorter window in the same slot",
    returned: false,
    first: { provider: direct(lasting(before, 100, 10_080)) },
    next: { provider: direct(lasting(after, 10, 300)) },
  },
  {
    name: "a reading exactly at the threshold",
    returned: true,
    first: { provider: spent },
    next: { provider: direct(at(after, 100 - DEFAULT_QUOTA_CRUNCH_POLICY.thresholdPct)) },
  },
  {
    name: "another login",
    returned: false,
    first: { provider: spent },
    next: { provider: direct(at(after, 10), { email: "other@example.test", workspaceId: "one" }) },
  },
  {
    name: "another workspace",
    returned: false,
    first: { provider: spent },
    next: { provider: direct(at(after, 10), { email: "user@example.test", workspaceId: "two" }) },
  },
  {
    name: "a login without a name",
    returned: false,
    first: { provider: direct(at(before, 100), {}) },
    next: { provider: direct(at(after, 10), {}) },
  },
  {
    name: "a told time that no window has",
    returned: false,
    first: { provider: direct(at(before, 100, "primary", laterReset)) },
    next: { provider: direct(at(after, 10)) },
  },
  {
    name: "a failure signal beside a new healthy reading",
    returned: false,
    first: { provider: spent },
    next: { provider: direct(at(after, 10)) },
    signal: true,
  },
  {
    name: "a reading of the own model group",
    returned: true,
    first: { provider: grouped(before, 100, "gemini-primary") },
    next: { provider: grouped(after, 10, "gemini-primary") },
    model: "gemini-3-pro",
  },
  {
    name: "a reading of another model group",
    returned: false,
    first: { provider: grouped(before, 100, "gemini-primary") },
    next: { provider: grouped(after, 10, "3p-primary") },
    model: "gemini-3-pro",
  },
  {
    name: "a model without a group",
    returned: false,
    first: { provider: grouped(before, 100, "3p-primary") },
    next: { provider: grouped(after, 10, "3p-primary") },
    model: "unlisted",
  },
  {
    name: "a new reading of the pool account that ran out",
    returned: true,
    first: { provider: viaHub, hub: pool(at(before, 100), at(before, 30, "primary", laterReset)) },
    next: { provider: viaHub, hub: pool(at(after, 10), at(before, 30, "primary", laterReset)) },
  },
  {
    name: "a new reading of another pool account",
    returned: false,
    first: { provider: viaHub, hub: pool(at(before, 100), at(before, 30, "primary", laterReset)) },
    next: { provider: viaHub, hub: pool(at(before, 10), at(after, 10, "primary", laterReset)) },
  },
  {
    name: "a new reading of a pool account for another model",
    returned: false,
    first: {
      provider: viaHub,
      hub: pool({ ...at(before, 100), models: [model] }, { ...at(before, 10), models: ["other"] }),
    },
    next: {
      provider: viaHub,
      hub: pool({ ...at(before, 10), models: [model] }, { ...at(after, 10), models: ["other"] }),
    },
  },
  {
    name: "a pool account that no longer serves the model",
    returned: false,
    first: { provider: viaHub, hub: pool({ ...at(before, 100), models: [model] }) },
    next: { provider: viaHub, hub: pool({ ...at(after, 10), models: ["other"] }) },
  },
])("the end of a limit with $name: $returned", ({ first, next, returned, signal, ...example }) => {
  const providers = [first.provider];
  const hubs = first.hub ? [first.hub] : [];
  const requested = example.model ?? model;
  const failedAt = DateTime.makeUnsafe(checkedAt);
  const recovery = { runId: RunId.make("run-1"), resetAt: resetsAt, autoResume: true };
  const thread = {
    id: ThreadId.make("limited"),
    providerInstanceId: id,
    status: "failed" as const,
    lastErrorClass: "usage_limit" as const,
    usageLimitResetAt: resetsAt,
    latestRunId: recovery.runId,
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    snoozedUntil: null,
  };
  return Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(after));
    const health = yield* QuotaHealthService.QuotaHealthService;
    const observe = Effect.fn("test.observe")(function* (windowIds?: ReadonlyArray<string>) {
      return quotaObservation(
        { ...thread, limitRecovery: { ...recovery, ...(windowIds && { windowIds }) } },
        yield* health.limitWindows(id, requested),
        Date.parse(checkedAt),
        Date.parse(after),
      );
    });
    const stored = yield* observe();
    const windowIds = stored?.type === "thread.limit-recovery.observe" ? stored.windowIds : null;
    providers[0] = next.provider;
    if (next.hub) hubs[0] = next.hub;
    if (signal) yield* health.recordFailureSignal(id, "credits_exhausted");
    const proof = windowIds ? yield* observe(windowIds) : null;
    expect(proof !== null).toBe(returned);
  }).pipe(Effect.provide(testLayer(providers, hubs)));
});
