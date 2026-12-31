import { updateMoneyForSession } from "../ws.ts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  SecretProviderId,
  ServerSettings,
  SpendBudget,
  ClientServerSettingsPatch,
} from "@deva/contracts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as SecretResolver from "@deva/secret-provider-core/server/SecretResolver";
import * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import type * as Tracer from "effect/Tracer";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as ServerSettingsLayer from "../serverSettings.ts";
import * as MoneyManager from "./MoneyManager.ts";

import {
  createLedger,
  type AccountThread,
  type Charge,
  periodStart,
  adjustBudget,
  checkSpend,
  pollBalance,
} from "./moneyLedger.ts";
import { createOverrideRateTable, type RateTable } from "./usagePricing.ts";

function ledger(
  threads: readonly AccountThread[],
  turns: readonly Charge[],
  rates: RateTable,
  overrides: RateTable,
  budgets: readonly SpendBudget[],
  now: number,
  session: number,
  filter?: string,
) {
  const state = createLedger(
    new Map(threads.map((t) => [t.id, t])),
    rates,
    overrides,
    budgets,
    now,
    session,
  );
  turns.forEach((turn, id) => state.replace(String(id), turn, now));
  return state.report(now, filter);
}

const decodeSettings = Schema.decodeSync(ServerSettings);
const decodePatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const now = Date.parse("2026-12-21T12:00:00Z");
const decodeBudget = Schema.decodeSync(SpendBudget);
const budget = decodeBudget({
  id: "cap",
  scope: "owner",
  target: "root",
  period: "daily",
  limit: 10,
  hard: true,
});
const threads = [
  { id: "root", project: "work", parent: null, provider: "pi" },
  { id: "child", parent: "root", project: "work", provider: "pi" },
];
const turns = [
  {
    thread: "child",
    run: "run",
    provider: "pi",
    model: "test",
    at: now,
    usage: {
      inputTokens: 6e6,
      cachedInputTokens: 2e6,
      cacheCreationTokens: 1e6,
      reasoningTokens: 1e6,
      outputTokens: 2e6,
    },
  },
];
const rates = createOverrideRateTable({
  "deepseek-chat": { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 },
  test: {
    inputCostPerMillionTokens: 1,
    cacheReadCostPerMillionTokens: 0.5,
    cacheWriteCostPerMillionTokens: 2,
    outputCostPerMillionTokens: 2,
  },
});
const report = (limit = 10) =>
  ledger(threads, turns, new Map(), rates, [{ ...budget, limit }], now, now - 1);
