import { assert, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  TurnItemId,
  type OrchestrationV2ProviderFailure,
  type OrchestrationV2Run,
  type ServerProvider,
  type ThreadId,
  type ThreadPriority,
} from "@deva/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { makeRun, runEvent, turnItemUpdatedEvent } from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import { provider, quotaTest, seedFailure, source } from "./quotaRecovery.testkit.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

const nowMs = Date.parse("2026-10-19T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const reading = (
  usedPercent: number,
  checkedAtMs: number,
  resetMs: number,
  id = "primary",
): ServerProvider => ({
  ...provider(source, usedPercent),
  auth: { status: "authenticated", email: "user@example.test" },
  usageLimits: {
    checkedAt: iso(checkedAtMs),
    windows: [{ id, label: id, kind: "weekly", usedPercent, resetsAt: iso(resetMs) }],
  },
});

const startsNow = <A, E, R>(test: Effect.Effect<A, E, R>) =>
  Effect.andThen(TestClock.setTime(nowMs), test);
const currentMs = Effect.map(DateTime.now, DateTime.toEpochMillis);
const thread = Effect.fn("test.thread")(function* (id: ThreadId) {
  return yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(id);
});

const failOnLimit = Effect.fn("test.failOnLimit")(function* (
  run: OrchestrationV2Run,
  failedMs: number,
  resetMs: number,
) {
  const failed = DateTime.makeUnsafe(failedMs);
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      runEvent(
        `${run.id}-limited`,
        "run.updated",
        { ...run, status: "failed", startedAt: run.startedAt ?? failed, completedAt: failed },
        failed,
      ),
      turnItemUpdatedEvent(`${run.id}-limit`, {
        id: TurnItemId.make(`limit-${run.id}`),
        threadId: run.threadId,
        runId: run.id,
        nodeId: run.rootNodeId,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 100,
        status: "failed",
        title: null,
        startedAt: failed,
        completedAt: failed,
        updatedAt: failed,
        type: "error",
        failure: {
          class: "usage_limit",
          message: "Usage limit",
          code: null,
          retryable: null,
          quotaKind: "quota_window_exhausted",
          resetAt: iso(resetMs),
        },
      }),
    ],
  });
});

const gitLayer = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "early-return-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const ingestorLayer = ProviderEventIngestor.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      IdAllocator.layer,
      ThreadCommandExecutor.layer,
      ProviderInstanceRegistry.layerEmpty,
    ).pipe(Layer.provideMerge(gitLayer)),
  ),
);

/** Ends the run with a refusal that takes the path of a real provider event. */
const refuse = Effect.fn("test.refuse")(function* (
  run: OrchestrationV2Run,
  refusal: Partial<OrchestrationV2ProviderFailure>,
) {
  const now = yield* DateTime.now;
  const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
  const events = yield* ingestor.normalize({
    providerSessionId: ProviderSessionId.make("session"),
    providerInstanceId: run.providerInstanceId,
    threadId: run.threadId,
    runId: run.id,
    ...(run.rootNodeId === null ? {} : { nodeId: run.rootNodeId }),
    event: {
      type: "turn.terminal",
      driver: ProviderDriverKind.make("codex"),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      providerTurnId: ProviderTurnId.make(`turn-${run.id}`),
      runOrdinal: run.ordinal,
      failureItemOrdinal: 100,
      status: "failed",
      failure: {
        class: "usage_limit",
        message: "Usage limit",
        code: null,
        retryable: null,
        quotaKind: "quota_window_exhausted",
        ...refusal,
      },
      threadDisposition: "reusable",
    },
  });
  const failed = { ...run, status: "failed" as const, startedAt: run.startedAt ?? now };
  yield* (yield* EventSink.EventSinkV2).write({
    events: [
      runEvent(`${run.id}-refused`, "run.updated", { ...failed, completedAt: now }, now),
      ...events,
    ],
  });
}, Effect.provide(ingestorLayer));

