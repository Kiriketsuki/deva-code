import {
  UsageReadError,
  type BudgetExhausted,
  type MoneyMutation,
  type MoneySummary,
  type ServerSettings,
  type ServerSettingsError,
  type TurnTokenUsage,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerSettingsService } from "../serverSettings.ts";
import { UsageService } from "./UsageService.ts";
import { createOverrideRateTable, type RateTable } from "./usagePricing.ts";
import {
  adjustBudget,
  checkSpend,
  ledger,
  pollBalance,
  type AccountThread,
  type Charge,
} from "./moneyLedger.ts";

type Operation = "delegate_task" | "deva_thread_launch" | "message.dispatch";
export class MoneyManager extends Context.Service<
  MoneyManager,
  {
    readonly check: (
      thread: string,
      provider: string,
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

function metered(
  settings: ServerSettings,
  id: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const instance = Object.entries(settings.providerInstances).find(([key]) => key === id)?.[1];
  const driver = instance?.driver ?? id;
  const keys =
    instance?.environment
      ?.filter((v) => typeof v.value !== "string" || v.value.trim())
      .map((v) => v.name) ?? [];
  switch (driver) {
    case "claudeAgent":
      return keys.includes("ANTHROPIC_API_KEY") || Boolean(env["ANTHROPIC_API_KEY"]?.trim());
    case "codex":
      return keys.includes("OPENAI_API_KEY") || Boolean(env["OPENAI_API_KEY"]?.trim());
    case "antigravity":
      return false;
    case "opencode":
    case "pi":
      return true;
    case "acpRegistry":
      return keys.some((k) => k.endsWith("_API_KEY"));
    default:
      return false;
  }
}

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
  const grants = new Set<string>();
  const balance = pollBalance(fetch);
  let cached:
    | { sequence: number; threads: readonly AccountThread[]; turns: readonly Charge[] }
    | undefined;
  const read = Effect.fn("MoneyManager.read")(function* (config: ServerSettings, thread?: string) {
    const [latest] = yield* sql<{
      sequence: number;
    }>`SELECT COALESCE(MAX(sequence),0) AS sequence FROM orchestration_events`;
    const sequence = latest?.sequence ?? 0;
    // A streamed text delta does not change either projection used by the ledger.
    if (cached && sequence > cached.sequence) {
      const changes = yield* sql`SELECT 1 FROM orchestration_events
      WHERE sequence > ${cached.sequence} AND sequence <= ${sequence}
        AND (event_type LIKE 'thread.%' OR event_type IN ('provider-turn.updated','run.updated'))
      LIMIT 1`;
      if (changes.length === 0 && cached.sequence < sequence) cached.sequence = sequence;
    }
    if (!cached || cached.sequence !== sequence) {
      const threads = yield* sql<AccountThread>`
        SELECT thread_id AS id, project_id AS project, provider_instance_id AS provider,
          COALESCE(json_extract(payload_json,'$.hierarchyParentThreadId'),
            json_extract(payload_json,'$.lineage.parentThreadId')) AS parent
        FROM orchestration_v2_projection_threads
      `;
      const rows = yield* sql<Omit<Charge, "usage" | "at"> & { at: string; tokens: string }>`
        SELECT t.thread_id AS thread, a.provider_instance_id AS provider, a.run_id AS run,
          COALESCE(json_extract(t.payload_json,'$.model'),
            json_extract(t.payload_json,'$.turnTokenUsage.models[0]'),
            json_extract(r.payload_json,'$.modelSelection.model')) AS model,
          COALESCE(t.completed_at,t.started_at,r.requested_at) AS at,
          json_extract(t.payload_json,'$.turnTokenUsage') AS tokens
        FROM orchestration_v2_projection_provider_turns t
        JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=t.run_attempt_id
        JOIN orchestration_v2_projection_runs r ON r.run_id=a.run_id
        WHERE json_extract(t.payload_json,'$.turnTokenUsage') IS NOT NULL
      `;
      cached = {
        sequence,
        threads,
        turns: rows.map(({ tokens, at, ...row }) => ({
          ...row,
          at: Date.parse(at),
          usage: JSON.parse(tokens) as TurnTokenUsage,
        })),
      };
    }
    const snapshot = cached;
    const overrides = createOverrideRateTable(config.usagePriceOverrides);
    const billing = new Map<string, boolean>();
    const turns = snapshot.turns.filter((turn) => {
      if (thread !== undefined && config.spendBudgets.length === 0 && turn.thread !== thread)
        return false;
      const charge = billing.get(turn.provider) ?? metered(config, turn.provider, env);
      billing.set(turn.provider, charge);
      return charge;
    });
    const rates = turns.some((turn) => !overrides.has(turn.model)) ? yield* moneyRates : new Map();
    return ledger(
      snapshot.threads,
      turns,
      rates,
      overrides,
      config.spendBudgets,
      yield* Clock.currentTimeMillis,
      session,
      thread,
    );
  }, Effect.mapError(unavailable));
  const check = Effect.fn("MoneyManager.check")(function* (
    thread: string,
    provider: string,
    operation: Operation,
    human = false,
    destination?: { project: string; parent?: string | undefined },
  ) {
    const config = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
    if (!config.spendBudgets.some((b) => b.hard)) return undefined;
    const result = yield* read(config);
    return checkSpend(result, thread, provider, operation, human, grants, destination);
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
      if (change.enabled) grants.add(change.id);
      else grants.delete(change.id);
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
    const result = yield* read(config, thread);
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
              Effect.promise(async () => ({
                name,
                usd: await balance(
                  polling,
                  name,
                  env[name === "deepseek" ? "DEEPSEEK_API_KEY" : "OPENROUTER_API_KEY"],
                  now,
                ),
              })),
            { concurrency: 2 },
          );
    return {
      total: result.total,
      hour: result.hour,
      unpriced: result.unpriced,
      metered: metered(config, provider, env),
      rows,
      polling,
      balances,
      statuses: result.statuses
        .filter((b) => thread === undefined || result.applies(b, thread, provider))
        .map((b) => ({ ...b, override: grants.has(b.id) })),
    };
  });
  return {
    check,
    update,
    watch: (thread?: string) =>
      Stream.tick("5 seconds").pipe(
        Stream.mapEffect(() => summary(thread)),
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      ),
  };
});
export const layerWithRates = Layer.effect(MoneyManager, make);
export const layer = layerWithRates.pipe(
  Layer.provide(
    Layer.effect(
      MoneyRates,
      Effect.map(UsageService, (usage) => usage.moneyRates),
    ),
  ),
);
