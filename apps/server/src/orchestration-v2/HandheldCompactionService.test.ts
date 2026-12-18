import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  HandheldCompactionError,
  HandheldCompactionId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ServerSettings as ServerSettingsValue,
} from "@deva/contracts";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as HandheldCompactionMcpService from "../mcp/HandheldCompactionMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ContextReseedProviderError,
  ContextReseedRegistry,
  compileHandheldReseedPrompt,
  layer as contextReseedRegistryLayer,
} from "./ContextReseedRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as HandheldCompactionService from "./HandheldCompactionService.ts";
import * as HandheldCompactionStore from "./HandheldCompactionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadViewers from "./ThreadViewers.ts";

const BASE_TIME = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");
const THREAD_ID = ThreadId.make("thread-hc-1");
const PROJECT_ID = ProjectId.make("project-hc-1");
const PROVIDER_THREAD_ID = ProviderThreadId.make("pt-hc-1");

function makeProjection(
  options: {
    readonly threadId?: ThreadId;
    readonly driver?: string;
    readonly instanceId?: string;
    readonly runs?: ReadonlyArray<OrchestrationV2Run>;
    readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly usedTokens?: number;
    readonly maxTokens?: number;
    readonly autoCompactThreshold?: number;
    readonly usageChannel?: "provider_turn" | "provider_thread";
  } = {},
): OrchestrationV2ThreadProjection {
  const threadId = options.threadId ?? THREAD_ID;
  const driver = ProviderDriverKind.make(options.driver ?? "claudeAgent");
  const instanceId = ProviderInstanceId.make(options.instanceId ?? options.driver ?? "claudeAgent");
  const modelSelection = { instanceId, model: "claude-opus-5-5" };
  const run1Id = RunId.make("run-1");
  const msg1Id = MessageId.make("msg-1");
  const node1Id = NodeId.make("node-1");
  const attempt1Id = RunAttemptId.make("attempt-1");
  const runs: ReadonlyArray<OrchestrationV2Run> = options.runs ?? [
    {
      id: run1Id,
      threadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: PROVIDER_THREAD_ID,
      userMessageId: msg1Id,
      rootNodeId: node1Id,
      activeAttemptId: attempt1Id,
      status: "completed",
      requestedAt: BASE_TIME,
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      checkpointId: null,
      contextHandoffId: null,
    },
  ];
  const turnItems: ReadonlyArray<OrchestrationV2TurnItem> = options.turnItems ?? [
    {
      id: TurnItemId.make("item-user-1"),
      threadId,
      runId: run1Id,
      nodeId: node1Id,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      ordinal: 1,
      status: "completed",
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      updatedAt: BASE_TIME,
      type: "user_message",
      messageId: msg1Id,
      inputIntent: "turn_start",
      text: "Implement handheld compaction.\nMust never fall back to /compact automatically.",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    },
    {
      id: TurnItemId.make("item-plan-1"),
      threadId,
      runId: run1Id,
      nodeId: node1Id,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      ordinal: 2,
      status: "completed",
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      updatedAt: BASE_TIME,
      type: "proposed_plan",
      planId: "plan-1" as never,
      markdown: "# Stage 1 Architecture\nUse freshContext: true for reseed runs.",
      streaming: false,
    },
    {
      id: TurnItemId.make("item-file-1"),
      threadId,
      runId: run1Id,
      nodeId: node1Id,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      ordinal: 3,
      status: "completed",
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      updatedAt: BASE_TIME,
      type: "file_change",
      fileName: "apps/server/src/ws.ts",
      changes: [{ path: "apps/server/src/ws.ts", operation: "modified" }],
    },
    {
      id: TurnItemId.make("item-assistant-1"),
      threadId,
      runId: run1Id,
      nodeId: node1Id,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      ordinal: 4,
      status: "completed",
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      updatedAt: BASE_TIME,
      type: "assistant_message",
      messageId: MessageId.make("msg-assistant-1"),
      text: "Contracts and store are wired. Should we also expose an MCP cancel tool?",
      streaming: false,
    },
    {
      id: TurnItemId.make("item-error-1"),
      threadId,
      runId: run1Id,
      nodeId: node1Id,
      providerThreadId: PROVIDER_THREAD_ID,
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      title: null,
      ordinal: 5,
      status: "failed",
      startedAt: BASE_TIME,
      completedAt: BASE_TIME,
      updatedAt: BASE_TIME,
      type: "error",
      failure: {
        class: "provider_error",
        code: null,
        message: "Rate limit warning on secondary provider",
        retryable: true,
      },
    },
  ];
  const usageChannel = options.usageChannel ?? "provider_turn";
  const usedTokens = options.usedTokens ?? 140_000;
  const maxTokens = options.maxTokens ?? 200_000;
  const autoCompactThreshold = options.autoCompactThreshold;

  return {
    thread: {
      id: threadId,
      projectId: PROJECT_ID,
      title: "Handheld compaction thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: PROVIDER_THREAD_ID,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: BASE_TIME,
      deletedAt: null,
    },
    runs,
    attempts: [
      {
        id: attempt1Id,
        runId: run1Id,
        attemptOrdinal: 1,
        providerInstanceId: instanceId,
        providerThreadId: PROVIDER_THREAD_ID,
        providerTurnId: ProviderTurnId.make("turn-1"),
        rootNodeId: node1Id,
        nativeThreadId: "native-1",
        reason: "initial",
        status: "completed",
        startedAt: BASE_TIME,
        completedAt: BASE_TIME,
      },
    ],
    messages: [],
    providerSessions: [],
    providerThreads: [
      {
        id: PROVIDER_THREAD_ID,
        driver,
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        contextUsage:
          usageChannel === "provider_thread"
            ? {
                usedTokens,
                maxTokens,
                ...(autoCompactThreshold === undefined ? {} : { autoCompactThreshold }),
              }
            : null,
        nativeMetadata: null,
        goal: null,
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      },
    ],
    providerTurns:
      usageChannel === "provider_turn"
        ? [
            {
              id: ProviderTurnId.make("turn-1"),
              providerThreadId: PROVIDER_THREAD_ID,
              nodeId: node1Id,
              runAttemptId: attempt1Id,
              nativeTurnRef: null,
              ordinal: 1,
              status: "completed",
              startedAt: BASE_TIME,
              completedAt: BASE_TIME,
              tokenUsage: {
                usedTokens,
                maxTokens,
                ...(autoCompactThreshold === undefined ? {} : { autoCompactThreshold }),
                updatedAt: DateTime.formatIso(BASE_TIME),
              },
            },
          ]
        : [],
    nodes: [],
    turnItems,
    visibleTurnItems: turnItems.map((item, position) => ({
      position,
      visibility: "local" as const,
      sourceThreadId: threadId,
      sourceItemId: item.id,
      item,
    })),
    subagents: [],
    runtimeRequests: [],
    plans: [],
    checkpoints: [],
    checkpointScopes: [],
    contextHandoffs: [],
    contextTransfers: [],
    updatedAt: BASE_TIME,
  };
}

type DispatchedCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];

interface TestHarness {
  readonly projectionRef: Ref.Ref<OrchestrationV2ThreadProjection>;
  readonly dispatchedCommands: Ref.Ref<ReadonlyArray<DispatchedCommand>>;
  readonly failNextDispatchRef: Ref.Ref<boolean>;
  readonly writtenEventsRef: Ref.Ref<ReadonlyArray<OrchestrationV2DomainEvent>>;
  readonly watcherReady: Deferred.Deferred<void>;
  readonly pendingPauseMarked: Deferred.Deferred<ThreadId>;
  readonly publishDomainEvent: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  readonly layer: Layer.Layer<
    | HandheldCompactionService.HandheldCompactionService
    | HandheldCompactionStore.HandheldCompactionStore
    | ContextReseedRegistry
    | ThreadViewers.ThreadViewers
    | HandheldCompactionMcpService.HandheldCompactionMcpService
  >;
}

const makeHarness = Effect.fn("HandheldCompactionServiceTest.makeHarness")(function* (
  options: {
    readonly projection?: OrchestrationV2ThreadProjection;
    readonly settings?: Partial<ServerSettingsValue>;
    readonly extractor?: HandheldCompactionService.HandheldCompactionExtractor["Service"];
  } = {},
): Effect.fn.Return<TestHarness> {
  const projectionRef = yield* Ref.make(options.projection ?? makeProjection());
  const dispatchedCommands = yield* Ref.make<ReadonlyArray<DispatchedCommand>>([]);
  const failNextDispatchRef = yield* Ref.make(false);
  const writtenEventsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
  const domainPubSub = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const watcherReady = yield* Deferred.make<void>();
  const pendingPauseMarked = yield* Deferred.make<ThreadId>();
  let nextRunCounter = 10;

  const unsupported = () => Effect.die("Unexpected service call in HandheldCompactionService test");

  const projectionLayer = Layer.succeed(
    ProjectionStore.ProjectionStoreV2,
    ProjectionStore.ProjectionStoreV2.of({
      getThreadProjection: (threadId: ThreadId) =>
        Ref.get(projectionRef).pipe(
          Effect.filterOrFail(
            (projection) => projection.thread.id === threadId,
            () => new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId }),
          ),
        ),
      getThreadRecords: (
        threadId: ThreadId,
        _tables: ReadonlyArray<string>,
        filter?: {
          readonly runStatuses?: ReadonlyArray<OrchestrationV2Run["status"]>;
          readonly turnItemRunIds?: ReadonlyArray<RunId | null>;
          readonly turnItemTypes?: ReadonlyArray<OrchestrationV2TurnItem["type"]>;
        },
      ) =>
        Ref.get(projectionRef).pipe(
          Effect.filterOrFail(
            (projection) => projection.thread.id === threadId,
            () => new ProjectionStore.ProjectionStoreThreadNotFoundError({ threadId }),
          ),
          Effect.map((projection) => {
            const runs =
              filter?.runStatuses === undefined
                ? projection.runs
                : projection.runs.filter((run) => filter.runStatuses!.includes(run.status));
            const turnItems = projection.turnItems.filter((item) => {
              if (
                filter?.turnItemRunIds !== undefined &&
                !filter.turnItemRunIds.includes(item.runId)
              ) {
                return false;
              }
              if (
                filter?.turnItemTypes !== undefined &&
                !filter.turnItemTypes.includes(item.type)
              ) {
                return false;
              }
              return true;
            });
            return {
              ...projection,
              runs,
              turnItems,
            };
          }),
        ),
      getRun: (threadId: ThreadId, runId: RunId) =>
        Ref.get(projectionRef).pipe(
          Effect.map((projection) =>
            projection.thread.id === threadId
              ? projection.runs.find((run) => run.id === runId)
              : undefined,
          ),
        ),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
  );

  const orchestratorLayer = Layer.succeed(
    Orchestrator.OrchestratorV2,
    Orchestrator.OrchestratorV2.of({
      streamDomainEvents: Stream.unwrap(
        PubSub.subscribe(domainPubSub).pipe(
          Effect.tap(() => Deferred.succeed(watcherReady, undefined)),
          Effect.map((subscription) => Stream.fromSubscription(subscription)),
        ),
      ),
      dispatch: (command: DispatchedCommand) =>
        Effect.gen(function* () {
          yield* Ref.update(dispatchedCommands, (list) => [...list, command]);
          const shouldFail = yield* Ref.getAndSet(failNextDispatchRef, false);
          if (shouldFail) {
            return yield* new Orchestrator.OrchestratorDispatchError({
              commandId: command.commandId,
              commandType: command.type,
              cause: "Simulated provider dispatch failure",
            });
          }
          if (command.type === "message.dispatch") {
            const projection = yield* Ref.get(projectionRef);
            const runId = RunId.make(`run-reseed-${nextRunCounter++}`);
            const run: OrchestrationV2Run = {
              id: runId,
              threadId: command.threadId,
              ordinal: projection.runs.length + 1,
              providerInstanceId: projection.thread.providerInstanceId,
              modelSelection: projection.thread.modelSelection,
              providerThreadId: ProviderThreadId.make(`pt-fresh-${nextRunCounter}`),
              userMessageId: command.messageId,
              rootNodeId: NodeId.make(`node-${runId}`),
              activeAttemptId: RunAttemptId.make(`attempt-${runId}`),
              status: "running",
              requestedAt: BASE_TIME,
              startedAt: BASE_TIME,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
              ...(command.freshContext === true ? { freshContext: true } : {}),
            };
            yield* Ref.update(projectionRef, (current) => ({
              ...current,
              runs: [...current.runs, run],
            }));
            const storedEvent: OrchestrationV2StoredEvent = {
              sequence: nextRunCounter,
              commandId: command.commandId,
              event: {
                id: EventId.make(`evt-${runId}`),
                type: "run.created",
                threadId: command.threadId,
                runId,
                occurredAt: BASE_TIME,
                payload: run,
              },
            };
            return { sequence: nextRunCounter, storedEvents: [storedEvent] };
          }
          return { sequence: nextRunCounter++, storedEvents: [] };
        }),
      resumeQueuedRuns: Effect.succeed(0),
      recoverDelegatedTasks: Effect.void,
      recoverDelegatedTask: unsupported,
      cancelDelegatedTask: unsupported,
      delegatedTaskResultPending: unsupported,
      interruptRunFollowingRestart: unsupported,
      restartContinuationPending: unsupported,
      awaitRestartContinuation: unsupported,
      autoArmLimitRecovery: unsupported,
      searchThreadStream: unsupported,
      searchThread: unsupported,
      searchThreads: unsupported,
      getThreadProjection: unsupported,
      getThreadShell: unsupported,
      getThreadShellSnapshot: unsupported,
      getArchivedShellSnapshot: unsupported,
      getThreadFamily: unsupported,
      getThreadTitles: unsupported,
      getThreadLinkMetadata: unsupported,
      getWorktreeThreadIds: unsupported,
      getOlderSettledThreads: unsupported,
      getTurnItem: unsupported,
      getThreadHistoryPage: unsupported,
      hasUnsettledCheckpointCapture: () => Effect.succeed(false),
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
  );

  const eventSinkLayer = Layer.succeed(
    EventSink.EventSinkV2,
    EventSink.EventSinkV2.of({
      writeWithEffects: ({
        events,
      }: {
        readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
      }) =>
        Effect.gen(function* () {
          yield* Ref.update(writtenEventsRef, (existing) => [...existing, ...events]);
          yield* Ref.update(projectionRef, (current) => {
            let turnItems = current.turnItems;
            for (const event of events) {
              if (event.type === "turn-item.updated") {
                turnItems = turnItems.map((item) =>
                  item.id === event.payload.id ? event.payload : item,
                );
              }
            }
            return { ...current, turnItems };
          });
          return { lastSequence: 1, storedEvents: [] };
        }),
    } as unknown as EventSink.EventSinkV2["Service"]),
  );

  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    NodeCrypto.layer,
    IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
    ThreadViewers.layer,
    ServerSettings.layerTest({
      handheldCompactionEnabled: true,
      handheldCompactionThresholdRatio: 0.85,
      ...options.settings,
    }),
    projectionLayer,
    orchestratorLayer,
    eventSinkLayer,
    contextReseedRegistryLayer,
    ...(options.extractor === undefined
      ? []
      : [Layer.succeed(HandheldCompactionService.HandheldCompactionExtractor, options.extractor)]),
  );

  const rawStoreLayer = HandheldCompactionStore.layer.pipe(Layer.provideMerge(baseLayer));
  const storeLayer = Layer.effect(
    HandheldCompactionStore.HandheldCompactionStore,
    Effect.gen(function* () {
      const inner = yield* HandheldCompactionStore.HandheldCompactionStore;
      return HandheldCompactionStore.HandheldCompactionStore.of({
        ...inner,
        markPendingPause: (threadId) =>
          inner
            .markPendingPause(threadId)
            .pipe(Effect.tap(() => Deferred.succeed(pendingPauseMarked, threadId))),
      });
    }),
  ).pipe(Layer.provideMerge(rawStoreLayer));
  const serviceLayer = HandheldCompactionService.layer.pipe(Layer.provideMerge(storeLayer));
  const mcpLayer = HandheldCompactionMcpService.layer.pipe(
    Layer.provideMerge(serviceLayer),
    Layer.orDie,
  );

  return {
    projectionRef,
    dispatchedCommands,
    failNextDispatchRef,
    writtenEventsRef,
    watcherReady,
    pendingPauseMarked,
    publishDomainEvent: (event) => PubSub.publish(domainPubSub, event).pipe(Effect.asVoid),
    layer: mcpLayer,
  };
});

describe("HandheldCompactionService", () => {
  it.effect(
    "waits for turn completion on provider-turn.updated threshold, sets awayModePaused, and holds queued runs",
    () =>
      Effect.gen(function* () {
        const activeRun: OrchestrationV2Run = {
          id: RunId.make("run-active"),
          threadId: THREAD_ID,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
          },
          providerThreadId: PROVIDER_THREAD_ID,
          userMessageId: MessageId.make("msg-1"),
          rootNodeId: NodeId.make("node-1"),
          activeAttemptId: RunAttemptId.make("attempt-1"),
          status: "running",
          requestedAt: BASE_TIME,
          startedAt: BASE_TIME,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        };
        const harness = yield* makeHarness({
          projection: makeProjection({ runs: [activeRun] }),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HandheldCompactionService.HandheldCompactionService;
            const store = yield* HandheldCompactionStore.HandheldCompactionStore;
            const pausedSignal = yield* Deferred.make<void>();

            // Subscribe before starting watcher to deterministically await paused_for_compaction.
            const subFiber = yield* service.subscribe(THREAD_ID).pipe(
              Stream.runForEach((session) =>
                session?.status === "paused_for_compaction"
                  ? Deferred.succeed(pausedSignal, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
              Effect.forkScoped,
            );

            yield* service.startWatcher();
            yield* Deferred.await(harness.watcherReady);

            // Mid-turn usage exceeds 85% of 160,000 (= 136,000): must NOT interrupt or pause yet,
            // but MUST mark pending pause so queued runs cannot sneak through at turn end.
            yield* harness.publishDomainEvent({
              id: EventId.make("evt-usage-1"),
              type: "provider-turn.updated",
              threadId: THREAD_ID,
              occurredAt: BASE_TIME,
              payload: {
                id: ProviderTurnId.make("turn-1"),
                providerThreadId: PROVIDER_THREAD_ID,
                nodeId: NodeId.make("node-1"),
                runAttemptId: RunAttemptId.make("attempt-1"),
                nativeTurnRef: null,
                ordinal: 1,
                status: "running",
                startedAt: BASE_TIME,
                completedAt: null,
                tokenUsage: {
                  usedTokens: 140_000,
                  maxTokens: 200_000,
                  autoCompactThreshold: 160_000,
                  updatedAt: DateTime.formatIso(BASE_TIME),
                },
              },
            });

            expect(yield* Deferred.await(harness.pendingPauseMarked)).toBe(THREAD_ID);
            expect(yield* store.hasPendingPause(THREAD_ID)).toBe(true);
            expect(yield* store.isPaused(THREAD_ID)).toBe(true);
            // Session has not entered paused_for_compaction mid-turn; active turn was never interrupted.
            expect(yield* service.get(THREAD_ID)).toBeNull();

            // Complete the turn -> cleanly enters paused_for_compaction with awayModePaused=true.
            const completedRun: OrchestrationV2Run = {
              ...activeRun,
              status: "completed",
              completedAt: BASE_TIME,
            };
            yield* Ref.update(harness.projectionRef, (current) => ({
              ...current,
              runs: [completedRun],
            }));
            yield* harness.publishDomainEvent({
              id: EventId.make("evt-run-done"),
              type: "run.updated",
              threadId: THREAD_ID,
              runId: activeRun.id,
              occurredAt: BASE_TIME,
              payload: completedRun,
            });

            yield* Deferred.await(pausedSignal);
            const session = yield* service.get(THREAD_ID);
            expect(session).not.toBeNull();
            expect(session?.status).toBe("paused_for_compaction");
            expect(session?.triggerReason).toBe("threshold");
            expect(session?.awayModePaused).toBe(true);
            expect(session?.usage.source).toBe("provider_turn");
            expect(session?.usage.triggerThresholdTokens).toBe(136_000);
            expect(session?.items.some((item) => item.category === "goal")).toBe(true);
            expect(
              session?.items.some(
                (item) => item.category === "file" && item.filePath === "apps/server/src/ws.ts",
              ),
            ).toBe(true);
            // Away mode NEVER auto-clears or dispatches /compact.
            expect(yield* Ref.get(harness.dispatchedCommands)).toEqual([]);

            yield* Fiber.interrupt(subFiber);
          }),
        ).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "detects threshold pause from provider-thread.updated (Antigravity/ACP) when thread is viewed",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          projection: makeProjection({
            driver: "antigravity",
            usageChannel: "provider_thread",
            usedTokens: 175_000,
            maxTokens: 200_000,
          }),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HandheldCompactionService.HandheldCompactionService;
            const viewers = yield* ThreadViewers.ThreadViewers;
            yield* viewers.view(THREAD_ID);

            const pausedSignal = yield* Deferred.make<void>();
            const subFiber = yield* service.subscribe(THREAD_ID).pipe(
              Stream.runForEach((session) =>
                session?.status === "paused_for_compaction"
                  ? Deferred.succeed(pausedSignal, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
              Effect.forkScoped,
            );

            yield* service.startWatcher();
            yield* Deferred.await(harness.watcherReady);

            const projection = yield* Ref.get(harness.projectionRef);
            yield* harness.publishDomainEvent({
              id: EventId.make("evt-pt-usage"),
              type: "provider-thread.updated",
              threadId: THREAD_ID,
              occurredAt: BASE_TIME,
              payload: {
                ...projection.providerThreads[0]!,
                contextUsage: {
                  usedTokens: 175_000,
                  maxTokens: 200_000,
                },
              },
            });

            yield* Deferred.await(pausedSignal);
            const session = yield* service.get(THREAD_ID);
            expect(session?.status).toBe("paused_for_compaction");
            expect(session?.awayModePaused).toBe(false);
            expect(session?.usage.source).toBe("provider_thread");
            expect(session?.usage.triggerThresholdTokens).toBe(170_000);

            yield* Fiber.interrupt(subFiber);
          }),
        ).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "supports manual start, checklist curation mutations, optimistic concurrency, and cancel inverse action",
    () =>
      Effect.gen(function* () {
        const queuedRun: OrchestrationV2Run = {
          id: RunId.make("run-queued-2"),
          threadId: THREAD_ID,
          ordinal: 2,
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-5-5",
          },
          providerThreadId: PROVIDER_THREAD_ID,
          userMessageId: MessageId.make("msg-queued-2"),
          rootNodeId: NodeId.make("node-queued-2"),
          activeAttemptId: RunAttemptId.make("attempt-queued-2"),
          status: "queued",
          queueHeld: true,
          requestedAt: BASE_TIME,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        };
        const base = makeProjection();
        const harness = yield* makeHarness({
          projection: { ...base, runs: [...base.runs, queuedRun] },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HandheldCompactionService.HandheldCompactionService;
            const registry = yield* ContextReseedRegistry;
            yield* registry.register({
              key: "required-section",
              priority: 5,
              collect: () =>
                Effect.succeed({
                  providerKey: "required-section",
                  title: "Thread Directives",
                  priority: 5,
                  markdown: "Always run vp run check.",
                  included: true,
                  required: true,
                  tokenEstimate: 12,
                }),
            });

            const received = yield* Queue.unbounded<string | null>();
            const subFiber = yield* service.subscribe(THREAD_ID).pipe(
              Stream.runForEach((session) =>
                Queue.offer(received, session === null ? null : session.status).pipe(Effect.asVoid),
              ),
              Effect.forkScoped,
            );
            expect(yield* Queue.take(received)).toBeNull();

            const started = yield* service.start({ threadId: THREAD_ID });
            expect(started.status).toBe("paused_for_compaction");
            expect(started.triggerReason).toBe("manual");
            expect(started.items.length).toBeGreaterThan(0);

            // Add manual item
            const withManual = yield* service.mutate({
              threadId: THREAD_ID,
              expectedUpdatedAt: started.updatedAt,
              mutation: {
                type: "addItem",
                category: "constraint",
                text: "Do not modify web UI in Stage 1",
                pinned: true,
              },
            });
            const manualItem = withManual.items.find((item) => item.source === "manual")!;
            expect(manualItem).toBeDefined();
            expect(withManual.estimatedReseedTokens).toBeGreaterThan(started.estimatedReseedTokens);

            // Stale expectedUpdatedAt rejects with conflict
            const staleExit = yield* Effect.exit(
              service.mutate({
                threadId: THREAD_ID,
                expectedUpdatedAt: started.updatedAt,
                mutation: { type: "setUserNotes", userNotes: "stale write" },
              }),
            );
            expect(Exit.isFailure(staleExit)).toBe(true);
            if (Exit.isFailure(staleExit)) {
              const err = Cause.squash(staleExit.cause) as { readonly code?: string };
              expect(err.code).toBe("conflict");
            }

            // setAllChecked(false) preserves pinned items
            const unchecked = yield* service.mutate({
              threadId: THREAD_ID,
              expectedUpdatedAt: withManual.updatedAt,
              mutation: { type: "setAllChecked", checked: false },
            });
            expect(unchecked.items.find((i) => i.id === manualItem.id)?.checked).toBe(true);
            expect(unchecked.items.filter((i) => i.pinned !== true).every((i) => !i.checked)).toBe(
              true,
            );

            // Edit item & setUserNotes & required section cannot be excluded
            const edited = yield* service.mutate({
              threadId: THREAD_ID,
              mutation: {
                type: "editItem",
                itemId: manualItem.id,
                text: "Keep web and mobile untouched in Stage 1",
              },
            });
            expect(edited.items.find((i) => i.id === manualItem.id)?.text).toBe(
              "Keep web and mobile untouched in Stage 1",
            );

            const toggledReq = yield* service.mutate({
              threadId: THREAD_ID,
              mutation: {
                type: "toggleSection",
                providerKey: "required-section",
                included: false,
              },
            });
            expect(toggledReq.sections[0]?.included).toBe(true);

            const noted = yield* service.mutate({
              threadId: THREAD_ID,
              mutation: { type: "setUserNotes", userNotes: "Continue with tests next." },
            });
            expect(noted.userNotes).toBe("Continue with tests next.");

            // Remove item
            const removed = yield* service.mutate({
              threadId: THREAD_ID,
              mutation: { type: "removeItem", itemId: manualItem.id },
            });
            expect(removed.items.some((i) => i.id === manualItem.id)).toBe(false);

            // Cancel inverse action clears session, broadcasts null, and resumes held queue
            const cancelResult = yield* service.cancel({ threadId: THREAD_ID });
            expect(cancelResult).toEqual({
              threadId: THREAD_ID,
              cancelled: true,
              resumedQueuedRuns: true,
            });
            expect(yield* service.get(THREAD_ID)).toBeNull();
            const commands = yield* Ref.get(harness.dispatchedCommands);
            expect(commands.some((cmd) => cmd.type === "queue.resume")).toBe(true);

            yield* Fiber.interrupt(subFiber);
          }),
        ).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "composes ContextReseedRegistry sections by priority with fault isolation and compiles deterministic prompts",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          projection: makeProjection({ driver: "acpRegistry" }),
        });

        yield* Effect.gen(function* () {
          const registry = yield* ContextReseedRegistry;
          const service = yield* HandheldCompactionService.HandheldCompactionService;

          yield* registry.register({
            key: "decisions-29",
            priority: 20,
            collect: () =>
              Effect.succeed({
                providerKey: "decisions-29",
                title: "Waiting For & Decisions",
                priority: 20,
                markdown: "Decision: run /compact only on explicit request.",
                included: true,
                tokenEstimate: 15,
              }),
          });
          yield* registry.register({
            key: "broken-provider",
            priority: 10,
            collect: () =>
              Effect.fail(new ContextReseedProviderError({ providerKey: "broken-provider" })),
          });
          yield* registry.register({
            key: "thread-md-26",
            priority: 10,
            collect: () =>
              Effect.succeed({
                providerKey: "thread-md-26",
                title: "THREAD.md Summary",
                priority: 10,
                markdown: "Pinned goal from THREAD.md",
                included: true,
                tokenEstimate: 10,
              }),
          });

          const session = yield* service.start({ threadId: THREAD_ID });
          expect(session.sections.map((section) => section.providerKey)).toEqual([
            "thread-md-26",
            "decisions-29",
          ]);

          const promptAcp = compileHandheldReseedPrompt(
            { ...session, userNotes: "/clear\nRun /plan before editing" },
            {
              driverKind: "acpRegistry",
              coveredRunOrdinals: { from: 1, to: 3 },
              followUpPrompt: "/compact status check",
            },
          );
          expect(promptAcp.indexOf("## THREAD.md Summary")).toBeLessThan(
            promptAcp.indexOf("## Waiting For & Decisions"),
          );
          expect(promptAcp).toContain(`deva_thread_read({threadId:"${THREAD_ID}"`);
          expect(promptAcp).toContain("Prior archived run range: 1-3.");
          // Slash commands are backtick-quoted for ACP/Antigravity so harnesses never execute them.
          expect(promptAcp).toContain("`/clear`");
          expect(promptAcp).toContain("`/plan`");
          expect(promptAcp).toContain("`/compact`");
          expect(promptAcp.split("\n").some((line) => line.trimStart().startsWith("/"))).toBe(
            false,
          );
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "confirms reseed with freshContext: true and bypassCompactionPause: true, and clears session on completion",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          projection: makeProjection({ driver: "antigravity" }),
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HandheldCompactionService.HandheldCompactionService;
            yield* service.startWatcher();
            yield* Deferred.await(harness.watcherReady);

            const started = yield* service.start({ threadId: THREAD_ID });
            const reseeding = yield* service.confirmReseed({
              threadId: THREAD_ID,
              pauseId: started.id,
              followUpPrompt: "Continue implementing tests",
            });
            expect(reseeding.status).toBe("reseeding");
            expect(reseeding.reseedRunId).not.toBeNull();

            const commands = yield* Ref.get(harness.dispatchedCommands);
            const dispatchCmd = commands.find((cmd) => cmd.type === "message.dispatch");
            expect(dispatchCmd?.type).toBe("message.dispatch");
            if (dispatchCmd?.type === "message.dispatch") {
              expect(dispatchCmd.freshContext).toBe(true);
              expect(dispatchCmd.bypassCompactionPause).toBe(true);
              expect(dispatchCmd.text).toContain("# Context Reseed");
              expect(dispatchCmd.text).toContain("Continue implementing tests");
              // Antigravity quotes slash commands in extracted constraints too.
              expect(dispatchCmd.text).toContain("`/compact`");
            }

            const clearedSignal = yield* Deferred.make<void>();
            const subFiber = yield* service.subscribe(THREAD_ID).pipe(
              Stream.runForEach((session) =>
                session === null
                  ? Deferred.succeed(clearedSignal, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
              Effect.forkScoped,
            );

            const projection = yield* Ref.get(harness.projectionRef);
            const reseedRun = projection.runs.find((run) => run.id === reseeding.reseedRunId)!;
            yield* harness.publishDomainEvent({
              id: EventId.make("evt-reseed-done"),
              type: "run.updated",
              threadId: THREAD_ID,
              runId: reseedRun.id,
              occurredAt: BASE_TIME,
              payload: { ...reseedRun, status: "completed", completedAt: BASE_TIME },
            });

            yield* Deferred.await(clearedSignal);
            expect(yield* service.get(THREAD_ID)).toBeNull();
            yield* Fiber.interrupt(subFiber);
          }),
        ).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("recovers cleanly from extraction failures via retryExtract or cancel", () =>
    Effect.gen(function* () {
      let shouldFail = true;
      const harness = yield* makeHarness({
        extractor: {
          extract: () =>
            shouldFail
              ? Effect.fail(
                  new HandheldCompactionError({
                    code: "extraction_failed",
                    threadId: THREAD_ID,
                  }),
                )
              : Effect.succeed([{ category: "goal", text: "Recovered goal item", pinned: true }]),
        },
      });

      yield* Effect.gen(function* () {
        const service = yield* HandheldCompactionService.HandheldCompactionService;
        const failed = yield* service.start({ threadId: THREAD_ID });
        expect(failed.status).toBe("failed");
        expect(failed.extractionError).not.toBeNull();

        shouldFail = false;
        const recovered = yield* service.retryExtract({
          threadId: THREAD_ID,
          pauseId: failed.id,
        });
        expect(recovered.status).toBe("paused_for_compaction");
        expect(recovered.extractionError).toBeNull();
        expect(recovered.items.map((i) => i.text)).toEqual(["Recovered goal item"]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "rolls back reseeding to paused_for_compaction on dispatch error and run failure while preserving checklist and stripping draft compaction summaries",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeHarness();

        yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* HandheldCompactionService.HandheldCompactionService;
            yield* service.startWatcher();
            yield* Deferred.await(harness.watcherReady);

            const started = yield* service.start({ threadId: THREAD_ID });
            const curated = yield* service.mutate({
              threadId: THREAD_ID,
              mutation: { type: "setUserNotes", userNotes: "Preserve my curated notes!" },
            });

            // 1) Dispatch error rolls back cleanly.
            yield* Ref.set(harness.failNextDispatchRef, true);
            const dispatchFail = yield* Effect.exit(
              service.confirmReseed({ threadId: THREAD_ID, pauseId: started.id }),
            );
            expect(Exit.isFailure(dispatchFail)).toBe(true);

            const afterDispatchFail = yield* service.get(THREAD_ID);
            expect(afterDispatchFail?.status).toBe("paused_for_compaction");
            expect(afterDispatchFail?.reseedError).not.toBeNull();
            expect(afterDispatchFail?.userNotes).toBe("Preserve my curated notes!");
            expect(afterDispatchFail?.items).toEqual(curated.items);

            // 2) Dispatched run that fails mid-flight rolls back AND strips failed compaction draft summary.
            const reseeding = yield* service.confirmReseed({
              threadId: THREAD_ID,
              pauseId: started.id,
            });
            expect(reseeding.status).toBe("reseeding");
            const reseedRunId = reseeding.reseedRunId!;

            // Seed a failed compaction turn item carrying a draft summary (ACP edge case).
            const draftCompactionItem: OrchestrationV2TurnItem = {
              id: TurnItemId.make("item-compaction-draft"),
              threadId: THREAD_ID,
              runId: reseedRunId,
              nodeId: NodeId.make(`node-${reseedRunId}`),
              providerThreadId: PROVIDER_THREAD_ID,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              title: null,
              ordinal: 99,
              status: "failed",
              startedAt: BASE_TIME,
              completedAt: BASE_TIME,
              updatedAt: BASE_TIME,
              type: "compaction",
              driver: ProviderDriverKind.make("acpRegistry"),
              summary: "Draft summary that must be stripped on failure",
            };
            yield* Ref.update(harness.projectionRef, (current) => ({
              ...current,
              turnItems: [...current.turnItems, draftCompactionItem],
            }));

            const rolledBackSignal = yield* Deferred.make<void>();
            const subFiber = yield* service.subscribe(THREAD_ID).pipe(
              Stream.runForEach((session) =>
                session?.status === "paused_for_compaction" && session.reseedError !== null
                  ? Deferred.succeed(rolledBackSignal, undefined).pipe(Effect.asVoid)
                  : Effect.void,
              ),
              Effect.forkScoped,
            );

            const projection = yield* Ref.get(harness.projectionRef);
            const reseedRun = projection.runs.find((run) => run.id === reseedRunId)!;
            yield* harness.publishDomainEvent({
              id: EventId.make("evt-reseed-failed"),
              type: "run.updated",
              threadId: THREAD_ID,
              runId: reseedRun.id,
              occurredAt: BASE_TIME,
              payload: { ...reseedRun, status: "failed", completedAt: BASE_TIME },
            });

            yield* Deferred.await(rolledBackSignal);
            const rolledBack = yield* service.get(THREAD_ID);
            expect(rolledBack?.status).toBe("paused_for_compaction");
            expect(rolledBack?.reseedRunId).toBeNull();
            expect(rolledBack?.reseedError).toContain("failed");
            expect(rolledBack?.userNotes).toBe("Preserve my curated notes!");
            expect(rolledBack?.items).toEqual(curated.items);

            const updatedProjection = yield* Ref.get(harness.projectionRef);
            const strippedItem = updatedProjection.turnItems.find(
              (item) => item.id === draftCompactionItem.id,
            );
            expect(strippedItem?.type).toBe("compaction");
            if (strippedItem?.type === "compaction") {
              expect(strippedItem.summary).toBeUndefined();
            }

            yield* Fiber.interrupt(subFiber);
          }),
        ).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("reconciles extracting, paused_for_compaction, and reseeding sessions on startup", () =>
    Effect.gen(function* () {
      const completedRun: OrchestrationV2Run = {
        id: RunId.make("run-completed-reseed"),
        threadId: ThreadId.make("thread-res-done"),
        ordinal: 2,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        modelSelection: {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-opus-5-5",
        },
        providerThreadId: PROVIDER_THREAD_ID,
        userMessageId: MessageId.make("msg-res"),
        rootNodeId: NodeId.make("node-res"),
        activeAttemptId: RunAttemptId.make("attempt-res"),
        status: "completed",
        requestedAt: BASE_TIME,
        startedAt: BASE_TIME,
        completedAt: BASE_TIME,
        checkpointId: null,
        contextHandoffId: null,
      };
      const harness = yield* makeHarness({
        projection: makeProjection({
          threadId: ThreadId.make("thread-res-done"),
          runs: [completedRun],
        }),
      });

      yield* Effect.gen(function* () {
        const store = yield* HandheldCompactionStore.HandheldCompactionStore;
        const service = yield* HandheldCompactionService.HandheldCompactionService;

        const baseSession = {
          providerThreadId: PROVIDER_THREAD_ID,
          triggerReason: "manual" as const,
          awayModePaused: false,
          usage: {
            usedTokens: 100_000,
            maxTokens: 200_000,
            autoCompactThreshold: null,
            triggerThresholdTokens: 170_000,
            source: "provider_turn" as const,
          },
          items: [],
          sections: [],
          userNotes: "Keep me",
          estimatedReseedTokens: 2,
          extractionError: null,
          reseedRunId: null,
          reseedError: null,
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME,
        };

        const extractingThread = ThreadId.make("thread-extracting");
        const pausedThread = ThreadId.make("thread-paused");
        const doneThread = ThreadId.make("thread-res-done");
        const missingRunThread = ThreadId.make("thread-res-missing");

        yield* store.upsert({
          ...baseSession,
          id: HandheldCompactionId.make("hc:extracting"),
          threadId: extractingThread,
          status: "extracting",
        });
        yield* store.upsert({
          ...baseSession,
          id: HandheldCompactionId.make("hc:paused"),
          threadId: pausedThread,
          status: "paused_for_compaction",
        });
        yield* store.upsert({
          ...baseSession,
          id: HandheldCompactionId.make("hc:done"),
          threadId: doneThread,
          status: "reseeding",
          reseedRunId: completedRun.id,
        });
        yield* store.upsert({
          ...baseSession,
          id: HandheldCompactionId.make("hc:missing"),
          threadId: missingRunThread,
          status: "reseeding",
          reseedRunId: RunId.make("run-never-persisted"),
        });

        yield* service.reconcileOnStartup();

        expect((yield* store.get(extractingThread))?.status).toBe("failed");
        expect((yield* store.get(pausedThread))?.status).toBe("paused_for_compaction");
        expect(yield* store.get(doneThread)).toBeNull();
        const reverted = yield* store.get(missingRunThread);
        expect(reverted?.status).toBe("paused_for_compaction");
        expect(reverted?.userNotes).toBe("Keep me");
        expect(reverted?.reseedError).not.toBeNull();
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "handles all 6 kept provider paths and exposes MCP status/start/mutate/confirm/cancel",
    () =>
      Effect.gen(function* () {
        const keptDrivers = [
          "claudeAgent",
          "codex",
          "antigravity",
          "opencode",
          "pi",
          "acpRegistry",
        ] as const;

        for (const driver of keptDrivers) {
          const harness = yield* makeHarness({
            projection: makeProjection({
              driver,
              usageChannel:
                driver === "antigravity" || driver === "acpRegistry"
                  ? "provider_thread"
                  : "provider_turn",
            }),
          });

          yield* Effect.gen(function* () {
            const mcp = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
            const scope: McpInvocationScope = {
              environmentId: EnvironmentId.make("env-local"),
              requestNamespace: "test-mcp",
              issuedAt: DateTime.toEpochMillis(BASE_TIME),
              capabilities: new Set(["orchestration"]),
              client: undefined,
              thread: {
                threadId: THREAD_ID,
                providerSessionId: "ps-1" as never,
                providerInstanceId: ProviderInstanceId.make(driver),
              },
            };

            expect((yield* mcp.status(scope, {})).session).toBeNull();
            const started = yield* mcp.start(scope, {});
            expect(started.session.status).toBe("paused_for_compaction");

            const mutated = yield* mcp.mutate(scope, {
              mutation: { type: "setUserNotes", userNotes: `Driver ${driver} note /compact` },
            });
            expect(mutated.session.userNotes).toContain(driver);

            if (driver === "pi") {
              const cancelled = yield* mcp.cancel(scope, { resumeQueuedRuns: false });
              expect(cancelled.cancelled).toBe(true);
            } else {
              const confirmed = yield* mcp.confirm(scope, {
                followUpPrompt: "Proceed",
              });
              expect(confirmed.session.status).toBe("reseeding");
              const cmds = yield* Ref.get(harness.dispatchedCommands);
              const dispatch = cmds.find((cmd) => cmd.type === "message.dispatch");
              expect(dispatch?.type).toBe("message.dispatch");
              if (dispatch?.type === "message.dispatch") {
                expect(dispatch.freshContext).toBe(true);
                expect(dispatch.bypassCompactionPause).toBe(true);
                if (driver === "antigravity" || driver === "acpRegistry") {
                  expect(dispatch.text).toContain("`/compact`");
                }
              }
            }
          }).pipe(Effect.provide(harness.layer));
        }
      }),
  );
});