/** A thread that failed five minutes ago. Its provider told a reset six days away. */
const limited = Effect.fn("test.limited")(function* (
  name: string,
  priority: ThreadPriority | null = "P0",
  ageMinutes = 5,
) {
  const settings = yield* ServerSettings.ServerSettingsService;
  yield* settings.updateSettings({ snoozeLimitedThreads: true });
  const id = yield* seedFailure(name, priority, "long", ageMinutes);
  const [run] = (yield* thread(id)).runs;
  yield* failOnLimit(run!, nowMs - ageMinutes * MINUTE_MS, nowMs + 6 * DAY_MS);
  return id;
});

const fixture = () => {
  const { layer, providers, sweep } = quotaTest("off");
  const setReading = (next: ServerProvider) =>
    Effect.sync(() => {
      providers[0] = next;
    });
  /** The reading that the server has while the limit lasts. */
  const spentUntil = (resetMs: number) =>
    Effect.flatMap(currentMs, (ms) => setReading(reading(100, ms, resetMs)));
  return {
    layer,
    setReading,
    spentUntil,
    sweep,
    // An idle pass skips the store for ten minutes, so each later pass moves the clock past that.
    pass: Effect.andThen(TestClock.adjust("11 minutes"), sweep),
    /** Arms the recovery and stores the window that ran out. The second pass changes nothing. */
    arm: Effect.andThen(spentUntil(nowMs + 6 * DAY_MS), Effect.andThen(sweep, sweep)),
    healthyNow: Effect.flatMap(currentMs, (ms) => setReading(reading(10, ms, ms + 7 * DAY_MS))),
  };
};

