import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as QuotaHealthService from "../usage/QuotaHealthService.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as QuotaRerouteService from "./QuotaRerouteService.ts";
import { provider, quotaTest, seedFailure, source, target } from "./quotaRecovery.testkit.ts";

const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

it.effect.each(["dismiss", "ignore", "off", "unavailable"] as const)(
  "resumes the original provider at the window reset after %s",
  (action) => {
    const { layer, sweep } = quotaTest(
      action === "off" ? "off" : action === "unavailable" ? "auto" : "suggest",
      action === "unavailable",
    );
    return Effect.gen(function* () {
      const id = yield* seedFailure("window", "P0", "long");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const quota = yield* PriorityQuotaService.PriorityQuotaService;
      yield* sweep;
      const { recentReroutes } = yield* quota.getState();
      assert.lengthOf(recentReroutes, action === "dismiss" || action === "ignore" ? 1 : 0);
      if (action === "dismiss")
        yield* (yield* QuotaRerouteService.QuotaRerouteService).dismissReroute(
          recentReroutes[0]!.id,
        );
      yield* sweep;
      assert.lengthOf(
        yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listNeedsYou({
          threadId: id,
        }),
        action === "unavailable" ? 1 : 0,
      );
      assert.lengthOf((yield* store.getThreadProjection(id)).runs, 1);
      assert.equal(yield* store.getLimitRecoveryWakeAt(yield* DateTime.now), nowMs + 3600000);
      yield* TestClock.adjust("1 hour");
      yield* sweep;
      yield* sweep;
      const projection = yield* store.getThreadProjection(id);
      assert.lengthOf(projection.runs, 2);
      assert.equal(projection.thread.providerInstanceId, source);
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect.each(["auto", "off"] as const)(
  "treats an undated reset as an unbounded wait in %s mode",
  (mode) => {
    const { layer, sweep } = quotaTest(mode);
    return Effect.gen(function* () {
      const id = yield* seedFailure("undated", "P0", "unknown");
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* sweep;
      yield* sweep;
      yield* TestClock.adjust("15 minutes");
      yield* sweep;
      const projection = yield* store.getThreadProjection(id);
      assert.equal(projection.thread.providerInstanceId, mode === "auto" ? target : source);
      assert.lengthOf(projection.runs, mode === "auto" ? 2 : 1);
      assert.lengthOf(
        yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listNeedsYou({
          threadId: id,
        }),
        mode === "off" ? 1 : 0,
      );
      assert.isNull(yield* store.getLimitRecoveryWakeAt(yield* DateTime.now));
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect("arms a window despite a failed Needs You write", () => {
  const { layer, sweep } = quotaTest("auto", true);
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TEMP TRIGGER fail_request BEFORE INSERT ON coordinator_needs_you_items
      BEGIN SELECT RAISE(ABORT,'queue full'); END`;
    const id = yield* seedFailure("full", "P0", "long");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* sweep;
    assert.equal(yield* store.getLimitRecoveryWakeAt(yield* DateTime.now), nowMs + 3600000);
    yield* TestClock.adjust("1 hour");
    yield* sweep;
    assert.lengthOf((yield* store.getThreadProjection(id)).runs, 2);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("an Opus pool cooldown lets Sonnet resume on the same instance", () => {
  const { layer, signalRecorded, sweep } = quotaTest("off");
  return Effect.gen(function* () {
    const health = yield* QuotaHealthService.QuotaHealthService;
    yield* TestClock.adjust("1 second");
    const opus = "claude-opus-5-5";
    const sonnet = "claude-sonnet-4-6";
    yield* seedFailure("pool", "P0", "pool", 5, {
      modelSelection: { instanceId: source, model: opus },
    });
    yield* signalRecorded;
    const snapshot = yield* health.getProviderSnapshot(source, opus);
    assert.equal(snapshot?.quotaStatus, "exhausted");
    assert.equal(snapshot?.healthyPoolAccounts, 0);
    const one = yield* seedFailure("opus", "P0", "due", 10, {
      modelSelection: { instanceId: source, model: opus },
    });
    const two = yield* seedFailure("sonnet", "P0", "due", 5, {
      modelSelection: { instanceId: source, model: sonnet },
    });
    yield* sweep;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    assert.lengthOf((yield* store.getThreadProjection(one)).runs, 1);
    const resumed = yield* store.getThreadProjection(two);
    assert.lengthOf(resumed.runs, 2);
    assert.equal(resumed.runs[1]?.modelSelection.model, sonnet);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect.each(["unknown", "credits"] as const)(
  "dismissing a %s suggestion requests a provider exactly once",
  (failure) => {
    const { layer, sweep } = quotaTest("suggest");
    return Effect.gen(function* () {
      const threadId = yield* seedFailure("dismiss-" + failure, "P0", failure);
      yield* sweep;
      const quota = yield* PriorityQuotaService.PriorityQuotaService;
      const service = yield* QuotaRerouteService.QuotaRerouteService;
      const [event] = (yield* quota.getState()).recentReroutes;
      yield* service.dismissReroute(event!.id);
      yield* service.dismissReroute(event!.id);
      yield* sweep;
      assert.equal((yield* quota.getRerouteEvent(event!.id))?.status, "dismissed");
      const items = yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listNeedsYou({
        threadId,
      });
      assert.deepEqual(
        items.map((item) => item.id),
        [event!.id],
      );
      assert.lengthOf(
        (yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(threadId)).runs,
        1,
      );
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect("parks a crunch-gated sweep until a health update", () => {
  const { layer, providers, publishHealth, sweep } = quotaTest();
  return Effect.gen(function* () {
    const id = yield* seedFailure("crunch", "P2", "due");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* TestClock.adjust("1 second");
    yield* sweep;
    yield* sweep;
    providers[0] = provider(source, 10);
    yield* sweep;
    assert.lengthOf((yield* store.getThreadProjection(id)).runs, 1);
    yield* publishHealth;
    yield* sweep;
    assert.lengthOf((yield* store.getThreadProjection(id)).runs, 2);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("allows unknown quota only for enabled targets without a fresh failure", () => {
  const { layer, providers, sweep } = quotaTest();
  return Effect.gen(function* () {
    const health = yield* QuotaHealthService.QuotaHealthService;
    const { usageLimits: _limits, ...unknown } = provider(target, 10);
    providers[2] = { ...unknown, enabled: false };
    assert.isFalse(yield* health.isFallbackAvailable(target, "other-model"));
    providers[2] = unknown;
    yield* health.recordFailureSignal(target, "transient_overload");
    assert.isFalse(yield* health.isFallbackAvailable(target, "other-model"));
    yield* TestClock.adjust("16 minutes");
    assert.isTrue(yield* health.isFallbackAvailable(target, "other-model"));
    const id = yield* seedFailure("unknown", "P0", "credits");
    yield* sweep;
    assert.equal(
      (yield* (yield* ProjectionStore.ProjectionStoreV2).getThread(id)).providerInstanceId,
      target,
    );
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect.each(["mark", "decision"] as const)(
  "keeps the switch and applied mark consistent on %s failure",
  (failure) => {
    const { layer, sweep } = quotaTest();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      if (failure === "mark") {
        yield* sql`CREATE TEMP TRIGGER fail_mark BEFORE UPDATE ON priority_quota_reroute_events
        BEGIN SELECT RAISE(ABORT,'mark unavailable'); END`;
      } else {
        yield* sql`CREATE TEMP TRIGGER fail_decision BEFORE INSERT ON coordinator_decisions
        BEGIN SELECT RAISE(ABORT,'decision unavailable'); END`;
      }
      const id = yield* seedFailure("partial", "P0", "credits");
      yield* sweep;
      yield* sweep;
      const { recentReroutes } =
        yield* (yield* PriorityQuotaService.PriorityQuotaService).getState();
      assert.equal(recentReroutes[0]?.status, failure === "mark" ? "suggested" : "applied");
      assert.isNull(recentReroutes[0]?.decisionId);
      const projection = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(id);
      assert.equal(projection.thread.providerInstanceId, failure === "mark" ? source : target);
      assert.lengthOf(projection.runs, failure === "mark" ? 1 : 2);
      assert.lengthOf(
        yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listNeedsYou({
          threadId: id,
        }),
        1,
      );
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);
