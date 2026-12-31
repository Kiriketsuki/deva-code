import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
} from "@deva/contracts";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@deva/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SqlClient from "effect/sql/SqlClient";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as MoneyTest from "../../testkit/MoneyManagerTestkit.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as PriorityQuotaService from "./PriorityQuotaService.ts";
import * as QuotaRerouteService from "./QuotaRerouteService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import {
  workerLayer,
  quotaTest,
  seedFailure,
  source,
  target,
  provider,
} from "./quotaRecovery.testkit.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";

it.effect("idle sweeps skip SQL and resume queues on budget resets or pricing edits", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T23:59:15.000Z");
    const resets: number[] = [];
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
      spendBudgets: [
        {
          id: "cap",
          hard: true,
          period: "daily" as const,
          timeZone: "UTC",
          scope: "global" as const,
          target: "global",
          thresholds: [],
          limit: 1,
        },
      ],
    };

    const baseRuntime = McpToolkitSupport.makeMcpTestBaseLayer({
      name: "usage-limit-recovery-worker",
      settings,
    });
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Layer.effect(
        Orchestrator.OrchestratorV2,
        Effect.gen(function* () {
          const engine = yield* Orchestrator.OrchestratorV2;
          return Orchestrator.OrchestratorV2.of({
            ...engine,
            resumeQueuedRuns: Clock.currentTimeMillis.pipe(
              Effect.map((ms) => {
                return resets.push(ms - startMs);
              }),
            ),
          });
        }),
      ).pipe(Layer.provide(baseRuntime)),
      Scheduler.layer,
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(workerLayer);

      assert.equal(yield* Queue.take(queries), 0);
      // Midnight resets the budget before the provider limit resets.
      yield* TestClock.adjust("60 seconds");
      assert.deepEqual(resets, [0, 45000]);
      assert.equal(yield* Queue.take(queries), 45_000);
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
      const preferences = yield* ServerSettings.ServerSettingsService;
      yield* preferences.updateSettings({ snoozeLimitedThreads: true });
      yield* TestClock.adjust("5 seconds");
      assert.deepEqual(resets, [0, 45_000]);
      for (const edit of [
        { usageModelAliases: { alias: "priced" } },
        {
          usagePriceOverrides: {
            priced: { inputCostPerMillionTokens: 1, outputCostPerMillionTokens: 2 },
          },
        },
        {
          providerInstances: {
            [ProviderInstanceId.make("pi")]: { driver: ProviderDriverKind.make("pi"), config: {} },
          },
        },
        { spendBudgets: [] },
      ] as const) {
        yield* preferences.updateSettings(edit);
        yield* TestClock.adjust("5 seconds");
      }
      assert.deepEqual(resets, [0, 45_000, 105_000, 110_000, 115_000, 120_000]);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        let blocked = false;
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        }).pipe(
          Layer.provide(
            MoneyTest.layer(() => Effect.succeed(blocked ? MoneyTest.exhausted : undefined)),
          ),
        );
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          workerLayer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          blocked = resumed;
          yield* sweep;
          if (resumed) {
            const held = (yield* orchestrator.getThreadProjection(childThreadId)).runs.find(
              (run) => run.usageLimitContinuationOfRunId === child.turn.runId,
            );
            assert.equal(held?.status, "queued");
            assert.notEqual(held?.queueHeld, true);
            blocked = false;
            yield* orchestrator.resumeQueuedRuns;
            yield* worker.drain();
            assert.equal(turns.at(-1)?.turn.runId, held!.id);
          }
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