it.effect("a healthy reading after the failure wakes the thread and continues it once", () => {
  const { arm, healthyNow, layer, pass, setReading, sweep } = fixture();
  return Effect.gen(function* () {
    const id = yield* limited("early");
    yield* arm;
    const asleep = (yield* thread(id)).thread;
    assert.equal(DateTime.toEpochMillis(asleep.snoozedUntil!), nowMs + 6 * DAY_MS);
    yield* TestClock.adjust("11 minutes");
    yield* healthyNow;
    yield* sweep;
    const awake = yield* thread(id);
    assert.isNull(awake.thread.snoozedUntil);
    assert.equal(awake.thread.limitRecovery?.quotaReturnedAt, iso(nowMs + 11 * MINUTE_MS));
    assert.lengthOf(awake.runs, 1);
    // The stored mark is enough, also when no reading is left after a restart.
    const { usageLimits: _limits, ...unknown } = provider(source, 10);
    yield* setReading(unknown);
    yield* sweep;
    yield* sweep;
    yield* pass;
    const resumed = yield* thread(id);
    assert.lengthOf(resumed.runs, 2);
    assert.equal(resumed.runs[1]?.usageLimitContinuationOfRunId, resumed.runs[0]?.id);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("the pass that arms the recovery also stores the window that ran out", () => {
  const { healthyNow, layer, pass, spentUntil, sweep } = fixture();
  return Effect.gen(function* () {
    const id = yield* limited("one-pass");
    yield* spentUntil(nowMs + 6 * DAY_MS);
    yield* sweep;
    yield* healthyNow;
    yield* pass;
    yield* sweep;
    assert.lengthOf((yield* thread(id)).runs, 2);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect.each(["old", "unknown", "low", "empty", "omitted", "hold"] as const)(
  "a thread with the state %s sleeps on until a new healthy reading can count",
  (state) => {
    const { arm, healthyNow, layer, pass, setReading, sweep } = fixture();
    return Effect.gen(function* () {
      const id = yield* limited("waits");
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const setPriority = (priority: ThreadPriority) =>
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`priority:${priority}`),
          threadId: id,
          priority,
        });
      yield* arm;
      const { usageLimits: _limits, ...unknown } = provider(source, 10);
      const told = nowMs + 6 * DAY_MS;
      yield* setReading(
        {
          old: reading(10, nowMs - 6 * MINUTE_MS, told),
          unknown,
          low: reading(95, nowMs, told),
          empty: reading(100, nowMs, told),
          omitted: reading(10, nowMs, told, "secondary"),
          hold: reading(10, nowMs, told),
        }[state],
      );
      if (state === "hold") yield* setPriority("hold");
      yield* pass;
      yield* pass;
      const waiting = yield* thread(id);
      assert.lengthOf(waiting.runs, 1);
      assert.isUndefined(waiting.thread.limitRecovery?.quotaReturnedAt);
      assert.equal(DateTime.toEpochMillis(waiting.thread.snoozedUntil!), nowMs + 6 * DAY_MS);
      yield* healthyNow;
      if (state === "hold") yield* setPriority("P0");
      yield* pass;
      yield* sweep;
      assert.lengthOf((yield* thread(id)).runs, 2);
    }).pipe(Effect.provide(layer), startsNow);
  },
);

it.effect("an early resume that meets the limit again waits for the new reset time", () => {
  const { arm, healthyNow, layer, pass, spentUntil, sweep } = fixture();
  return Effect.gen(function* () {
    const id = yield* limited("again");
    yield* arm;
    yield* healthyNow;
    yield* pass;
    yield* sweep;
    const [, second] = (yield* thread(id)).runs;
    assert.isDefined(second);
    yield* failOnLimit(second!, yield* currentMs, nowMs + 5 * DAY_MS);
    yield* spentUntil(nowMs + 5 * DAY_MS);
    for (let index = 0; index < 4; index += 1) {
      yield* pass;
      if (index > 0) yield* healthyNow;
    }
    const waiting = yield* thread(id);
    assert.lengthOf(waiting.runs, 2);
    assert.equal(waiting.thread.limitRecovery?.runId, second!.id);
    assert.equal(DateTime.toEpochMillis(waiting.thread.snoozedUntil!), nowMs + 5 * DAY_MS);

    yield* TestClock.setTime(nowMs + 5 * DAY_MS);
    yield* sweep;
    const [, , third] = (yield* thread(id)).runs;
    assert.equal(third?.usageLimitContinuationOfRunId, second!.id);
    // The told time passed, so the next limit is a new one and can end early again.
    yield* failOnLimit(third!, yield* currentMs, nowMs + 12 * DAY_MS);
    yield* spentUntil(nowMs + 12 * DAY_MS);
    yield* pass;
    yield* sweep;
    yield* healthyNow;
    yield* pass;
    yield* sweep;
    assert.lengthOf((yield* thread(id)).runs, 4);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect.each(["Stop", "a refusal after the first reset time"] as const)(
  "%s does not permit a second early resume",
  (reason) => {
    const { arm, healthyNow, layer, pass, spentUntil, sweep } = fixture();
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const id = yield* limited("spent");
      yield* arm;
      if (reason !== "Stop") yield* TestClock.setTime(nowMs + 6 * DAY_MS - 12 * MINUTE_MS);
      yield* healthyNow;
      yield* pass;
      yield* sweep;
      const [, second] = (yield* thread(id)).runs;
      assert.isDefined(second);
      if (reason !== "Stop") yield* TestClock.adjust("2 minutes");
      const failedMs = yield* currentMs;
      const resetMs = failedMs + DAY_MS;
      yield* failOnLimit(second!, failedMs, resetMs);
      yield* spentUntil(resetMs);
      if (reason === "Stop") {
        yield* orchestrator.dispatch({
          type: "thread.stop",
          commandId: CommandId.make("stop"),
          threadId: id,
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("resume-at-reset"),
          threadId: id,
          limitRecovery: { runId: second!.id, resetAt: iso(resetMs), autoResume: true },
        });
      }
      yield* pass;
      yield* pass;
      yield* healthyNow;
      yield* pass;
      yield* pass;
      assert.lengthOf((yield* thread(id)).runs, 2);
      yield* TestClock.setTime(resetMs);
      yield* sweep;
      assert.lengthOf((yield* thread(id)).runs, 3);
    }).pipe(Effect.provide(layer), startsNow);
  },
);

it.effect.each<{ name: string; refusal: Partial<OrchestrationV2ProviderFailure> }>([
  { name: "without a reset time", refusal: {} },
  { name: "with a reset time in the past", refusal: { resetAt: iso(nowMs) } },
  { name: "for empty credits", refusal: { quotaKind: "credits_exhausted" } },
])("an early resume that meets a refusal $name goes on at the told time", ({ refusal }) => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const id = yield* limited("undated");
    yield* arm;
    yield* healthyNow;
    yield* pass;
    yield* sweep;
    const [, second] = (yield* thread(id)).runs;
    assert.isDefined(second);
    yield* refuse(second!, refusal);
    yield* healthyNow;
    yield* pass;
    yield* pass;
    yield* pass;
    const waiting = yield* thread(id);
    assert.lengthOf(waiting.runs, 2);
    assert.isNotNull(waiting.thread.snoozedUntil);
    assert.equal(DateTime.toEpochMillis(waiting.thread.snoozedUntil!), nowMs + 6 * DAY_MS);
    yield* TestClock.setTime(nowMs + 6 * DAY_MS);
    yield* healthyNow;
    yield* sweep;
    const { runs } = yield* thread(id);
    assert.lengthOf(runs, 3);
    assert.equal(runs[2]?.usageLimitContinuationOfRunId, second!.id);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("a later run that meets empty credits does not take the old told time", () => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const id = yield* limited("later");
    yield* arm;
    yield* healthyNow;
    yield* pass;
    yield* sweep;
    const [first, second] = (yield* thread(id)).runs;
    assert.isDefined(second);
    const now = yield* DateTime.now;
    const later = makeRun(id, RunId.make("run-later-message"), now, {
      ordinal: 3,
      status: "running",
      modelSelection: first!.modelSelection,
    });
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        runEvent(
          "early-start-completed",
          "run.updated",
          { ...second!, status: "completed", startedAt: now, completedAt: now },
          now,
        ),
        runEvent("later-message", "run.created", later, now),
      ],
    });
    yield* TestClock.adjust("1 minute");
    yield* refuse(later, { quotaKind: "credits_exhausted" });
    yield* pass;
    yield* TestClock.setTime(nowMs + 6 * DAY_MS);
    yield* healthyNow;
    yield* sweep;
    yield* pass;
    assert.lengthOf((yield* thread(id)).runs, 3);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("a hold that ends lets the thread go on, also when it refused a resume", () => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const id = yield* limited("held");
    yield* arm;
    yield* healthyNow;
    yield* pass;
    // The pass reads its candidate just before a person holds the thread.
    const now = yield* DateTime.now;
    const [candidate] = yield* store.getLimitRecoveryCandidates({
      threadId: id,
      now,
      includePendingResumes: true,
      autoResume: true,
      snooze: true,
    });
    const resume = limitRecoveryCommand(candidate!, true, DateTime.toEpochMillis(now), true);
    assert.equal(resume?.type, "message.dispatch");
    const setPriority = (priority: ThreadPriority) =>
      orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`priority:${priority}`),
        threadId: id,
        priority,
      });
    yield* setPriority("hold");
    yield* orchestrator.dispatch(resume!);
    assert.lengthOf((yield* thread(id)).runs, 1);
    yield* setPriority("P0");
    yield* sweep;
    yield* pass;
    assert.lengthOf((yield* thread(id)).runs, 2);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect.each(["before", "after"] as const)(
  "a sleep that a person made %s the first pass outlasts the limit",
  (time) => {
    const { arm, healthyNow, layer, pass, sweep } = fixture();
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const id = yield* limited("person");
      if (time === "after") yield* arm;
      yield* orchestrator.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make("person-sleep"),
        threadId: id,
        snoozedUntil: iso(nowMs + 2 * DAY_MS),
      });
      if (time === "before") yield* arm;
      yield* healthyNow;
      yield* pass;
      yield* sweep;
      yield* pass;
      const asleep = yield* thread(id);
      assert.lengthOf(asleep.runs, 1);
      assert.equal(DateTime.toEpochMillis(asleep.thread.snoozedUntil!), nowMs + 2 * DAY_MS);
      yield* TestClock.setTime(nowMs + 2 * DAY_MS);
      yield* sweep;
      assert.lengthOf((yield* thread(id)).runs, 2);
    }).pipe(Effect.provide(layer), startsNow);
  },
);

