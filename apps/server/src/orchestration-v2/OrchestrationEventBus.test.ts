import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type ThreadPullRequestLink,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import { makeProviderFailure } from "@deva/provider-core/server/failure";
import { promptRefusalItemId } from "./PromptRefusal.ts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";

import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as OrchestrationEventBus from "./OrchestrationEventBus.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

type DispatchedMessageCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
>;

const baseTime = DateTime.makeUnsafe("2026-12-19T12:00:00.000Z");

const makeRecordingOrchestrator = (pendingContinuations: ReadonlySet<string> = new Set()) => {
  const dispatched: Array<DispatchedMessageCommand> = [];
  const seenCommandIds = new Set<string>();
  // Runs once, inside the bus drain read, so a test can add work after that read.
  const hooks: { onContinuationCheck: Effect.Effect<void> | null; failDispatch: boolean } = {
    onContinuationCheck: null,
    failDispatch: false,
  };
  const service = {
    botAuthority: ordinaryThreadAuthority,
    restartContinuationPending: (run: { readonly id: string }) =>
      Effect.suspend(() => {
        const hook = hooks.onContinuationCheck;
        hooks.onContinuationCheck = null;
        return (hook ?? Effect.void).pipe(Effect.as(pendingContinuations.has(run.id)));
      }),
    dispatch: (command: OrchestrationV2Command) =>
      Effect.suspend(() => {
        if (hooks.failDispatch) return Effect.fail("dispatch refused");
        return Effect.sync(() => {
          if (seenCommandIds.has(command.commandId)) {
            return {
              receipt: {
                commandId: command.commandId,
                threadId: "threadId" in command ? command.threadId : ThreadId.make("unknown"),
                commandType: command.type,
                status: "accepted" as const,
                acceptedAt: baseTime,
                error: null,
              },
              events: [],
            };
          }
          seenCommandIds.add(command.commandId);
          if (command.type === "message.dispatch") {
            dispatched.push(command);
          }
          return {
            receipt: {
              commandId: command.commandId,
              threadId: "threadId" in command ? command.threadId : ThreadId.make("unknown"),
              commandType: command.type,
              status: "accepted" as const,
              acceptedAt: baseTime,
              error: null,
            },
            events: [],
          };
        });
      }),
  } as unknown as Orchestrator.OrchestratorV2["Service"];

  return {
    dispatched,
    hooks,
    layer: Layer.succeed(Orchestrator.OrchestratorV2, service),
  };
};