it("defaults old settings and excludes budget changes from general client patches", () => {
  expect(decodeSettings({}).spendBudgets).toEqual([]);
  expect(decodePatch({ spendBudgets: [budget] })).toEqual({});
  expect(budget.thresholds).toEqual([75, 90]);
});
it("prices cache reads, writes, uncached input and output including reasoning once", () => {
  const result = report();
  expect(result.total).toBeCloseTo(10);
  for (const group of ["owner", "thread", "model", "project", "provider"] as const) {
    expect(result.groups[group].values().next().value).toBeCloseTo(10);
  }
  expect(
    ledger(threads, turns, new Map(), rates, [budget], now, now, "child").groups.run.get("run"),
  ).toBe(10);
  expect(result.groups.owner.get("root")).toBe(10);
  expect(report(13).statuses[0]?.warning).toBe(75);
  expect(report(11).statuses[0]?.warning).toBe(90);
  expect(report(14).statuses[0]?.warning).toBe(0);
});
it("uses zoned windows with Monday weeks, DST and server sessions", () => {
  expect(
    ["daily", "weekly", "monthly", "session"].map((p) =>
      periodStart(p as typeof budget.period, now, 123, "Asia/Singapore"),
    ),
  ).toEqual([
    Date.UTC(2026, 11, 20, 16),
    Date.UTC(2026, 11, 20, 16),
    Date.UTC(2026, 10, 30, 16),
    123,
  ]);
  const spring = Date.parse("2026-03-08T12:00Z");
  expect(
    ledger([], [], rates, rates, [{ ...budget, timeZone: "America/New_York" }], spring, 0)
      .statuses[0]?.resetAt,
  ).toBe(Date.parse("2026-03-09T04:00Z"));
  expect(periodStart("daily", now, 0)).toBe(
    periodStart("daily", now, 0, Intl.DateTimeFormat().resolvedOptions().timeZone),
  );
  expect(() => decodeBudget({ ...budget, timeZone: "Invalid/Zone" })).toThrow();
});
it.each(["message.dispatch", "delegate_task", "deva_thread_launch"] as const)(
  "blocks %s for the owner and descendants",
  (operation) => {
    const result = report();
    const grants = new Set(["cap"]);
    const denial = checkSpend(result, "child", "pi", operation, false, grants);
    expect(denial).toMatchObject({ scope: "owner", limit: 10, spent: 10, period: "daily" });
    expect(checkSpend(result, "child", "pi", operation, true, grants) === undefined).toBe(
      operation === "message.dispatch",
    );
    expect(checkSpend(result, "child", "pi", operation, false, grants)).toBeDefined();
  },
);
it("applies a top-up only within its period", () => {
  const topped = adjustBudget([budget], { type: "topUp", id: "cap", amount: 3 }, now, 0);
  const budgets = adjustBudget(topped, { type: "save", budget }, now, 0);
  const status = (at: number) =>
    ledger(threads, turns, new Map(), rates, budgets, at, 0).statuses[0];
  expect(status(now)?.limit).toBe(13);
  expect(status(now + 86400000)?.limit).toBe(10);
});
it("caches balances, skips disabled or unconfigured providers and drops HTTP errors", async () => {
  const http = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ balance_infos: [{ currency: "USD", total_balance: "7.50" }] }),
    )
    .mockResolvedValueOnce(Response.json({ data: { total_credits: 20, total_usage: 5 } }))
    .mockResolvedValueOnce(new Response("secret", { status: 401 }));
  const read = pollBalance(http);
  expect(await read(false, "deepseek", "secret", now)).toBeNull();
  expect(await read(true, "deepseek", undefined, now)).toBeNull();
  expect(http).not.toHaveBeenCalled();
  expect(await read(true, "deepseek", "secret", now)).toBe(7.5);
  expect(await read(true, "deepseek", "secret", now + 1)).toBe(7.5);
  expect(await read(true, "openrouter", "secret", now)).toBe(15);
  expect(await read(true, "deepseek", "secret", now + 600000)).toBeNull();
  expect(http).toHaveBeenCalledTimes(3);
});

const createTables = (context: Context.Context<SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    const sql = Context.get(context, SqlClient.SqlClient);
    // The reader workers refuse a file outside WAL mode. A database in memory ignores this.
    yield* sql`PRAGMA journal_mode = WAL`;
    yield* sql`CREATE TABLE orchestration_v2_projection_metadata(projection_name TEXT PRIMARY KEY,last_sequence INTEGER)`;
    yield* sql`CREATE TABLE orchestration_events(sequence INTEGER,event_type TEXT,stream_id TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,provider_instance_id TEXT,created_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_messages(message_id TEXT PRIMARY KEY,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(run_id TEXT,requested_at TEXT,payload_json TEXT,thread_id TEXT,status TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_provider_turns(provider_turn_id TEXT PRIMARY KEY,thread_id TEXT,run_attempt_id TEXT,completed_at TEXT,started_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT,run_id TEXT,provider_instance_id TEXT,payload_json TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('root','work','pi','1970-01-01T00:00:00Z','{}'),('child','work','pi','1970-01-01T00:00:00Z','{"launchedByThreadId":"root","modelSelection":{"model":"alias"}}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('run','1970-01-01T00:00:00Z','{"modelSelection":{"model":"test","instanceId":"pi"}}','child','queued')`;
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES ('attempt','run','pi','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('turn','child','attempt',NULL,NULL,${JSON.stringify({ turnTokenUsage: turns[0]?.usage })})`;
  });
