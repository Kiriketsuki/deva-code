import {
  UsageReadError,
  type BudgetExhausted,
  ProviderInstanceId,
  type MoneyMutation,
  type MoneySummary,
  type ServerSettings,
  type ServerSettingsError,
  type TurnTokenUsage,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import { harnessRoute } from "@deva/provider-deepseek-harness/server";
import { DeepSeekHarnessSettings } from "@deva/provider-deepseek-harness/settings";
import { SecretResolver } from "@deva/secret-provider-core/server/SecretResolver";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { resolveModelAliases } from "./usageAggregation.ts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettingsService } from "../serverSettings.ts";
import { EVENT_LOG_PRUNED_THROUGH } from "../persistence/OrchestrationEventStore.ts";
import { rateModelResolver, UsageService } from "./UsageService.ts";
import { createOverrideRateTable, lookupRate, type RateTable } from "./usagePricing.ts";
import {
  adjustBudget,
  checkSpend,
  createLedger,
  pollBalance,
  type AccountThread,
  type Charge,
} from "./moneyLedger.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeHarness = Schema.decodeUnknownOption(DeepSeekHarnessSettings);
type Operation = "delegate_task" | "deva_thread_launch" | "message.dispatch";
// The thread dispatch lock spans authorization and commit. A failed plan discards this callback.
export interface SpendStart {
  consume?: () => void;
}
export const SpendStart = Context.Reference<SpendStart | undefined>("deva/usage/SpendStart", {
  defaultValue: () => undefined,
});
export class MoneyManager extends Context.Service<
  MoneyManager,
  {
    readonly check: (
      thread: string,
      provider: string,
      model: string | undefined,
      operation: Operation,
      human?: boolean,
      destination?: { project: string; parent?: string | undefined },
    ) => Effect.Effect<BudgetExhausted | undefined, UsageReadError>;
    readonly watch: (thread?: string) => Stream.Stream<MoneySummary, UsageReadError>;
    readonly update: (
      change: MoneyMutation,
      human: boolean,
    ) => Effect.Effect<void, UsageReadError | ServerSettingsError>;
  }
>()("deva/usage/MoneyManager") {}

function unavailable() {
  return new UsageReadError({ reason: "scanFailed", detail: "Spend ledger unavailable." });
}

export function metered(
  settings: ServerSettings,
  id: string,
  env: Readonly<Record<string, string | undefined>>,
  auth?: string,
) {
  const instance = Object.hasOwn(settings.providerInstances, id)
    ? settings.providerInstances[ProviderInstanceId.make(id)]
    : undefined;
  const driver = instance?.driver ?? id;
  const keys =
    instance?.environment
      ?.filter((v) => typeof v.value !== "string" || v.value.trim())
      .map((v) => v.name) ?? [];
  switch (driver) {
    case "claudeAgent":
      return keys.includes("ANTHROPIC_API_KEY") || Boolean(env["ANTHROPIC_API_KEY"]?.trim());
    case "codex":
      if (auth) return auth === "apiKey";
      return keys.includes("OPENAI_API_KEY") || Boolean(env["OPENAI_API_KEY"]?.trim());
    case "antigravity":
      return false;
    case "opencode":
    case "pi":
    case "deepseekHarness":
      return true;
    case "acpRegistry":
      return keys.some((k) => k.endsWith("_API_KEY"));
    default:
      return false;
  }
}

function driverFor(config: ServerSettings, provider: string) {
  return config.providerInstances[ProviderInstanceId.make(provider)]?.driver ?? provider;
}

function freeRoute(config: ServerSettings, provider: string, model: string | undefined) {
  if (model === undefined) return false;
  const driver = driverFor(config, provider);
  if (driver === "deepseekHarness") {
    return /(:free$|^openrouter\/free$)/i.test(harnessRoute(model)?.join("/") ?? model);
  }
  return (
    (driver === "opencode" || driver === "pi") &&
    /(:free$|^openrouter\/free$|^(github-copilot|openai-codex)\/)/i.test(model)
  );
}

type MeteredTurn = Charge & { driver: string; metered: boolean };

/**
 * A longer gap loads all turns again. No index helps the event range, and each row holds a large
 * payload. On a busy server the range cost about 50 us for each event and the full load 919 ms, so
 * both ways cost the same near 20,000 events.
 */
export const MAX_EVENT_GAP = 20_000;

export class MoneyRates extends Context.Service<MoneyRates, Effect.Effect<RateTable>>()(
  "deva/usage/MoneyManager/MoneyRates",
) {}
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettingsService;
  const moneyRates = yield* MoneyRates;
  const session = yield* Clock.currentTimeMillis;
  const env = yield* HostProcess.Environment;
  const lock = yield* Semaphore.make(1);
  const grants = new Map<string, { thread: string }>();
  const balance = pollBalance(fetch);
  const providers = yield* ProviderRegistry;
  const secrets = yield* SecretResolver;
  const threads = new Map<string, AccountThread>();
  const turns = new Map<string, MeteredTurn>();
  let sequence: number | undefined;
  const noRates: RateTable = new Map();
  let cache: { key: string; rates: RateTable; ledger: ReturnType<typeof createLedger> } | undefined;
  // The reads can take seconds, so they must not hold the worker that does all writes.
  const refresh = Effect.fn("MoneyManager.refresh")(function* (
    config: ServerSettings,
    auth: ReadonlyMap<string, string | undefined>,
  ) {
    const [latest] = yield* sql<{
      sequence: number;
    }>`SELECT COALESCE(MAX(sequence),0) AS sequence FROM orchestration_events`;
    const end = latest?.sequence ?? 0;
    const skipEvents = sequence === undefined || end - sequence > MAX_EVENT_GAP;
    const changes =
      skipEvents || sequence === end
        ? []
        : yield* sql<{ thread: string; kind: string; id: string }>`
      SELECT stream_id AS thread, event_type AS kind, json_extract(payload_json,'$.id') AS id
      FROM orchestration_events WHERE sequence > ${sequence ?? 0} AND sequence <= ${end}
        AND (event_type LIKE 'thread.%' OR event_type = 'provider-turn.updated')
    `;
    // Read the watermark after the delta so concurrent pruning cannot hide a gap.
    const [pruned] = yield* sql<{ last_sequence: number }>`
      SELECT last_sequence FROM orchestration_v2_projection_metadata
      WHERE projection_name = ${EVENT_LOG_PRUNED_THROUGH}
    `;
    const initial = skipEvents || sequence === undefined || (pruned?.last_sequence ?? 0) > sequence;
    if (!initial && sequence === end) return [];
    const changedThreads = new Set<string>();
    const deleted = new Set<string>();
    const ids = new Set<string>();
    for (const event of initial ? [] : changes) {
      if (event.kind === "provider-turn.updated") ids.add(event.id);
      else changedThreads.add(event.thread);
      if (event.kind === "thread.deleted") deleted.add(event.thread);
    }
    const accounts =
      !initial && !changedThreads.size
        ? []
        : yield* sql<AccountThread>`
      SELECT thread_id AS id, project_id AS project, provider_instance_id AS provider,
        COALESCE(json_extract(payload_json,'$.hierarchyParentThreadId'),
          json_extract(payload_json,'$.lineage.parentThreadId')) AS parent,
        json_extract(payload_json,'$.launchedByThreadId') AS launcher
      FROM orchestration_v2_projection_threads
      ${initial ? sql`` : sql`WHERE thread_id IN (SELECT value FROM json_each(${encodeJson([...changedThreads])}))`}
    `;
    // Purging a thread can compact its turn events before the cursor reaches them.
    if (deleted.size) {
      const retained = yield* sql<{
        id: string;
      }>`SELECT provider_turn_id AS id FROM orchestration_v2_projection_provider_turns
        WHERE thread_id IN (SELECT value FROM json_each(${encodeJson([...deleted])}))`;
      for (const row of retained) ids.add(row.id);
    }
    const rows =
      !initial && !ids.size
        ? []
        : yield* sql<
            Pick<Charge, "thread" | "provider" | "run"> & {
              id: string;
              reported: string | null;
              selected: string;
              at: string;
              tokens: string;
              billing: number | null;
            }
          >`
      SELECT t.provider_turn_id AS id, t.thread_id AS thread, a.provider_instance_id AS provider, a.run_id AS run,
        COALESCE(json_extract(t.payload_json,'$.model'),
          json_extract(t.payload_json,'$.turnTokenUsage.models[0]')) AS reported,
        COALESCE(json_extract(h.payload_json,'$.modelSelection.model'),'unknown') AS selected,
        COALESCE(t.completed_at,t.started_at,json_extract(a.payload_json,'$.startedAt'),h.created_at) AS at,
        json_extract(a.payload_json,'$.metered') AS billing,
        json_extract(t.payload_json,'$.turnTokenUsage') AS tokens
      FROM orchestration_v2_projection_provider_turns t
      JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=t.run_attempt_id
      JOIN orchestration_v2_projection_threads h ON h.thread_id=t.thread_id
      WHERE ${initial ? sql`` : sql`t.provider_turn_id IN (SELECT value FROM json_each(${encodeJson([...ids])})) AND`}
        json_extract(t.payload_json,'$.turnTokenUsage') IS NOT NULL
    `;
    const charges = rows.map(({ id, tokens, at: time, billing, reported, selected, ...row }) => {
      const at = Date.parse(time);
      const usage = decodeJson(tokens) as TurnTokenUsage;
      const old = turns.get(id);
      // The delta leaves a turn without an event alone. A new load must do the same, because the
      // present settings and the present model of the thread can give an old turn another price.
      if (
        initial &&
        old?.thread === row.thread &&
        old.provider === row.provider &&
        old.run === row.run &&
        old.at === at &&
        (reported === null || reported === old.model) &&
        Equal.equals(old.usage, usage)
      )
        return { id, ...old };
      const model = reported ?? selected;
      const driver = driverFor(config, row.provider);
      const rateModel = rateModelResolver(driver, model);
      return {
        id,
        ...row,
        model,
        driver,
        ...(rateModel === undefined ? {} : { rateModel }),
        at,
        usage,
        freeOrSubscription: freeRoute(config, row.provider, model),
        metered:
          billing === null
            ? (old?.metered ?? metered(config, row.provider, env, auth.get(row.provider)))
            : billing === 1,
      };
    });
    if (initial) {
      threads.clear();
      turns.clear();
      cache = undefined;
    }
    for (const account of accounts) {
      const old = threads.get(account.id);
      if (
        old &&
        (old.parent !== account.parent ||
          old.project !== account.project ||
          old.launcher !== account.launcher)
      )
        cache = undefined;
      threads.set(account.id, account);
    }
    for (const id of ids) turns.delete(id);
    for (const { id, ...charge } of charges) turns.set(id, charge);
    sequence = end;
    return [...ids];
  }, NodeSqliteClient.readOnly);

  const authTypes = providers.getProviders.pipe(
    Effect.map(
      (list) => new Map<string, string | undefined>(list.map((p) => [p.instanceId, p.auth.type])),
    ),
  );
  // Legacy attempts have no billing snapshot. Classify those once on load.
  yield* refresh(yield* settings.getSettings.pipe(Effect.orDie), yield* authTypes).pipe(
    Effect.orDie,
  );
  const read = Effect.fn("MoneyManager.read")(
    function* (
      config: ServerSettings,
      auth: ReadonlyMap<string, string | undefined>,
      thread?: string,
      includeHour = true,
    ) {
      const changed = yield* refresh(config, auth);
      const now = yield* Clock.currentTimeMillis;

      const key = encodeJson([
        config.usageModelAliases,
        config.usagePriceOverrides,
        config.spendBudgets,
      ]);
      const reset = !cache || cache.key !== key || cache.ledger.expired(now);
      const aliases = resolveModelAliases(config.usageModelAliases);
      const overrides = createOverrideRateTable(config.usagePriceOverrides);
      const modelFor = ({ model, driver, rateModel }: MeteredTurn) => {
        const alias = aliases.get(model);
        if (alias !== undefined) return alias;
        // Harness receipts use the inner model as the alias and override key.
        if (driver === "deepseekHarness" && rateModel !== undefined && !overrides.has(model)) {
          return aliases.get(rateModel) ?? (overrides.has(rateModel) ? rateModel : model);
        }
        return model;
      };
      let needsRates = !reset && cache?.rates !== noRates;
      if (!needsRates) {
        for (const id of reset ? turns.keys() : changed) {
          const turn = turns.get(id);
          if (turn?.metered && !overrides.has(modelFor(turn))) {
            needsRates = true;
            break;
          }
        }
      }
      const rates = needsRates ? yield* moneyRates : noRates;
      const rebuild = reset || cache?.rates !== rates;
      if (rebuild || !cache)
        cache = {
          key,
          rates,
          ledger: createLedger(threads, rates, overrides, config.spendBudgets, now, session),
        };
      if (rebuild || changed.length) {
        for (const id of rebuild ? turns.keys() : changed) {
          const turn = turns.get(id);
          if (!turn?.metered) {
            cache.ledger.replace(id, undefined, now);
            continue;
          }
          const model = modelFor(turn);
          if (model === turn.model) {
            cache.ledger.replace(id, turn, now);
            continue;
          }
          const { rateModel: _original, ...rest } = turn;
          const rateModel =
            lookupRate(rates, model) === null ? rateModelResolver(turn.driver, model) : undefined;
          cache.ledger.replace(
            id,
            rateModel === undefined ? { ...rest, model } : { ...rest, model, rateModel },
            now,
          );
        }
      }
      return cache.ledger.report(now, thread, includeHour);
    },
    Effect.mapError(unavailable),
    Effect.onInterrupt(() =>
      Effect.sync(() => {
        cache = undefined;
      }),
    ),
    lock.withPermit,
  );
  const balanceKey = Effect.fn("MoneyManager.balanceKey")(function* (
    config: ServerSettings,
    name: string,
  ) {
    for (const instance of Object.values(config.providerInstances)) {
      const apiKey =
        name === "DEEPSEEK_API_KEY" && instance.driver === "deepseekHarness"
          ? Option.getOrUndefined(decodeHarness(instance.config))?.apiKey
          : undefined;
      const value =
        apiKey || instance.environment?.find((variable) => variable.name === name)?.value;
      if (value === undefined) continue;
      if (typeof value === "string") return value;
      return (yield* secrets.read([value]))[0];
    }
    return env[name];
  });
  const check = Effect.fn("MoneyManager.check")(function* (
    thread: string,
    provider: string,
    model: string | undefined,
    operation: Operation,
    human = false,
    destination?: { project: string; parent?: string | undefined },
  ) {
    const config = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    if (!config.spendBudgets.some((b) => b.hard) || freeRoute(config, provider, model))
      return undefined;
    const auth = yield* authTypes;
    if (!metered(config, provider, env, auth.get(provider))) return undefined;
    const result = yield* read(config, auth, undefined, false);
    const start = human ? yield* SpendStart : undefined;
    const eligible = new Map(
      start ? [...grants].filter(([, grant]) => grant.thread === thread) : [],
    );
    const denial = checkSpend(
      result,
      thread,
      provider,
      operation,
      human,
      new Set(eligible.keys()),
      destination,
    );
    if (!denial && start && eligible.size) {
      const used = result.statuses.filter(
        (b) => b.blocked && result.applies(b, thread, provider) && eligible.has(b.id),
      );
      // A steer can check both the active and requested provider.
      const previous = start.consume;
      start.consume = () => {
        previous?.();
        for (const b of used) if (grants.get(b.id) === eligible.get(b.id)) grants.delete(b.id);
      };
    }
    return denial;
  });
  const update = Effect.fn("MoneyManager.update")(function* (
    change: MoneyMutation,
    human: boolean,
  ) {
    if (!human)
      return yield* new UsageReadError({
        reason: "invalidWindow",
        detail: "Only a human session can change budgets.",
      });
    const config = yield* settings.getSettings;
    if (change.type === "override") {
      if (change.enabled) grants.set(change.id, { thread: change.threadId });
      else if (grants.get(change.id)?.thread === change.threadId) grants.delete(change.id);
      return;
    }
    if (change.type === "poll") {
      yield* settings.updateSettings({ pollProviderBalances: change.enabled });
      return;
    }
    const now = yield* Clock.currentTimeMillis;
    yield* settings.updateSettings({
      spendBudgets: adjustBudget(config.spendBudgets, change, now, session),
    });
    grants.delete(change.type === "save" ? change.budget.id : change.id);
  }, lock.withPermit);
  const summary = Effect.fn("MoneyManager.summary")(function* (
    thread?: string,
  ): Effect.fn.Return<MoneySummary, UsageReadError> {
    const config = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    const auth = yield* authTypes;
    const result = yield* read(config, auth, thread);
    const provider = result.index.get(thread ?? "")?.provider ?? "";
    const rows: MoneySummary["rows"][number][] = [];
    for (const group of ["model", "provider", "owner", "project", "thread", "run"] as const) {
      if (thread !== undefined && group !== "model" && group !== "provider" && group !== "run")
        continue;
      if (thread === undefined && group === "run") continue;
      for (const [name, usd] of [...result.groups[group]].sort((a, b) => b[1] - a[1]).slice(0, 20))
        rows.push({ group, name, usd });
    }
    const now = yield* Clock.currentTimeMillis;
    const polling = config.pollProviderBalances;
    const balances =
      thread !== undefined || !polling
        ? []
        : yield* Effect.forEach(
            ["deepseek", "openrouter"] as const,
            (name) =>
              Effect.gen(function* () {
                const key = yield* balanceKey(
                  config,
                  name === "deepseek" ? "DEEPSEEK_API_KEY" : "OPENROUTER_API_KEY",
                );
                return { name, usd: yield* Effect.promise(() => balance(polling, name, key, now)) };
              }),
            { concurrency: 2 },
          );
    const waitingForBudget =
      thread !== undefined &&
      result.statuses.some((b) => b.blocked) &&
      (yield* sql<{ provider: string; model: string }>`
        SELECT json_extract(selection, '$.instanceId') AS provider, json_extract(selection, '$.model') AS model
        FROM (
          SELECT json_extract(CASE WHEN json_extract(m.payload_json, '$.followsThreadSelection') = 1
            OR json_extract(m.payload_json, '$.delegatedCompletion') IS NOT NULL
            OR json_extract(m.payload_json, '$.notification.source.kind') = 'monitor'
            THEN h.payload_json ELSE r.payload_json END, '$.modelSelection') AS selection
          FROM orchestration_v2_projection_runs r
          JOIN orchestration_v2_projection_threads h ON h.thread_id = r.thread_id
          LEFT JOIN orchestration_v2_projection_messages m ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
          WHERE r.thread_id = ${thread} AND r.status = 'queued'
            AND json_extract(r.payload_json,'$.queueHeld') IS NOT 1
            AND NOT (json_extract(m.payload_json, '$.creationSource') IS 'provider'
              AND json_extract(m.payload_json, '$.createdBy') IS 'agent'
              AND json_extract(m.payload_json, '$.notification') IS NOT NULL
              AND json_extract(m.payload_json, '$.delegatedCompletion') IS NULL)
        )
      `.pipe(NodeSqliteClient.readOnly, Effect.mapError(unavailable))).some(
        (run) =>
          metered(config, run.provider, env, auth.get(run.provider)) &&
          !freeRoute(config, run.provider, run.model) &&
          result.statuses.some((b) => b.blocked && result.applies(b, thread, run.provider)),
      );
    return {
      ...(thread === undefined ? {} : { waitingForBudget }),
      total: result.total,
      hour: result.hour,
      unpriced: result.unpriced,
      freeOrSubscriptionTurns: result.freeOrSubscriptionTurns,
      metered: metered(config, provider, env, auth.get(provider)),
      rows,
      polling,
      balances,
      statuses: result.statuses
        .filter((b) => thread === undefined || result.applies(b, thread, provider))
        .map((b) => ({
          ...b,
          override: thread !== undefined && grants.get(b.id)?.thread === thread,
        })),
    };
  });
  return {
    check,
    update,
    watch: (thread?: string) =>
      Stream.tick("5 seconds").pipe(
        Stream.mapEffect(() => summary(thread)),
        Stream.changesWith((a, b) => encodeJson(a) === encodeJson(b)),
      ),
  };
});
export const layerWithRates = Layer.effect(MoneyManager, make);
export const layer = layerWithRates.pipe(
  Layer.provide(
    Layer.effect(
      MoneyRates,
      Effect.gen(function* () {
        const usage = yield* UsageService;
        yield* usage.moneyRates;
        return usage.moneyRates;
      }),
    ),
  ),
);