const makeBaseInfra = () => {
  const stores = Layer.merge(
    EventStore.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  );
  return EventSink.layer.pipe(
    Layer.provideMerge(stores),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const settledEvent = (
  id: string,
  thread: OrchestrationV2AppThread,
  settledAt: DateTime.Utc,
): Extract<OrchestrationV2DomainEvent, { type: "thread.settled" }> => ({
  id: EventId.make(id),
  type: "thread.settled",
  threadId: thread.id,
  occurredAt: settledAt,
  payload: {
    ...thread,
    settledOverride: "settled",
    settledAt,
    updatedAt: settledAt,
  },
});

describe("OrchestrationEventBus", () => {
  it("resolveParentThreadId keeps subagents on lineage parent and gives hierarchy precedence for top-level and forks", () => {
    const parentFromLineage = ThreadId.make("thread-lineage-parent");
    const parentFromHierarchy = ThreadId.make("thread-hierarchy-parent");
    const root = ThreadId.make("thread-root");

    // Subagents always report to their direct spawner, never an inherited grandparent.
    assert.strictEqual(
      OrchestrationEventBus.resolveParentThreadId({
        lineage: {
          rootThreadId: root,
          parentThreadId: parentFromLineage,
          relationshipToParent: "subagent",
        },
        hierarchyParentThreadId: parentFromHierarchy,
      }),
      parentFromLineage,
    );

    assert.strictEqual(
      OrchestrationEventBus.resolveParentThreadId({
        lineage: {
          rootThreadId: root,
          parentThreadId: null,
          relationshipToParent: null,
        },
        hierarchyParentThreadId: parentFromHierarchy,
      }),
      parentFromHierarchy,
    );

    assert.strictEqual(
      OrchestrationEventBus.resolveParentThreadId({
        lineage: {
          rootThreadId: root,
          parentThreadId: parentFromLineage,
          relationshipToParent: "fork",
        },
        hierarchyParentThreadId: parentFromHierarchy,
      }),
      parentFromHierarchy,
    );

    assert.isNull(
      OrchestrationEventBus.resolveParentThreadId({
        lineage: {
          rootThreadId: root,
          parentThreadId: parentFromLineage,
          relationshipToParent: "fork",
        },
      }),
    );

    assert.strictEqual(
      OrchestrationEventBus.resolveParentThreadId({
        lineage: {
          rootThreadId: root,
          parentThreadId: parentFromLineage,
          relationshipToParent: "subagent",
        },
      }),
      parentFromLineage,
    );
  });

  it.effect("suppresses a broadcast echo only for the automatic parent callback", () => {
    const recorder = makeRecordingOrchestrator();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const sql = yield* SqlClient.SqlClient;
      yield* bus.start();
      const parent = ThreadId.make("owner");
      const sourceThreadId = ThreadId.make("child");
      const at = IsoDateTime.make(DateTime.formatIso(baseTime));
      yield* sink.write({
        events: [
          threadCreatedEvent("owner", makeThread(parent, baseTime)),
          threadCreatedEvent(
            "child",
            makeThread(sourceThreadId, baseTime, { hierarchyParentThreadId: parent }),
          ),
        ],
      });
      const queued = makeRun(sourceThreadId, RunId.make("queued"), baseTime);
      yield* sink.write({ events: [runEvent("first", "run.created", queued)] });
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcasts VALUES('b','agent',${parent},'thread',${parent},'direct_children','queue_next_turn',0,'hash',${at},'{}')`;
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcast_recipients VALUES('b',${sourceThreadId},'queued',NULL,'command',${queued.id},${at})`;
      const settle = (seconds: number) => {
        const time = IsoDateTime.make(DateTime.formatIso(DateTime.add(baseTime, { seconds })));
        return bus.publish({
          type: "thread.settled",
          sourceThreadId,
          occurredAt: time,
          settledAt: time,
          busEventId: "settle" + seconds,
        });
      };
      const flush = Effect.gen(function* () {
        yield* TestClock.adjust(Duration.millis(300));
        yield* bus.drain;
      });
      yield* settle(1);
      yield* flush;
      assert.isEmpty(recorder.dispatched);
      assert.deepStrictEqual(
        yield* sql`SELECT suppression_reason FROM orchestration_v2_event_deliveries WHERE status='suppressed'`,
        [{ suppression_reason: "broadcast_echo" }],
      );
      const grandchild = ThreadId.make("grandchild");
      yield* sink.write({
        events: [
          threadCreatedEvent(
            "grandchild",
            makeThread(grandchild, baseTime, { hierarchyParentThreadId: sourceThreadId }),
          ),
        ],
      });
      yield* sql`UPDATE orchestration_v2_hierarchy_broadcasts SET scope='all_descendants' WHERE broadcast_id='b'`;
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcast_recipients VALUES('b',${grandchild},'started',NULL,'g','grandchild-run',${at})`;
      yield* bus.publish({
        type: "thread.settled",
        sourceThreadId: grandchild,
        runId: RunId.make("grandchild-run"),
        occurredAt: at,
        settledAt: at,
        busEventId: "grandchild-settle",
      });
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcasts VALUES('human','user',NULL,'thread',${parent},'direct_children','queue_next_turn',0,'human',${at},'{}')`;
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcast_recipients VALUES('human',${sourceThreadId},'queued',NULL,'h','human-run',${at})`;
      yield* bus.publish({
        type: "thread.failed",
        sourceThreadId,
        runId: RunId.make("human-run"),
        occurredAt: at,
        busEventId: "human-failure",
      });
      yield* flush;
      assert.isEmpty(recorder.dispatched);
      assert.lengthOf(
        yield* sql`SELECT 1 FROM orchestration_v2_event_deliveries WHERE suppression_reason='broadcast_echo'`,
        3,
      );
      yield* bus.subscribe({
        subscriberThreadId: parent,
        sourceThreadId,
        eventTypes: ["thread.settled"],
        oneShot: true,
        coalesceWindowMs: 10,
      });
      yield* settle(2);
      yield* flush;
      assert.strictEqual(recorder.dispatched.length, 1);
      yield* bus.publish({
        type: "thread.blocked",
        sourceThreadId,
        occurredAt: at,
        busEventId: "blocked",
        requestId: "question",
        requestKind: "approval",
      });
      yield* flush;
      assert.strictEqual(recorder.dispatched.length, 2);
      const other = makeRun(
        sourceThreadId,
        RunId.make("later"),
        DateTime.add(baseTime, { seconds: 3 }),
        { ordinal: 2 },
      );
      yield* sink.write({ events: [runEvent("next", "run.created", other)] });
      yield* settle(4);
      yield* flush;
      assert.strictEqual(recorder.dispatched.length, 3);
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcasts VALUES('s','agent',${parent},'thread',${parent},'direct_children','steer_active_only',0,'steer',${at},'{}')`;
      yield* sql`INSERT INTO orchestration_v2_hierarchy_broadcast_recipients VALUES('s',${sourceThreadId},'steered',NULL,'steer',${other.id},${at})`;
      yield* bus.publish({
        type: "thread.failed",
        sourceThreadId,
        occurredAt: at,
        busEventId: "failure",
        runId: other.id,
      });
      yield* settle(5);
      yield* flush;
      assert.strictEqual(recorder.dispatched.length, 4);
      assert.include(recorder.dispatched[3]!.text, "thread.failed");
      assert.include(recorder.dispatched[3]!.text, "settled");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
        ),
      ),
    );
  });
  it.effect.each(["before planning", "before flush"])(
    "skips only automatic settle notices when the parent settles %s",
    (when) => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        const sql = yield* SqlClient.SqlClient;
        yield* bus.start();
        const parent = makeThread(ThreadId.make("owner"), baseTime);
        const child = (id: string) =>
          makeThread(ThreadId.make(id), baseTime, { hierarchyParentThreadId: parent.id });
        const automatic = child("automatic");
        const explicit = child("explicit");
        yield* sink.write({
          events: [parent, automatic, explicit].map((thread) =>
            threadCreatedEvent(thread.id, thread),
          ),
        });
        const settleParent = sink.write({
          events: [settledEvent("parent-settle", parent, baseTime)],
        });
        if (when === "before planning") yield* settleParent;
        yield* sink.write({ events: [settledEvent("auto-settle", automatic, baseTime)] });
        yield* bus.drain;
        const deliveries = sql`SELECT status FROM orchestration_v2_event_deliveries WHERE source_thread_id = ${automatic.id} AND event_type = 'thread.settled'`;
        if (when === "before planning") {
          assert.isEmpty(yield* deliveries);
        } else {
          assert.deepStrictEqual(yield* deliveries, [{ status: "pending" }]);
          yield* settleParent;
        }
        yield* bus.subscribe({
          subscriberThreadId: parent.id,
          sourceThreadId: explicit.id,
          eventTypes: ["thread.settled"],
          oneShot: true,
        });
        yield* sink.write({ events: [settledEvent("explicit-settle", explicit, baseTime)] });
        yield* bus.publish({
          type: "thread.blocked",
          sourceThreadId: automatic.id,
          occurredAt: IsoDateTime.make(DateTime.formatIso(baseTime)),
          busEventId: "blocked",
          requestId: "question",
          requestKind: "approval",
        });
        yield* bus.drain;
        yield* TestClock.adjust("300 millis");
        yield* bus.drain;
        assert.lengthOf(recorder.dispatched, 1);
        const text = recorder.dispatched[0]!.text;
        assert.include(text, "thread.blocked");
        assert.include(text, explicit.id);
        assert.strictEqual(text.match(/\[thread\.settled\]/gu)?.length, 1);
        if (when === "before flush")
          assert.deepStrictEqual(yield* deliveries, [{ status: "suppressed" }]);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
          ),
        ),
      );
    },
  );

  it.effect("coalesces 5 simultaneous child completions into exactly 1 parent wake turn", () => {
    const recorder = makeRecordingOrchestrator();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      yield* bus.start();

      const parentId = ThreadId.make("thread-parent");
      const parent = makeThread(parentId, baseTime);
      const children = [1, 2, 3, 4, 5].map((index) => {
        const childId = ThreadId.make(`thread-child-${index}`);
        const thread: OrchestrationV2AppThread = {
          ...makeThread(childId, baseTime),
          title: `Worker ${index}`,
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        };
        return thread;
      });

      yield* sink.write({
        events: [
          threadCreatedEvent("create-parent", parent),
          ...children.map((child, idx) => threadCreatedEvent(`create-child-${idx}`, child)),
        ],
      });

      const settledAt = DateTime.add(baseTime, { seconds: 1 });
      yield* sink.write({
        events: children.map((child, idx) => settledEvent(`settle-child-${idx}`, child, settledAt)),
      });
      yield* bus.drain;

      // Before coalesce window expires, no wake has been dispatched yet.
      assert.strictEqual(recorder.dispatched.length, 0);

      // Advance past coalesce window -> all 5 child completions batch into 1 parent turn.
      yield* TestClock.adjust(Duration.millis(300));
      yield* bus.drain;

      assert.strictEqual(recorder.dispatched.length, 1);
      const wake = recorder.dispatched[0]!;
      assert.strictEqual(wake.threadId, parentId);
      assert.strictEqual(wake.createdBy, "agent");
      assert.strictEqual(wake.creationSource, "server");
      assert.strictEqual(wake.dispatchMode.type, "queue_after_active");
      assert.strictEqual(wake.envelope?.origin, "system_event");
      for (const child of children) {
        assert.include(wake.text, child.id);
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
          Layer.provide(
            Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
              coalesceWindowMs: 250,
              maxCoalesceWaitMs: 2_000,
              maxChainDepth: 5,
              pingPongWindowMs: 60_000,
              pingPongThreshold: 4,
            }),
          ),
        ),
      ),
    );
  });

  it.effect(
    "suppresses max wake-chain depth and ping-pong oscillation pre-dispatch and resets on human intervention",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sql = yield* SqlClient.SqlClient;
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        // 1. Chain depth test: T0 -> T1 -> T2 -> T3 -> T4 -> T5 -> T6 with maxChainDepth = 5.
        const chainIds = [0, 1, 2, 3, 4, 5, 6].map((idx) => ThreadId.make(`thread-chain-${idx}`));
        yield* sink.write({
          events: chainIds.map((id, idx) =>
            threadCreatedEvent(`c-${idx}`, makeThread(id, baseTime)),
          ),
        });
        for (let idx = 0; idx < 6; idx += 1) {
          yield* bus.subscribe({
            subscriberThreadId: chainIds[idx + 1]!,
            sourceThreadId: chainIds[idx]!,
            eventTypes: ["thread.settled"],
            coalesceWindowMs: 10,
          });
        }

        for (let idx = 0; idx < 6; idx += 1) {
          const at = DateTime.add(baseTime, { seconds: idx + 1 });
          yield* bus.publish({
            type: "thread.settled",
            busEventId: `chain-ev-${idx}`,
            occurredAt: IsoDateTime.make(DateTime.formatIso(at)),
            sourceThreadId: chainIds[idx]!,
            settledAt: IsoDateTime.make(DateTime.formatIso(at)),
          });
          yield* TestClock.adjust(Duration.millis(20));
          yield* bus.drain;
        }

        // First 5 hops dispatched (depths 1..5); 6th hop suppressed at depth 6.
        assert.strictEqual(recorder.dispatched.length, 5);
        const suppressedChain = yield* sql<{
          readonly suppression_reason: string | null;
          readonly chain_depth: number;
          readonly status: string;
        }>`
          SELECT suppression_reason, chain_depth, status
          FROM orchestration_v2_event_deliveries
          WHERE bus_event_id = 'chain-ev-5'
        `;
        assert.deepStrictEqual(suppressedChain, [
          { status: "suppressed", suppression_reason: "max_chain_depth", chain_depth: 6 },
        ]);

        // Human message on T5 resets chain depth so the next hop T5 -> T6 dispatches at depth 1.
        const humanAt = DateTime.add(baseTime, { seconds: 10 });
        yield* sink.write({
          events: [
            messageUpdatedEvent(
              "human-reset-t5",
              makeMessage(chainIds[5]!, MessageId.make("msg-human-t5"), humanAt, {
                role: "user",
                text: "Keep going",
              }),
            ),
          ],
        });
        yield* bus.drain;

        yield* bus.publish({
          type: "thread.settled",
          busEventId: "chain-ev-after-human",
          occurredAt: IsoDateTime.make(DateTime.formatIso(DateTime.add(humanAt, { seconds: 1 }))),
          sourceThreadId: chainIds[5]!,
          settledAt: IsoDateTime.make(DateTime.formatIso(DateTime.add(humanAt, { seconds: 1 }))),
        });
        yield* TestClock.adjust(Duration.millis(20));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, 6);

        // 2. Ping-pong oscillation test: A <-> B with threshold 4.
        const threadA = ThreadId.make("thread-ping-a");
        const threadB = ThreadId.make("thread-ping-b");
        yield* sink.write({
          events: [
            threadCreatedEvent("create-ping-a", makeThread(threadA, baseTime)),
            threadCreatedEvent("create-ping-b", makeThread(threadB, baseTime)),
          ],
        });
        yield* bus.subscribe({
          subscriberThreadId: threadB,
          sourceThreadId: threadA,
          eventTypes: ["thread.settled"],
          coalesceWindowMs: 10,
        });
        yield* bus.subscribe({
          subscriberThreadId: threadA,
          sourceThreadId: threadB,
          eventTypes: ["thread.settled"],
          coalesceWindowMs: 10,
        });

        const beforePingPong = recorder.dispatched.length;
        const hops = [threadA, threadB, threadA, threadB] as const;
        for (const [idx, sourceThreadId] of hops.entries()) {
          const at = DateTime.add(humanAt, { seconds: 20 + idx });
          yield* bus.publish({
            type: "thread.settled",
            busEventId: `ping-${idx}`,
            occurredAt: IsoDateTime.make(DateTime.formatIso(at)),
            sourceThreadId,
            settledAt: IsoDateTime.make(DateTime.formatIso(at)),
          });
          yield* TestClock.adjust(Duration.millis(20));
          yield* bus.drain;
        }

        // Hops 0, 1, 2 dispatched; hop 3 (4th alternating hop) trips ping_pong_loop.
        assert.strictEqual(recorder.dispatched.length, beforePingPong + 3);
        const suppressedPing = yield* sql<{
          readonly status: string;
          readonly suppression_reason: string | null;
        }>`
          SELECT status, suppression_reason
          FROM orchestration_v2_event_deliveries
          WHERE bus_event_id = 'ping-3'
        `;
        assert.deepStrictEqual(suppressedPing, [
          { status: "suppressed", suppression_reason: "ping_pong_loop" },
        ]);

        // Human intervention in A resets the oscillation breaker.
        const resetAt = DateTime.add(humanAt, { seconds: 30 });
        yield* sink.write({
          events: [
            messageUpdatedEvent(
              "human-reset-ping-a",
              makeMessage(threadA, MessageId.make("msg-human-ping-a"), resetAt, {
                role: "user",
                text: "Approved next cycle",
              }),
            ),
          ],
        });
        yield* bus.drain;

        yield* bus.publish({
          type: "thread.settled",
          busEventId: "ping-after-human",
          occurredAt: IsoDateTime.make(DateTime.formatIso(DateTime.add(resetAt, { seconds: 1 }))),
          sourceThreadId: threadB,
          settledAt: IsoDateTime.make(DateTime.formatIso(DateTime.add(resetAt, { seconds: 1 }))),
        });
        yield* TestClock.adjust(Duration.millis(20));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, beforePingPong + 4);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 10,
                maxCoalesceWaitMs: 1_000,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect("survives SQLite restart resuming pending deliveries with zero duplicate wakes", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const parentId = ThreadId.make("thread-restart-parent");
      const childId = ThreadId.make("thread-restart-child");
      const child: OrchestrationV2AppThread = {
        ...makeThread(childId, baseTime),
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent",
        },
      };

      yield* sink.write({
        events: [
          threadCreatedEvent("restart-parent", makeThread(parentId, baseTime)),
          threadCreatedEvent("restart-child", child),
        ],
      });

      const localRecorder = makeRecordingOrchestrator();
      const busConfig = {
        coalesceWindowMs: 250,
        maxCoalesceWaitMs: 2_000,
        maxChainDepth: 5,
        pingPongWindowMs: 60_000,
        pingPongThreshold: 4,
      };

      // Lifecycle 1: subscribe + enqueue pending delivery, then close scope BEFORE debounce fires.
      yield* Effect.gen(function* () {
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        yield* bus.subscribe({
          subscriberThreadId: parentId,
          sourceThreadId: childId,
          eventTypes: ["wait.resolved"],
          coalesceWindowMs: 250,
        });

        yield* sink.write({
          events: [settledEvent("restart-settle-1", child, DateTime.add(baseTime, { seconds: 1 }))],
        });
        yield* bus.drain;
        assert.strictEqual(localRecorder.dispatched.length, 0);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provide(localRecorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, busConfig),
            ),
          ),
        ),
      );

      // Lifecycle 2 over the SAME SQLite DB: resumes pending delivery and keeps subscription alive.
      yield* Effect.gen(function* () {
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const subs = yield* bus.listSubscriptions({ subscriberThreadId: parentId });
        assert.strictEqual(subs.length, 1);
        assert.strictEqual(subs[0]!.status, "active");

        yield* TestClock.adjust(Duration.millis(300));
        yield* bus.drain;
        assert.strictEqual(localRecorder.dispatched.length, 1);

        // Re-publishing the exact same wait.resolved event twice produces only 1 wake total.
        const waitEvent = {
          type: "wait.resolved" as const,
          busEventId: "wait-restart-dup",
          occurredAt: IsoDateTime.make("2026-12-19T12:00:05.000Z"),
          sourceThreadId: childId,
          waitId: "wait-1",
          resolution: "resolved" as const,
          summary: "Done",
        };
        yield* bus.publish(waitEvent);
        yield* bus.publish(waitEvent);
        yield* TestClock.adjust(Duration.millis(300));
        yield* bus.drain;
        assert.strictEqual(localRecorder.dispatched.length, 2);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provide(localRecorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, busConfig),
            ),
          ),
        ),
      );
    }).pipe(Effect.provide(makeBaseInfra())),
  );

  it.effect(
    "wakes parent via hierarchy callback when a plan-mode child settles, blocks, or fails",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const parentId = ThreadId.make("thread-plan-parent");
        const childId = ThreadId.make("thread-plan-child");
        const planChild: OrchestrationV2AppThread = {
          ...makeThread(childId, baseTime),
          interactionMode: "plan",
          runtimeMode: "approval-required",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        };

        yield* sink.write({
          events: [
            threadCreatedEvent("plan-parent-create", makeThread(parentId, baseTime)),
            threadCreatedEvent("plan-child-create", planChild),
          ],
        });

        // 1. Child blocks on a secret_request turn item.
        const secretItem: OrchestrationV2TurnItem = {
          id: TurnItemId.make("item-secret-1"),
          threadId: childId,
          runId: RunId.make("run-plan-1"),
          nodeId: NodeId.make("node-plan-1"),
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: null,
          startedAt: baseTime,
          completedAt: null,
          updatedAt: baseTime,
          type: "secret_request",
          label: "API Key",
          reason: "Needed for build",
          secretStatus: "pending",
        };
        yield* sink.write({ events: [turnItemUpdatedEvent("plan-secret-block", secretItem)] });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, 1);
        assert.strictEqual(recorder.dispatched[0]!.threadId, parentId);
        assert.include(recorder.dispatched[0]!.text, "thread.blocked");

        // 2. Child run fails before ever starting (startedAt === null, completedAt !== null).
        const failedRun = makeRun(childId, RunId.make("run-plan-fail"), baseTime, {
          ordinal: 1,
          userMessageId: MessageId.make("msg-plan-1"),
          status: "failed",
          startedAt: null,
          completedAt: DateTime.add(baseTime, { seconds: 2 }),
        });
        yield* sink.write({ events: [runEvent("plan-run-fail", "run.updated", failedRun)] });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, 2);
        assert.include(recorder.dispatched[1]!.text, "thread.failed");

        // 3. Child settles.
        yield* sink.write({
          events: [
            settledEvent("plan-child-settle", planChild, DateTime.add(baseTime, { seconds: 3 })),
          ],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, 3);
        assert.include(recorder.dispatched[2]!.text, "thread.settled");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 25,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "wakes subscribed thread on programmatic wait.resolved and deduplicates PR events",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const waiterId = ThreadId.make("thread-waiter");
        const workerId = ThreadId.make("thread-worker");
        const projectId = ProjectId.make("project-default");
        yield* sink.write({
          events: [
            threadCreatedEvent("create-waiter", makeThread(waiterId, baseTime)),
            threadCreatedEvent("create-worker", makeThread(workerId, baseTime)),
          ],
        });

        const sub = yield* bus.subscribe({
          subscriberThreadId: waiterId,
          eventTypes: ["wait.resolved"],
          oneShot: true,
          coalesceWindowMs: 20,
        });
        assert.strictEqual(sub.status, "active");

        yield* bus.publish({
          type: "wait.resolved",
          busEventId: "bus-wait-29",
          occurredAt: IsoDateTime.make("2026-12-19T12:00:01.000Z"),
          sourceThreadId: workerId,
          subscriberThreadId: waiterId,
          projectId,
          waitId: "wait-29",
          resolution: "resolved",
          summary: "Subagent checks passed",
        });
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;

        assert.strictEqual(recorder.dispatched.length, 1);
        assert.strictEqual(recorder.dispatched[0]!.threadId, waiterId);
        assert.include(recorder.dispatched[0]!.text, "wait-29");
        assert.include(recorder.dispatched[0]!.text, "Subagent checks passed");

        const updatedSubs = yield* bus.listSubscriptions({ subscriberThreadId: waiterId });
        assert.strictEqual(updatedSubs[0]!.status, "fired");

        // Subscribe waiter to PR checks on worker. The watch publishes the pass itself, and
        // neither the watch end nor a later snapshot of the same head may wake the waiter again.
        yield* bus.subscribe({
          subscriberThreadId: waiterId,
          sourceThreadId: workerId,
          eventTypes: ["pr.checks_passed", "thread.pr_opened"],
          coalesceWindowMs: 20,
        });

        const prLink: ThreadPullRequestLink = {
          host: "github.com",
          repository: "acme/repo",
          number: PositiveInt.make(42),
          url: "https://github.com/acme/repo/pull/42",
          source: "created",
          linkedAt: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
          snapshot: {
            state: "open",
            title: "Add bus",
            headBranch: "feature/28",
            baseBranch: "main",
            isDraft: false,
            updatedAt: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
            syncedAt: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
            headSha: "deadbeef1234",
            checksState: "pending",
          },
          stack: null,
          watch: {
            startedAt: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
            headSha: "deadbeef1234",
            failedChecks: [],
            passed: true,
            passedChecks: ["ci"],
            remarksThrough: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
            remarkIds: [],
            conflicting: false,
            wakes: 0,
            checksPending: false,
          },
        };

        // PullRequestWatchReactor publishes the pass for the watched pull request.
        yield* bus.publish({
          type: "pr.checks_passed",
          busEventId: "prw:checks_passed:github.com/acme/repo#42:deadbeef1234:t1:digest",
          occurredAt: IsoDateTime.make("2026-12-19T12:00:02.000Z"),
          projectId,
          sourceThreadId: workerId,
          prKey: "github.com/acme/repo#42",
          number: PositiveInt.make(42),
          url: "https://github.com/acme/repo/pull/42",
          headSha: "deadbeef1234",
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;
        assert.strictEqual(recorder.dispatched.length, 2);
        assert.include(recorder.dispatched[1]!.text, "pr.checks_passed");

        yield* sink.write({
          events: [
            {
              id: EventId.make("pr-link-pass-1"),
              type: "thread.pull-request-link-updated",
              threadId: workerId,
              occurredAt: DateTime.add(baseTime, { seconds: 2 }),
              payload: prLink,
            },
            {
              // The watch ends while the snapshot still shows the checks pending.
              id: EventId.make("pr-link-pass-2"),
              type: "thread.pull-request-link-updated",
              threadId: workerId,
              occurredAt: DateTime.add(baseTime, { seconds: 3 }),
              payload: {
                ...prLink,
                watch: undefined,
                endedWatch: prLink.watch,
              },
            },
            {
              // A later snapshot sync catches up to the result the watch already reported.
              id: EventId.make("pr-link-pass-3"),
              type: "thread.pull-request-link-updated",
              threadId: workerId,
              occurredAt: DateTime.add(baseTime, { seconds: 4 }),
              payload: {
                ...prLink,
                snapshot: { ...prLink.snapshot!, checksState: "passing" },
                watch: undefined,
                endedWatch: prLink.watch,
              },
            },
          ],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;

        // Exactly 1 pr.checks_passed wake across the watch, its end, and the snapshot sync.
        assert.strictEqual(recorder.dispatched.length, 2);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 20,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "records a watched pull request's checks by head, so only a new head wakes after the watch ends",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const observerId = ThreadId.make("thread-f2-observer");
        const workerId = ThreadId.make("thread-f2-worker");
        yield* sink.write({
          events: [
            threadCreatedEvent("create-f2-observer", makeThread(observerId, baseTime)),
            threadCreatedEvent("create-f2-worker", makeThread(workerId, baseTime)),
          ],
        });
        yield* bus.subscribe({
          subscriberThreadId: observerId,
          sourceThreadId: workerId,
          eventTypes: ["pr.checks_passed"],
          coalesceWindowMs: 20,
        });

        const at = IsoDateTime.make("2026-12-19T12:00:02.000Z");
        const snapshot = {
          state: "open" as const,
          title: "Head tracking",
          headBranch: "feature/f2",
          baseBranch: "main",
          isDraft: false,
          updatedAt: at,
          syncedAt: at,
          headSha: "head-a-1111",
          checksState: "passing" as const,
        };
        const link: ThreadPullRequestLink = {
          host: "github.com",
          repository: "acme/f2",
          number: PositiveInt.make(88),
          url: "https://github.com/acme/f2/pull/88",
          source: "agent",
          linkedAt: at,
          snapshot,
          stack: null,
          watch: {
            startedAt: at,
            headSha: "head-a-1111",
            failedChecks: [],
            passed: true,
            passedChecks: ["ci"],
            remarksThrough: at,
            remarkIds: [],
            conflicting: false,
            wakes: 0,
            checksPending: false,
          },
        };
        const linkEvent = (id: string, seconds: number, payload: ThreadPullRequestLink) => ({
          id: EventId.make(id),
          type: "thread.pull-request-link-updated" as const,
          threadId: workerId,
          occurredAt: DateTime.add(baseTime, { seconds }),
          payload,
        });
        const settle = Effect.gen(function* () {
          yield* bus.drain;
          yield* TestClock.adjust(Duration.millis(50));
          yield* bus.drain;
        });

        // The watch clears while the snapshot already shows the pass. No endedWatch here, so
        // only the state recorded on the watched update can stop the repeat.
        yield* sink.write({
          events: [
            linkEvent("f2-watched", 2, link),
            linkEvent("f2-watch-cleared", 3, { ...link, watch: undefined }),
          ],
        });
        yield* settle;
        assert.strictEqual(recorder.dispatched.length, 0);

        // A pass on a new head is news, even with the same checks state.
        yield* sink.write({
          events: [
            linkEvent("f2-new-head", 4, {
              ...link,
              watch: undefined,
              endedWatch: link.watch,
              snapshot: { ...snapshot, headSha: "head-b-2222" },
            }),
          ],
        });
        yield* settle;
        assert.strictEqual(recorder.dispatched.length, 1);
        assert.include(recorder.dispatched[0]!.text, "pr.checks_passed");
        assert.include(recorder.dispatched[0]!.text, "head-b-2222");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 20,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "skips only direct-watch PR events for a non-source subscriber that also watches the pull request",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const observerId = ThreadId.make("thread-co-watch-observer");
        const workerId = ThreadId.make("thread-co-watch-worker");
        const projectId = ProjectId.make("project-default");
        const prKey = "github.com/acme/co-watch#77";
        const at = IsoDateTime.make("2026-12-19T12:00:02.000Z");
        const observerLink: ThreadPullRequestLink = {
          host: "github.com",
          repository: "acme/co-watch",
          number: PositiveInt.make(77),
          url: "https://github.com/acme/co-watch/pull/77",
          source: "agent",
          linkedAt: at,
          snapshot: null,
          stack: null,
          watch: {
            startedAt: at,
            headSha: "aaaa1111",
            failedChecks: [],
            passed: false,
            passedChecks: [],
            remarksThrough: at,
            remarkIds: [],
            conflicting: false,
            wakes: 0,
          },
        };
        yield* sink.write({
          events: [
            threadCreatedEvent("create-co-watch-observer", makeThread(observerId, baseTime)),
            threadCreatedEvent("create-co-watch-worker", makeThread(workerId, baseTime)),
            {
              id: EventId.make("co-watch-observer-link"),
              type: "thread.pull-request-synced",
              threadId: observerId,
              occurredAt: DateTime.add(baseTime, { seconds: 1 }),
              payload: { ...makeThread(observerId, baseTime), pullRequests: [observerLink] },
            },
          ],
        });
        yield* bus.drain;

        yield* bus.subscribe({
          subscriberThreadId: observerId,
          sourceThreadId: workerId,
          eventTypes: ["pr.checks_passed", "pr.head_updated", "pr.watch_degraded"],
          coalesceWindowMs: 20,
        });
        const common = {
          occurredAt: at,
          projectId,
          sourceThreadId: workerId,
          prKey,
          number: PositiveInt.make(77),
          url: "https://github.com/acme/co-watch/pull/77",
        };
        const settle = Effect.gen(function* () {
          yield* bus.drain;
          yield* TestClock.adjust(Duration.millis(50));
          yield* bus.drain;
        });

        // FM-7: the observer's own watch wakes it for checks, so the bus stays quiet.
        yield* bus.publish({
          ...common,
          type: "pr.checks_passed",
          busEventId: "co-watch-checks-passed",
          headSha: "aaaa1111",
        });
        yield* settle;
        assert.strictEqual(recorder.dispatched.length, 0);

        // A watch never wakes its thread for a new head or a degraded read, so the bus does.
        yield* bus.publish({
          ...common,
          type: "pr.head_updated",
          busEventId: "co-watch-head-updated",
          previousHeadSha: "aaaa1111",
          headSha: "bbbb2222",
          headBranch: "feature/co-watch",
          trigger: "push",
        });
        yield* settle;
        assert.strictEqual(recorder.dispatched.length, 1);
        assert.strictEqual(recorder.dispatched[0]!.threadId, observerId);
        assert.include(recorder.dispatched[0]!.text, "pr.head_updated");

        yield* bus.publish({
          ...common,
          type: "pr.watch_degraded",
          busEventId: "co-watch-degraded",
          headSha: "bbbb2222",
          health: "degraded",
          consecutiveErrors: PositiveInt.make(3),
          errorCode: "failed",
          lastError: "GitHub 502 Bad Gateway",
          nextRetryAt: null,
        });
        yield* settle;
        assert.strictEqual(recorder.dispatched.length, 2);
        assert.include(recorder.dispatched[1]!.text, "pr.watch_degraded");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 20,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "suppresses auto-hierarchy callbacks for provider-native subagents while allowing explicit subscriptions",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const parentId = ThreadId.make("thread-native-parent");
        const nativeChildId = ThreadId.make("thread-native-child");
        const watcherId = ThreadId.make("thread-explicit-watcher");

        const nativeChild: OrchestrationV2AppThread = {
          ...makeThread(nativeChildId, baseTime),
          creationSource: "provider",
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        };

        yield* sink.write({
          events: [
            threadCreatedEvent("create-native-parent", makeThread(parentId, baseTime)),
            threadCreatedEvent("create-native-child", nativeChild),
            threadCreatedEvent("create-watcher", makeThread(watcherId, baseTime)),
          ],
        });

        // Explicit subscription on the provider-native subagent MUST still fire.
        yield* bus.subscribe({
          subscriberThreadId: watcherId,
          sourceThreadId: nativeChildId,
          eventTypes: ["thread.settled"],
          coalesceWindowMs: 10,
        });

        yield* sink.write({
          events: [
            settledEvent(
              "native-child-settle",
              nativeChild,
              DateTime.add(baseTime, { seconds: 2 }),
            ),
          ],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;

        // Parent MUST NOT receive a duplicate auto-hierarchy wake; explicit watcher MUST receive 1 wake.
        assert.strictEqual(recorder.dispatched.length, 1);
        assert.strictEqual(recorder.dispatched[0]!.threadId, watcherId);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 10,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect("collapses multi-event coalesced bursts when detecting A <-> B ping-pong loops", () => {
    const recorder = makeRecordingOrchestrator();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sql = yield* SqlClient.SqlClient;
      const sink = yield* EventSink.EventSinkV2;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      yield* bus.start();

      const threadA = ThreadId.make("thread-burst-a");
      const threadB = ThreadId.make("thread-burst-b");
      yield* sink.write({
        events: [
          threadCreatedEvent("create-burst-a", makeThread(threadA, baseTime)),
          threadCreatedEvent("create-burst-b", makeThread(threadB, baseTime)),
        ],
      });
      yield* bus.subscribe({
        subscriberThreadId: threadB,
        sourceThreadId: threadA,
        eventTypes: ["thread.settled"],
        coalesceWindowMs: 10,
      });
      yield* bus.subscribe({
        subscriberThreadId: threadA,
        sourceThreadId: threadB,
        eventTypes: ["thread.settled"],
        coalesceWindowMs: 10,
      });

      // Each hop emits 2 coalesced events in the same direction: (A->B x2), (B->A x2), (A->B x2), then B->A.
      const burstSources = [threadA, threadB, threadA] as const;
      for (const [hopIdx, sourceThreadId] of burstSources.entries()) {
        for (let eventIdx = 0; eventIdx < 2; eventIdx += 1) {
          const at = DateTime.add(baseTime, { seconds: hopIdx * 10 + eventIdx + 1 });
          yield* bus.publish({
            type: "thread.settled",
            busEventId: `burst-${hopIdx}-${eventIdx}`,
            occurredAt: IsoDateTime.make(DateTime.formatIso(at)),
            sourceThreadId,
            settledAt: IsoDateTime.make(DateTime.formatIso(at)),
          });
        }
        yield* TestClock.adjust(Duration.millis(25));
        yield* bus.drain;
      }
      assert.strictEqual(recorder.dispatched.length, 3);

      // 4th alternating hop (B -> A) MUST trip ping_pong_loop despite multi-event coalesced bursts.
      const tripAt = DateTime.add(baseTime, { seconds: 40 });
      yield* bus.publish({
        type: "thread.settled",
        busEventId: "burst-trip-4",
        occurredAt: IsoDateTime.make(DateTime.formatIso(tripAt)),
        sourceThreadId: threadB,
        settledAt: IsoDateTime.make(DateTime.formatIso(tripAt)),
      });
      yield* TestClock.adjust(Duration.millis(25));
      yield* bus.drain;

      assert.strictEqual(recorder.dispatched.length, 3);
      const rows = yield* sql<{
        readonly status: string;
        readonly suppression_reason: string | null;
      }>`
          SELECT status, suppression_reason
          FROM orchestration_v2_event_deliveries
          WHERE bus_event_id = 'burst-trip-4'
        `;
      assert.deepStrictEqual(rows, [
        { status: "suppressed", suppression_reason: "ping_pong_loop" },
      ]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
          Layer.provide(
            Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
              coalesceWindowMs: 10,
              maxCoalesceWaitMs: 500,
              maxChainDepth: 5,
              pingPongWindowMs: 60_000,
              pingPongThreshold: 4,
            }),
          ),
        ),
      ),
    );
  });

  it.effect(
    "translates completed/interrupted/cancelled runs into thread.run_completed without auto-hierarchy wakes",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const parentId = ThreadId.make("thread-rc-parent");
        const childId = ThreadId.make("thread-rc-child");
        const watcherId = ThreadId.make("thread-rc-watcher");
        const child: OrchestrationV2AppThread = {
          ...makeThread(childId, baseTime),
          lineage: {
            rootThreadId: parentId,
            parentThreadId: parentId,
            relationshipToParent: "subagent",
          },
        };

        yield* sink.write({
          events: [
            threadCreatedEvent("create-rc-parent", makeThread(parentId, baseTime)),
            threadCreatedEvent("create-rc-child", child),
            threadCreatedEvent("create-rc-watcher", makeThread(watcherId, baseTime)),
          ],
        });

        // One-shot subscription on thread.run_completed + thread.settled + thread.failed.
        yield* bus.subscribe({
          subscriberThreadId: watcherId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
          oneShot: true,
          coalesceWindowMs: 10,
        });

        // Child completes its first run without settling.
        const completedRun = makeRun(childId, RunId.make("run-rc-1"), baseTime, {
          ordinal: 1,
          userMessageId: MessageId.make("msg-rc-1"),
          status: "completed",
          completedAt: DateTime.add(baseTime, { seconds: 2 }),
        });
        yield* sink.write({
          events: [runEvent("rc-run-completed", "run.updated", completedRun)],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;

        // Explicit subscriber wakes ONCE on thread.run_completed; parent does NOT receive auto-hierarchy wake.
        assert.strictEqual(recorder.dispatched.length, 1);
        assert.strictEqual(recorder.dispatched[0]!.threadId, watcherId);
        assert.include(recorder.dispatched[0]!.text, "thread.run_completed");

        // Subscription is now fired; later thread.settled MUST NOT double-wake the explicit subscriber
        // (while parent DOES receive its normal auto-hierarchy wake on thread.settled).
        yield* sink.write({
          events: [settledEvent("rc-child-settle", child, DateTime.add(baseTime, { seconds: 5 }))],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(50));
        yield* bus.drain;

        assert.strictEqual(recorder.dispatched.length, 2);
        assert.strictEqual(recorder.dispatched[1]!.threadId, parentId);
        assert.include(recorder.dispatched[1]!.text, "thread.settled");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 10,
                maxCoalesceWaitMs: 500,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );

  it.effect(
    "cancels active coalescing timer fiber when a subscriber thread is archived or deleted",
    () => {
      const recorder = makeRecordingOrchestrator();
      return Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        yield* bus.start();

        const subscriberId = ThreadId.make("thread-archive-sub");
        const sourceId = ThreadId.make("thread-archive-src");
        const subscriberThread = makeThread(subscriberId, baseTime);
        yield* sink.write({
          events: [
            threadCreatedEvent("create-arch-sub", subscriberThread),
            threadCreatedEvent("create-arch-src", makeThread(sourceId, baseTime)),
          ],
        });
        yield* bus.subscribe({
          subscriberThreadId: subscriberId,
          sourceThreadId: sourceId,
          eventTypes: ["thread.settled"],
          coalesceWindowMs: 500,
        });

        // Queue a pending delivery with a 500ms debounce timer.
        yield* bus.publish({
          type: "thread.settled",
          busEventId: "arch-pending-1",
          occurredAt: IsoDateTime.make("2026-12-19T12:00:01.000Z"),
          sourceThreadId: sourceId,
          settledAt: IsoDateTime.make("2026-12-19T12:00:01.000Z"),
        });
        assert.strictEqual(recorder.dispatched.length, 0);

        // Archive subscriber BEFORE the 500ms timer expires.
        const archivedAt = DateTime.add(baseTime, { seconds: 2 });
        yield* sink.write({
          events: [
            {
              id: EventId.make("archive-sub-event"),
              type: "thread.archived",
              threadId: subscriberId,
              occurredAt: archivedAt,
              payload: { ...subscriberThread, archivedAt, updatedAt: archivedAt },
            },
          ],
        });
        yield* bus.drain;
        yield* TestClock.adjust(Duration.millis(1_000));
        yield* bus.drain;

        assert.strictEqual(recorder.dispatched.length, 0);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          OrchestrationEventBus.layer.pipe(
            Layer.provideMerge(makeBaseInfra()),
            Layer.provideMerge(recorder.layer),
            Layer.provide(
              Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
                coalesceWindowMs: 500,
                maxCoalesceWaitMs: 2_000,
                maxChainDepth: 5,
                pingPongWindowMs: 60_000,
                pingPongThreshold: 4,
              }),
            ),
          ),
        ),
      );
    },
  );
});