const scopes = [
  budget,
  ...(["global", "provider", "project", "thread"] as const).map((scope, i) => ({
    ...budget,
    id: scope,
    scope,
    target: ["global", "pi", "work", "child"][i]!,
  })),
];
const managerWithoutDatabase = MoneyManager.layerWithRates.pipe(
  Layer.provide(ProviderRegistry.layerEmpty),
  Layer.provide(
    Layer.succeed(SecretResolver.SecretResolver, {
      read: (refs) =>
        Effect.succeed(
          refs.map((ref) => (ref.reference === "balance-token" ? "resolved-key" : undefined)),
        ),
      invalidate: () => Effect.void,
      label: (provider) => Effect.succeed(provider),
    }),
  ),
  Layer.provideMerge(
    ServerSettingsLayer.layerTest({
      providerInstances: {
        [ProviderInstanceId.make("harness")]: {
          driver: ProviderDriverKind.make("deepseekHarness"),
          config: {},
        },
        [ProviderInstanceId.make("balance")]: {
          driver: ProviderDriverKind.make("pi"),
          config: {},
          environment: [
            {
              name: "OPENROUTER_API_KEY",
              sensitive: true,
              value: { provider: SecretProviderId.make("test"), reference: "balance-token" },
            },
            { name: "DEEPSEEK_API_KEY", sensitive: true, value: "instance-key" },
          ],
        },
      },
      spendBudgets: [budget],
      usageModelAliases: { alias: "intermediate", intermediate: "test" },
    }),
  ),
  Layer.provide(Layer.succeed(MoneyManager.MoneyRates, Effect.succeed(rates))),
);
const makeManagerLayer = (config: NodeSqliteClient.SqliteClientConfig) =>
  managerWithoutDatabase.pipe(
    Layer.provideMerge(NodeSqliteClient.layer(config).pipe(Layer.tap(createTables))),
  );
const managerLayer = makeManagerLayer({ filename: ":memory:" });
const readsEventRange = (query: string) =>
  query.includes("FROM orchestration_events") && !query.includes("MAX(sequence)");
