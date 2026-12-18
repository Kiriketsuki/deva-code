import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type ThreadPullRequestLink,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  makeProviderThread,
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { threadPullRequestKeyOf } from "../sourceControl/threadPullRequests.ts";
import {
  ContextReseedRegistry,
  compileHandheldReseedPrompt,
  layer as contextReseedRegistryLayer,
} from "./ContextReseedRegistry.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as CrossFeatureIntegration from "./CrossFeatureIntegration.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as HandheldCompactionService from "./HandheldCompactionService.ts";
import * as HandheldCompactionStore from "./HandheldCompactionStore.ts";
import * as HumanPresenceService from "./HumanPresenceService.ts";
import * as OrchestrationEventBus from "./OrchestrationEventBus.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const BASE_TIME = DateTime.makeUnsafe("2026-12-19T12:00:00.000Z");
const PROJECT_ID = ProjectId.make("project:cross-feature-integration");
const INSTANCE_ID = ProviderInstanceId.make("claudeAgent");

interface RecordedWake {
  readonly threadId: ThreadId;
  readonly text: string;
}

function makeStubSendResult(
  input: ThreadManagementService.ThreadManagementSendInput,
): ThreadManagementService.ThreadManagementSendResult {
  const runId = RunId.make(`run:wake:${input.messageId}`);
  const message: OrchestrationV2ConversationMessage = {
    id: input.messageId,
    threadId: input.threadId,
    runId,
    nodeId: null,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME,
  };
  const run: OrchestrationV2Run = {
    id: runId,
    threadId: input.threadId,
    ordinal: 1,
    providerInstanceId: INSTANCE_ID,
    modelSelection: { instanceId: INSTANCE_ID, model: "claude-opus-5-5" },
    providerThreadId: null,
    userMessageId: input.messageId,
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    requestedAt: BASE_TIME,
    startedAt: BASE_TIME,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  return {
    dispatch: { sequence: 1, storedEvents: [] },
    message,
    run,
    turnItem: null,
    delivery: "steered",
  };
}

function makeThreadProjectionForCompaction(threadId: ThreadId): OrchestrationV2ThreadProjection {
  const modelSelection = { instanceId: INSTANCE_ID, model: "claude-opus-5-5" };
  const runId = RunId.make(`run:hc:${threadId}`);
  const msgId = MessageId.make(`msg:hc:${threadId}`);
  const nodeId = NodeId.make(`node:hc:${threadId}`);
  const attemptId = RunAttemptId.make(`attempt:hc:${threadId}`);
  const providerThreadId = ProviderThreadId.make(`pt:hc:${threadId}`);
  const thread = makeThread(threadId, BASE_TIME, {
    projectId: PROJECT_ID,
    title: "Compaction integration thread",
    providerInstanceId: INSTANCE_ID,
    modelSelection,
    branch: "main",
    activeProviderThreadId: providerThreadId,
    lastVisitedAt: BASE_TIME,
  });
  return {
    thread,
    providerThreads: [
      makeProviderThread(threadId, providerThreadId, BASE_TIME, {
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: INSTANCE_ID,
        status: "idle",
        contextUsage: {
          usedTokens: 175_000,
          maxTokens: 200_000,
          autoCompactThreshold: 190_000,
        },
      }),
    ],
    runs: [
      makeRun(threadId, runId, BASE_TIME, {
        providerInstanceId: INSTANCE_ID,
        modelSelection,
        providerThreadId,
        userMessageId: msgId,
        rootNodeId: nodeId,
        activeAttemptId: attemptId,
        status: "completed",
      }),
    ],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [
      {
        id: TurnItemId.make(`item:hc:${threadId}`),
        createdBy: "user",
        creationSource: "web",
        threadId,
        runId,
        nodeId,
        providerThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        type: "user_message",
        status: "completed",
        title: null,
        messageId: msgId,
        text: "Wire cross-feature integration cleanly.",
        attachments: [],
        inputIntent: "turn_start",
        startedAt: BASE_TIME,
        completedAt: BASE_TIME,
        updatedAt: BASE_TIME,
      },
    ],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: BASE_TIME,
  };
}

function makeIntegrationLayer(options?: {
  readonly wakesRef?: Ref.Ref<ReadonlyArray<RecordedWake>>;
  readonly failConstitutionGetForReseed?: boolean;
  readonly failQueueGetSnapshot?: boolean;
  readonly failQueueOnExternalEventOnce?: Ref.Ref<boolean>;
}) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const wakesRef = options?.wakesRef ?? (yield* Ref.make<ReadonlyArray<RecordedWake>>([]));
      const layerConfig = ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-cross-feature-integration-",
      }).pipe(Layer.provide(NodeServices.layer));
      const layerDb = SqlitePersistence.layerMemory;
      const layerStores = Layer.mergeAll(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      );
      const layerEventSink = EventSink.layer.pipe(Layer.provideMerge(layerStores));
      const layerSettings = ServerSettings.layerTest({
        handheldCompactionEnabled: true,
        handheldCompactionThresholdRatio: 0.85,
      });

      const layerThreadManagement = Layer.succeed(ThreadManagementService.ThreadManagementService, {
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed({ ...liveThreadShell(threadId), projectId: PROJECT_ID }),
        sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
          Ref.update(wakesRef, (current) => [
            ...current,
            { threadId: input.threadId, text: input.text },
          ]).pipe(Effect.as(makeStubSendResult(input))),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

      const layerOrchestrator = Layer.succeed(Orchestrator.OrchestratorV2, {
        dispatch: (command: {
          readonly commandId: string;
          readonly threadId?: ThreadId;
          readonly type: string;
        }) =>
          Effect.succeed({
            receipt: {
              commandId: command.commandId,
              threadId: command.threadId ?? ThreadId.make("unknown"),
              commandType: command.type,
              status: "accepted" as const,
              acceptedAt: BASE_TIME,
              error: null,
            },
            events: [],
          }),
        streamDomainEvents: undefined,
      } as unknown as Orchestrator.OrchestratorV2["Service"]);

      const layerBaseConstitutions = ThreadConstitutionService.layer;
      const layerConstitutions = options?.failConstitutionGetForReseed
        ? Layer.effect(
            ThreadConstitutionService.ThreadConstitutionService,
            Effect.gen(function* () {
              const real = yield* ThreadConstitutionService.ThreadConstitutionService;
              return ThreadConstitutionService.ThreadConstitutionService.of({
                ...real,
                getForReseed: () => Effect.die("simulated constitution read failure"),
              });
            }),
          ).pipe(Layer.provide(layerBaseConstitutions))
        : layerBaseConstitutions;

      const layerBaseQueues = CoordinatorQueueService.layer.pipe(
        Layer.provide(layerThreadManagement),
        Layer.provide(layerConfig),
        Layer.provide(NodeServices.layer),
        Layer.provide(NodeCrypto.layer),
      );
      const layerQueues =
        options?.failQueueGetSnapshot || options?.failQueueOnExternalEventOnce
          ? Layer.effect(
              CoordinatorQueueService.CoordinatorQueueService,
              Effect.gen(function* () {
                const real = yield* CoordinatorQueueService.CoordinatorQueueService;
                return CoordinatorQueueService.CoordinatorQueueService.of({
                  ...real,
                  ...(options.failQueueGetSnapshot
                    ? { getSnapshot: () => Effect.die("simulated queue snapshot failure") }
                    : {}),
                  ...(options.failQueueOnExternalEventOnce
                    ? {
                        onExternalEvent: (event) =>
                          Ref.getAndSet(options.failQueueOnExternalEventOnce!, false).pipe(
                            Effect.flatMap((shouldFail) =>
                              shouldFail
                                ? Effect.die("simulated queue external event failure")
                                : real.onExternalEvent(event),
                            ),
                          ),
                      }
                    : {}),
                });
              }),
            ).pipe(Layer.provide(layerBaseQueues))
          : layerBaseQueues;

      const layerPresence = HumanPresenceService.layer.pipe(Layer.provideMerge(layerSettings));
      const layerEventBus = OrchestrationEventBus.layer.pipe(
        Layer.provideMerge(layerPresence),
        Layer.provideMerge(layerEventSink),
        Layer.provideMerge(layerOrchestrator),
        Layer.provide(
          Layer.succeed(OrchestrationEventBus.OrchestrationEventBusConfig, {
            coalesceWindowMs: 0,
            maxCoalesceWaitMs: 0,
            maxChainDepth: 5,
            pingPongWindowMs: 60_000,
            pingPongThreshold: 4,
          }),
        ),
      );

      const layerHandheld = HandheldCompactionService.layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            HandheldCompactionStore.layer,
            contextReseedRegistryLayer,
            ThreadViewers.layer,
          ),
        ),
        Layer.provideMerge(layerPresence),
        Layer.provideMerge(layerEventSink),
        Layer.provideMerge(layerOrchestrator),
        Layer.provideMerge(layerSettings),
        Layer.provide(NodeCrypto.layer),
      );

      const layerServices = Layer.mergeAll(
        layerConstitutions,
        layerQueues,
        layerEventBus,
        layerHandheld,
      );

      return CrossFeatureIntegration.layer.pipe(
        Layer.provideMerge(layerServices),
        Layer.provideMerge(layerDb),
      );
    }),
  );
}