it.effect("the sleep of a recovery without auto-resume ends with the limit and stays ended", () => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    yield* settings.updateSettings({ autoResumeLimitedThreads: false });
    const id = yield* limited("sleep-only");
    yield* arm;
    assert.isNotNull((yield* thread(id)).thread.snoozedUntil);
    yield* healthyNow;
    yield* pass;
    // An old client does not know the mark and offers the sleep until the told time.
    const refused = yield* (yield* Orchestrator.OrchestratorV2)
      .dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("old-client-sleep"),
        threadId: id,
        limitRecovery: {
          runId: (yield* thread(id)).runs[0]!.id,
          resetAt: iso(nowMs + 6 * DAY_MS),
          snooze: true,
        },
      })
      .pipe(Effect.exit);
    assert.equal(refused._tag, "Failure");
    yield* sweep;
    yield* pass;
    const awake = yield* thread(id);
    assert.isNull(awake.thread.snoozedUntil);
    assert.lengthOf(awake.runs, 1);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("a model change between the pass and the resume keeps the thread stopped", () => {
  const { layer, spentUntil, sweep } = fixture();
  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const id = yield* limited("model");
    yield* spentUntil(nowMs + 6 * DAY_MS);
    yield* sweep;
    yield* TestClock.setTime(nowMs + 6 * DAY_MS);
    const { runs, thread: armed } = yield* thread(id);
    const setModel = (model: string) =>
      orchestrator.dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`model:${model}`),
        threadId: id,
        modelSelection: { instanceId: source, model },
      });
    yield* setModel("other-model");
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("late-resume"),
      messageId: MessageId.make("late-resume"),
      threadId: id,
      usageLimitContinuationOfRunId: runs[0]!.id,
      usageLimitRecoveryRequestId: armed.limitRecovery!.requestId!,
      text: "Continue where you left off.",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "agent",
      creationSource: "server",
    });
    assert.lengthOf((yield* thread(id)).runs, 1);
    yield* setModel(runs[0]!.modelSelection.model);
    yield* sweep;
    assert.lengthOf((yield* thread(id)).runs, 2);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("threads of one instance start one after the other by priority", () => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const ids = [
      yield* limited("a-last", "P2", 30),
      yield* limited("b-first", "P0", 5),
      yield* limited("c-second", "P1", 5),
    ];
    const runs = Effect.forEach(ids, (id) => Effect.map(thread(id), (p) => p.runs.length));
    yield* arm;
    yield* healthyNow;
    yield* pass;
    assert.deepEqual(yield* runs, [1, 1, 1]);
    yield* sweep;
    assert.deepEqual(yield* runs, [1, 2, 1]);
    yield* sweep;
    assert.deepEqual(yield* runs, [1, 2, 2]);
    yield* sweep;
    assert.deepEqual(yield* runs, [2, 2, 2]);
  }).pipe(Effect.provide(layer), startsNow);
});

it.effect("a thread whose quota is back does not take the fallback chain", () => {
  const { arm, healthyNow, layer, pass, sweep } = fixture();
  return Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const id = yield* limited("chain");
    yield* arm;
    yield* healthyNow;
    yield* pass;
    const { providerFallbackChains } = yield* settings.getSettings;
    yield* settings.updateSettings({
      providerFallbackChains: providerFallbackChains.map((chain) => ({ ...chain, mode: "auto" })),
    });
    yield* sweep;
    const resumed = yield* thread(id);
    assert.lengthOf(resumed.runs, 2);
    assert.equal(resumed.thread.providerInstanceId, source);
  }).pipe(Effect.provide(layer), startsNow);
});