describe("OrchestrationEventBus parent run notice (#208)", () => {
  const parentId = ThreadId.make("notice-parent");
  const childId = ThreadId.make("notice-child");
  const ownerId = ThreadId.make("notice-owner");
  const peerId = ThreadId.make("notice-peer");
  const at = (seconds: number) => DateTime.add(baseTime, { seconds });

  const running = (
    id: string,
    ordinal: number,
    seconds: number,
    overrides: Partial<OrchestrationV2Run> = {},
  ): OrchestrationV2Run =>
    makeRun(childId, RunId.make(id), at(seconds), {
      ordinal,
      status: "running",
      userMessageId: MessageId.make(`m-${id}`),
      ...overrides,
    });
  const started = (run: OrchestrationV2Run) => runEvent(`${run.id}:created`, "run.created", run);
  const ended = (
    run: OrchestrationV2Run,
    seconds: number,
    status: "completed" | "failed" | "cancelled" | "interrupted" = "completed",
  ) =>
    runEvent(
      `${run.id}:${status}`,
      "run.updated",
      { ...run, status, completedAt: at(seconds) },
      at(seconds),
    );
  const message = (
    id: string,
    runId: RunId,
    seconds: number,
    from?: {
      readonly sender: ThreadId;
      readonly relation: "parent" | "peer";
      readonly notifyOnCompletion?: boolean;
    },
  ) =>
    messageUpdatedEvent(
      `message:${id}`,
      makeMessage(childId, MessageId.make(id), at(seconds), {
        role: "user",
        runId,
        ...(from === undefined
          ? {}
          : {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: from.sender,
              envelope: {
                origin: "inter_thread",
                relation: from.relation,
                senderThreadId: from.sender,
                ...(from.notifyOnCompletion === undefined
                  ? {}
                  : { notifyOnCompletion: from.notifyOnCompletion }),
              },
            }),
      }),
    );
  const fromParent = { sender: parentId, relation: "parent" } as const;
  // Start with a quiet request so the later send tests count only the requested run.
  const launchRun = running("r1", 1, 1);

  const withBus = <A, E>(
    body: (harness: {
      readonly write: (...events: ReadonlyArray<OrchestrationV2DomainEvent>) => Effect.Effect<void>;
      /** Stores a message under its own `deva_thread_send` command, as the dispatch does. */
      readonly send: (
        event: Extract<OrchestrationV2DomainEvent, { readonly type: "message.updated" }>,
      ) => Effect.Effect<void>;
      readonly flush: Effect.Effect<void>;
      readonly wakes: (threadId: ThreadId) => ReadonlyArray<string>;
      readonly addWait: (
        owner: ThreadId,
        waitId: string,
        wakeOnResolve: boolean,
        createdSeconds?: number,
      ) => Effect.Effect<void>;
      readonly waits: Effect.Effect<ReadonlyArray<Record<string, unknown>>>;
      readonly bus: OrchestrationEventBus.OrchestrationEventBus["Service"];
      readonly afterDrainRead: (effect: Effect.Effect<void>) => void;
      readonly failDispatch: (fail?: boolean) => void;
    }) => Effect.Effect<A, E, EventSink.EventSinkV2 | SqlClient.SqlClient>,
    pendingContinuations: ReadonlySet<string> = new Set(),
    quietFirstRequest = true,
  ) => {
    const recorder = makeRecordingOrchestrator(pendingContinuations);
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const sql = yield* SqlClient.SqlClient;
      yield* bus.start();
      const write = (...events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
        sink.write({ events }).pipe(Effect.asVoid, Effect.orDie);
      yield* write(
        threadCreatedEvent("notice-parent", makeThread(parentId, baseTime)),
        threadCreatedEvent(
          "notice-child",
          makeThread(childId, baseTime, { hierarchyParentThreadId: parentId }),
        ),
        threadCreatedEvent("notice-owner", makeThread(ownerId, baseTime)),
        threadCreatedEvent("notice-peer", makeThread(peerId, baseTime)),
        message(
          "m-r1",
          launchRun.id,
          1,
          quietFirstRequest ? { ...fromParent, notifyOnCompletion: false } : fromParent,
        ),
        started(launchRun),
      );
      const flush = Effect.gen(function* () {
        yield* bus.drain;
        yield* TestClock.adjust(Duration.seconds(365));
        yield* bus.drain;
      }).pipe(Effect.orDie);
      return yield* body({
        write,
        send: (event) =>
          sink
            .write({
              commandId: CommandId.make(event.payload.id.replace(/^message:/, "command:")),
              events: [event],
            })
            .pipe(Effect.asVoid, Effect.orDie),
        flush,
        bus,
        afterDrainRead: (effect) => {
          recorder.hooks.onContinuationCheck = effect;
        },
        failDispatch: (fail = true) => {
          recorder.hooks.failDispatch = fail;
        },
        wakes: (threadId) =>
          recorder.dispatched
            .filter((command) => command.threadId === threadId)
            .map((command) => command.text),
        addWait: (owner, waitId, wakeOnResolve, createdSeconds = 0) => {
          const iso = DateTime.formatIso(at(createdSeconds));
          return sql`
            INSERT INTO coordinator_wait_items (
              item_id, thread_id, project_id, label, kind, target_key, target_thread_id,
              target_url, summary, status, wake_on_resolve, resolution_summary,
              resolved_by_event_id, wake_status, wake_error, created_at, updated_at, resolved_at
            ) VALUES (
              ${waitId}, ${owner}, NULL, 'child', 'thread', ${`${childId}#${waitId}`}, ${childId},
              NULL, NULL, 'open', ${wakeOnResolve ? 1 : 0}, NULL,
              NULL, 'none', NULL, ${iso}, ${iso}, NULL
            )
          `.pipe(Effect.asVoid, Effect.orDie);
        },
        waits: sql<Record<string, unknown>>`
          SELECT item_id, status, wake_status FROM coordinator_wait_items ORDER BY item_id
        `.pipe(Effect.orDie),
      });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
        ),
      ),
    );
  };

  it.effect.each([
    "launch",
    "follow-up",
    "scheduled check",
    "unread",
    "still running",
    "nested worker",
  ] as const)(
    "counts only outstanding worker activity after a result is available (%s)",
    (scenario) =>
      withBus(
        ({ write, bus, wakes, flush }) =>
          Effect.gen(function* () {
            const later = scenario === "follow-up" || scenario === "scheduled check";
            const run = later ? running("later", 2, 3) : launchRun;
            if (later) {
              yield* write(
                ended(launchRun, 2),
                message("m-later", run.id, 3, scenario === "follow-up" ? fromParent : undefined),
                started(run),
              );
            }
            const worker = makeRun(peerId, RunId.make("worker"), at(4), { status: "running" });
            const messageId = MessageId.make("worker-answer");
            yield* write(
              {
                id: EventId.make("attach-worker"),
                threadId: peerId,
                type: "thread.metadata-updated",
                occurredAt: at(4),
                payload: makeThread(peerId, baseTime, { hierarchyParentThreadId: childId }),
              },
              started(worker),
              messageUpdatedEvent(
                "answer",
                makeMessage(peerId, messageId, at(5), { runId: worker.id, text: "Checked." }),
              ),
              ended(worker, 6),
            );
            yield* bus.drain;
            if (scenario !== "unread")
              yield* bus.acknowledgeChildRead(childId, peerId, [
                {
                  sourceThreadId: peerId,
                  runId: worker.id,
                  messageId,
                  itemId: TurnItemId.make("worker-answer"),
                  type: "assistant_message",
                  text: "Checked.",
                  textTruncated: false,
                },
              ]);
            if (scenario === "still running")
              yield* write(
                started(
                  makeRun(peerId, RunId.make("more"), at(7), { ordinal: 2, status: "running" }),
                ),
              );
            if (scenario === "nested worker")
              yield* write(
                {
                  id: EventId.make("nested"),
                  threadId: ownerId,
                  type: "thread.metadata-updated",
                  occurredAt: at(7),
                  payload: makeThread(ownerId, baseTime, { hierarchyParentThreadId: peerId }),
                },
                started(makeRun(ownerId, RunId.make("nested-work"), at(7), { status: "running" })),
              );
            yield* write(
              messageUpdatedEvent(
                "final",
                makeMessage(childId, MessageId.make("final"), at(8), {
                  runId: run.id,
                  text: "Verified.",
                }),
              ),
              ended(run, 9),
            );
            yield* bus.drain;
            yield* TestClock.adjust("2 seconds");
            if (scenario === "scheduled check") {
              assert.isEmpty(wakes(parentId));
              yield* TestClock.adjust("6 minutes");
            }
            if (
              scenario === "unread" ||
              scenario === "still running" ||
              scenario === "nested worker"
            ) {
              assert.isEmpty(wakes(parentId));
              yield* flush;
              assert.isEmpty(wakes(parentId));
              if (scenario === "unread") assert.lengthOf(wakes(childId), 1);
              return;
            }
            assert.deepEqual(wakes(parentId), [
              `[${makeThread(childId, baseTime).title}](deva-thread://v1/${childId}) completed.\n\nVerified.`,
            ]);
            yield* flush;
            yield* flush;
            assert.isEmpty(wakes(childId));
            assert.lengthOf(wakes(parentId), 1);
          }),
        new Set(),
        scenario === "follow-up" || scenario === "scheduled check",
      ),
  );

  it.effect("reports only the final answer after the last worker wakes the child", () =>
    withBus(
      ({ write, flush, wakes, bus }) =>
        Effect.gen(function* () {
          yield* bus.subscribe({
            subscriberThreadId: parentId,
            sourceThreadId: childId,
            eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
            oneShot: true,
            createdBy: `notify_on_completion:${parentId}`,
          });
          const worker = makeRun(peerId, RunId.make("worker"), at(1), { status: "running" });
          yield* write(
            {
              id: EventId.make("attach-worker"),
              threadId: peerId,
              type: "thread.metadata-updated",
              occurredAt: at(1),
              payload: makeThread(peerId, baseTime, { hierarchyParentThreadId: childId }),
            },
            started(worker),
            ended(launchRun, 2),
          );
          yield* flush;
          assert.deepEqual(wakes(parentId), []);
          yield* write(ended(worker, 70));
          yield* bus.drain;
          yield* TestClock.adjust("180 seconds");
          yield* bus.drain;
          assert.lengthOf(wakes(childId), 1);
          assert.deepEqual(wakes(parentId), []);
          const final = running("final", 2, 125);
          yield* write(
            messageUpdatedEvent(
              "final-opener",
              makeMessage(childId, MessageId.make("m-final"), at(125), {
                runId: final.id,
                role: "user",
                createdBy: "agent",
                creationSource: "server",
                envelope: {
                  origin: "system_event",
                  eventType: "thread.run_completed",
                  sourceId: peerId,
                  summary: "Review completed.",
                },
              }),
            ),
            started(final),
            messageUpdatedEvent(
              "answer",
              makeMessage(childId, MessageId.make("answer"), at(126), {
                runId: final.id,
                text: "All checks pass.",
              }),
            ),
            ended(final, 127),
          );
          yield* bus.drain;
          yield* TestClock.adjust("3 minutes");
          yield* bus.drain;
          assert.deepEqual(wakes(parentId), [
            `[${makeThread(childId, baseTime).title}](deva-thread://v1/${childId}) completed.\n\nAll checks pass.`,
          ]);
        }),
      new Set(),
      false,
    ),
  );

  it.effect.each([
    "new answer",
    "silent worker",
    "no wait",
    "quiet send",
    "read reply",
    "later wait",
  ] as const)("answers a question while workers run and reports rest once with %s", (scenario) =>
    withBus(
      ({ write, wakes, flush, bus, addWait, waits }) =>
        Effect.gen(function* () {
          const worker = makeRun(peerId, RunId.make("ongoing"), at(1), { status: "running" });
          yield* write(
            {
              id: EventId.make("worker-busy"),
              type: "thread.metadata-updated",
              threadId: peerId,
              occurredAt: at(1),
              payload: makeThread(peerId, baseTime, { hierarchyParentThreadId: childId }),
            },
            ...(scenario === "new answer"
              ? []
              : [
                  messageUpdatedEvent(
                    "quiet-worker",
                    makeMessage(peerId, worker.userMessageId!, at(1), {
                      role: "user",
                      runId: worker.id,
                      createdBy: "agent",
                      creationSource: "mcp",
                      senderThreadId: childId,
                      envelope: {
                        origin: "inter_thread",
                        relation: "parent",
                        senderThreadId: childId,
                        notifyOnCompletion: false,
                      },
                    }),
                  ),
                ]),
            started(worker),
            ended(launchRun, 2),
          );
          yield* flush;
          assert.isEmpty(wakes(parentId));
          if (scenario !== "no wait" && scenario !== "later wait")
            yield* addWait(parentId, "work-finished", true, 3);
          const question = running("status", 2, 4);
          yield* write(
            message("m-status", question.id, 4, fromParent),
            started(question),
            messageUpdatedEvent(
              "progress",
              makeMessage(childId, MessageId.make("progress"), at(5), {
                runId: question.id,
                text: "The tests are running.",
              }),
            ),
            ended(question, 6),
          );
          yield* bus.drain;
          yield* TestClock.adjust("2 seconds");
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "replied.");
          assert.include(wakes(parentId)[0], "The tests are running.");
          if (scenario === "later wait") yield* addWait(parentId, "work-finished", true, 7);
          if (scenario === "quiet send") {
            const quiet = running("quiet", 3, 7);
            yield* write(
              message("m-quiet", quiet.id, 7, { ...fromParent, notifyOnCompletion: false }),
              started(quiet),
              ended(quiet, 8),
            );
          }
          if (scenario === "read reply") {
            yield* bus.acknowledgeChildRead(parentId, childId, [
              {
                sourceThreadId: childId,
                runId: question.id,
                messageId: MessageId.make("progress"),
                itemId: TurnItemId.make("progress"),
                type: "assistant_message",
                text: "The tests are running.",
                textTruncated: false,
              },
            ]);
          }
          yield* flush;
          if (scenario !== "no wait") assert.equal((yield* waits)[0]?.status, "open");
          assert.lengthOf(wakes(parentId), 1);
          yield* write(ended(worker, 9));
          yield* bus.drain;
          yield* TestClock.adjust("3 minutes");
          if (scenario !== "new answer") {
            assert.isEmpty(wakes(childId));
            yield* flush;
            yield* flush;
            assert.lengthOf(wakes(parentId), 2);
            assert.equal(
              wakes(parentId)[1],
              `[${makeThread(childId, baseTime).title}](deva-thread://v1/${childId}) is now idle.`,
            );
            if (scenario !== "no wait") assert.equal((yield* waits)[0]?.status, "resolved");
            return;
          }
          assert.lengthOf(wakes(childId), 1);
          const done = running("done", 3, 10);
          yield* write(
            started(done),
            messageUpdatedEvent(
              "done",
              makeMessage(childId, MessageId.make("done"), at(11), {
                runId: done.id,
                text: "All tests passed.",
              }),
            ),
            ended(done, 12),
          );
          yield* flush;
          assert.lengthOf(wakes(parentId), 2);
          assert.include(wakes(parentId)[1], "All tests passed.");
          assert.equal((yield* waits)[0]?.status, "resolved");
        }),
      new Set(),
      false,
    ),
  );

  it.effect("remembers work that ended between a direct report and the child run end", () =>
    withBus(
      ({ write, send, wakes, flush }) =>
        Effect.gen(function* () {
          const peer = makeThread(peerId, baseTime, { hierarchyParentThreadId: childId });
          const worker = makeRun(peerId, RunId.make("worker"), at(2), { status: "running" });
          yield* write(
            {
              id: EventId.make("attach"),
              type: "thread.metadata-updated",
              threadId: peerId,
              occurredAt: at(2),
              payload: peer,
            },
            started(worker),
          );
          yield* send(report("progress", 3));
          yield* write(
            ended(worker, 4),
            { ...settledEvent("settle", peer, at(5)), settledByThreadId: childId },
            ended(launchRun, 6),
          );
          yield* flush;
          assert.isEmpty(wakes(childId));
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "is now idle.");
        }),
      new Set(),
      false,
    ),
  );

  // Enumerate the cross product of these event orders with CHILD_RESULT_ORDERS=all.
  // Each order gets a fresh database, clock and recording orchestrator.
  it.effect.each(
    (["busy", "free before sweep", "idle"] as const).flatMap((parent) =>
      (["launch", "read", "question"] as const).map((action) => ({ parent, action })),
    ),
  )("checks result order with parent $parent and $action", ({ parent, action }) =>
    withBus(
      ({ bus, write, wakes, flush }) =>
        Effect.gen(function* () {
          const active = parentRun("working", 1);
          const busy = parent !== "idle";
          if (busy) yield* write(started(active));
          yield* TestClock.adjust("1 minute");
          if (action === "question")
            yield* write(message("question", launchRun.id, 60, fromParent));
          const answer = makeMessage(childId, MessageId.make("answer"), at(61), {
            runId: launchRun.id,
            text: "Build passed.",
          });
          yield* write(messageUpdatedEvent("answer", answer), ended(launchRun, 62));
          yield* bus.drain;
          yield* TestClock.adjust("3 seconds");
          const immediate = !busy || action === "question";
          assert.lengthOf(wakes(parentId), immediate ? 1 : 0);
          if (action === "read")
            yield* bus.acknowledgeChildRead(parentId, childId, [
              {
                sourceThreadId: childId,
                runId: answer.runId,
                messageId: answer.id,
                itemId: TurnItemId.make("answer"),
                type: "assistant_message",
                text: answer.text,
                textTruncated: false,
              },
            ]);
          if (parent === "free before sweep") yield* write(ended(active, 64));
          yield* bus.drain;
          yield* TestClock.adjust("2 minutes");
          const result = wakes(parentId);
          assert.lengthOf(result, busy && action === "read" ? 0 : 1);
          if (result.length) assert.include(result[0]!, "completed.\n\nBuild passed.");
          yield* flush;
          assert.deepEqual(wakes(parentId), result);
        }),
      new Set(),
      false,
    ),
  );

  const resultOrders = function* () {
    for (const row of [
      { via: "direct report", idle: 1, busy: 1, drained: 2 },
      { via: "full read", idle: 0, busy: 0, drained: 1 },
      { via: "automatic reply", idle: 1, busy: 1, drained: 2 },
      { via: "ok after reply", idle: 2, busy: 2, drained: 3 },
      { via: "quiet send after reply", idle: 1, busy: 1, drained: 2 },
    ] as const) {
      for (const worker of ["none", "quiet"] as const) {
        yield {
          ...row,
          worker,
          wait: row.via !== "ok after reply",
          steer: "none",
          quota: "none",
          finish: "normal",
        } as const;
      }
      if (row.via === "automatic reply") {
        for (const next of [
          "ok",
          "thanks",
          "request",
          "person",
          "worker",
          "quiet",
          "broadcast",
          "compact",
        ] as const)
          for (const gap of [0, 90, 365] as const)
            for (const hold of [false, true]) {
              if (process.env.CHILD_RESULT_ORDERS === "all" || (gap === 0 && !hold))
                yield {
                  ...row,
                  worker: "wake",
                  wait: false,
                  steer: "none",
                  quota: "none",
                  finish: "next",
                  next,
                  gap,
                  hold,
                } as const;
            }
      }
      for (const steer of ["none", "quiet", "ok", "request", "broadcast"] as const)
        for (const quota of ["none", "before", "after"] as const)
          for (const finish of ["normal", "report", "read", "settle"] as const)
            for (const wait of [false, true]) {
              if (
                process.env.CHILD_RESULT_ORDERS === "all" ||
                (row.via === "automatic reply" &&
                  ((quota === "none" &&
                    finish === "normal" &&
                    (steer === "ok" || steer === "quiet")) ||
                    (quota === "before" && steer === "request" && finish === "report" && wait) ||
                    (quota === "after" && steer === "broadcast" && finish === "read" && !wait) ||
                    (quota === "none" && steer === "none" && finish === "settle" && !wait)))
              )
                yield { ...row, worker: "wake", wait, steer, quota, finish } as const;
            }
    }
  };

  const cases = [...resultOrders()].map((order) => ({
    ...order,
    timing:
      order.finish === "next" ? ` / ${order.next} after ${order.gap}s, hold=${order.hold}` : "",
  }));
  it.effect.each(cases)(
    "checks result order $via / $worker / steer=$steer / quota=$quota / $finish / wait=$wait$timing",
    (order) => {
      const { via, idle, busy, drained, worker, wait, steer, quota, finish } = order;
      return withBus(
        ({ write, send, wakes, flush, bus, addWait, waits }) =>
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const heard: string[] = [];
            const notices = () => wakes(parentId);
            const direct = Effect.fnUntraced(function* (text: string, second: number) {
              const sent = report(String(second), second);
              yield* send({ ...sent, payload: { ...sent.payload, text } });
              heard.push(text);
            });
            const read = Effect.fnUntraced(function* (answer: ReturnType<typeof makeMessage>) {
              yield* bus.acknowledgeChildRead(parentId, childId, [
                {
                  sourceThreadId: childId,
                  runId: answer.runId,
                  messageId: answer.id,
                  itemId: TurnItemId.make(answer.id),
                  type: "assistant_message",
                  text: answer.text,
                  textTruncated: false,
                },
              ]);
              heard.push(answer.text);
            });
            const job = makeRun(peerId, RunId.make("job"), at(1), { status: "running" });
            if (worker !== "none") {
              yield* write(
                {
                  id: EventId.make("attach"),
                  type: "thread.metadata-updated",
                  threadId: peerId,
                  occurredAt: at(1),
                  payload: makeThread(peerId, baseTime, { hierarchyParentThreadId: childId }),
                },
                messageUpdatedEvent(
                  "job",
                  makeMessage(peerId, job.userMessageId!, at(1), {
                    role: "user",
                    runId: job.id,
                    createdBy: "agent",
                    creationSource: "mcp",
                    senderThreadId: childId,
                    envelope: {
                      origin: "inter_thread",
                      relation: "parent",
                      senderThreadId: childId,
                      notifyOnCompletion: worker === "wake",
                    },
                  }),
                ),
                started(job),
              );
            }
            const run = via === "full read" ? launchRun : running("question", 2, 3);
            if (run !== launchRun)
              yield* write(
                ended(launchRun, 2),
                message("m-question", run.id, 3, fromParent),
                started(run),
              );
            if (wait) yield* addWait(parentId, "finish", true, 3);
            const answer = makeMessage(childId, MessageId.make("answer"), at(4), {
              runId: run.id,
              text: "Status update.",
            });
            yield* write(messageUpdatedEvent("answer", answer));
            if (via === "direct report") yield* direct(answer.text, 5);
            yield* write(ended(run, 6));
            yield* bus.drain;
            if (via === "full read") yield* read(answer);
            yield* TestClock.adjust("2 seconds");

            // Simulate the parent receiving the bus command before it sends an acknowledgement.
            if (notices().length) {
              const [delivery] = yield* sql<{ id: string }>`
                SELECT batch_command_id AS id FROM orchestration_v2_event_deliveries
                WHERE source_thread_id = ${childId} AND subscriber_thread_id = ${parentId}
              `;
              const wakeId = MessageId.make(delivery!.id.replace(/^server:/, "message:"));
              const reply = parentRun("reply", 7, { userMessageId: wakeId });
              yield* write(
                started(reply),
                messageUpdatedEvent(
                  "reply",
                  makeMessage(parentId, wakeId, at(7), {
                    role: "user",
                    runId: reply.id,
                    createdBy: "agent",
                    creationSource: "server",
                  }),
                ),
              );
            }
            if (via === "ok after reply" || via === "quiet send after reply") {
              const ack = running("ack", 3, 8);
              const opener = message("m-ack", ack.id, 8, {
                ...fromParent,
                notifyOnCompletion: via === "ok after reply",
              });
              yield* write(
                {
                  ...opener,
                  payload: { ...opener.payload, text: via === "ok after reply" ? "ok" : "Wait." },
                },
                started(ack),
                messageUpdatedEvent(
                  "ack-answer",
                  makeMessage(childId, MessageId.make("ack-answer"), at(8.5), {
                    runId: ack.id,
                    text: "Second answer.",
                  }),
                ),
                ended(ack, 9),
              );
            }
            yield* flush;
            const count = () => notices().length + Number(via === "direct report");
            assert.equal(count(), worker === "none" ? idle : busy);
            assert.include([...heard, ...notices()].join("\n"), answer.text);
            if (via === "ok after reply") assert.include(notices().at(-1)!, "Second answer.");
            if (worker === "none") {
              if (notices().length) assert.include(notices()[0], "completed.");
              if (wait) assert.equal((yield* waits)[0]?.status, "resolved");
              return;
            }
            if (wait) assert.equal((yield* waits)[0]?.status, "open");
            if (notices().length) assert.include(notices()[0], "replied.");
            yield* write(ended(job, 10));
            yield* bus.drain;
            if (worker === "quiet") {
              yield* flush;
              yield* flush;
              assert.isEmpty(wakes(childId));
              assert.equal(count(), drained);
              assert.include(notices().at(-1)!, "is now idle.");
              if (wait) assert.equal((yield* waits)[0]?.status, "resolved");
              return;
            }

            yield* TestClock.adjust("2 seconds");
            assert.lengthOf(wakes(childId), 1);
            assert.equal(count(), busy);
            let turn = running("wake", 4, 11);
            yield* write(
              messageUpdatedEvent(
                "wake",
                makeMessage(childId, turn.userMessageId!, at(11), {
                  role: "user",
                  runId: turn.id,
                  createdBy: "agent",
                  creationSource: "server",
                  envelope: {
                    origin: "system_event",
                    eventType: "thread.run_completed",
                    sourceId: peerId,
                    summary: "Review completed.",
                  },
                }),
              ),
              started(turn),
            );
            const pause = Effect.fnUntraced(function* (second: number) {
              yield* write(ended(turn, second, "failed"), {
                id: EventId.make("pause"),
                type: "thread.metadata-updated",
                threadId: childId,
                occurredAt: at(second),
                payload: makeThread(childId, baseTime, {
                  hierarchyParentThreadId: parentId,
                  limitRecovery: {
                    runId: turn.id,
                    autoResume: true,
                    resetAt: IsoDateTime.make(DateTime.formatIso(at(18000))),
                  },
                }),
              });
              yield* flush;
              assert.equal(count(), busy + 1);
              assert.include(notices().at(-1)!, "paused for quota.");
              if (wait) assert.equal((yield* waits)[0]?.status, "open");
              turn = running("resume", 5, second + 1, { usageLimitContinuationOfRunId: turn.id });
              yield* write(started(turn));
            });
            if (quota === "before") yield* pause(12);
            if (steer !== "none") {
              const sent = message("steer", turn.id, 14, {
                ...fromParent,
                notifyOnCompletion: steer !== "quiet",
              });
              yield* write({
                ...sent,
                payload: {
                  ...sent.payload,
                  text: steer === "ok" ? "ok" : "Check the result.",
                  ...(steer === "broadcast"
                    ? {
                        envelope: {
                          origin: "inter_thread" as const,
                          relation: "parent_broadcast" as const,
                          senderThreadId: parentId,
                          broadcastId: "batch",
                        },
                      }
                    : {}),
                },
              });
            }
            if (quota === "after") yield* pause(15);
            const final = makeMessage(childId, MessageId.make("final"), at(17), {
              runId: turn.id,
              text: "Review passed.",
            });
            const before = notices().length;
            const known = heard.length;
            yield* write(messageUpdatedEvent("final", final));
            const end =
              (DateTime.toEpochMillis(yield* DateTime.now) - DateTime.toEpochMillis(baseTime)) /
              1000;
            if (finish === "report") yield* direct(final.text, end - 1);
            yield* write(ended(turn, end));
            if (order.finish === "next") {
              const { next, gap, hold } = order;
              yield* bus.drain;
              if (gap) yield* TestClock.adjust(Duration.seconds(gap));
              const first = notices().slice(before);
              assert.lengthOf(first, gap === 365 ? 1 : 0);
              if (first.length) {
                assert.include(first[0], "completed.");
                assert.include(first[0], final.text);
              }
              const start = end + gap;
              const later = running("next", 6, start);
              const sent = message("m-next", later.id, start, {
                ...fromParent,
                notifyOnCompletion: next !== "quiet",
              });
              const base = { role: "user", runId: later.id } as const;
              const payload =
                next === "person"
                  ? makeMessage(childId, later.userMessageId!, at(start), {
                      ...base,
                      createdBy: "user",
                    })
                  : next === "worker" || next === "compact"
                    ? makeMessage(childId, later.userMessageId!, at(start), {
                        ...base,
                        createdBy: "agent",
                        creationSource: "server",
                        ...(next === "compact"
                          ? { text: "/compact", idleCompaction: "beforeCacheExpires" as const }
                          : {
                              envelope: {
                                origin: "system_event" as const,
                                eventType: "thread.run_completed",
                                sourceId: peerId,
                                summary: "Done.",
                              },
                            }),
                      })
                    : {
                        ...sent.payload,
                        text:
                          next === "ok" ? "ok" : next === "thanks" ? "Thank you!" : "Next step.",
                        ...(next === "broadcast"
                          ? {
                              envelope: {
                                origin: "inter_thread" as const,
                                relation: "parent_broadcast" as const,
                                senderThreadId: parentId,
                                broadcastId: "announcement",
                              },
                            }
                          : {}),
                      };
              yield* write({ ...sent, payload }, started(later));
              if (hold) yield* flush;
              assert.deepEqual(notices().slice(before), first);
              const done = start + (hold ? 365 : 0);
              const latest = makeMessage(childId, MessageId.make("latest"), at(done), {
                runId: later.id,
                text: "Latest answer.",
              });
              yield* write(messageUpdatedEvent("latest", latest), ended(later, done));
              yield* flush;
              yield* flush;
              const silent = next === "quiet" || next === "compact" || next === "broadcast";
              const last = notices().slice(before);
              assert.lengthOf(last, silent ? 1 : first.length + 1);
              assert.include(last.at(-1)!, "completed.");
              assert.include(last.at(-1)!, silent ? final.text : latest.text);
              return;
            }
            if (finish === "read") yield* read(final);
            if (finish === "settle")
              yield* write({
                ...settledEvent(
                  "settle",
                  makeThread(childId, baseTime, { hierarchyParentThreadId: parentId }),
                  at(end),
                ),
                settledByThreadId: parentId,
              });
            yield* flush;
            yield* flush;
            const delivered = notices().slice(before);
            assert.isAtMost(delivered.length + Number(finish === "report"), 1);
            if (delivered.length) assert.include(delivered[0], "completed.");
            if (finish !== "settle")
              assert.include([...heard.slice(known), ...delivered].join("\n"), final.text);
            if (wait) assert.equal((yield* waits)[0]?.status, "resolved");
          }),
        new Set(),
        true,
      );
    },
  );

  it.effect("batches siblings and answers a later thank you like any request", () =>
    withBus(
      ({ write, flush, wakes, addWait }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* addWait(childId, "external", false);
          yield* sql`UPDATE coordinator_wait_items SET kind = 'external', label = 'the merge' WHERE item_id = 'external'`;
          const sibling = makeRun(peerId, RunId.make("review"), at(1), { status: "running" });
          yield* write(
            {
              id: EventId.make("attach-review"),
              threadId: peerId,
              type: "thread.metadata-updated",
              occurredAt: at(1),
              payload: makeThread(peerId, baseTime, {
                hierarchyParentThreadId: parentId,
                title: "Review",
              }),
            },
            started(sibling),
            ended(sibling, 2, "failed"),
            ended(launchRun, 3),
          );
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "Waiting for the merge");
          assert.include(wakes(parentId)[0], `(deva-thread://v1/${childId})`);
          assert.include(wakes(parentId)[0], `[Review](deva-thread://v1/${peerId}) failed.`);
          assert.include(wakes(parentId)[0], "completed.");
          const [batch] = yield* sql<{ id: string }>`
          SELECT batch_command_id AS id FROM orchestration_v2_event_deliveries
          WHERE subscriber_thread_id = ${parentId} AND source_thread_id = ${childId}
        `;
          const wakeId = MessageId.make(batch!.id.replace(/^server:/, "message:"));
          const reply = parentRun("ack", 61, { userMessageId: wakeId });
          const thanks = running("thanks", 2, 66);
          const send = message("m-thanks", thanks.id, 66, fromParent);
          yield* write(
            started(reply),
            messageUpdatedEvent(
              "batch",
              makeMessage(parentId, wakeId, at(61), {
                runId: reply.id,
                role: "user",
                createdBy: "agent",
                creationSource: "server",
              }),
            ),
            { ...send, payload: { ...send.payload, text: "Thank you!" } },
            started(thanks),
            ended(thanks, 68),
          );
          yield* flush;
          assert.lengthOf(wakes(parentId), 2);
          assert.include(wakes(parentId)[1], "completed.");
        }),
      new Set(),
      false,
    ),
  );

  it.effect.each([
    { kind: "broadcast", steer: "none", pending: true },
    { kind: "quiet", steer: "none", pending: true },
    { kind: "compact", steer: "none", pending: true },
    { kind: "broadcast", steer: "parent", pending: true },
    { kind: "broadcast", steer: "parent", pending: false },
    { kind: "quiet", steer: "parent", pending: true },
    { kind: "quiet", steer: "person", pending: true },
    { kind: "broadcast", steer: "person", pending: true },
  ] as const)(
    "selects the right answer after $kind with $steer steering and pending=$pending",
    ({ kind, steer, pending }) =>
      withBus(({ write, wakes, flush, bus }) =>
        Effect.gen(function* () {
          const work = running("worker-answer", 2, 3);
          const silent = running("silent", 3, 6);
          yield* write(ended(launchRun, 2));
          if (!pending) yield* flush;
          else
            yield* write(
              message("m-worker-answer", work.id, 3),
              started(work),
              messageUpdatedEvent(
                "prior",
                makeMessage(childId, MessageId.make("prior"), at(4), {
                  runId: work.id,
                  text: "Report owed.",
                }),
              ),
              ended(work, 5),
            );
          yield* bus.drain;
          const quiet = message("m-silent", silent.id, 6, {
            ...fromParent,
            notifyOnCompletion: false,
          });
          const opener =
            kind === "quiet"
              ? quiet
              : messageUpdatedEvent(
                  "silent-opener",
                  makeMessage(childId, MessageId.make("m-silent"), at(6), {
                    role: "user",
                    runId: silent.id,
                    createdBy: "agent",
                    ...(kind === "compact"
                      ? {
                          creationSource: "server" as const,
                          text: "/compact",
                          idleCompaction: "beforeCacheExpires" as const,
                        }
                      : {
                          creationSource: "mcp" as const,
                          senderThreadId: parentId,
                          envelope: {
                            origin: "inter_thread" as const,
                            senderThreadId: parentId,
                            relation: "parent_broadcast" as const,
                            broadcastId: "announcement",
                          },
                        }),
                  }),
                );
          yield* write(opener, started(silent));
          if (steer !== "none")
            yield* write(
              message("steer", silent.id, 7, steer === "parent" ? fromParent : undefined),
              messageUpdatedEvent(
                "steered-answer",
                makeMessage(childId, MessageId.make("steered-answer"), at(8), {
                  runId: silent.id,
                  text: "Steered answer.",
                }),
              ),
            );
          yield* write(ended(silent, 9));
          yield* bus.drain;
          yield* TestClock.adjust("2 seconds");
          if (steer === "parent") assert.lengthOf(wakes(parentId), 1);
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], steer === "none" ? "Report owed." : "Steered answer.");
        }),
      ),
  );

  it.effect("retries a failed result dispatch once the parent can receive it", () =>
    withBus(
      ({ write, wakes, bus, failDispatch }) =>
        Effect.gen(function* () {
          failDispatch();
          yield* write(ended(launchRun, 2));
          yield* bus.drain;
          yield* TestClock.adjust("2 seconds");
          assert.isEmpty(wakes(parentId));
          const sql = yield* SqlClient.SqlClient;
          const command = sql<{
            id: string;
          }>`SELECT batch_command_id AS id FROM orchestration_v2_event_deliveries WHERE subscriber_thread_id = ${parentId}`;
          const [first] = yield* command;
          yield* TestClock.adjust("4 minutes");
          assert.deepEqual(yield* command, [first!]);
          yield* sql`INSERT INTO orchestration_command_receipts(command_id,aggregate_kind,aggregate_id,accepted_at,result_sequence,status,error)
            VALUES(${first!.id},'thread',${parentId},${DateTime.formatIso(baseTime)},1,'rejected','refused')`;
          yield* TestClock.adjust("4 minutes");
          failDispatch(false);
          yield* TestClock.adjust("6 minutes");
          assert.lengthOf(wakes(parentId), 1);
          assert.notEqual((yield* command)[0]?.id, first!.id);
        }),
      new Set(),
      false,
    ),
  );

  it.effect("answers a direct request immediately for ten successive rounds of work", () =>
    withBus(
      ({ write, wakes, bus }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          let childRun = launchRun;
          for (let round = 1; round <= 10; round++) {
            yield* write(ended(childRun, round * 2));
            yield* bus.drain;
            yield* TestClock.adjust("2 seconds");
            assert.lengthOf(wakes(parentId), round);
            const [batch] = yield* sql<{ id: string }>`
          SELECT batch_command_id AS id FROM orchestration_v2_event_deliveries
          WHERE source_thread_id = ${childId} AND subscriber_thread_id = ${parentId}
            AND json_extract(payload_json,'$.runId') = ${childRun.id}`;
            if (round === 10) break;
            const wakeId = MessageId.make(batch!.id.replace(/^server:/, "message:"));
            const reply = parentRun(`reply-${round}`, round * 2, {
              userMessageId: wakeId,
              ordinal: round,
            });
            childRun = running(`task-${round}`, round + 1, round * 2 + 1);
            yield* write(
              started(reply),
              messageUpdatedEvent(
                `batch-${round}`,
                makeMessage(parentId, wakeId, at(round * 2), {
                  runId: reply.id,
                  role: "user",
                  createdBy: "agent",
                  creationSource: "server",
                }),
              ),
              message(`m-${childRun.id}`, childRun.id, round * 2 + 1, fromParent),
              started(childRun),
              ended(reply, round * 2 + 1),
            );
          }
        }),
      new Set(),
      false,
    ),
  );

  it.effect.each(["read", "partial", "settle"] as const)(
    "checks whether the parent already knows the delayed result after %s",
    (action) =>
      withBus(({ write, flush, wakes, bus }) =>
        Effect.gen(function* () {
          const run = running("read", 2, 3);
          const messageId = MessageId.make("final-answer");
          yield* write(
            ended(launchRun, 2),
            message("m-read", run.id, 3),
            started(run),
            messageUpdatedEvent(
              "answer",
              makeMessage(childId, messageId, at(4), { runId: run.id, text: "Done" }),
            ),
            ended(run, 5),
          );
          yield* bus.drain;
          const item = {
            sourceThreadId: childId,
            runId: run.id,
            messageId,
            itemId: TurnItemId.make("answer"),
            type: "assistant_message",
            text: "Done",
            textTruncated: false,
          };
          yield* bus.acknowledgeChildRead(peerId, childId, [item]);
          yield* bus.acknowledgeChildRead(parentId, childId, [
            { ...item, messageId: MessageId.make("old") },
          ]);
          if (action === "settle") {
            yield* write({
              id: EventId.make("settled"),
              type: "thread.settled",
              threadId: childId,
              settledByThreadId: parentId,
              occurredAt: at(6),
              payload: makeThread(childId, baseTime, {
                hierarchyParentThreadId: parentId,
                settledAt: at(6),
                settledOverride: "settled",
              }),
            });
          } else {
            yield* bus.acknowledgeChildRead(parentId, childId, [
              { ...item, textTruncated: action === "partial" },
            ]);
          }
          yield* flush;
          assert.lengthOf(wakes(parentId), action === "partial" ? 1 : 0);
        }),
      ),
  );

  it.effect("reports long snoozes and schedules after three minutes with a bounded answer", () =>
    withBus(
      ({ write, bus, wakes }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`INSERT INTO scheduled_tasks(task_id,title,prompt,enabled,schedule_json,project_id,thread_id,workspace_strategy_json,model_selection_json,runtime_mode,interaction_mode,created_by,creation_source,created_at,updated_at,last_run_status,run_count)
      VALUES('timer','Check again','',1,'{}','app',${childId},'{}','{}','auto','default','user','web','a','a','idle',0)`;
          yield* write(
            messageUpdatedEvent(
              "answer",
              makeMessage(childId, MessageId.make("answer"), at(2), {
                runId: launchRun.id,
                text: "a".repeat(63800),
              }),
            ),
            ended(launchRun, 3),
            {
              type: "thread.snoozed",
              threadId: childId,
              id: EventId.make("sleep"),
              occurredAt: at(4),
              payload: makeThread(childId, baseTime, {
                hierarchyParentThreadId: parentId,
                snoozedUntil: DateTime.makeUnsafe("9999-01-01T00:00:00Z"),
                snoozedAt: at(4),
              }),
            },
          );
          yield* bus.drain;
          yield* TestClock.adjust("180 seconds");
          assert.isEmpty(wakes(parentId));
          yield* TestClock.adjust("185 seconds");
          assert.lengthOf(wakes(parentId), 1);
          const text = wakes(parentId)[0]!;
          assert.include(text, "Scheduled: Check again");
          assert.include(text, "Snoozed until 9999");
          assert.include(text, "Open the child for the full answer.");
          assert.isBelow(text.length, 2000);
        }),
      new Set(),
      false,
    ),
  );

  it.effect("keeps the last answer of a conversation after the person pauses", () =>
    withBus(({ write, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        for (const seconds of [3, 70]) {
          const run = running(`chat-${seconds}`, seconds, seconds);
          yield* write(
            message(`m-${run.id}`, run.id, seconds),
            started(run),
            messageUpdatedEvent(
              `answer-${seconds}`,
              makeMessage(childId, MessageId.make(`answer-${seconds}`), at(seconds + 1), {
                runId: run.id,
                text: `Answer ${seconds}`,
              }),
            ),
            ended(run, seconds + 2),
          );
          yield* TestClock.adjust("65 seconds");
          assert.isEmpty(wakes(parentId));
        }
        yield* TestClock.adjust("4 minutes");
        assert.lengthOf(wakes(parentId), 1);
        assert.include(wakes(parentId)[0], "Answer 70");
      }),
    ),
  );

  it.effect("reports a weekly limit without automatic resume", () =>
    withBus(
      ({ write, wakes, flush }) =>
        Effect.gen(function* () {
          const resetAt = DateTime.formatIso(at(604800));
          yield* write(
            turnItemUpdatedEvent("quota", {
              ...runItem(launchRun, 2),
              nodeId: null,
              id: TurnItemId.make("quota"),
              type: "error",
              status: "failed",
              title: "Limit",
              completedAt: at(2),
              failure: {
                class: "usage_limit",
                message: "Quota reached.",
                code: null,
                retryable: null,
                resetAt,
              },
            }),
            ended(launchRun, 2, "failed"),
          );
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], resetAt);
        }),
      new Set(),
      false,
    ),
  );

  it.effect("holds a limit with no reset while an applied reroute can resume the run", () =>
    withBus(
      ({ write, wakes, flush }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const fallback = ProviderInstanceId.make("fallback");
          const child = makeThread(childId, baseTime, {
            hierarchyParentThreadId: parentId,
            providerInstanceId: fallback,
            modelSelection: { ...launchRun.modelSelection, instanceId: fallback },
          });
          yield* sql`INSERT INTO priority_quota_reroute_events(event_id,thread_id,run_id,from_provider_instance_id,to_provider_instance_id,to_model,quota_kind,mode,status,reason,created_at)
        VALUES(${`quota:${childId}:${launchRun.id}`},${childId},${launchRun.id},${launchRun.providerInstanceId},${fallback},${child.modelSelection.model},'limit','auto','applied','test',${DateTime.formatIso(at(2))})`;
          yield* write(
            turnItemUpdatedEvent("quota", {
              ...runItem(launchRun, 2),
              nodeId: null,
              id: TurnItemId.make("quota"),
              type: "error",
              status: "failed",
              title: "Limit",
              completedAt: at(2),
              failure: {
                class: "usage_limit",
                message: "Quota reached.",
                code: null,
                retryable: null,
              },
            }),
            ended(launchRun, 2, "failed"),
            {
              id: EventId.make("reroute"),
              threadId: childId,
              type: "thread.metadata-updated",
              occurredAt: at(2),
              payload: child,
            },
          );
          yield* flush;
          assert.isEmpty(wakes(parentId));
          const resumed = running("rerouted", 2, 10, {
            providerInstanceId: fallback,
            modelSelection: child.modelSelection,
            usageLimitContinuationOfRunId: launchRun.id,
          });
          yield* write(started(resumed), ended(resumed, 11));
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "completed.");
        }),
      new Set(),
      false,
    ),
  );

  it.effect("reports one long quota pause before the final answer, keeping the wait open", () =>
    withBus(
      ({ write, wakes, flush, bus, addWait, waits }) =>
        Effect.gen(function* () {
          const resetAt = IsoDateTime.make(DateTime.formatIso(at(18000)));
          yield* addWait(parentId, "finish", true);
          yield* write(ended(launchRun, 2, "failed"), {
            id: EventId.make("long-pause"),
            type: "thread.metadata-updated",
            threadId: childId,
            occurredAt: at(2),
            payload: makeThread(childId, baseTime, {
              hierarchyParentThreadId: parentId,
              limitRecovery: { runId: launchRun.id, autoResume: true, resetAt },
            }),
          });
          yield* bus.drain;
          yield* TestClock.adjust("2 minutes");
          assert.isEmpty(wakes(parentId));
          yield* flush;
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "paused for quota.");
          assert.include(wakes(parentId)[0], resetAt);
          assert.equal((yield* waits)[0]?.status, "open");
          const run = running("resumed-after-pause", 2, 1000, {
            usageLimitContinuationOfRunId: launchRun.id,
          });
          yield* write(started(run), ended(run, 1002));
          yield* flush;
          assert.lengthOf(wakes(parentId), 2);
          assert.include(wakes(parentId)[1], "completed.");
          assert.equal((yield* waits)[0]?.status, "resolved");
        }),
      new Set(),
      false,
    ),
  );

  it.effect("waits for a quota continuation and reports the resumed run", () =>
    withBus(
      ({ write, flush, wakes }) =>
        Effect.gen(function* () {
          const child = makeThread(childId, baseTime, { hierarchyParentThreadId: parentId });
          yield* write(ended(launchRun, 2, "failed"), {
            id: EventId.make("hold"),
            threadId: childId,
            type: "thread.metadata-updated",
            occurredAt: at(2),
            payload: {
              ...child,
              limitRecovery: {
                runId: launchRun.id,
                autoResume: true,
                resetAt: IsoDateTime.make(DateTime.formatIso(at(70))),
              },
            },
          });
          yield* flush;
          assert.isEmpty(wakes(parentId));
          const run = running("resumed", 2, 70, { usageLimitContinuationOfRunId: launchRun.id });
          // The thread can still carry the recovery record of the preceding run.
          yield* write(started(run), ended(run, 72));
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "completed.");
        }),
      new Set(),
      false,
    ),
  );

  it.effect("reports a refused launch with its reason", () =>
    withBus(({ write, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(
          turnItemUpdatedEvent("launch-error", {
            ...runItem(launchRun, 2),
            id: promptRefusalItemId(launchRun.id),
            type: "error",
            status: "failed",
            title: "Provider error",
            completedAt: at(2),
            failure: makeProviderFailure({ message: "Launch refusal" }),
          }),
          ended(launchRun, 2, "failed"),
        );
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
        assert.include(wakes(parentId)[0], "Launch refusal");
      }),
    ),
  );

  it.effect.each(["peer", "parent", "user", "after prompt", "repeat", "archived", "task"] as const)(
    "routes a refused prompt for %s",
    (scenario) =>
      withBus(({ write, flush, wakes }) =>
        Effect.gen(function* () {
          yield* write(ended(launchRun, 2));
          yield* flush;
          const run = running(
            "r2",
            2,
            3,
            scenario === "task" ? { delegatedTaskId: NodeId.make("task") } : {},
          );
          const sender =
            scenario === "parent" ? fromParent : ({ sender: peerId, relation: "peer" } as const);
          const before = wakes(sender.sender).length;
          if (scenario === "archived") {
            yield* write({
              id: EventId.make("archive-peer"),
              type: "thread.archived",
              threadId: peerId,
              occurredAt: at(3),
              payload: makeThread(peerId, baseTime, { archivedAt: at(3), updatedAt: at(3) }),
            });
          }
          const end = ended(run, 4, "failed");
          const reason = "The provider refused this request.";
          const refusalId = promptRefusalItemId(run.id);
          yield* write(
            message("m-r2", run.id, 3, scenario === "user" ? undefined : sender),
            started(run),
            turnItemUpdatedEvent("failure", {
              ...runItem(run, 4),
              id: scenario === "after prompt" ? TurnItemId.make("ordinary-error") : refusalId,
              type: "error",
              status: "failed",
              title: "Provider error",
              completedAt: at(4),
              failure: makeProviderFailure({ message: reason }),
            }),
            end,
          );
          yield* flush;
          if (scenario === "repeat") {
            yield* write({ ...end, id: EventId.make("repeat"), occurredAt: at(5) });
            yield* flush;
          }
          const notices = wakes(sender.sender).slice(before);
          if (
            scenario === "user" ||
            scenario === "after prompt" ||
            scenario === "archived" ||
            scenario === "task"
          ) {
            assert.deepEqual(notices, []);
          } else {
            assert.lengthOf(notices, 1);
            assert.include(notices[0], scenario === "parent" ? "failed." : "[thread.failed]");
            assert.include(notices[0], reason);
          }
        }),
      ),
  );

  it.effect("wakes the parent when a later run that it sent ends", () =>
    withBus(({ write, flush, wakes, bus }) =>
      Effect.gen(function* () {
        // deva_thread_launch with notifyOnCompletion arms this one-shot subscription.
        yield* bus.subscribe({
          subscriberThreadId: parentId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
          oneShot: true,
        });
        yield* write(ended(launchRun, 2));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);

        const review = running("r2", 2, 3);
        yield* write(message("m-r2", review.id, 3, fromParent), started(review));
        yield* write(ended(review, 4));
        yield* flush;
        assert.lengthOf(wakes(parentId), 2);
        assert.include(wakes(parentId)[1], "completed.");
      }),
    ),
  );

  it.effect.each([
    { name: "an immediate finish", expected: 1 },
    { name: "a failure", expected: 1 },
    { name: "a steer", expected: 1 },
    { name: "an unrelated sender", expected: 1 },
    { name: "task delivery", expected: 0 },
    { name: "a replay", expected: 1 },
  ] as const)("sends one notice for $name", ({ name, expected }) =>
    withBus(({ write, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        // The first request explicitly asked for silence.
        assert.lengthOf(wakes(parentId), 0);

        const run = running(
          "r2",
          2,
          3,
          name === "task delivery" ? { delegatedTaskId: NodeId.make("task") } : {},
        );
        const opening =
          name === "a steer"
            ? message("m-r2", run.id, 3)
            : name === "an unrelated sender"
              ? message("m-r2", run.id, 3, { sender: peerId, relation: "peer" })
              : message("m-r2", run.id, 3, fromParent);
        const end = ended(run, 5, name === "a failure" ? "failed" : "completed");
        if (name === "an immediate finish") {
          yield* write(opening, started(run), end);
        } else {
          yield* write(opening, started(run));
          if (name === "a steer") yield* write(message("steer", run.id, 4, fromParent));
          yield* write(end);
        }
        if (name === "a replay") yield* write({ ...end, id: EventId.make("r2:replayed") });
        yield* flush;
        assert.lengthOf(wakes(parentId), expected);
        assert.lengthOf(wakes(peerId), 0);
        if (name === "a failure") assert.include(wakes(parentId)[0], "failed.");
      }),
    ),
  );

  const parentRun = (id: string, seconds: number, overrides: Partial<OrchestrationV2Run> = {}) =>
    makeRun(parentId, RunId.make(id), at(seconds), { status: "running", ...overrides });
  const report = (
    id: string,
    seconds: number,
    options: { readonly runId?: RunId; readonly broadcastId?: string } = {},
  ) =>
    messageUpdatedEvent(
      `report:${id}:${seconds}`,
      makeMessage(parentId, MessageId.make(`message:mcp:child:thread-send:${id}`), at(seconds), {
        role: "user",
        runId: options.runId ?? null,
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: childId,
        envelope: {
          origin: "inter_thread",
          relation: "child",
          senderThreadId: childId,
          ...(options.broadcastId === undefined ? {} : { broadcastId: options.broadcastId }),
        },
      }),
    );

  it.effect("gives the parent exactly one new turn when the child answers and ends", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        const answered = parentRun("parent-answer", 4);
        yield* write(runEvent("parent-answer:created", "run.created", answered));
        yield* send(report("answer", 4, { runId: answered.id }));
        yield* write(ended(sent, 5));
        // A checkpoint stores the end again.
        yield* write({ ...ended(sent, 5), id: EventId.make("r2:again"), occurredAt: at(6) });
        yield* flush;
        const turns = yield* sql`
          SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id = ${parentId}
        `;
        assert.deepStrictEqual(turns, [{ run_id: "parent-answer" }]);
        assert.lengthOf(wakes(parentId), 0);
      }),
    ),
  );

  it.effect.each([
    { name: "completed", expected: 0 },
    { name: "failed", expected: 1 },
    { name: "cancelled", expected: 1 },
    { name: "interrupted", expected: 1 },
  ] as const)("sends $expected notices for a $name run after a report", ({ name, expected }) =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        yield* send(report("answer", 4));
        yield* write(ended(sent, 5, name));
        yield* flush;
        assert.lengthOf(wakes(parentId), expected);
      }),
    ),
  );

  it.effect.each([
    { name: "a second message after the report has no answer", answers: [4], expected: 1 },
    { name: "a second message after the report has an answer", answers: [4, 6], expected: 0 },
    { name: "the report and the second message have one time", answers: [5], expected: 1 },
  ] as const)("sends $expected notices when $name", ({ answers, expected }) =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        for (const seconds of answers) yield* send(report(`answer-${seconds}`, seconds));
        yield* write(message("second", sent.id, 5, fromParent));
        yield* write(ended(sent, 7));
        yield* flush;
        assert.lengthOf(wakes(parentId), expected);
      }),
    ),
  );

  it.effect.each([
    { minutes: 4, expected: 0 },
    { minutes: 5, expected: 0 },
    { minutes: 6, expected: 1 },
  ] as const)(
    "sends $expected notices when the run ends $minutes minutes after the report",
    ({ minutes, expected }) =>
      withBus(({ write, send, flush, wakes }) =>
        Effect.gen(function* () {
          const reach = (seconds: number) => TestClock.setTime(DateTime.toEpochMillis(at(seconds)));
          yield* write(ended(launchRun, 2));
          const sent = running("r2", 2, 3);
          yield* reach(3);
          yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
          yield* reach(4);
          yield* send(report("starting-now", 4));
          const endSeconds = 4 + minutes * 60;
          yield* reach(endSeconds);
          yield* write(ended(sent, endSeconds));
          yield* flush;
          assert.lengthOf(wakes(parentId), expected);
        }),
      ),
  );

  it.effect("judges each parent alone when two threads sent messages in the run", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(
          message("m-r2", sent.id, 3, fromParent),
          started(sent),
          message("other", sent.id, 3.5, { sender: ownerId, relation: "parent" }),
        );
        yield* send(report("answer", 4));
        yield* write(ended(sent, 5));
        yield* flush;
        assert.lengthOf(wakes(parentId), 0);
        assert.lengthOf(wakes(ownerId), 1);
      }),
    ),
  );

  it.effect("sends the notice when the child only made a broadcast", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        yield* send(report("broadcast", 4, { broadcastId: "b" }));
        yield* write(ended(sent, 5));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
      }),
    ),
  );

  it.effect("counts a report from the cut run that the ended run continues", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const cut = running("r2", 2, 3);
        yield* write(message("m-r2", cut.id, 3, fromParent), started(cut));
        yield* send(report("answer", 4));
        // The continuation is stored with the end of the cut run, so only its own end can notify.
        const continuation = running("r3", 3, 5, { restartContinuationOfRunId: cut.id });
        yield* write(
          ended(cut, 5, "interrupted"),
          message("m-r3", continuation.id, 5),
          started(continuation),
        );
        yield* write(ended(continuation, 6));
        yield* flush;
        assert.lengthOf(wakes(parentId), 0);
      }),
    ),
  );

  it.effect.each([
    { name: "still waits in the parent's queue", status: "queued", expected: 0 },
    { name: "was cancelled in the parent's queue", status: "cancelled", expected: 1 },
  ] as const)("sends $expected notices when the report $name", ({ status, expected }) =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        const queued = parentRun("parent-queued", 4, { status: "queued", startedAt: null });
        yield* write(runEvent("parent-queued:created", "run.created", queued));
        yield* send(report("answer", 4, { runId: queued.id }));
        if (status === "cancelled") {
          yield* write(
            runEvent("parent-queued:cancelled", "run.updated", {
              ...queued,
              status,
              completedAt: at(4.5),
            }),
          );
        }
        yield* write(ended(sent, 5));
        yield* flush;
        assert.lengthOf(wakes(parentId), expected);
      }),
    ),
  );

  // These reports exist, but none of them answers the parent's last message in the run that ends.
  it.effect("sends the notice when the report answers an earlier run than the queued send", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        const current = running("r2", 2, 2);
        const queued = running("r3", 3, 3, { status: "queued", startedAt: null });
        yield* write(ended(launchRun, 2), message("m-r2", current.id, 2), started(current));
        yield* write(message("m-r3", queued.id, 3, fromParent), started(queued));
        yield* send(report("answer", 4));
        yield* write(ended(current, 5));
        const active = { ...queued, status: "running" as const, startedAt: at(6) };
        yield* write(runEvent("r3:running", "run.updated", active, at(6)));
        yield* write(ended(active, 7));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
        assert.include(wakes(parentId)[0], "completed.");
      }),
    ),
  );

  it.effect("keeps the send time of a report that the server moves to a later run", () =>
    withBus(({ write, send, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
        yield* send(report("answer", 4));
        yield* write(message("second", sent.id, 5, fromParent));
        // An unread steer goes back to the queue under a server command, with a new createdAt.
        yield* write(report("answer", 6));
        yield* write(ended(sent, 7));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
      }),
    ),
  );

  it.effect("ignores a report that the child sent after the run ended", () =>
    withBus(({ write, send, flush, wakes, bus }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* bus.drain;
        const sent = running("r2", 2, 3);
        yield* send(report("late", 6));
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent), ended(sent, 5));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
      }),
    ),
  );

  it.effect.each(["launch notice", "delegated task", "thread wait", "refused prompt"] as const)(
    "keeps the result of the %s path after a report",
    (path) =>
      withBus(({ write, send, flush, wakes, bus, addWait, waits }) =>
        Effect.gen(function* () {
          if (path === "launch notice") {
            yield* bus.subscribe({
              subscriberThreadId: parentId,
              sourceThreadId: childId,
              eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
              oneShot: true,
              createdBy: `notify_on_completion:${parentId}`,
            });
            yield* write(message("launch-steer", launchRun.id, 1.1, fromParent));
            yield* send(report("answer", 1.5));
            yield* write(ended(launchRun, 2));
            yield* flush;
            assert.isEmpty(wakes(parentId));
            return;
          }
          yield* write(ended(launchRun, 2));
          yield* flush;
          if (path === "thread wait") yield* addWait(parentId, "wait-parent", true);
          const run = running(
            "r2",
            2,
            3,
            path === "delegated task" ? { delegatedTaskId: NodeId.make("task") } : {},
          );
          yield* write(message("m-r2", run.id, 3, fromParent), started(run));
          yield* send(report("answer", 4));
          if (path === "refused prompt") {
            yield* write(
              turnItemUpdatedEvent("refusal", {
                ...runItem(run, 5),
                id: promptRefusalItemId(run.id),
                type: "error",
                status: "failed",
                title: "Provider error",
                completedAt: at(5),
                failure: makeProviderFailure({ message: "The provider refused this request." }),
              }),
            );
          }
          yield* write(ended(run, 5, path === "refused prompt" ? "failed" : "completed"));
          yield* flush;
          assert.lengthOf(wakes(parentId), path === "refused prompt" ? 1 : 0);
          if (path === "refused prompt") {
            assert.include(wakes(parentId)[0], "The provider refused this request.");
          }
          if (path === "thread wait") {
            // The direct report covers both the result and the waiting parent.
            assert.isEmpty(wakes(parentId));
            assert.deepStrictEqual(yield* waits, [
              { item_id: "wait-parent", status: "resolved", wake_status: "skipped" },
            ]);
          }
        }),
      ),
  );

  // A waiting message that joins the turn before it ends its queued run as cancelled.
  const joined = (id: string, ordinal: number, host: OrchestrationV2Run, sender: ThreadId) => {
    const queued = running(id, ordinal, 3, { status: "queued", startedAt: null });
    const from = { sender, relation: "parent" } as const;
    return [
      message(`m-${id}`, queued.id, 3, from),
      started(queued),
      {
        ...message(`m-${id}`, host.id, 4, from),
        id: EventId.make(`joined:${id}`),
      },
      ended(queued, 4, "cancelled"),
    ];
  };

  it.effect("sends each sender one notice when their messages shared one turn", () =>
    withBus(({ write, flush, wakes, bus }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* bus.subscribe({
          subscriberThreadId: ownerId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed"],
        });
        const host = running("r2", 2, 2);
        yield* write(message("m-r2", host.id, 2, fromParent), started(host));
        yield* write(...joined("r3", 3, host, peerId), ...joined("r4", 4, host, peerId));
        yield* flush;
        // The end of a queued run whose message moved on is no news, also not for a subscriber.
        assert.lengthOf([parentId, peerId, ownerId].flatMap(wakes), 0);
        yield* write(ended(host, 9));
        yield* flush;
        for (const thread of [parentId, peerId, ownerId]) {
          assert.lengthOf(wakes(thread), 1);
          assert.include(wakes(thread)[0], thread === parentId ? "completed." : "r2");
        }
      }),
    ),
  );

  it.effect("sends one notice for a queued second run, when that run ends", () =>
    withBus(({ write, flush, wakes }) =>
      Effect.gen(function* () {
        const current = running("r2", 2, 2);
        const queued = running("r3", 3, 3, { status: "queued", startedAt: null });
        yield* write(ended(launchRun, 2), message("m-r2", current.id, 2), started(current));
        yield* write(message("m-r3", queued.id, 3, fromParent), started(queued));
        yield* write(ended(current, 4));
        yield* flush;
        assert.lengthOf(wakes(parentId), 0);
        yield* write(
          runEvent("r3:running", "run.updated", { ...queued, status: "running", startedAt: at(5) }),
        );
        yield* write(ended({ ...queued, startedAt: at(5) }, 6));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
        assert.include(wakes(parentId)[0], "completed.");
      }),
    ),
  );

  it.effect.each(["completed", "failed", "cancelled", "interrupted", "refused"] as const)(
    "honors notifyOnCompletion: false for a %s run",
    (outcome) =>
      withBus(({ write, flush, wakes }) =>
        Effect.gen(function* () {
          yield* write(ended(launchRun, 2));
          yield* flush;
          const run = running("r2", 2, 3);
          const quietParent = { ...fromParent, notifyOnCompletion: false } as const;
          yield* write(message("m-r2", run.id, 3, quietParent), started(run));
          if (outcome === "refused") {
            yield* write(
              turnItemUpdatedEvent("quiet-refusal", {
                ...runItem(run, 4),
                id: promptRefusalItemId(run.id),
                type: "error",
                status: "failed",
                title: "Provider error",
                completedAt: at(4),
                failure: makeProviderFailure({ message: "The provider refused this request." }),
              }),
            );
          }
          yield* write(ended(run, 4, outcome === "refused" ? "failed" : outcome));
          yield* flush;
          assert.lengthOf(wakes(parentId), outcome === "completed" ? 0 : 1);
          if (outcome === "refused") {
            assert.include(wakes(parentId)[0], "The provider refused this request.");
          }
        }),
      ),
  );

  it.effect.each([
    {
      name: "quiet then normal",
      firstQuiet: true,
      secondQuiet: false,
      reportAt: null,
      expected: 1,
    },
    {
      name: "normal then quiet",
      firstQuiet: false,
      secondQuiet: true,
      reportAt: null,
      expected: 1,
    },
    {
      name: "quiet steer after a child report",
      firstQuiet: false,
      secondQuiet: true,
      reportAt: 4,
      expected: 0,
    },
  ] as const)(
    "handles mixed notifyOnCompletion messages from the same parent ($name)",
    ({ firstQuiet, secondQuiet, reportAt, expected }) =>
      withBus(({ write, send, flush, wakes }) =>
        Effect.gen(function* () {
          yield* write(ended(launchRun, 2));
          yield* flush;
          const run = running("r2", 2, 3);
          yield* write(
            message(
              "m-r2",
              run.id,
              3,
              firstQuiet ? { ...fromParent, notifyOnCompletion: false } : fromParent,
            ),
            started(run),
          );
          if (reportAt !== null) yield* send(report("answer", reportAt));
          yield* write(
            message(
              "second",
              run.id,
              5,
              secondQuiet ? { ...fromParent, notifyOnCompletion: false } : fromParent,
            ),
          );
          yield* write(ended(run, 6));
          yield* flush;
          assert.lengthOf(wakes(parentId), expected);
        }),
      ),
  );

  it.effect("sends no notice when a continuation of a quiet send completes", () =>
    withBus(({ write, flush, wakes }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        const cut = running("r2", 2, 3);
        const quietParent = { ...fromParent, notifyOnCompletion: false } as const;
        yield* write(message("m-r2", cut.id, 3, quietParent), started(cut));
        const continuation = running("r3", 3, 5, { restartContinuationOfRunId: cut.id });
        yield* write(
          ended(cut, 5, "interrupted"),
          message("m-r3", continuation.id, 5),
          started(continuation),
        );
        yield* write(ended(continuation, 6));
        yield* flush;
        assert.lengthOf(wakes(parentId), 0);
      }),
    ),
  );

  it.effect("sends the notice when the restart continuation ends, not the cut run", () =>
    withBus(
      ({ write, flush, wakes }) =>
        Effect.gen(function* () {
          const cut = running("r2", 2, 3);
          yield* write(ended(launchRun, 2), message("m-r2", cut.id, 3, fromParent), started(cut));
          yield* write(ended(cut, 4, "interrupted"));
          yield* flush;
          assert.lengthOf(wakes(parentId), 0);
          const continuation = running("r3", 3, 5, { restartContinuationOfRunId: cut.id });
          yield* write(message("m-r3", continuation.id, 5), started(continuation));
          yield* write(ended(continuation, 6));
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "completed.");
        }),
      new Set(["r2"]),
    ),
  );

  it.effect(
    "resolves a wait once after the drain, without a second wake for a notified owner",
    () =>
      withBus(({ write, flush, wakes, addWait, waits }) =>
        Effect.gen(function* () {
          yield* write(ended(launchRun, 2));
          yield* flush;
          yield* addWait(parentId, "wait-parent", true);
          yield* addWait(ownerId, "wait-owner", true);
          yield* addWait(peerId, "wait-muted", false);
          const sent = running("r2", 2, 3);
          const queued = running("r3", 3, 3, { status: "queued", startedAt: null });
          yield* write(message("m-r2", sent.id, 3, fromParent), started(sent));
          yield* write(message("m-r3", queued.id, 3), started(queued));
          yield* write(ended(sent, 4));
          yield* flush;
          // The queue holds the notice and both waits.
          assert.lengthOf(wakes(parentId), 0);
          assert.lengthOf(wakes(ownerId), 0);
          assert.deepStrictEqual(
            (yield* waits).map((row) => row.status),
            ["open", "open", "open"],
          );

          yield* write(
            runEvent("r3:running", "run.updated", {
              ...queued,
              status: "running",
              startedAt: at(5),
            }),
          );
          yield* write(ended({ ...queued, startedAt: at(5) }, 6));
          yield* flush;
          // The final result also satisfies the parent wait after three quiet minutes.
          assert.lengthOf(wakes(parentId), 1);
          yield* TestClock.adjust("5 minutes");
          assert.lengthOf(wakes(parentId), 1);
          assert.include(wakes(parentId)[0], "completed.");
          assert.lengthOf(wakes(ownerId), 1);
          assert.include(wakes(ownerId)[0], "wait-owner");
          assert.lengthOf(wakes(peerId), 0);
          assert.deepStrictEqual(yield* waits, [
            { item_id: "wait-muted", status: "resolved", wake_status: "skipped" },
            { item_id: "wait-owner", status: "resolved", wake_status: "sent" },
            { item_id: "wait-parent", status: "resolved", wake_status: "skipped" },
          ]);
        }),
      ),
  );

  it.effect("keeps one notice for a sent run across a server restart", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const recorder = makeRecordingOrchestrator();
      const lifecycle = <A, E, R>(body: Effect.Effect<A, E, R>) =>
        body.pipe(
          Effect.scoped,
          Effect.provide(OrchestrationEventBus.layer.pipe(Layer.provide(recorder.layer))),
        );
      const sent = running("r2", 2, 3);
      // The server stops after the run ends and before the coalesced wake goes out.
      yield* lifecycle(
        Effect.gen(function* () {
          const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
          yield* bus.start();
          yield* sink.write({
            events: [
              threadCreatedEvent("notice-parent", makeThread(parentId, baseTime)),
              threadCreatedEvent(
                "notice-child",
                makeThread(childId, baseTime, { hierarchyParentThreadId: parentId }),
              ),
              message("m-r1", launchRun.id, 1, fromParent),
              started(launchRun),
              ended(launchRun, 2),
              message("m-r2", sent.id, 3, fromParent),
              started(sent),
              ended(sent, 4),
            ],
          });
          yield* bus.drain;
          assert.lengthOf(recorder.dispatched, 0);
        }),
      );
      for (const round of [1, 2]) {
        yield* lifecycle(
          Effect.gen(function* () {
            const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
            yield* bus.start();
            yield* TestClock.adjust(Duration.seconds(365));
            yield* bus.drain;
            assert.lengthOf(recorder.dispatched, 1, `after restart ${round}`);
            assert.include(recorder.dispatched[0]!.text, "completed.");
          }),
        );
      }
    }).pipe(Effect.provide(makeBaseInfra())),
  );

  it.effect("wakes an owner once when one drain resolves several of its waits", () =>
    withBus(({ write, flush, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* addWait(ownerId, "wait-owner-a", true);
        yield* addWait(ownerId, "wait-owner-b", true);
        const typed = running("r2", 2, 3);
        yield* write(message("m-r2", typed.id, 3), started(typed), ended(typed, 4));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        // Two deliveries would share one coalesced turn, so count the events in its text.
        assert.lengthOf(wakes(ownerId)[0]!.match(/\[wait\.resolved\]/g) ?? [], 1);
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-owner-a", status: "resolved", wake_status: "sent" },
          { item_id: "wait-owner-b", status: "resolved", wake_status: "skipped" },
        ]);
      }),
    ),
  );

  it.effect("a parent can ask for a result with a wait after a quiet send", () =>
    withBus(({ write, flush, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const sent = running("quiet", 2, 3);
        yield* write(
          message("m-quiet", sent.id, 3, { ...fromParent, notifyOnCompletion: false }),
          started(sent),
        );
        yield* addWait(parentId, "explicit-wake", true, 4);
        yield* write(
          messageUpdatedEvent(
            "answer",
            makeMessage(childId, MessageId.make("answer"), at(5), {
              runId: sent.id,
              text: "The change works.",
            }),
          ),
          ended(sent, 6),
        );
        yield* flush;
        assert.deepEqual(wakes(parentId), [
          `[${makeThread(childId, baseTime).title}](deva-thread://v1/${childId}) completed.\n\nThe change works.`,
        ]);
        assert.deepStrictEqual(yield* waits, [
          { item_id: "explicit-wake", status: "resolved", wake_status: "skipped" },
        ]);
      }),
    ),
  );

  it.effect("resolves the parent's wait silently when the same run sends its notice", () =>
    withBus(({ write, flush, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* addWait(parentId, "wait-parent", true);
        const sent = running("r2", 2, 3);
        yield* write(message("m-r2", sent.id, 3, fromParent), started(sent), ended(sent, 4));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
        assert.include(wakes(parentId)[0], "completed.");
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-parent", status: "resolved", wake_status: "skipped" },
        ]);
      }),
    ),
  );
  const subagentItem = (
    runId: RunId,
    seconds: number,
    status: "running" | "completed",
  ): OrchestrationV2TurnItem => ({
    id: TurnItemId.make("item-subagent"),
    threadId: childId,
    runId,
    nodeId: NodeId.make("node-subagent"),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status,
    title: "Background review",
    startedAt: at(3),
    completedAt: status === "completed" ? at(seconds) : null,
    updatedAt: at(seconds),
    type: "subagent",
    subagentId: NodeId.make("node-subagent"),
    origin: "provider_native",
    driver: ProviderDriverKind.make("claudeAgent"),
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    childThreadId: null,
    prompt: "Review in the background",
    result: status === "completed" ? "done" : null,
  });

  it.effect("resolves a wait once when background work drains after the run ended", () =>
    withBus(({ write, flush, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* addWait(ownerId, "wait-owner", true);
        const work = running("r2", 2, 3);
        yield* write(message("m-r2", work.id, 3), started(work));
        yield* write(
          turnItemUpdatedEvent("subagent:running", subagentItem(work.id, 3, "running")),
          ended(work, 4),
        );
        yield* flush;
        // The background subagent holds completion, so the run end leaves the wait open.
        assert.lengthOf(wakes(ownerId), 0);
        assert.deepStrictEqual(
          (yield* waits).map((row) => row.status),
          ["open"],
        );

        yield* write(
          turnItemUpdatedEvent("subagent:completed", subagentItem(work.id, 5, "completed")),
        );
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        assert.include(wakes(ownerId)[0], "wait-owner");
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-owner", status: "resolved", wake_status: "sent" },
        ]);

        // A replay must leave a wait created after the update open.
        yield* addWait(ownerId, "later", true, 6.5);
        yield* write(
          turnItemUpdatedEvent("subagent:completed-again", subagentItem(work.id, 6, "completed")),
        );
        yield* flush;
        assert.deepStrictEqual(openStatuses(yield* waits), ["open", "resolved"]);
        assert.lengthOf(wakes(ownerId), 1);
      }),
    ),
  );

  it.effect("keeps a wait open when unheld queued work arrives after the drain read", () =>
    withBus(({ write, flush, wakes, addWait, waits, afterDrainRead }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* addWait(ownerId, "wait-owner", true);
        const work = running("r2", 2, 3);
        const queued = running("r3", 3, 4, { status: "queued", startedAt: null });
        yield* write(message("m-r2", work.id, 3), started(work));
        // The drain read passes. Then the queued run lands before the resolving transaction.
        afterDrainRead(write(message("m-r3", queued.id, 4), started(queued)));
        yield* write(ended(work, 4));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 0);
        assert.deepStrictEqual(
          (yield* waits).map((row) => row.status),
          ["open"],
        );

        yield* write(
          runEvent("r3:running", "run.updated", { ...queued, status: "running", startedAt: at(5) }),
        );
        yield* write(ended({ ...queued, startedAt: at(5) }, 6));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-owner", status: "resolved", wake_status: "sent" },
        ]);
      }),
    ),
  );

  it.effect.each([
    { name: "stored before the restart", drainSeenLive: false },
    { name: "seen before the wait commits", drainSeenLive: true },
  ] as const)(
    "resolves a wait made between the run end and a background drain $name",
    ({ drainSeenLive }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
        const sink = yield* EventSink.EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const recorder = makeRecordingOrchestrator();
        const lifecycle = <A, E, R>(body: Effect.Effect<A, E, R>) =>
          body.pipe(
            Effect.scoped,
            Effect.provide(OrchestrationEventBus.layer.pipe(Layer.provide(recorder.layer))),
          );
        const waitRows = sql<Record<string, unknown>>`
        SELECT item_id, status, wake_status FROM coordinator_wait_items ORDER BY item_id
      `;
        const work = running("r2", 2, 3);
        const drain = turnItemUpdatedEvent(
          "subagent:completed",
          subagentItem(work.id, 5, "completed"),
        );
        // The run ends at 4 while a background subagent holds completion.
        yield* lifecycle(
          Effect.gen(function* () {
            const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
            yield* bus.start();
            yield* sink.write({
              events: [
                threadCreatedEvent("notice-child", makeThread(childId, baseTime)),
                threadCreatedEvent("notice-owner", makeThread(ownerId, baseTime)),
                message("m-r1", launchRun.id, 1),
                started(launchRun),
                ended(launchRun, 2),
                message("m-r2", work.id, 3),
                started(work),
                turnItemUpdatedEvent("subagent:running", subagentItem(work.id, 3, "running")),
                ended(work, 4),
              ],
            });
            yield* bus.drain;
            if (drainSeenLive) {
              yield* sink.write({ events: [drain] });
              yield* bus.drain;
            }
          }),
        );
        // The wait is stamped after the run end and before the drain. Live, its row can commit after
        // the bus has read the drain, so only the restart sweep can resolve it.
        const createdAt = DateTime.formatIso(at(4.5));
        yield* sql`
        INSERT INTO coordinator_wait_items (
          item_id, thread_id, project_id, label, kind, target_key, target_thread_id,
          target_url, summary, status, wake_on_resolve, resolution_summary,
          resolved_by_event_id, wake_status, wake_error, created_at, updated_at, resolved_at
        ) VALUES (
          'wait-owner', ${ownerId}, NULL, 'child', 'thread', ${childId}, ${childId},
          NULL, NULL, 'open', 1, NULL, NULL, 'none', NULL, ${createdAt}, ${createdAt}, NULL
        )
      `;
        // Otherwise the drain is stored while no bus runs, so the bus has not processed it.
        if (!drainSeenLive) yield* sink.write({ events: [drain] });
        for (const round of [1, 2]) {
          yield* lifecycle(
            Effect.gen(function* () {
              const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
              yield* bus.start();
              yield* TestClock.adjust(Duration.millis(300));
              yield* bus.drain;
              yield* TestClock.adjust(Duration.millis(300));
              yield* bus.drain;
              const ownerWakes = recorder.dispatched.filter(
                (command) => command.threadId === ownerId,
              );
              assert.lengthOf(ownerWakes, 1, `after restart ${round}`);
              assert.include(ownerWakes[0]!.text, "wait-owner");
              assert.deepStrictEqual(yield* waitRows, [
                { item_id: "wait-owner", status: "resolved", wake_status: "sent" },
              ]);
            }),
          );
        }
      }).pipe(Effect.provide(makeBaseInfra())),
  );

  it.effect("resolves a drained target's open wait once across restarts", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const recorder = makeRecordingOrchestrator();
      const lifecycle = <A, E, R>(body: Effect.Effect<A, E, R>) =>
        body.pipe(
          Effect.scoped,
          Effect.provide(OrchestrationEventBus.layer.pipe(Layer.provide(recorder.layer))),
        );
      const waitRows = sql<Record<string, unknown>>`
        SELECT item_id, status, wake_status FROM coordinator_wait_items ORDER BY item_id
      `;
      const work = running("r2", 2, 3);
      yield* lifecycle(
        Effect.gen(function* () {
          const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
          yield* bus.start();
          yield* sink.write({
            events: [
              threadCreatedEvent("notice-child", makeThread(childId, baseTime)),
              threadCreatedEvent("notice-owner", makeThread(ownerId, baseTime)),
              message("m-r1", launchRun.id, 1),
              started(launchRun),
              ended(launchRun, 2),
              message("m-r2", work.id, 3),
              started(work),
              ended(work, 4),
            ],
          });
          yield* bus.drain;
        }),
      );
      // The bus cursor is past the run end, so no stored event can resolve this wait.
      const iso = DateTime.formatIso(baseTime);
      yield* sql`
        INSERT INTO coordinator_wait_items (
          item_id, thread_id, project_id, label, kind, target_key, target_thread_id,
          target_url, summary, status, wake_on_resolve, resolution_summary,
          resolved_by_event_id, wake_status, wake_error, created_at, updated_at, resolved_at
        ) VALUES (
          'wait-owner', ${ownerId}, NULL, 'child', 'thread', ${childId}, ${childId},
          NULL, NULL, 'open', 1, NULL, NULL, 'none', NULL, ${iso}, ${iso}, NULL
        )
      `;
      for (const round of [1, 2]) {
        yield* lifecycle(
          Effect.gen(function* () {
            const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
            yield* bus.start();
            yield* TestClock.adjust(Duration.millis(300));
            yield* bus.drain;
            const ownerWakes = recorder.dispatched.filter(
              (command) => command.threadId === ownerId,
            );
            assert.lengthOf(ownerWakes, 1, `after restart ${round}`);
            assert.include(ownerWakes[0]!.text, "wait-owner");
            assert.deepStrictEqual(yield* waitRows, [
              { item_id: "wait-owner", status: "resolved", wake_status: "sent" },
            ]);
          }),
        );
      }
    }).pipe(Effect.provide(makeBaseInfra())),
  );
  const openStatuses = (rows: ReadonlyArray<Record<string, unknown>>) =>
    rows.map((row) => row.status);

  const roster = (
    id: string,
    seconds: number,
    pendingBackgroundTasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
    createdSeconds = 1,
  ) =>
    providerThreadUpdatedEvent(
      `roster:${id}`,
      makeProviderThread(
        childId,
        ProviderThreadId.make("notice-provider-thread"),
        at(createdSeconds),
        {
          pendingBackgroundTasks,
          updatedAt: at(seconds),
        },
      ),
    );

  it.effect("keeps a wait open through the progress wakes of a live monitor", () =>
    withBus(({ write, flush, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        const monitor = { taskId: "monitor-1", kind: "monitor" } as const;
        yield* write(roster("monitor", 1, [monitor]), ended(launchRun, 2));
        yield* flush;
        for (const [ordinal, seconds] of [
          [2, 3],
          [3, 6],
        ] as const) {
          yield* addWait(ownerId, `wait-${ordinal}`, true, seconds - 0.5);
          const wake = running(`r${ordinal}`, ordinal, seconds);
          yield* write(
            messageUpdatedEvent(
              `message:m-r${ordinal}`,
              makeMessage(childId, MessageId.make(`m-r${ordinal}`), at(seconds), {
                role: "user",
                runId: wake.id,
                createdBy: "agent",
                creationSource: "provider",
                notification: {
                  source: { kind: "monitor" },
                  outcome: "updated",
                  summary: "One more line",
                },
              }),
            ),
            started(wake),
            ended(wake, seconds + 1),
          );
          yield* flush;
          assert.lengthOf(wakes(ownerId), 0);
        }
        // This wait comes after the last progress run, so only the monitor's end resolves it.
        yield* addWait(peerId, "wait-late", true, 7.5);
        yield* write(roster("monitor-ended", 8, []));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        assert.lengthOf(wakes(peerId), 1);
        assert.deepStrictEqual(openStatuses(yield* waits), ["resolved", "resolved", "resolved"]);
      }),
    ),
  );

  // The checkpoint capture stores the ended run again, with its checkpoint.
  const captured = (run: OrchestrationV2Run, endSeconds: number, seconds: number) => {
    const end = ended(run, endSeconds);
    return { ...end, id: EventId.make(`${run.id}:captured`), occurredAt: at(seconds) };
  };

  it.effect("sends one wake when a steered launch run is stored as ended twice", () =>
    withBus(({ write, flush, wakes, bus }) =>
      Effect.gen(function* () {
        yield* bus.subscribe({
          subscriberThreadId: parentId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
          oneShot: true,
        });
        yield* write(message("steer", launchRun.id, 1.5, fromParent));
        yield* write(ended(launchRun, 2));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
        yield* write(captured(launchRun, 2, 3));
        yield* flush;
        assert.lengthOf(wakes(parentId), 1);
      }),
    ),
  );

  it.effect("ignores a checkpoint older than retained history even with a running record", () =>
    withBus(({ write, flush, bus, wakes }) =>
      Effect.gen(function* () {
        yield* write(runEvent("active", "run.updated", launchRun, at(1)), ended(launchRun, 2));
        yield* flush;
        yield* deleteStoredEvent("r1:completed");
        yield* TestClock.setTime(DateTime.toEpochMillis(at(86410)));
        yield* bus.subscribe({
          subscriberThreadId: ownerId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed"],
          oneShot: true,
        });
        yield* write(captured(launchRun, 2, 86410));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 0);
      }),
    ),
  );

  it.effect("checks a retry and wakes a wait when the old notice key drops the new notice", () =>
    withBus(({ write, flush, bus, wakes, addWait, waits }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        const run = running("r2", 2, 3);
        yield* write(
          message("m-r2", run.id, 3, { sender: peerId, relation: "parent" }),
          started(run),
          ended(run, 4, "failed"),
        );
        yield* flush;
        yield* addWait(peerId, "retry", true, 4.5);
        yield* bus.subscribe({
          subscriberThreadId: ownerId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed"],
        });
        yield* write(
          runEvent(
            "retry",
            "run.updated",
            { ...run, status: "preparing", completedAt: null },
            at(5),
          ),
          ended(run, 6),
        );
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        assert.strictEqual((yield* waits)[0]?.wake_status, "sent");
        assert.include(wakes(peerId).at(-1)!, "retry");
      }),
    ),
  );

  it.effect("keeps a subscription made after the run end armed through a repeated end", () =>
    withBus(({ write, flush, wakes, bus }) =>
      Effect.gen(function* () {
        yield* write(ended(launchRun, 2));
        yield* flush;
        yield* bus.subscribe({
          subscriberThreadId: ownerId,
          sourceThreadId: childId,
          eventTypes: ["thread.run_completed"],
          oneShot: true,
        });
        yield* write(captured(launchRun, 2, 3));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 0);
        const next = running("r2", 2, 4);
        yield* write(message("m-r2", next.id, 4), started(next), ended(next, 5));
        yield* flush;
        assert.lengthOf(wakes(ownerId), 1);
        assert.include(wakes(ownerId)[0], "r2");
      }),
    ),
  );

  it.effect("sends the held notice on a repeated end after the continuation is declined", () => {
    const pending = new Set(["r2"]);
    return withBus(
      ({ write, flush, wakes }) =>
        Effect.gen(function* () {
          const cut = running("r2", 2, 3);
          yield* write(ended(launchRun, 2), message("m-r2", cut.id, 3, fromParent), started(cut));
          yield* write(ended(cut, 4));
          yield* flush;
          assert.lengthOf(wakes(parentId), 0);
          pending.clear();
          yield* write(captured(cut, 4, 5));
          yield* write({ ...captured(cut, 4, 6), id: EventId.make("r2:captured-again") });
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
        }),
      pending,
    );
  });

  it.effect.each([
    {
      name: "subagent.updated",
      trigger: {
        id: EventId.make("trigger"),
        type: "subagent.updated",
        threadId: childId,
        occurredAt: at(6),
        payload: {
          id: NodeId.make("node-subagent"),
          threadId: childId,
          runId: null,
          parentNodeId: NodeId.make("node-root"),
          origin: "provider_native",
          createdBy: "agent",
          driver: ProviderDriverKind.make("claudeAgent"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          providerThreadId: null,
          childThreadId: null,
          nativeTaskRef: null,
          prompt: "Review",
          title: null,
          model: null,
          status: "completed",
          result: "done",
          startedAt: at(3),
          completedAt: at(6),
          updatedAt: at(6),
        },
      },
    },
    { name: "provider-thread.updated", trigger: roster("trigger", 6, []) },
    {
      name: "run.background-work-cancelled",
      trigger: {
        id: EventId.make("trigger"),
        type: "run.background-work-cancelled",
        threadId: childId,
        runId: RunId.make("r2"),
        occurredAt: at(6),
        payload: { runId: RunId.make("r2"), restartCancelledBackgroundWork: [] },
      },
    },
  ] satisfies ReadonlyArray<{ name: string; trigger: OrchestrationV2DomainEvent }>)(
    "checks a drained target's wait on $name",
    ({ trigger }) => {
      const { statements, tracer } = recordStatements();
      return withBus(({ write, flush, wakes, addWait, waits }) =>
        Effect.gen(function* () {
          yield* write(ended(launchRun, 2));
          yield* flush;
          yield* addWait(ownerId, "wait-owner", true, 2.5);
          const work = running("r2", 2, 3);
          const queued = running("r3", 3, 3, { status: "queued", startedAt: null });
          yield* write(message("m-r2", work.id, 3), started(work));
          yield* write(message("m-r3", queued.id, 3), started(queued), ended(work, 4));
          yield* write(runEvent("r3:held", "run.updated", { ...queued, queueHeld: true }, at(5)));
          yield* flush;
          assert.deepStrictEqual(openStatuses(yield* waits), ["open"]);

          statements.length = 0;
          yield* write(trigger);
          yield* flush;
          assert.lengthOf(wakes(ownerId), 1);
          assert.isFalse(statements.some((statement) => statement.includes("event_subscriptions")));
          assert.deepStrictEqual(openStatuses(yield* waits), ["resolved"]);
        }),
      ).pipe(Effect.provideService(Tracer.Tracer, tracer));
    },
  );

  it.effect("reports a wait wake as failed when its dispatch fails", () =>
    withBus(({ write, bus, flush, wakes, addWait, waits, failDispatch }) =>
      Effect.gen(function* () {
        yield* addWait(ownerId, "wait-owner", true);
        failDispatch();
        yield* write(ended(launchRun, 2));
        yield* bus.drain;
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-owner", status: "resolved", wake_status: "pending" },
        ]);
        yield* flush;
        assert.lengthOf(wakes(ownerId), 0);
        assert.deepStrictEqual(yield* waits, [
          { item_id: "wait-owner", status: "resolved", wake_status: "failed" },
        ]);
      }),
    ),
  );

  const recordStatements = () => {
    const statements: Array<string> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        const attribute = span.attribute.bind(span);
        span.attribute = (key, value) => {
          if (key === "db.query.text") statements.push(String(value));
          attribute(key, value);
        };
        return span;
      },
    });
    return { statements, tracer };
  };

  it.effect("reads no wait and no subscription for a tool call of a running run", () => {
    const { statements, tracer } = recordStatements();
    return withBus(({ write, flush }) =>
      Effect.gen(function* () {
        yield* write(
          runEvent("r1:running", "run.updated", launchRun, at(1)),
          turnItemUpdatedEvent("tool:running", subagentItem(launchRun.id, 1.5, "running")),
        );
        yield* flush;
        statements.length = 0;
        yield* write(
          turnItemUpdatedEvent("tool:completed", subagentItem(launchRun.id, 2, "completed")),
        );
        yield* flush;
        assert.isNotEmpty(statements);
        assert.isEmpty(
          statements.filter((statement) =>
            /coordinator_wait_items|event_subscriptions/u.test(statement),
          ),
        );
      }),
    ).pipe(Effect.provideService(Tracer.Tracer, tracer));
  });

  const runItem = (run: OrchestrationV2Run, seconds: number) => ({
    threadId: childId,
    runId: run.id,
    nodeId: NodeId.make(`node-${run.id}`),
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    startedAt: at(seconds),
    updatedAt: at(seconds),
  });
  const checkpointItem = (run: OrchestrationV2Run, seconds: number) =>
    turnItemUpdatedEvent(`checkpoint:${run.id}`, {
      ...runItem(run, seconds),
      id: TurnItemId.make(`checkpoint:${run.id}`),
      type: "checkpoint",
      status: "completed",
      title: null,
      completedAt: at(seconds),
      checkpointId: CheckpointId.make(`checkpoint:${run.id}`),
      scopeId: CheckpointScopeId.make(`scope:${run.id}`),
      files: [],
    });
  // Maintenance deletes stored events after a day.
  const deleteStoredEvent = (id: string) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`DELETE FROM orchestration_events WHERE event_id = ${id}`;
    });

  it.effect.each(["run notice", "failure callback", "launch subscription"] as const)(
    "sends one delivery by the %s when the store already holds the repeated end",
    (route) =>
      withBus(({ write, flush, wakes, addWait, waits, bus }) =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* write(ended(launchRun, 2));
          yield* flush;
          yield* addWait(parentId, "wait-parent", true, 2.5);
          if (route === "launch subscription") {
            yield* bus.subscribe({
              subscriberThreadId: parentId,
              sourceThreadId: childId,
              eventTypes: ["thread.run_completed", "thread.failed"],
              oneShot: true,
            });
          }
          const status = route === "failure callback" ? "failed" : "completed";
          const run = running("r2", 2, 3);
          const end = ended(run, 4, status);
          yield* write(
            message(
              "m-r2",
              run.id,
              3,
              route === "failure callback" ? { sender: peerId, relation: "peer" } : fromParent,
            ),
            started(run),
            end,
            checkpointItem(run, 5),
            { ...end, id: EventId.make("r2:captured"), occurredAt: at(5) },
          );
          yield* flush;
          assert.lengthOf(wakes(parentId), 1);
          const deliveries = yield* sql`
            SELECT delivery_id FROM orchestration_v2_event_deliveries
            WHERE subscriber_thread_id = ${parentId} AND event_type <> 'thread.settled'
          `;
          assert.lengthOf(deliveries, 1);
          assert.deepStrictEqual(yield* waits, [
            { item_id: "wait-parent", status: "resolved", wake_status: "skipped" },
          ]);
        }),
      ),
  );

  const startWithStoredEvents = (input: {
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly deleted: ReadonlyArray<string>;
    readonly nowSeconds: number;
    readonly waitSeconds: number;
    readonly live?: OrchestrationV2DomainEvent;
  }) => {
    const recorder = makeRecordingOrchestrator();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(at(input.nowSeconds)));
      const sink = yield* EventSink.EventSinkV2;
      const sql = yield* SqlClient.SqlClient;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      yield* sink.write({
        events: [
          threadCreatedEvent("notice-child", makeThread(childId, baseTime)),
          threadCreatedEvent("notice-owner", makeThread(ownerId, baseTime)),
        ],
      });
      // The first start stores the cursor.
      yield* Effect.scoped(bus.start());
      yield* sink.write({ events: input.events });
      for (const id of input.deleted) yield* deleteStoredEvent(id);
      const createdAt = DateTime.formatIso(at(input.waitSeconds));
      yield* sql`
        INSERT INTO coordinator_wait_items (
          item_id, thread_id, label, kind, target_key, target_thread_id, status,
          wake_on_resolve, wake_status, created_at, updated_at
        ) VALUES (
          'wait-owner', ${ownerId}, 'child', 'thread', ${childId}, ${childId}, 'open',
          1, 'none', ${createdAt}, ${createdAt}
        )
      `;
      yield* bus.start();
      yield* bus.drain;
      if (input.live !== undefined) yield* sink.write({ events: [input.live] });
      yield* bus.drain;
      yield* TestClock.adjust(Duration.millis(300));
      yield* bus.drain;
      const rows = yield* sql<Record<string, unknown>>`SELECT status FROM coordinator_wait_items`;
      return {
        statuses: openStatuses(rows),
        wakes: recorder.dispatched.filter((command) => command.threadId === ownerId).length,
      };
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
        ),
      ),
    );
  };

  it.effect("checks a live drain after a replay whose run end maintenance deleted", () =>
    Effect.gen(function* () {
      const result = yield* startWithStoredEvents({
        events: [
          message("m-r1", launchRun.id, 1),
          started(launchRun),
          runEvent("r1:running", "run.updated", launchRun, at(1)),
          turnItemUpdatedEvent("item:held", subagentItem(launchRun.id, 1, "running")),
          ended(launchRun, 2),
        ],
        live: turnItemUpdatedEvent("item:drained", subagentItem(launchRun.id, 11, "completed")),
        deleted: ["r1:completed"],
        nowSeconds: 10,
        waitSeconds: 2.5,
      });
      assert.deepStrictEqual(result, { statuses: ["resolved"], wakes: 1 });
    }),
  );
  it.effect.each(["thread.archived", "thread.deleted"] as const)(
    "skips a pending wake on %s",
    (type) =>
      withBus(({ write, bus, addWait, waits, flush }) =>
        Effect.gen(function* () {
          yield* addWait(ownerId, "wait-owner", true);
          yield* write(ended(launchRun, 2));
          yield* bus.drain;
          const thread = makeThread(ownerId, baseTime);
          const stamp = at(3);
          yield* write({
            id: EventId.make("gone"),
            type,
            threadId: ownerId,
            occurredAt: stamp,
            payload: { ...thread, archivedAt: stamp, deletedAt: stamp, updatedAt: stamp },
          });
          yield* flush;
          assert.strictEqual((yield* waits)[0]?.wake_status, "skipped");
        }),
      ),
  );
  it.effect("a first end replayed after more than a day fires the subscription", () => {
    const recorder = makeRecordingOrchestrator();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));
      const sink = yield* EventSink.EventSinkV2;
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      yield* sink.write({
        events: [
          threadCreatedEvent("notice-child", makeThread(childId, baseTime)),
          threadCreatedEvent("notice-owner", makeThread(ownerId, baseTime)),
        ],
      });
      yield* Effect.scoped(bus.start());
      yield* bus.subscribe({
        subscriberThreadId: ownerId,
        sourceThreadId: childId,
        eventTypes: ["thread.run_completed"],
        oneShot: true,
      });
      yield* sink.write({
        events: [message("m-r1", launchRun.id, 1), started(launchRun), ended(launchRun, 2)],
      });
      yield* TestClock.setTime(DateTime.toEpochMillis(at(90000)));
      yield* bus.start();
      yield* bus.drain;
      yield* TestClock.adjust(Duration.millis(300));
      yield* bus.drain;
      assert.lengthOf(recorder.dispatched, 1);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(makeBaseInfra()),
          Layer.provideMerge(recorder.layer),
        ),
      ),
    );
  });
});