describe("CrossFeatureIntegration", () => {
  it.effect(
    "reseeds thread-constitution (priority 10) before coordinator-queues (priority 20) in compiled output",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
        const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const registry = yield* ContextReseedRegistry;

        const threadId = ThreadId.make("thread:reseed-main");
        const otherThreadId = ThreadId.make("thread:reseed-other");

        yield* constitutions.update({
          threadId,
          role: "build",
          threadDoc: "# THREAD.md\nKeep integration wiring acyclic and fault-isolated.",
        });

        yield* queues.addWait({
          threadId,
          projectId: PROJECT_ID,
          label: "Child build thread",
          kind: "thread",
          targetKey: otherThreadId,
          targetThreadId: otherThreadId,
          summary: "Waiting for integration test PR",
        });
        const resolvedWait = yield* queues.addWait({
          threadId,
          projectId: PROJECT_ID,
          label: "Already resolved wait",
          kind: "event",
          targetKey: "done-event",
          summary: "Should not appear in reseed",
        });
        yield* queues.resolveWait({
          id: resolvedWait.id,
          resolutionSummary: "Done",
          wakeOwner: false,
        });
        yield* queues.addNeedsYou({
          threadId,
          projectId: PROJECT_ID,
          title: "Approve layer split",
          summary: "Confirm CrossFeatureIntegration wraps layerProductionCore.",
          category: "architecture",
          priority: "high",
        });
        yield* queues.recordDecision({
          threadId,
          projectId: PROJECT_ID,
          actor: "user",
          category: "architecture",
          title: "Reseed ordering",
          chosenOption: "Constitution at 10, queues at 20",
          rationale: "Keep role instructions ahead of transient queues.",
        });

        // Unrelated thread state must never leak into threadId's reseed output.
        yield* queues.addWait({
          threadId: otherThreadId,
          projectId: PROJECT_ID,
          label: "Other thread wait",
          kind: "event",
          targetKey: "other-only",
        });

        const projection = makeThreadProjectionForCompaction(threadId);
        const sections = yield* registry.collectAll({
          threadId,
          providerThreadId: projection.thread.activeProviderThreadId,
          projection,
          visibleItems: projection.turnItems,
          usage: {
            usedTokens: 175_000,
            maxTokens: 200_000,
            autoCompactThreshold: 190_000,
            triggerThresholdTokens: 170_000,
            source: "provider_thread",
          },
          triggerReason: "manual",
        });

        assert.deepStrictEqual(
          sections.map((section) => [section.providerKey, section.priority]),
          [
            ["thread-constitution", 10],
            ["coordinator-queues", 20],
          ],
        );
        assert.isTrue(sections[0]!.required);

        const prompt = compileHandheldReseedPrompt({
          id: "hc:test-1" as Parameters<typeof compileHandheldReseedPrompt>[0]["id"],
          threadId,
          items: [],
          sections,
          userNotes: "",
        });

        const constitutionIndex = prompt.indexOf("## Thread Constitution");
        const queuesIndex = prompt.indexOf("## Coordinator Queues");
        assert.isTrue(constitutionIndex >= 0);
        assert.isTrue(queuesIndex > constitutionIndex);
        assert.include(prompt, "Role: Build.");
        assert.include(prompt, "Keep integration wiring acyclic and fault-isolated.");
        assert.include(prompt, "Child build thread");
        assert.include(prompt, `thread:${otherThreadId}`);
        assert.include(prompt, "Waiting for integration test PR");
        assert.include(prompt, "Approve layer split");
        assert.include(prompt, "Confirm CrossFeatureIntegration wraps layerProductionCore.");
        assert.include(prompt, "Reseed ordering: Constitution at 10, queues at 20 (user)");
        assert.notInclude(prompt, "Already resolved wait");
        assert.notInclude(prompt, "Other thread wait");

        // An unconfigured thread emits no reseed sections.
        const emptySections = yield* registry.collectAll({
          threadId: ThreadId.make("thread:reseed-empty"),
          providerThreadId: null,
          projection: makeThreadProjectionForCompaction(ThreadId.make("thread:reseed-empty")),
          visibleItems: [],
          usage: {
            usedTokens: 0,
            maxTokens: null,
            autoCompactThreshold: null,
            triggerThresholdTokens: null,
            source: "unknown",
          },
          triggerReason: "manual",
        });
        assert.deepStrictEqual(emptySections, []);
      }).pipe(Effect.scoped, Effect.provide(makeIntegrationLayer())),
  );

  it.effect("isolates reseed provider failures so healthy sections still emit", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
      const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
      const registry = yield* ContextReseedRegistry;
      const threadId = ThreadId.make("thread:fault-isolation");

      yield* queues.addNeedsYou({
        threadId,
        projectId: PROJECT_ID,
        title: "Healthy queue item",
        summary: "Still emitted when constitution provider dies.",
        category: "other",
      });

      const sections = yield* registry.collectAll({
        threadId,
        providerThreadId: null,
        projection: makeThreadProjectionForCompaction(threadId),
        visibleItems: [],
        usage: {
          usedTokens: 175_000,
          maxTokens: 200_000,
          autoCompactThreshold: 190_000,
          triggerThresholdTokens: 170_000,
          source: "provider_thread",
        },
        triggerReason: "manual",
      });

      assert.deepStrictEqual(
        sections.map((section) => section.providerKey),
        ["coordinator-queues"],
      );
      assert.include(sections[0]!.markdown, "Healthy queue item");
    }).pipe(
      Effect.scoped,
      Effect.provide(makeIntegrationLayer({ failConstitutionGetForReseed: true })),
    ),
  );

  it.effect(
    "resolves open thread and PR waits when matching events flow through OrchestrationEventBus",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
        const wakesRef = yield* Ref.make<ReadonlyArray<RecordedWake>>([]);
        yield* Effect.gen(function* () {
          const eventSink = yield* EventSink.EventSinkV2;
          const eventBus = yield* OrchestrationEventBus.OrchestrationEventBus;
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;

          yield* eventBus.start();

          const ownerId = ThreadId.make("thread:owner");
          const childSettledId = ThreadId.make("thread:child-settled");
          const childRunId = ThreadId.make("thread:child-run");
          const prThreadId = ThreadId.make("thread:pr-worker");

          const prLinkBase: ThreadPullRequestLink = {
            host: "github.com",
            repository: "Kiriketsuki/deva-code",
            number: PositiveInt.make(37),
            url: "https://github.com/Kiriketsuki/deva-code/pull/37",
            source: "created",
            linkedAt: IsoDateTime.make("2026-12-19T12:00:00.000Z"),
            snapshot: {
              state: "open",
              title: "Cross-feature integration wiring",
              isDraft: false,
              headBranch: "task/37-integration",
              baseBranch: "main",
              updatedAt: IsoDateTime.make("2026-12-19T12:00:00.000Z"),
              syncedAt: IsoDateTime.make("2026-12-19T12:00:00.000Z"),
              checksState: "pending",
            },
            stack: null,
          };
          const prKey = threadPullRequestKeyOf(prLinkBase);

          for (const id of [ownerId, childSettledId, childRunId, prThreadId]) {
            yield* eventSink.write({
              events: [
                threadCreatedEvent(
                  `create:${id}`,
                  makeThread(id, BASE_TIME, { projectId: PROJECT_ID, title: `Thread ${id}` }),
                ),
              ],
            });
          }
          yield* eventBus.drain;

          const settledWait = yield* queues.addWait({
            threadId: ownerId,
            projectId: PROJECT_ID,
            label: "Child settled wait",
            kind: "thread",
            targetKey: childSettledId,
            targetThreadId: childSettledId,
          });
          const runWait = yield* queues.addWait({
            threadId: ownerId,
            projectId: PROJECT_ID,
            label: "Child run wait",
            kind: "thread",
            targetKey: childRunId,
            targetThreadId: childRunId,
          });
          const prWait = yield* queues.addWait({
            threadId: ownerId,
            projectId: PROJECT_ID,
            label: "PR #37 CI",
            kind: "pr",
            targetKey: prKey,
            targetUrl: prLinkBase.url,
          });

          const settledThread = makeThread(childSettledId, BASE_TIME, {
            projectId: PROJECT_ID,
            title: "Child settled",
          });
          const settledAt = DateTime.add(BASE_TIME, { seconds: 5 });
          const settleDomainEvent: OrchestrationV2DomainEvent = {
            id: EventId.make("evt:child-settled"),
            type: "thread.settled",
            threadId: childSettledId,
            occurredAt: settledAt,
            payload: {
              ...settledThread,
              settledOverride: "settled",
              settledAt,
              updatedAt: settledAt,
            },
          };

          const runFailedAt = DateTime.add(BASE_TIME, { seconds: 6 });
          const failedRunEvent = runEvent(
            "evt:child-run-failed",
            "run.updated",
            makeRun(childRunId, RunId.make("run:child-fail-1"), runFailedAt, {
              ordinal: 1,
              status: "failed",
              completedAt: runFailedAt,
            }),
            runFailedAt,
          );

          const prPassedEvent: OrchestrationV2DomainEvent = {
            id: EventId.make("evt:pr-checks-passed"),
            type: "thread.pull-request-link-updated",
            threadId: prThreadId,
            occurredAt: DateTime.add(BASE_TIME, { seconds: 7 }),
            payload: {
              ...prLinkBase,
              snapshot: {
                ...prLinkBase.snapshot!,
                checksState: "passing",
                updatedAt: IsoDateTime.make("2026-12-19T12:00:07.000Z"),
                syncedAt: IsoDateTime.make("2026-12-19T12:00:07.000Z"),
              },
            },
          };

          yield* eventSink.write({
            events: [settleDomainEvent, failedRunEvent, prPassedEvent],
          });
          yield* eventBus.drain;

          const waits = yield* queues.listWaits({ threadId: ownerId });
          const byId = new Map(waits.map((wait) => [wait.id, wait]));

          assert.strictEqual(byId.get(settledWait.id)?.status, "resolved");
          assert.include(byId.get(settledWait.id)?.resolvedByEventId ?? "", "settled");
          assert.strictEqual(byId.get(settledWait.id)?.wakeStatus, "sent");

          assert.strictEqual(byId.get(runWait.id)?.status, "resolved");
          assert.include(byId.get(runWait.id)?.resolutionSummary ?? "", "failed");
          assert.strictEqual(byId.get(runWait.id)?.wakeStatus, "sent");

          assert.strictEqual(byId.get(prWait.id)?.status, "resolved");
          assert.include(byId.get(prWait.id)?.resolutionSummary ?? "", "passed");
          assert.strictEqual(byId.get(prWait.id)?.wakeStatus, "sent");

          const wakes = yield* Ref.get(wakesRef);
          assert.strictEqual(wakes.length, 3);
          assert.isTrue(wakes.every((wake) => wake.threadId === ownerId));

          // Verify pure mapper for pr.checks_failed and unmapped event types.
          const failedMapped = CrossFeatureIntegration.toCoordinatorExternalEvent({
            type: "pr.checks_failed",
            busEventId: "seq:99:pr-checks-failed",
            occurredAt: IsoDateTime.make("2026-12-19T12:01:00.000Z"),
            sourceThreadId: prThreadId,
            prKey,
            number: PositiveInt.make(37),
            url: prLinkBase.url,
            headSha: "abc123",
            failedChecks: ["ci / lint"],
          });
          assert.deepStrictEqual(failedMapped?.type, "pr.checks_completed");
          if (failedMapped?.type === "pr.checks_completed") {
            assert.strictEqual(failedMapped.conclusion, "failed");
            assert.strictEqual(failedMapped.url, prLinkBase.url);
            assert.include(failedMapped.summary ?? "", "ci / lint");
          }
          assert.isNull(
            CrossFeatureIntegration.toCoordinatorExternalEvent({
              type: "thread.blocked",
              busEventId: "seq:100:blocked",
              occurredAt: IsoDateTime.make("2026-12-19T12:01:00.000Z"),
              sourceThreadId: prThreadId,
              requestId: "req-1",
              requestKind: "approval",
            }),
          );
        }).pipe(Effect.scoped, Effect.provide(makeIntegrationLayer({ wakesRef })));
      }),
  );

  it.effect(
    "keeps OrchestrationEventBus advancing when coordinator queue listener fails on an event",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
        const failOnce = yield* Ref.make(true);
        yield* Effect.gen(function* () {
          const eventBus = yield* OrchestrationEventBus.OrchestrationEventBus;
          const eventSink = yield* EventSink.EventSinkV2;
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          yield* eventBus.start();

          const ownerId = ThreadId.make("thread:bus-owner");
          const firstChild = ThreadId.make("thread:bus-first");
          const secondChild = ThreadId.make("thread:bus-second");
          for (const id of [ownerId, firstChild, secondChild]) {
            yield* eventSink.write({
              events: [
                threadCreatedEvent(
                  `create:${id}`,
                  makeThread(id, BASE_TIME, { projectId: PROJECT_ID, title: id }),
                ),
              ],
            });
          }
          yield* eventBus.drain;

          const firstWait = yield* queues.addWait({
            threadId: ownerId,
            projectId: PROJECT_ID,
            label: "First wait",
            kind: "thread",
            targetKey: firstChild,
          });
          const secondWait = yield* queues.addWait({
            threadId: ownerId,
            projectId: PROJECT_ID,
            label: "Second wait",
            kind: "thread",
            targetKey: secondChild,
          });

          const settledAt = DateTime.add(BASE_TIME, { seconds: 10 });
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("evt:first-settle"),
                type: "thread.settled",
                threadId: firstChild,
                occurredAt: settledAt,
                payload: {
                  ...makeThread(firstChild, BASE_TIME, { projectId: PROJECT_ID }),
                  settledOverride: "settled",
                  settledAt,
                  updatedAt: settledAt,
                },
              },
              {
                id: EventId.make("evt:second-settle"),
                type: "thread.settled",
                threadId: secondChild,
                occurredAt: settledAt,
                payload: {
                  ...makeThread(secondChild, BASE_TIME, { projectId: PROJECT_ID }),
                  settledOverride: "settled",
                  settledAt,
                  updatedAt: settledAt,
                },
              },
            ],
          });
          yield* eventBus.drain;

          const waits = yield* queues.listWaits({ threadId: ownerId });
          const byId = new Map(waits.map((wait) => [wait.id, wait]));
          assert.strictEqual(byId.get(firstWait.id)?.status, "open");
          assert.strictEqual(byId.get(secondWait.id)?.status, "resolved");
        }).pipe(
          Effect.scoped,
          Effect.provide(makeIntegrationLayer({ failQueueOnExternalEventOnce: failOnce })),
        );
      }),
  );

  it.effect(
    "sets awayModePaused on threshold compaction when human presence is away even with an active viewer",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(BASE_TIME));
        const presence = yield* HumanPresenceService.HumanPresence;
        const viewers = yield* ThreadViewers.ThreadViewers;
        const compaction = yield* HandheldCompactionService.HandheldCompactionService;
        const eventSink = yield* EventSink.EventSinkV2;

        yield* presence.start();

        const threadId = ThreadId.make("thread:away-compaction");
        const projection = makeThreadProjectionForCompaction(threadId);
        yield* eventSink.write({
          events: [threadCreatedEvent(`create:${threadId}`, projection.thread)],
        });

        // Simulate an active viewer attached to this thread.
        yield* viewers.view(threadId);
        assert.isTrue(viewers.isViewed(threadId));

        // Present + viewed -> threshold compaction is not away-mode paused.
        yield* presence.setPresence({ mode: "present" });
        const presentSession = yield* compaction.start({ threadId, triggerReason: "threshold" });
        assert.isFalse(presentSession.awayModePaused);
        yield* compaction.cancel({ threadId });

        // Manual away + viewed -> threshold compaction enters awayModePaused: true.
        yield* presence.setPresence({ mode: "away" });
        const awaySession = yield* compaction.start({ threadId, triggerReason: "threshold" });
        assert.isTrue(awaySession.awayModePaused);
        yield* compaction.cancel({ threadId });

        // Manual compaction always keeps awayModePaused: false even while human is away.
        const manualSession = yield* compaction.start({ threadId, triggerReason: "manual" });
        assert.isFalse(manualSession.awayModePaused);
        yield* compaction.cancel({ threadId });

        // Auto-away transition via TestClock flips threshold compaction to awayModePaused: true.
        yield* presence.setPresence({ mode: "auto", autoAwayMinutes: 20 });
        yield* presence.recordHumanInteraction({ threadId });
        const activeAutoSession = yield* compaction.start({ threadId, triggerReason: "threshold" });
        assert.isFalse(activeAutoSession.awayModePaused);
        yield* compaction.cancel({ threadId });

        yield* TestClock.adjust(Duration.minutes(20));
        assert.strictEqual((yield* presence.getSnapshot).status, "away");
        const autoAwaySession = yield* compaction.start({ threadId, triggerReason: "threshold" });
        assert.isTrue(autoAwaySession.awayModePaused);
      }).pipe(Effect.scoped, Effect.provide(makeIntegrationLayer())),
  );
});
