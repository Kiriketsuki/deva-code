import { ServerSettings, SpendBudget, ClientServerSettingsPatch } from "@deva/contracts";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as ServerSettingsLayer from "../serverSettings.ts";
import * as MoneyManager from "./MoneyManager.ts";

import { ledger, periodStart, adjustBudget, checkSpend, pollBalance } from "./moneyLedger.ts";
import { createOverrideRateTable } from "./usagePricing.ts";

const decodeSettings = Schema.decodeSync(ServerSettings);
const decodePatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const now = Date.parse("2026-12-21T12:00:00Z");
const budget = Schema.decodeSync(SpendBudget)({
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
  for (const group of ["owner", "thread", "model", "project", "provider", "run"] as const) {
    expect(result.groups[group].values().next().value).toBeCloseTo(10);
  }
  expect(result.groups.owner.get("root")).toBe(10);
  expect(report(13).statuses[0]?.warning).toBe(75);
  expect(report(11).statuses[0]?.warning).toBe(90);
  expect(report(14).statuses[0]?.warning).toBe(0);
});
it("uses UTC windows with Monday weeks and server sessions", () => {
  expect(
    ["daily", "weekly", "monthly", "session"].map((p) =>
      periodStart(p as typeof budget.period, now, 123),
    ),
  ).toEqual([Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 1), 123]);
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
  const budgets = adjustBudget([budget], { type: "topUp", id: "cap", amount: 3 }, now, 0);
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

it.effect("enforces persisted turn usage and reserves grants and top-ups for humans", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE orchestration_events(sequence INTEGER,event_type TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT,project_id TEXT,provider_instance_id TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_runs(run_id TEXT,requested_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_provider_turns(thread_id TEXT,run_attempt_id TEXT,completed_at TEXT,started_at TEXT,payload_json TEXT)`;
    yield* sql`CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT,run_id TEXT,provider_instance_id TEXT)`;
    yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('root','work','pi','{}'),('child','work','pi','{"lineage":{"parentThreadId":"root"}}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs VALUES ('run','1970-01-01T00:00:00Z','{"modelSelection":{"model":"test"}}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts VALUES ('attempt','run','pi')`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES ('child','attempt',NULL,NULL,${JSON.stringify({ turnTokenUsage: turns[0]?.usage })})`;
    const manager = yield* MoneyManager.MoneyManager;
    const topUp = { type: "topUp", id: "cap", amount: 1 } as const;
    const override = { type: "override", id: "cap", enabled: true } as const;
    yield* Effect.flip(manager.update(topUp, false));
    yield* Effect.flip(manager.update(override, false));
    expect(yield* manager.check("child", "pi", "message.dispatch", true)).toMatchObject({
      spent: 10,
      limit: 10,
    });
    yield* sql`INSERT INTO orchestration_events VALUES (1,'turn-item.updated')`;
    yield* manager.update(override, true);
    expect(yield* manager.check("root", "pi", "delegate_task")).toBeDefined();
    expect(yield* manager.check("child", "pi", "deva_thread_launch")).toBeDefined();
    expect(yield* manager.check("child", "pi", "message.dispatch", true)).toBeUndefined();
    expect(yield* manager.check("child", "pi", "message.dispatch", true)).toBeDefined();
    yield* sql`INSERT INTO orchestration_events VALUES (2,'provider-turn.updated')`;
    yield* manager.update(topUp, true);
    expect(yield* manager.check("child", "pi", "delegate_task")).toBeUndefined();
  }).pipe(
    Effect.provide(
      MoneyManager.layerWithRates.pipe(
        Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
        Layer.provide(ServerSettingsLayer.layerTest({ spendBudgets: [budget] })),
        Layer.provide(Layer.succeed(MoneyManager.MoneyRates, Effect.succeed(rates))),
      ),
    ),
  ),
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