it.effect("keeps deleted top-level launch spend in every scope and applies only turn deltas", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const manager = yield* MoneyManager.MoneyManager;
    for (const cap of scopes) yield* manager.update({ type: "save", budget: cap }, true);
    yield* sql`DELETE FROM orchestration_v2_projection_runs`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.deletedAt','1970-01-01T00:00:00Z') WHERE thread_id='child'`;
    yield* sql`INSERT INTO orchestration_events VALUES (1,'thread.deleted','child','{}')`;
    const summary = yield* Stream.runHead(manager.watch());
    expect(summary).toMatchObject({
      value: { total: 10, unpriced: 0, statuses: scopes.map(() => ({ spent: 10, blocked: true })) },
    });
    expect(
      yield* manager.check("child", "antigravity", "test", "message.dispatch"),
    ).toBeUndefined();
    // An unrelated malformed row makes a full rescan fail.
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('other','child','attempt',NULL,NULL,'invalid')`;
    yield* sql`INSERT INTO orchestration_events VALUES (2,'provider-turn.updated','child','{"id":"turn"}')`;
    expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toMatchObject({
      spent: 10,
    });
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_set(payload_json,'$.model','unknown-price:free') WHERE provider_turn_id='turn'`;
    yield* sql`INSERT INTO orchestration_events VALUES (3,'provider-turn.updated','child','{"id":"turn"}')`;
    expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toBeUndefined();
    expect(yield* Stream.runHead(manager.watch())).toMatchObject({
      value: { total: 0, unpriced: 1, freeOrSubscriptionTurns: 1 },
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("reports a waiting queue from the ledger and scopes a grant to the selected thread", () =>
  Effect.gen(function* () {
    const manager = yield* MoneyManager.MoneyManager;
    yield* manager.update({ type: "override", id: "cap", threadId: "child", enabled: true }, true);
    const summary = (id: string) => Stream.runHead(manager.watch(id));
    expect(yield* summary("root")).toMatchObject({
      value: { waitingForBudget: false, statuses: [{ override: false }] },
    });
    expect(yield* summary("child")).toMatchObject({
      value: { waitingForBudget: true, statuses: [{ override: true }] },
    });
    yield* manager.update({ type: "topUp", id: "cap", amount: 1 }, true);
    expect(yield* summary("child")).toMatchObject({
      value: { waitingForBudget: false, statuses: [{ override: false }] },
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("retains metered attempt spend after the provider instance disappears", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const manager = yield* MoneyManager.MoneyManager;
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET provider_instance_id='removed', payload_json='{"metered":true}'`;
    yield* sql`INSERT INTO orchestration_events VALUES (1,'provider-turn.updated','child','{"id":"turn"}')`;
    expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toMatchObject({
      spent: 10,
    });
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET provider_instance_id='pi', payload_json='{"metered":false}'`;
    yield* sql`INSERT INTO orchestration_events VALUES (2,'provider-turn.updated','child','{"id":"turn"}')`;
    expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toBeUndefined();
  }).pipe(Effect.provide(managerLayer)),
);

const prune = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DELETE FROM orchestration_events WHERE sequence=1`;
  yield* sql`INSERT INTO orchestration_v2_projection_metadata VALUES ('event-log-pruned-through',1)`;
});
it.effect.each(["before the read", "just before the read of the events"])(
  "reloads final turn usage when pruning passes the ledger cursor %s",
  (moment) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const manager = yield* MoneyManager.MoneyManager;
      expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toMatchObject({
        spent: 10,
      });
      yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_set(payload_json,'$.turnTokenUsage.outputTokens',3000000)`;
      yield* sql`INSERT INTO orchestration_events VALUES (1,'provider-turn.updated','child','{"id":"turn"}'),(2,'run.updated','child','{}')`;
      if (moment === "before the read") yield* prune;
      let pruned = moment === "before the read";
      const pruneOnRead: Statement.Transformer = (statement) => {
        if (pruned || !readsEventRange(statement.compile()[0])) return Effect.succeed(statement);
        pruned = true;
        return prune.pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.orDie,
          Effect.as(statement),
        );
      };
      expect(
        yield* manager
          .check("child", "pi", "test", "message.dispatch")
          .pipe(Effect.provideService(Statement.CurrentTransformer, pruneOnRead)),
      ).toMatchObject({ spent: 12 });
      expect(pruned).toBe(true);
    }).pipe(Effect.provide(managerLayer)),
);

const pi = (driver: string) => ({
  operation: "upsert" as const,
  instanceId: ProviderInstanceId.make("pi"),
  instance: { driver: ProviderDriverKind.make(driver), config: {} },
});
/** One history of turns. Only the length of the gap decides how the manager reads it. */
const reportAfterGap = (gap: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const manager = yield* MoneyManager.MoneyManager;
    const settings = yield* ServerSettingsLayer.ServerSettingsService;
    for (const cap of scopes) yield* manager.update({ type: "save", budget: cap }, true);
    const addTurn = (id: string, attempt: string, payload: object) =>
      sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES (${id},'child',${attempt},NULL,NULL,${JSON.stringify(payload)})`;
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES ('billed','run2','pi','{"metered":true}'),('unbilled','run3','pi','{"metered":false}')`;
    yield* addTurn("changed", "billed", {
      model: "test",
      turnTokenUsage: { inputTokens: 1e6 },
    });
    yield* addTurn("grown", "attempt", { model: "test", turnTokenUsage: { inputTokens: 1e6 } });
    yield* sql`INSERT INTO orchestration_events VALUES (1,'provider-turn.updated','child','{"id":"changed"}'),(2,'provider-turn.updated','child','{"id":"grown"}')`;
    expect(yield* Stream.runHead(manager.watch())).toMatchObject({ value: { total: 12 } });

    // From here "pi" is a subscription, and the thread has another model. The turn of the start
    // has no billing record and no model of its own, so it must keep its first values. The turn
    // "grown" has no billing record either, so its new tokens must still cost money.
    yield* settings.updateProviderInstance(pi("antigravity"));
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.modelSelection.model','deepseek-chat') WHERE thread_id='child'`;
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json=json_set(payload_json,'$.turnTokenUsage.inputTokens',3000000) WHERE provider_turn_id IN ('changed','grown')`;
    yield* addTurn("billed", "billed", { turnTokenUsage: { inputTokens: 5e6 } });
    yield* addTurn("unbilled", "unbilled", { turnTokenUsage: { inputTokens: 5e6 } });
    yield* addTurn("legacy", "attempt", { turnTokenUsage: { inputTokens: 7e6 } });
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('late','other','pi','1970-01-01T00:00:00Z','{"hierarchyParentThreadId":"root"}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES ('late','run4','harness','{"metered":true}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('late','late','late',NULL,NULL,'{"model":"test","turnTokenUsage":{"inputTokens":2000000}}')`;
    yield* sql`INSERT INTO orchestration_events VALUES
      (3,'thread.metadata-updated','child','{}'),
      (4,'provider-turn.updated','child','{"id":"changed"}'),
      (5,'provider-turn.updated','child','{"id":"grown"}'),
      (6,'provider-turn.updated','child','{"id":"billed"}'),
      (7,'provider-turn.updated','child','{"id":"unbilled"}'),
      (8,'provider-turn.updated','child','{"id":"legacy"}'),
      (9,'thread.created','late','{}'),
      (10,'provider-turn.updated','late','{"id":"late"}'),
      (${2 + gap},'run.updated','child','{}')`;
    const queries: string[] = [];
    const summaries = yield* Effect.forEach([undefined, "root", "child", "late"], (thread) =>
      Stream.runHead(manager.watch(thread)),
    ).pipe(
      Effect.provideService(Statement.CurrentTransformer, (statement) => {
        queries.push(statement.compile()[0]);
        return Effect.succeed(statement);
      }),
    );
    const denials = yield* Effect.forEach(["root", "child", "late"], (thread) =>
      manager.check(thread, "harness", "test", "delegate_task"),
    );
    return { summaries, denials, ranges: queries.filter(readsEventRange).length };
  }).pipe(Effect.provide(managerLayer));
it.effect("reports the same costs from the events and from a new load after a large gap", () =>
  Effect.gen(function* () {
    const events = yield* reportAfterGap(MoneyManager.MAX_EVENT_GAP);
    const load = yield* reportAfterGap(MoneyManager.MAX_EVENT_GAP + 1);
    expect(events.ranges).toBe(1);
    expect(load.ranges).toBe(0);
    // 10 of the start, 3 changed, 3 grown, 5 billed, 2 late. The subscription turns cost nothing.
    expect(events.summaries[0]).toMatchObject({ value: { total: 23, unpriced: 0 } });
    expect(events.denials.map((denial) => denial?.spent)).toEqual([23, 23, 23]);
    expect(load.summaries).toEqual(events.summaries);
    expect(load.denials).toEqual(events.denials);
  }),
);

it.effect("reads on the reader workers and never waits for the writer", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "deva-money-" });
    const reads: Array<{ query: string; span: Tracer.Span }> = [];
    const observe: Statement.Transformer = (statement, _sql, _fiber, span) => {
      const [query] = statement.compile();
      if (query.trimStart().startsWith("SELECT")) reads.push({ query, span });
      return Effect.succeed(statement);
    };
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const manager = yield* MoneyManager.MoneyManager;
      const readAll = Effect.gen(function* () {
        expect(yield* manager.check("child", "pi", "test", "message.dispatch")).toBeDefined();
        expect(yield* Stream.runHead(manager.watch("child"))).toMatchObject({
          value: { total: 10, waitingForBudget: true },
        });
      });
      yield* sql`INSERT INTO orchestration_events VALUES (1,'thread.deleted','child','{}')`;
      yield* readAll;
      yield* sql`INSERT INTO orchestration_events VALUES (${MoneyManager.MAX_EVENT_GAP + 2},'run.updated','child','{}')`;
      yield* readAll;
      expect(reads.some(({ query }) => readsEventRange(query))).toBe(true);
      expect(
        reads
          .filter(({ span }) => span.attributes.get("db.connection") !== "reader")
          .map(({ query }) => query),
      ).toEqual([]);

      const held = yield* Deferred.make<void>();
      const summary = yield* Deferred.await(held).pipe(Effect.andThen(readAll), Effect.forkChild);
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`INSERT INTO orchestration_events VALUES (${MoneyManager.MAX_EVENT_GAP + 3},'run.updated','child','{}')`;
          yield* Deferred.succeed(held, undefined);
          // A read on the writer would wait here for this transaction, and the join for the read.
          yield* Fiber.join(summary);
        }),
      );
    }).pipe(
      Effect.provide(
        makeManagerLayer({
          filename: path.join(directory, "state.sqlite"),
          readerWorker: true,
          writerWorker: true,
        }),
      ),
      Effect.provideService(Statement.CurrentTransformer, observe),
      Effect.provideService(Statement.SpanPropagationEnabled, true),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("prices harness routes from the thread and refuses the next start at the hard cap", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const manager = yield* MoneyManager.MoneyManager;
    const route = '["deepseek-official","deepseek-chat"]';
    yield* sql`UPDATE orchestration_v2_projection_run_attempts SET provider_instance_id='harness'`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET provider_instance_id='harness',
      payload_json=json_set(payload_json,'$.modelSelection.model',${route}) WHERE thread_id='child'`;
    yield* sql`UPDATE orchestration_v2_projection_provider_turns SET payload_json='{"turnTokenUsage":{"inputTokens":5000000}}'`;
    yield* sql`INSERT INTO orchestration_events VALUES (1,'provider-turn.updated','child','{"id":"turn"}')`;
    const check = manager.check("child", "harness", route, "message.dispatch");
    expect(yield* check).toBeUndefined();
    expect(yield* Stream.runHead(manager.watch())).toMatchObject({
      value: { total: 5, unpriced: 0 },
    });
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
      SELECT 'second',thread_id,run_attempt_id,NULL,NULL,json_set(payload_json,'$.model','deepseek-official/deepseek-chat')
      FROM orchestration_v2_projection_provider_turns WHERE provider_turn_id='turn'`;
    yield* sql`INSERT INTO orchestration_events VALUES (2,'provider-turn.updated','child','{"id":"second"}')`;
    expect(yield* check).toMatchObject({ code: "budget_exhausted", spent: 10, limit: 10 });
    const settings = yield* ServerSettingsLayer.ServerSettingsService;
    yield* settings.updateSettings({
      usageModelAliases: { "deepseek-chat": "discounted" },
      usagePriceOverrides: {
        discounted: { inputCostPerMillionTokens: 0.5, outputCostPerMillionTokens: 1 },
      },
    });
    expect(yield* check).toBeUndefined();
    expect(yield* Stream.runHead(manager.watch())).toMatchObject({
      value: { total: 5, unpriced: 0 },
    });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("exempts free harness routes but blocks paid OpenRouter starts at the cap", () =>
  Effect.gen(function* () {
    const manager = yield* MoneyManager.MoneyManager;
    const check = (model: string) => manager.check("child", "harness", model, "message.dispatch");
    expect(yield* check('["openrouter","org/model:free"]')).toBeUndefined();
    expect(yield* check("openrouter/org/model:free")).toBeUndefined();
    expect(yield* check('["openrouter","free"]')).toBeUndefined();
    expect(yield* check('["openrouter","org/model"]')).toMatchObject({ spent: 10 });
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("exempts free and subscription routes on metered providers", () =>
  Effect.gen(function* () {
    const manager = yield* MoneyManager.MoneyManager;
    for (const model of [
      "github-copilot/test",
      "openai-codex/test",
      "openrouter/free",
      "test:free",
    ]) {
      expect(yield* manager.check("child", "pi", model, "delegate_task")).toBeUndefined();
      expect(yield* manager.check("child", "opencode", model, "message.dispatch")).toBeUndefined();
    }
    expect(yield* manager.check("child", "pi", "test", "deva_thread_launch")).toBeDefined();
  }).pipe(Effect.provide(managerLayer)),
);

it.effect("rechecks queues after edits, removal and top-up without spending overrides", () =>
  Effect.gen(function* () {
    const manager = yield* MoneyManager.MoneyManager;
    let resumed = 0;
    for (const change of [
      { type: "save", budget: { ...budget, limit: 12 } },
      { type: "save", budget: { ...budget, hard: false } },
      { type: "topUp", id: "cap", amount: 1 },
      { type: "override", threadId: "child", id: "cap", enabled: true },
      { type: "override", threadId: "child", id: "cap", enabled: false },
      { type: "remove", id: "cap" },
    ] as const) {
      yield* updateMoneyForSession(
        manager,
        change,
        { issuance: "interactive" },
        Effect.sync(() => ++resumed),
      );
      if (change.type === "override") expect(resumed).toBe(3);
    }
    expect(resumed).toBe(4);
  }).pipe(Effect.provide(managerLayer)),
);

const checkBalance = (harnessKey?: string) =>
  Effect.gen(function* () {
    const requests: string[] = [];
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
          requests.push(new Headers(options.headers).get("Authorization") ?? "");
          return Response.json({
            data: { total_credits: 20, total_usage: 5 },
            balance_infos: [{ currency: "USD", total_balance: "7" }],
          });
        }),
      ),
      () =>
        Effect.sync(() => {
          vi.unstubAllGlobals();
        }),
    );
    yield* Effect.gen(function* () {
      const manager = yield* MoneyManager.MoneyManager;
      if (harnessKey) {
        const settings = yield* ServerSettingsLayer.ServerSettingsService;
        yield* settings.updateProviderInstance({
          operation: "upsert",
          instanceId: ProviderInstanceId.make("harness"),
          instance: {
            driver: ProviderDriverKind.make("deepseekHarness"),
            config: { apiKey: harnessKey },
            environment: [{ name: "DEEPSEEK_API_KEY", sensitive: true, value: "fallback-key" }],
          },
        });
      }
      yield* Stream.runHead(manager.watch());
      expect(requests).toHaveLength(0);
      yield* manager.update({ type: "poll", enabled: true }, true);
      const summary = yield* Stream.runHead(manager.watch());
      expect(requests.sort()).toEqual([
        `Bearer ${harnessKey ?? "instance-key"}`,
        "Bearer resolved-key",
      ]);
      expect(summary).toMatchObject({ value: { balances: [{ usd: 7 }, { usd: 15 }] } });
      expect(JSON.stringify(summary)).not.toContain("-key");
    }).pipe(Effect.provide(managerLayer));
  });

it.effect("resolves instance balance credentials only for polling and never returns keys", () =>
  checkBalance(),
);

it.effect("resolves the harness API key only for polling and omits keys from summaries", () =>
  checkBalance("harness-key"),
);

it("uses detected Codex auth before inherited keys", () => {
  expect(
    MoneyManager.metered(decodeSettings({}), "codex", { OPENAI_API_KEY: "test" }, "chatgpt"),
  ).toBe(false);
  expect(MoneyManager.metered(decodeSettings({}), "codex", {}, "apiKey")).toBe(true);
});

it("meters the DeepSeek harness as pay-per-token", () => {
  expect(MoneyManager.metered(decodeSettings({}), "deepseekHarness", {})).toBe(true);
});

it.effect(
  "serverMoneyUpdate refuses non-human sessions and reserves grants and top-ups for humans",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const manager = yield* MoneyManager.MoneyManager;
      const topUp = { type: "topUp", id: "cap", amount: 1 } as const;
      const override = { type: "override", threadId: "child", id: "cap", enabled: true } as const;
      for (const issuance of ["headless", "bootstrap", "mcp", "peer", "unknown"] as const) {
        expect(
          yield* Effect.flip(
            updateMoneyForSession(manager, topUp, { issuance }, Effect.die("unauthorized resume")),
          ),
        ).toMatchObject({
          detail: "Only a human session can change budgets.",
        });
      }
      yield* Effect.flip(manager.update(override, false));
      expect(yield* manager.check("child", "pi", "test", "message.dispatch", true)).toMatchObject({
        spent: 10,
        limit: 10,
      });
      yield* sql`INSERT INTO orchestration_events VALUES (1,'turn-item.updated','child','{}')`;
      yield* manager.update(override, true);
      expect(yield* manager.check("root", "pi", "test", "delegate_task")).toBeDefined();
      expect(yield* manager.check("child", "pi", "test", "deva_thread_launch")).toBeDefined();
      expect(yield* manager.check("root", "pi", "test", "message.dispatch", true)).toBeDefined();
      expect(yield* manager.check("child", "pi", "test", "message.dispatch", false)).toBeDefined();
      const authorize = (start: MoneyManager.SpendStart) =>
        manager
          .check("child", "pi", "test", "message.dispatch", true)
          .pipe(Effect.provideService(MoneyManager.SpendStart, start));
      expect(yield* authorize({})).toBeUndefined();
      const start: MoneyManager.SpendStart = {};
      expect(yield* authorize(start)).toBeUndefined();
      start.consume?.();
      expect(yield* authorize({})).toBeDefined();
      yield* sql`INSERT INTO orchestration_events VALUES (2,'provider-turn.updated','child','{"id":"turn"}')`;
      yield* manager.update(topUp, true);
      expect(yield* manager.check("child", "pi", "test", "delegate_task")).toBeUndefined();
    }).pipe(Effect.provide(managerLayer)),
);

it("checks the launch destination even when the caller runs in a different project", () => {
  const result = ledger(
    threads,
    turns,
    new Map(),
    rates,
    [{ ...budget, scope: "project", target: "work" }],
    now,
    now,
  );
  expect(
    checkSpend(result, "outside", "pi", "deva_thread_launch", false, new Set(), {
      project: "work",
    }),
  ).toMatchObject({ scope: "project", target: "work" });
  expect(
    checkSpend(result, "outside", "pi", "deva_thread_launch", false, new Set(), {
      project: "outside",
    }),
  ).toBeUndefined();
});