it.effect("caps each tick and releases lower priorities only after headroom returns", () => {
  const { layer, providers, publishHealth, sweep } = quotaTest();
  return Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const normal = yield* seedFailure("a-normal", "P2", "due");
    const held = yield* seedFailure("b-held", "hold", "due");
    const newer = yield* seedFailure("c-newer", "P0", "due");
    const older = yield* seedFailure("d-older", "P0", "due", 10);
    const messages = (id: ThreadId) =>
      store.getThreadProjection(id).pipe(Effect.map((p) => p.messages.length));
    yield* sweep;
    assert.equal(yield* messages(older), 1);
    assert.equal(yield* messages(newer), 0);
    yield* sweep;
    assert.equal(yield* messages(newer), 1);
    yield* sweep;
    assert.equal(yield* messages(normal), 0);
    providers[0] = provider(source, 40);
    yield* publishHealth;
    yield* sweep;
    assert.equal(yield* messages(normal), 1);
    assert.equal(yield* messages(held), 0);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect.each(["credits", "long"] as const)(
  "switches once on %s and skips exhausted hops",
  (failure) => {
    const { layer, sweep } = quotaTest();
    return Effect.gen(function* () {
      const id = yield* seedFailure("switch", "P1", failure);
      yield* sweep;
      yield* sweep;
      const state = yield* (yield* PriorityQuotaService.PriorityQuotaService).getState();
      assert.lengthOf(state.recentReroutes, 1);
      assert.equal(state.recentReroutes[0]?.status, "applied");
      assert.equal(state.recentReroutes[0]?.toProviderInstanceId, target);
      const thread = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(id);
      assert.equal(thread.thread.providerInstanceId, target);
      assert.lengthOf(thread.runs, 2);
      assert.deepEqual(thread.runs[1]?.modelSelection, {
        instanceId: target,
        model: "other-model",
      });
      assert.equal(thread.runs[1]?.usageLimitContinuationOfRunId, thread.runs[0]?.id);
      assert.deepEqual(
        thread.messages.map((m) => m.text),
        ["Continue where you left off."],
      );
      yield* sweep;
      assert.lengthOf(
        (yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(id)).runs,
        2,
      );
      const decisions =
        yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listDecisions();
      assert.lengthOf(decisions, 1);
      assert.equal(decisions[0]?.id, state.recentReroutes[0]?.decisionId);
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect("keeps protected failures out of recovery and rechecks a pending reroute", () => {
  const { layer, sweep } = quotaTest("suggest");
  return Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const protect = (id: ThreadId) =>
      sql`INSERT INTO bot_run_origins SELECT run_id,thread_id,thread_id,thread_id,thread_id,1 FROM orchestration_v2_projection_runs WHERE thread_id=${id}`;
    const protectedId = yield* seedFailure("protected", "P0", "credits");
    const offered = yield* seedFailure("offered", "P0", "credits");
    yield* protect(protectedId);
    yield* sweep;
    yield* sweep;
    const state = yield* (yield* PriorityQuotaService.PriorityQuotaService).getState();
    assert.deepEqual(
      state.recentReroutes.map((event) => event.threadId),
      [offered],
    );
    yield* protect(offered);
    const reroute = yield* QuotaRerouteService.QuotaRerouteService;
    assert.isTrue(yield* Effect.isFailure(reroute.applyReroute(state.recentReroutes[0]!.id)));
    yield* sweep;
    for (const id of [protectedId, offered]) {
      const projection = yield* store.getThreadProjection(id);
      assert.equal(projection.thread.providerInstanceId, source);
      assert.lengthOf(projection.runs, 1);
    }
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("suggestions require one explicit apply even without a reset", () => {
  const { layer, sweep } = quotaTest("suggest");
  return Effect.gen(function* () {
    const id = yield* seedFailure("suggest", "P0", "credits");
    const unknown = yield* seedFailure("unknown", "P0", "unknown");
    yield* sweep;
    yield* sweep;
    const state = yield* (yield* PriorityQuotaService.PriorityQuotaService).getState();
    assert.lengthOf(state.recentReroutes, 2);
    assert.equal(
      state.recentReroutes.find((item) => item.threadId === unknown)?.status,
      "suggested",
    );
    const event = state.recentReroutes.find((item) => item.threadId === id)!;
    assert.equal(event.status, "suggested");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    assert.equal((yield* store.getThread(id)).providerInstanceId, source);
    const reroute = yield* QuotaRerouteService.QuotaRerouteService;
    yield* reroute.applyReroute(event.id);
    assert.equal((yield* store.getThread(id)).providerInstanceId, target);
    assert.equal(
      (yield* reroute.applyReroute(event.id).pipe(Effect.flip))._tag,
      "PriorityQuotaError",
    );
    yield* sweep;
    yield* sweep;
    const resumed = yield* store.getThreadProjection(id);
    assert.lengthOf(resumed.runs, 2);
    assert.equal(resumed.runs[1]?.providerInstanceId, target);
    assert.lengthOf((yield* store.getThreadProjection(unknown)).runs, 1);
    assert.lengthOf(
      yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listDecisions(),
      1,
    );
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect.each(["auto", "off"] as const)(
  "asks the user once when no fallback is available in %s",
  (mode) => {
    const { layer, sweep } = quotaTest(mode, mode === "auto");
    return Effect.gen(function* () {
      const id = yield* seedFailure("unavailable", "P0", "credits");
      yield* sweep;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      const now = yield* DateTime.now;
      assert.isNull(yield* store.getLimitRecoveryWakeAt(now));
      assert.isEmpty(
        yield* store.getLimitRecoveryCandidates({
          now,
          autoResume: true,
          snooze: false,
          includeFallbacks: true,
        }),
      );
      yield* sweep;
      assert.lengthOf(
        yield* (yield* CoordinatorQueueService.CoordinatorQueueService).listNeedsYou({
          threadId: id,
        }),
        1,
      );
      assert.lengthOf(
        (yield* (yield* PriorityQuotaService.PriorityQuotaService).getState()).recentReroutes,
        0,
      );
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect("gates applied reroutes on target headroom and shares its cap", () => {
  const { layer, providers, publishHealth, sweep } = quotaTest();
  return Effect.gen(function* () {
    const normal = yield* seedFailure("normal", "P2", "credits");
    const urgent = yield* seedFailure("urgent", "P0", "credits");
    const second = yield* seedFailure("second", "P1", "long");
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const runs = (id: ThreadId) =>
      store.getThreadProjection(id).pipe(Effect.map((p) => p.runs.length));
    yield* sweep;
    providers[0] = provider(source, 10);
    providers[2] = provider(target, 90);
    yield* sweep;
    assert.equal(yield* runs(urgent), 2);
    assert.equal(yield* runs(second), 1);
    yield* sweep;
    assert.equal(yield* runs(second), 2);
    yield* sweep;
    assert.equal(yield* runs(normal), 1);
    providers[2] = provider(target, 10);
    yield* publishHealth;
    yield* sweep;
    assert.equal(yield* runs(normal), 2);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("a group hold prevents an applied reroute from resuming", () => {
  const { layer, sweep } = quotaTest();
  return Effect.gen(function* () {
    const id = yield* seedFailure("group-hold", null, "credits", 5, {
      group: { id: "work", name: "Work" },
    });
    const quota = yield* PriorityQuotaService.PriorityQuotaService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* sweep;
    assert.equal((yield* store.getThread(id)).providerInstanceId, target);
    yield* quota.setGroupPriority({ scopeKind: "group", scopeId: "work", priority: "hold" });
    yield* sweep;
    assert.lengthOf((yield* store.getThreadProjection(id)).runs, 1);
    yield* quota.setGroupPriority({ scopeKind: "group", scopeId: "work", priority: "P0" });
    yield* sweep;
    assert.lengthOf((yield* store.getThreadProjection(id)).runs, 2);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("ignores stored group and subgroup holds while thread groups are off", () => {
  const { layer, sweep } = quotaTest();
  return Effect.gen(function* () {
    const quota = yield* PriorityQuotaService.PriorityQuotaService;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    yield* quota.setGroupPriority({ scopeKind: "group", scopeId: "work", priority: "hold" });
    yield* quota.setGroupPriority({
      scopeKind: "subgroup",
      scopeId: "sub",
      parentGroupId: "other",
      priority: "hold",
    });
    yield* (yield* ServerSettings.ServerSettingsService).updateSettings({
      threadGroupsEnabled: false,
    });
    const group = yield* seedFailure("disabled-group", null, "credits", 5, {
      group: { id: "work", name: "Work" },
    });
    const sub = yield* seedFailure("disabled-sub", null, "credits", 5, {
      group: { id: "sub", name: "Sub", parentGroupId: "other" },
    });
    const held = yield* seedFailure("explicit-hold", "hold", "credits");
    yield* sweep;
    yield* sweep;
    yield* sweep;
    for (const id of [group, sub]) assert.lengthOf((yield* store.getThreadProjection(id)).runs, 2);
    assert.lengthOf((yield* store.getThreadProjection(held)).runs, 1);
    assert.lengthOf(yield* quota.listGroupPriorities(), 2);
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect.each(["apply", "dismiss"] as const)(
  "keeps a failed auto switch available for %s",
  (action) => {
    const { layer, sweep } = quotaTest("auto", false, true);
    return Effect.gen(function* () {
      const id = yield* seedFailure("failed-switch", "P0", "credits");
      const quota = yield* PriorityQuotaService.PriorityQuotaService;
      const reroutes = yield* QuotaRerouteService.QuotaRerouteService;
      const store = yield* ProjectionStore.ProjectionStoreV2;
      yield* sweep;
      yield* sweep;
      const { recentReroutes } = yield* quota.getState();
      assert.lengthOf(recentReroutes, 1);
      const event = recentReroutes[0]!;
      assert.equal(event.status, "suggested");
      assert.equal((yield* store.getThread(id)).providerInstanceId, source);
      if (action === "apply") yield* reroutes.applyReroute(event.id);
      else yield* reroutes.dismissReroute(event.id);
      yield* sweep;
      assert.equal(
        (yield* quota.getRerouteEvent(event.id))?.status,
        action === "apply" ? "applied" : "dismissed",
      );
      assert.lengthOf((yield* store.getThreadProjection(id)).runs, action === "apply" ? 2 : 1);
    }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
  },
);

it.effect("template wins over role and role wins over default", () => {
  const { layer, sweep } = quotaTest("off");
  return Effect.gen(function* () {
    const role = yield* seedFailure("reviewer", "P1", "credits", 5, { delegationRole: "review" });
    const template = yield* seedFailure("coder", "P1", "credits", 5, {
      delegationRole: "review",
      toolOverrides: { templateId: "coder" },
    });
    yield* sweep;
    const state = yield* (yield* PriorityQuotaService.PriorityQuotaService).getState();
    assert.equal(state.recentReroutes.find((e) => e.threadId === role)?.status, "suggested");
    assert.equal(state.recentReroutes.find((e) => e.threadId === template)?.status, "applied");
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});

it.effect("reports quota in orchestration capabilities", () => {
  const { layer } = quotaTest();
  return Effect.gen(function* () {
    const threadId = yield* seedFailure("owner", "P0", "unknown");
    const service = yield* OrchestratorMcpService.OrchestratorMcpService;
    const capabilities = yield* service.capabilities({
      environmentId: EnvironmentId.make("quota"),
      requestNamespace: "quota",
      client: undefined,
      thread: { threadId, providerSessionId: "quota", providerInstanceId: source },
      capabilities: new Set(["orchestration"]),
      issuedAt: 0,
    });
    const groups = capabilities.providers.find(
      (p) => p.providerInstanceId === "antigravity",
    )?.quotaGroups;
    assert.include(groups?.find((g) => g.group === "gemini") ?? {}, {
      quotaStatus: "low",
      remainingPct: 20,
      resetsAt: null,
      healthyPoolAccounts: 0,
    });
    assert.include(
      capabilities.providers.find((p) => p.providerInstanceId === source)!,
      {
        quotaStatus: "low",
        remainingPct: 10,
        resetsAt: null,
        healthyPoolAccounts: 0,
      },
    );
  }).pipe(Effect.provide(layer), (test) => Effect.andThen(TestClock.setTime(nowMs), test));
});
