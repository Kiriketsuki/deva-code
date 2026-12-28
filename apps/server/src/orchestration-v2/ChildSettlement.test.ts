import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IsoDateTime,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  PositiveInt,
  ProjectId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ThreadPullRequestLink,
  TurnItemId,
} from "@deva/contracts";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Latch from "effect/Latch";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import {
  makeMessage,
  makeProviderThread,
  makeRun,
  makeThread,
  messageUpdatedEvent,
  providerThreadUpdatedEvent,
  runEvent,
  TEST_PROVIDER_DRIVER,
  TEST_PROVIDER_INSTANCE_ID,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as GitManager from "../git/GitManager.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as EventSink from "./EventSink.ts";
import * as OrchestrationEventBus from "./OrchestrationEventBus.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const projectId = ProjectId.make("project:child-settlement");
const parentId = ThreadId.make("thread:child-settlement:parent");
const childId = ThreadId.make("thread:child-settlement:child");
const start = DateTime.makeUnsafe("2026-12-27T12:00:00.000Z");
const isoStart = IsoDateTime.make("2026-12-27T12:00:00.000Z");

const fromProvider = { createdBy: "agent", creationSource: "provider" } as const;
const SWEEP_STATEMENTS_ON_MAIN = 3;

const adapter = {
  instanceId: TEST_PROVIDER_INSTANCE_ID,
  driver: TEST_PROVIDER_DRIVER,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("These tests write each run themselves"),
} as ProviderAdapter.ProviderAdapter["Service"];

type LayerDatabase = NonNullable<ProviderReplayHarness.ProviderReplayLayerOptions["databaseLayer"]>;
const layerStoresOf = (layerDatabase: LayerDatabase) =>
  Layer.mergeAll(
    layerDatabase,
    NodeServices.layer,
    NodeCrypto.layer,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "child-settlement" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        settings: { autoResumeLimitedThreads: true },
      },
    ),
  );
const layerStores = layerStoresOf(SqlitePersistence.layerMemory);
/**
 * Starts each reader connection before the test clock moves. A jump of that clock ends the startup
 * of a reader, and the reads then share the connection of the writes.
 */
const layerReadersStarted = Layer.effectDiscard(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const allStarted = yield* Latch.make();
    let started = 0;
    yield* Effect.forEach(
      Array.from({ length: NodeSqliteClient.READER_POOL_SIZE }),
      () =>
        sql
          .withTransaction(
            Effect.gen(function* () {
              yield* sql`SELECT 1`;
              started += 1;
              if (started === NodeSqliteClient.READER_POOL_SIZE) yield* allStarted.open;
              yield* allStarted.await;
            }),
          )
          .pipe(NodeSqliteClient.readOnly),
      { concurrency: "unbounded", discard: true },
    );
  }),
);
/** A database file with the reader connections of a real server. A write can commit during a read. */
const layerFileStores = layerStoresOf(
  Layer.unwrap(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "child-settlement-" });
      return layerReadersStarted.pipe(
        Layer.provideMerge(SqlitePersistence.layerFromPath(`${directory}/state.sqlite`)),
      );
    }),
  ).pipe(Layer.provide(NodeServices.layer)),
);

/** What the parts outside the server say. The tests change it to set or end a hold. */
interface Outside {
  terminalBusy: boolean;
  changedFiles: boolean;
  /** Runs once, after the reader loaded a message of the parent and before its next read. */
  afterMessageRead: Effect.Effect<unknown> | null;
  /** The calls that end the Constitution helpers of closed threads, and of each sweep. */
  readonly endedHelpers?: Array<ThreadId | "sweep">;
}

const layerOutside = (outside: Outside) =>
  Layer.mergeAll(
    Layer.succeed(CoordinatorQueueService.CoordinatorQueueService, {
      closeEndedHelpers: (threadId?: ThreadId) =>
        Effect.sync(() => void outside.endedHelpers?.push(threadId ?? "sweep")),
    } as unknown as CoordinatorQueueService.CoordinatorQueueService["Service"]),
    Layer.succeed(GitManager.GitManager, {
      invalidateStatus: () => Effect.void,
      localStatus: () =>
        Effect.sync(() => ({ isRepo: true, hasWorkingTreeChanges: outside.changedFiles })),
    } as unknown as GitManager.GitManager["Service"]),
    Layer.succeed(PullRequestService.PullRequestService, {
      subscribeMerges: Effect.succeed(Stream.never),
      subscribeRefreshes: Stream.never,
    } as unknown as PullRequestService.PullRequestService["Service"]),
    Layer.succeed(TerminalManager.TerminalManager, {
      hasActiveSubprocess: () => Effect.sync(() => outside.terminalBusy),
      closeOnSettle: () => Effect.void,
    } as unknown as TerminalManager.TerminalManager["Service"]),
    Layer.succeed(ProjectStore.ProjectStoreV2, {
      listShells: () => Effect.succeed([]),
      getShell: () => Effect.succeedSome({ id: projectId, scripts: [] }),
    } as unknown as ProjectStore.ProjectStoreV2["Service"]),
    Layer.succeed(
      RepositoryIdentityResolver.RepositoryIdentityResolver,
      {} as unknown as RepositoryIdentityResolver.RepositoryIdentityResolver["Service"],
    ),
    Layer.succeed(
      ProjectSetupScriptRunner.ProjectSetupScriptRunner,
      ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
        runForThread: () => Effect.succeed({ status: "no-script" as const }),
      }),
    ),
    // Both day settings are off, so only the rule under test can settle a launched child.
    ServerSettings.layerTest({
      sidebarAutoSettleOnMerge: false,
      sidebarAutoSettleAfterDays: null,
      projectSettingsOverrides: {
        [projectId]: {
          defaultProjectScripts: [
            {
              id: "cleanup",
              name: "Cleanup",
              command: "cleanup",
              icon: "build",
              runOnWorktreeCreate: false,
              runOnSettle: true,
            },
          ],
        },
      },
    }),
  );

/** Only the settlement service reads through this store, so the event bus cannot take the hook. */
const storeWithHook = (
  store: ProjectionStore.ProjectionStoreV2["Service"],
  outside: Outside,
): ProjectionStore.ProjectionStoreV2["Service"] => ({
  ...store,
  getMessagesById: (threadId, messageIds) =>
    store.getMessagesById(threadId, messageIds).pipe(
      Effect.tap((messages) => {
        if (threadId !== parentId || messages.size === 0) return Effect.void;
        const hook = outside.afterMessageRead ?? Effect.void;
        outside.afterMessageRead = null;
        return hook;
      }),
    ),
});

const makeHarness = (outside: Outside) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const sql = yield* SqlClient.SqlClient;
    let sequence = 0;
    const nextId = (label: string) => `child-settlement:${label}:${(sequence += 1)}`;
    const write = (...events: ReadonlyArray<OrchestrationV2DomainEvent>) => sink.write({ events });
    const thread = (threadId: ThreadId) =>
      orchestrator
        .getThreadProjection(threadId)
        .pipe(Effect.map((projection) => projection.thread));
    const runs = (threadId: ThreadId) =>
      orchestrator.getThreadProjection(threadId).pipe(Effect.map((projection) => projection.runs));

    /** Starts the real event bus and the real settlement service, as a server start does. */
    const startServer = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const services = yield* Layer.buildWithMemoMap(
        Layer.merge(OrchestrationEventBus.layer, PendingSettleScripts.layer).pipe(
          Layer.provideMerge(layerOutside(outside)),
        ),
        yield* Layer.makeMemoMap,
        scope,
      );
      const bus = Context.get(services, OrchestrationEventBus.OrchestrationEventBus);
      yield* bus.start().pipe(Scope.provide(scope));
      const settlement = yield* ThreadSettlementService.make.pipe(
        Effect.provideService(
          ProjectionStore.ProjectionStoreV2,
          storeWithHook(yield* ProjectionStore.ProjectionStoreV2, outside),
        ),
        Effect.provide(services),
        Scope.provide(scope),
      );
      yield* settlement.start().pipe(Scope.provide(scope));
      return { bus, settlement, stop: Scope.close(scope, Exit.void) };
    });
    let server = yield* startServer;
    yield* Effect.addFinalizer(() => server.stop);

    const tick = TestClock.adjust("1 second");
    const deliverNotices = Effect.gen(function* () {
      yield* server.bus.drain;
      yield* TestClock.adjust("300 millis");
      yield* server.bus.drain;
    });
    /** Runs the sweep of each minute, the safety net after a hold ends. */
    const sweep = Effect.gen(function* () {
      yield* TestClock.adjust("1 minute");
      yield* server.settlement.drain;
    });

    const startRun = Effect.fnUntraced(function* (
      threadId: ThreadId,
      message: Parameters<typeof makeMessage>[3],
      overrides: Partial<OrchestrationV2Run> = {},
    ) {
      yield* tick;
      const now = yield* DateTime.now;
      const ordinal = (yield* runs(threadId)).length + 1;
      const runId = RunId.make(nextId("run"));
      const run = makeRun(threadId, runId, now, { ordinal, status: "running", ...overrides });
      yield* write(
        messageUpdatedEvent(
          nextId("message"),
          makeMessage(threadId, run.userMessageId!, now, { role: "user", runId, ...message }),
        ),
        runEvent(nextId("run-created"), "run.created", run),
      );
      return runId;
    });
    /** Ends the oldest open run of the thread. */
    const endRun = Effect.fnUntraced(function* (
      threadId: ThreadId,
      status: OrchestrationV2Run["status"] = "completed",
      waitFirst = true,
      ordinal?: number,
    ) {
      if (waitFirst) yield* tick;
      const now = yield* DateTime.now;
      const run = (yield* runs(threadId)).find((candidate) =>
        ordinal === undefined ? candidate.completedAt === null : candidate.ordinal === ordinal,
      );
      assert.isDefined(run, `${threadId} has no open run`);
      yield* write(
        runEvent(
          nextId("run-ended"),
          "run.updated",
          {
            ...run!,
            status,
            queuePosition: null,
            startedAt: run!.startedAt ?? now,
            completedAt: now,
          },
          now,
        ),
      );
      return run!;
    });

    const createThread = Effect.fnUntraced(function* (
      threadId: ThreadId,
      overrides: Partial<OrchestrationV2AppThread> = {},
    ) {
      const now = yield* DateTime.now;
      yield* write(
        threadCreatedEvent(
          nextId("thread"),
          makeThread(threadId, now, { projectId, ...overrides }),
        ),
      );
    });
    const fromParent = {
      createdBy: "agent",
      creationSource: "mcp",
      senderThreadId: parentId,
      envelope: { origin: "inter_thread", relation: "parent", senderThreadId: parentId },
    } as const;
    /** Launches a child of the parent. Its notice arrives only when the launch asks for one. */
    const launch = Effect.fnUntraced(function* (
      threadId: ThreadId,
      options: {
        readonly notify?: boolean;
        readonly overrides?: Partial<OrchestrationV2AppThread>;
      } = {},
    ) {
      yield* createThread(threadId, {
        createdBy: "agent",
        creationSource: "mcp",
        hierarchyParentThreadId: parentId,
        hierarchyRole: "review",
        ...options.overrides,
      });
      if (options.notify !== false) {
        yield* server.bus.subscribe({
          subscriberThreadId: parentId,
          sourceThreadId: threadId,
          eventTypes: ["thread.run_completed", "thread.settled", "thread.failed"],
          oneShot: false,
        });
      }
      return yield* startRun(threadId, fromParent);
    });
    /** A question that the running child takes at once, with or without a notice for its end. */
    const askRunning = Effect.fnUntraced(function* (
      from: ThreadId,
      to: ThreadId,
      notifyOnCompletion: boolean,
    ) {
      yield* tick;
      const active = (yield* runs(to)).find((run) => run.completedAt === null)!;
      yield* write(
        messageUpdatedEvent(
          nextId("question"),
          makeMessage(to, MessageId.make(nextId("question")), yield* DateTime.now, {
            role: "user",
            runId: active.id,
            ...fromParent,
            senderThreadId: from,
            envelope: { ...fromParent.envelope, notifyOnCompletion },
          }),
        ),
      );
    });
    /** A direct `deva_thread_send` through the real dispatch. */
    const send = Effect.fnUntraced(function* (
      from: ThreadId,
      to: ThreadId,
      relation: "parent" | "child" | "peer",
      notifyOnCompletion = true,
    ) {
      yield* tick;
      const key = nextId("thread-send");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:${key}`),
        messageId: MessageId.make(`message:${key}`),
        threadId: to,
        text: "A direct message",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
        senderThreadId: from,
        envelope: { origin: "inter_thread", relation, senderThreadId: from, notifyOnCompletion },
      });
    });
    const lastReport = orchestrator
      .getThreadProjection(parentId)
      .pipe(
        Effect.map(({ messages }) =>
          messages.findLast((message) => message.senderThreadId === childId)!,
        ),
      );
    /** The server gives a promoted or requeued message a new time. */
    const moveReport = Effect.fnUntraced(function* (report: ReturnType<typeof makeMessage>) {
      yield* tick;
      const now = yield* DateTime.now;
      yield* write(
        messageUpdatedEvent(nextId("move"), { ...report, createdAt: now, updatedAt: now }),
      );
    });
    /** A report that a run of the parent takes while it works. */
    const steerReport = Effect.fnUntraced(function* (runId: RunId) {
      yield* tick;
      const key = nextId("thread-send");
      yield* sink.write({
        commandId: CommandId.make(`command:${key}`),
        events: [
          messageUpdatedEvent(
            nextId("report"),
            makeMessage(parentId, MessageId.make(`message:${key}`), yield* DateTime.now, {
              role: "user",
              runId,
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: childId,
              envelope: { origin: "inter_thread", relation: "child", senderThreadId: childId },
            }),
          ),
        ],
      });
    });
    const patchThread = Effect.fnUntraced(function* (
      threadId: ThreadId,
      patch: Partial<OrchestrationV2AppThread>,
    ) {
      yield* write({
        id: EventId.make(nextId("patch")),
        type: "thread.metadata-updated",
        threadId,
        occurredAt: yield* DateTime.now,
        payload: { ...(yield* thread(threadId)), ...patch },
      });
    });
    const isSettled = (threadId: ThreadId) =>
      thread(threadId).pipe(Effect.map((current) => current.settledOverride === "settled"));
    const wakes = orchestrator
      .getThreadProjection(parentId)
      .pipe(
        Effect.map((projection) =>
          projection.messages
            .filter((message) => message.id.startsWith("message:event-bus:"))
            .map((message) => message.text),
        ),
      );
    /** Waits for the first settle events, without a sweep of the minute. It also reads stored ones. */
    const settledAtOnce = (count: number) =>
      orchestrator.streamDomainEventsFrom(0).pipe(
        Stream.filter((event) => event.type === "thread.settled"),
        Stream.take(count),
        Stream.runCollect,
      );

    yield* createThread(parentId);
    return {
      orchestrator,
      sql,
      write,
      nextId,
      runs,
      thread,
      deliverNotices,
      sweep,
      sweepsDone: Effect.suspend(() => server.settlement.drain),
      startRun,
      endRun,
      endRunOf: (threadId: ThreadId, ordinal: number, status: OrchestrationV2Run["status"]) =>
        endRun(threadId, status, true, ordinal),
      createThread,
      launch,
      send,
      askRunning,
      steerReport,
      lastReport,
      moveReport,
      patchThread,
      isSettled,
      wakes,
      settledAtOnce,
      restartServer: Effect.gen(function* () {
        yield* server.stop;
        server = yield* startServer;
      }),
      stopServer: Effect.suspend(() => server.stop),
      startServer: startServer.pipe(
        Effect.tap((next) => Effect.sync(() => void (server = next))),
        Effect.asVoid,
      ),
    };
  });

type Harness = Effect.Success<ReturnType<typeof makeHarness>>;

const withServer = <A, E, R>(
  body: (harness: Harness, outside: Outside) => Effect.Effect<A, E, R>,
  layer: typeof layerStores = layerStores,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(DateTime.toEpochMillis(start));
    const outside: Outside = {
      terminalBusy: false,
      changedFiles: false,
      afterMessageRead: null,
      endedHelpers: [],
    };
    return yield* body(yield* makeHarness(outside), outside);
  }).pipe(Effect.scoped, Effect.provide(layer));

/** The child ended, its notice woke the parent, and the parent run is at work on it. */
const noticeAtWork = Effect.fnUntraced(function* (
  harness: Harness,
  overrides: Partial<OrchestrationV2AppThread> = {},
) {
  yield* harness.launch(childId, { overrides });
  yield* harness.endRun(childId);
  yield* harness.deliverNotices;
  assert.lengthOf(yield* harness.wakes, 1);
});

const steerItem = (
  messageId: MessageId,
  runId: RunId,
  now: DateTime.Utc,
  overrides: {
    readonly status: "pending" | "completed";
    readonly inputIntent?: "steer" | "queued_turn";
  },
) =>
  ({
    id: TurnItemId.make(`turn-item:message:${encodeURIComponent(messageId)}`),
    createdBy: "agent",
    creationSource: "mcp",
    type: "user_message",
    threadId: parentId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 2,
    title: null,
    startedAt: now,
    completedAt: now,
    updatedAt: now,
    messageId,
    inputIntent: "steer",
    text: "Report",
    attachments: [],
    ...overrides,
  }) as const;

const pullRequestLink = (overrides: Partial<ThreadPullRequestLink>): ThreadPullRequestLink => ({
  host: "github.com",
  repository: "sample-org/app",
  number: PositiveInt.make(7),
  url: "https://github.com/sample-org/app/pull/7",
  source: "created",
  linkedAt: isoStart,
  snapshot: {
    state: "open",
    title: "Change the app",
    headBranch: "feature/7",
    baseBranch: "main",
    isDraft: false,
    updatedAt: isoStart,
    syncedAt: isoStart,
    headSha: "deadbeef1234",
    checksState: "passing",
  },
  stack: null,
  ...overrides,
});

type HoldStep = (
  harness: Harness,
  outside: Outside,
) => Effect.Effect<
  unknown,
  | SqlError.SqlError
  | OrchestrationEventBus.OrchestrationEventBusError
  | Effect.Error<ReturnType<Harness["patchThread"] | Harness["write"]>>
>;

describe("the settle of a launched child", () => {
  it.effect("settles a review child at once when its parent ends the run with the notice", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        // The review target stays open. A reviewer does not own it.
        yield* noticeAtWork(harness, {
          pullRequests: [pullRequestLink({ source: "agent", reviewTarget: true })],
        });
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        const [event] = yield* harness.settledAtOnce(1);
        assert.strictEqual(event?.threadId, childId);
        assert.strictEqual(
          event?.type === "thread.settled" ? event.settledByThreadId : undefined,
          parentId,
        );
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 1);
      }),
    ),
  );

  it.effect("settles ten children of one wake and sends the parent no settle wake", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const children = Array.from({ length: 10 }, (_, index) => ThreadId.make(`child:${index}`));
        yield* Effect.forEach(children, (child) => harness.launch(child), { discard: true });
        yield* Effect.forEach(children, (child) => harness.endRun(child, "completed", false), {
          discard: true,
        });
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 1);
        yield* harness.endRun(parentId);
        const events = yield* harness.settledAtOnce(children.length);
        assert.sameMembers(
          events.map((event) => event.threadId),
          children,
        );
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 1);
      }),
    ),
  );

  it.effect("waits for the second result after a second message in the same run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* noticeAtWork(harness);
        yield* harness.send(parentId, childId, "parent");
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each(["failed", "cancelled", "interrupted"] as const)(
    "keeps the child after a parent run that ended %s until its continuation completes",
    (status) =>
      withServer((harness) =>
        Effect.gen(function* () {
          yield* noticeAtWork(harness);
          const cut = yield* harness.endRun(parentId, status);
          yield* harness.sweep;
          assert.isFalse(yield* harness.isSettled(childId));
          const now = yield* DateTime.now;
          yield* harness.write(
            runEvent(
              harness.nextId("continuation"),
              "run.created",
              makeRun(parentId, RunId.make("run:continuation"), now, {
                ordinal: cut.ordinal + 1,
                status: "running",
                ...(status === "failed"
                  ? { usageLimitContinuationOfRunId: cut.id }
                  : { restartContinuationOfRunId: cut.id }),
              }),
            ),
          );
          yield* harness.sweep;
          assert.isFalse(yield* harness.isSettled(childId));
          yield* harness.endRun(parentId);
          yield* harness.sweep;
          assert.isTrue(yield* harness.isSettled(childId));
        }),
      ),
  );

  it.effect("keeps the child after a parent run that got no news of it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.send(ThreadId.make("thread:peer"), parentId, "peer");
        yield* harness.launch(childId);
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        // The notice waits in the queue behind the run that works on something else.
        assert.lengthOf(yield* harness.wakes, 1);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("settles the child when the services were down at the end of the parent run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* noticeAtWork(harness);
        yield* harness.stopServer;
        yield* harness.endRun(parentId);
        yield* harness.startServer;
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("settles the child when the services restart between the notice and the end", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* noticeAtWork(harness);
        yield* harness.restartServer;
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  const holds: ReadonlyArray<{
    readonly name: string;
    readonly set: HoldStep;
    readonly end: HoldStep;
    /** The commit of the settle checks this hold again. */
    readonly atCommit?: true;
  }> = [
    {
      name: "a queued turn",
      set: (harness) => queueTurn(harness),
      end: (harness) => useNextResult(harness),
    },
    {
      name: "background work",
      set: (harness) => background(harness, [{ taskId: "command-1", kind: "background_task" }]),
      end: (harness) => background(harness, []),
    },
    {
      name: "an active terminal",
      set: (_, outside) => Effect.sync(() => void (outside.terminalBusy = true)),
      end: (_, outside) => Effect.sync(() => void (outside.terminalBusy = false)),
    },
    {
      name: "an open request",
      atCommit: true,
      set: (harness) => request(harness, "pending"),
      end: (harness) => request(harness, "resolved"),
    },
    {
      name: "an open question card",
      atCommit: true,
      set: ({ sql }) => sql`
        INSERT INTO coordinator_needs_you_items
          (item_id, thread_id, title, summary, category, priority, options_json, status,
           created_at, updated_at)
        VALUES ('card:1', ${childId}, 'Pick', '', 'ui', 'normal', '[]', 'open',
          ${isoStart}, ${isoStart})
      `,
      end: ({ sql }) => sql`UPDATE coordinator_needs_you_items SET status = 'dismissed'`,
    },
    {
      name: "an open wait",
      atCommit: true,
      set: ({ sql }) => sql`
        INSERT INTO coordinator_wait_items
          (item_id, thread_id, label, kind, target_key, status, created_at, updated_at)
        VALUES ('wait:1', ${childId}, 'deploy', 'external', 'deploy', 'open',
          ${isoStart}, ${isoStart})
      `,
      end: ({ sql }) => sql`UPDATE coordinator_wait_items SET status = 'resolved'`,
    },
    {
      name: "a pull request watch",
      set: ({ patchThread }) =>
        patchThread(childId, {
          pullRequests: [
            pullRequestLink({
              source: "agent",
              watch: {
                startedAt: isoStart,
                headSha: "deadbeef1234",
                failedChecks: [],
                passed: true,
                passedChecks: ["ci"],
                remarksThrough: isoStart,
                remarkIds: [],
                conflicting: false,
                wakes: 0,
              },
            }),
          ],
        }),
      end: ({ patchThread }) => patchThread(childId, { pullRequests: [] }),
    },
    {
      name: "a pin",
      set: ({ patchThread }) => patchThread(childId, { pinnedAt: start }),
      end: ({ patchThread }) => patchThread(childId, { pinnedAt: null }),
    },
    {
      name: "a snooze",
      set: ({ patchThread }) =>
        patchThread(childId, {
          snoozedAt: DateTime.add(start, { minutes: 1 }),
          snoozedUntil: DateTime.add(start, { hours: 1 }),
        }),
      end: () => TestClock.adjust("1 hour"),
    },
    {
      name: "an open child",
      set: ({ createThread }) =>
        createThread(ThreadId.make("thread:grandchild"), { hierarchyParentThreadId: childId }),
      end: ({ patchThread }) =>
        patchThread(ThreadId.make("thread:grandchild"), { hierarchyParentThreadId: null }),
    },
    {
      name: "a bound scheduled task",
      atCommit: true,
      set: ({ sql }) => sql`
        INSERT INTO scheduled_tasks
          (task_id, title, prompt, enabled, schedule_json, project_id, thread_id,
           workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
           created_by, creation_source, created_at, updated_at, last_run_status, run_count)
        VALUES ('task:1', 'Check', 'Check', 1, '{}', ${projectId}, ${childId}, '{}', '{}',
          'full-access', 'default', 'agent', 'mcp', ${isoStart}, ${isoStart}, 'never', 0)
      `,
      end: ({ sql }) => sql`UPDATE scheduled_tasks SET enabled = 0`,
    },
    {
      name: "an open pull request of its own",
      atCommit: true,
      set: ({ patchThread }) => patchThread(childId, { pullRequests: [pullRequestLink({})] }),
      end: ({ patchThread }) => patchThread(childId, { pullRequests: [] }),
    },
    {
      name: "changed files that a settle script could remove",
      set: ({ patchThread }, outside) =>
        patchThread(childId, { worktreePath: process.cwd() }).pipe(
          Effect.andThen(Effect.sync(() => void (outside.changedFiles = true))),
        ),
      end: (_, outside) => Effect.sync(() => void (outside.changedFiles = false)),
    },
    {
      name: "changed files in a worktree that it shares with its parent",
      set: ({ patchThread }, outside) =>
        Effect.gen(function* () {
          outside.changedFiles = true;
          yield* patchThread(parentId, { worktreePath: process.cwd() });
          yield* patchThread(childId, { worktreePath: process.cwd() });
        }),
      end: (_, outside) => Effect.sync(() => void (outside.changedFiles = false)),
    },
    {
      name: "a turn that waits in the queue behind a later run",
      set: (harness) =>
        Effect.gen(function* () {
          yield* queueTurn(harness, true);
          yield* harness.startRun(childId, fromProvider);
          yield* harness.endRunOf(childId, 3, "failed");
          yield* harness.deliverNotices;
          yield* TestClock.adjust("3 minutes");
          yield* harness.endRun(parentId);
        }),
      end: (harness) =>
        Effect.gen(function* () {
          yield* harness.endRunOf(childId, 2, "cancelled");
          yield* harness.sweep;
        }),
    },
    {
      name: "an explicit policy",
      set: ({ patchThread }) => patchThread(childId, { settlePolicy: "explicit" }),
      end: ({ patchThread }) => patchThread(childId, { settlePolicy: "auto" }),
    },
    {
      name: "an immune policy",
      set: ({ patchThread }) => patchThread(childId, { settlePolicy: "immune" }),
      end: ({ patchThread }) => patchThread(childId, { settlePolicy: "auto" }),
    },
  ];
  const queueTurn = (harness: Harness, queueHeld = false) =>
    Effect.gen(function* () {
      const run = makeRun(childId, RunId.make("run:queued"), yield* DateTime.now, {
        ordinal: 2,
        status: "queued",
        queuePosition: 1,
        ...(queueHeld ? { queueHeld } : {}),
      });
      yield* harness.write(
        messageUpdatedEvent(
          harness.nextId("queued-message"),
          makeMessage(childId, run.userMessageId!, run.requestedAt, {
            role: "user",
            runId: run.id,
            createdBy: "agent",
            creationSource: "mcp",
          }),
        ),
        runEvent(harness.nextId("queued-run"), "run.created", run),
      );
    });
  /** The open run of the child ends, and the parent uses its result. */
  const useNextResult = (harness: Harness) =>
    Effect.gen(function* () {
      yield* harness.endRun(childId);
      yield* harness.deliverNotices;
      yield* harness.endRun(parentId);
    });
  const background = (
    harness: Harness,
    pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "background_task" }>,
  ) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* harness.write(
        providerThreadUpdatedEvent(
          harness.nextId("background"),
          makeProviderThread(childId, ProviderThreadId.make("provider-thread:child"), now, {
            pendingBackgroundTasks,
          }),
        ),
      );
    });
  const request = (harness: Harness, status: "pending" | "resolved") =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      yield* harness.write({
        id: EventId.make(harness.nextId("request")),
        type: "runtime-request.updated",
        threadId: childId,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("request:child"),
          nodeId: NodeId.make("node:child"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status,
          responseCapability: { type: "not_resumable", reason: "Process stopped" },
          createdAt: now,
          resolvedAt: status === "pending" ? null : now,
        },
      });
    });

  it.effect.each(holds)("keeps the child for $name, and settles it after that", (hold) =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        yield* noticeAtWork(harness);
        yield* hold.set(harness, outside);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* hold.end(harness, outside);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("keeps a child that waits for the reset of its usage limit", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const runId = yield* harness.launch(childId);
        const now = yield* DateTime.now;
        yield* harness.write(
          turnItemUpdatedEvent(harness.nextId("limit"), {
            id: TurnItemId.make("item:limit"),
            type: "error",
            threadId: childId,
            runId,
            nodeId: null,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "failed",
            title: "Usage limit reached",
            startedAt: now,
            completedAt: now,
            updatedAt: now,
            failure: {
              class: "usage_limit",
              message: "Plan limit reached.",
              code: "usageLimitExceeded",
              retryable: null,
              resetAt: DateTime.formatIso(DateTime.add(now, { hours: 1 })),
            },
          }),
        );
        yield* harness.endRun(childId, "failed");
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 1);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.send(parentId, childId, "parent");
        yield* useNextResult(harness);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("keeps a child whose last run a person started again", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const firstRunId = yield* harness.launch(childId);
        yield* harness.endRun(childId, "interrupted");
        // The person resumes the run that the parent started.
        yield* harness.startRun(childId, {}, { manualContinuationOfRunId: firstRunId });
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 2);
        yield* harness.endRun(parentId);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.send(parentId, childId, "parent");
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("makes a settled child active again on a message and starts one run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* noticeAtWork(harness);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
        yield* harness.send(parentId, childId, "parent");
        assert.isFalse(yield* harness.isSettled(childId));
        const [, second, ...others] = yield* harness.runs(childId);
        assert.lengthOf(others, 0);
        assert.include(["preparing", "starting", "running"], second?.status);
        yield* harness.endRun(childId);
        yield* harness.sweep;
        // The parent used the first result. That says nothing about the second one.
        assert.isFalse(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("takes a report as proof, also when a run at work takes it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const parentRun = yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, { notify: false });
        yield* harness.steerReport(parentRun);
        yield* harness.endRun(childId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
        assert.lengthOf(yield* harness.wakes, 0);
      }),
    ),
  );

  it.effect("still knows the report after maintenance removed its event", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId, { notify: false });
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(childId);
        yield* harness.patchThread(childId, { pullRequests: [pullRequestLink({})] });
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.stopServer;
        yield* TestClock.adjust("2 days");
        yield* harness.sql`DELETE FROM orchestration_events`;
        yield* harness.patchThread(childId, { pullRequests: [] });
        yield* harness.startServer;
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each([
    { name: "an old report that moved past the next question", settles: false },
    { name: "a last report that moved past the end of the run", settles: true },
  ])("reads the true send time of $name without its event", ({ settles }) =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId, { notify: false });
        yield* harness.send(childId, parentId, "child");
        if (settles) {
          yield* harness.endRun(childId);
          yield* harness.moveReport(yield* harness.lastReport);
        } else {
          yield* harness.askRunning(parentId, childId, false);
          yield* harness.moveReport(yield* harness.lastReport);
          yield* harness.endRun(childId);
        }
        yield* harness.deliverNotices;
        yield* harness.patchThread(childId, { pinnedAt: start });
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.stopServer;
        yield* TestClock.adjust("2 days");
        yield* harness.sql`DELETE FROM orchestration_events`;
        yield* harness.patchThread(childId, { pinnedAt: null });
        yield* harness.startServer;
        yield* harness.sweep;
        assert.lengthOf(yield* harness.wakes, 0);
        assert.strictEqual(yield* harness.isSettled(childId), settles);
        if (settles) return;
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(parentId);
        yield* harness.send(parentId, childId, "parent");
        yield* useNextResult(harness);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each([{ promoted: false }, { promoted: true }])(
    "takes no proof from a report that somebody edited in the queue, promoted $promoted",
    ({ promoted }) =>
      withServer((harness) =>
        Effect.gen(function* () {
          yield* harness.send(ThreadId.make("thread:peer"), parentId, "peer");
          yield* harness.launch(childId, { notify: false });
          yield* harness.send(childId, parentId, "child");
          yield* harness.orchestrator.dispatch({
            type: "queued-run.edit",
            commandId: CommandId.make(harness.nextId("edit")),
            threadId: parentId,
            runId: (yield* harness.runs(parentId)).find((run) => run.status === "queued")!.id,
            text: "Other work",
            createdBy: "agent",
            creationSource: "mcp",
          });
          // A promotion gives the message two new times that are equal.
          if (promoted) yield* harness.moveReport(yield* harness.lastReport);
          yield* harness.endRun(childId);
          yield* harness.endRun(parentId);
          yield* harness.endRun(parentId);
          yield* harness.sweep;
          assert.isFalse(yield* harness.isSettled(childId));
          yield* harness.send(parentId, childId, "parent");
          yield* TestClock.adjust("10 minutes");
          yield* useNextResult(harness);
          yield* harness.sweep;
          assert.isTrue(yield* harness.isSettled(childId));
        }),
      ),
  );

  it.effect("waits for the last report when the server moved an early one behind it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const parentRun = yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, { notify: false });
        yield* harness.steerReport(parentRun);
        const early = yield* harness.lastReport;
        yield* harness.endRun(parentId);
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(childId);
        yield* harness.moveReport(early);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each(["report", "notice"] as const)(
    "takes no proof from a steered %s that the provider did not read",
    (kind) =>
      withServer((harness) =>
        Effect.gen(function* () {
          yield* harness.launch(childId, { notify: kind === "notice" });
          if (kind === "notice") {
            yield* harness.endRun(childId);
            yield* harness.deliverNotices;
            yield* harness.endRun(parentId, "cancelled");
          }
          const parentRun = yield* harness.startRun(parentId, {});
          if (kind === "report") {
            yield* harness.steerReport(parentRun);
            yield* harness.endRun(childId);
          }
          const { messages } = yield* harness.orchestrator.getThreadProjection(parentId);
          const message = messages.find((candidate) =>
            kind === "report"
              ? candidate.senderThreadId === childId
              : candidate.id.startsWith("message:event-bus:"),
          )!;
          const messageId = message.id;
          // The run at work takes the message as a steer.
          yield* harness.write(
            messageUpdatedEvent(harness.nextId("steered"), { ...message, runId: parentRun }),
          );
          const deliver = (status: "pending" | "completed") =>
            Effect.gen(function* () {
              yield* harness.write(
                turnItemUpdatedEvent(
                  harness.nextId("steer"),
                  steerItem(messageId, parentRun, yield* DateTime.now, { status }),
                ),
              );
            });
          yield* deliver("pending");
          assert.isTrue(yield* harness.orchestrator.hasUnreadSteer(parentId, messageId));
          yield* harness.endRun(parentId);
          yield* harness.sweep;
          assert.isFalse(yield* harness.isSettled(childId));
          // The server gives the unread notice to a new run. The report stays, and the provider reads it.
          if (kind === "notice") yield* harness.endRun(parentId);
          else yield* deliver("completed");
          yield* harness.sweep;
          assert.isTrue(yield* harness.isSettled(childId));
        }),
      ),
  );

  it.effect("sees one state when the server moves an unread report between two reads", () =>
    withServer(
      (harness, outside) =>
        Effect.gen(function* () {
          const firstRun = yield* harness.startRun(parentId, {});
          yield* harness.launch(childId, { notify: false });
          yield* harness.steerReport(firstRun);
          const report = yield* harness.lastReport;
          const now = yield* DateTime.now;
          yield* harness.write(
            turnItemUpdatedEvent(
              harness.nextId("steer"),
              steerItem(report.id, firstRun, now, { status: "pending" }),
            ),
          );
          yield* harness.endRun(childId);
          const read = yield* Deferred.make<void>();
          const moved = yield* Deferred.make<void>();
          const nextRun = RunId.make("run:next");
          // Another fiber writes, so the write is not a part of the transaction of the reader.
          yield* Deferred.await(read).pipe(
            Effect.andThen(
              harness.write(
                messageUpdatedEvent("moved-report", { ...report, runId: nextRun }),
                runEvent(
                  "next-run",
                  "run.created",
                  makeRun(parentId, nextRun, now, { ordinal: 2, status: "running" }),
                ),
                turnItemUpdatedEvent(
                  "moved-item",
                  steerItem(report.id, nextRun, now, {
                    status: "pending",
                    inputIntent: "queued_turn",
                  }),
                ),
              ),
            ),
            Effect.andThen(Deferred.succeed(moved, undefined)),
            Effect.forkScoped({ startImmediately: true }),
          );
          // The sweep after the end of the child is over before the test sets the hook.
          yield* harness.deliverNotices;
          yield* harness.sweepsDone;
          outside.afterMessageRead = Deferred.succeed(read, undefined).pipe(
            Effect.andThen(Deferred.await(moved)),
          );
          yield* harness.endRun(parentId);
          yield* Deferred.await(moved);
          yield* harness.sweepsDone;
          assert.isFalse(yield* harness.isSettled(childId));
          yield* harness.endRun(parentId);
          yield* harness.settledAtOnce(1);
          assert.isTrue(yield* harness.isSettled(childId));
        }),
      layerFileStores,
    ),
  );

  it.effect("waits for the last report when an early one was used first", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const parentRun = yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, { notify: false });
        yield* harness.steerReport(parentRun);
        yield* harness.endRun(parentId);
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(childId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("takes no proof from a report that is too old for the end of the run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId, { notify: false });
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(parentId);
        yield* TestClock.adjust("6 minutes");
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 0);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.send(parentId, childId, "parent");
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("keeps a child that the provider started again after its report", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId, { notify: false });
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(childId);
        yield* harness.startRun(childId, fromProvider);
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.startRun(childId, fromProvider);
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(childId);
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("asks for proof from the present parent", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const otherId = ThreadId.make("thread:other-parent");
        yield* harness.createThread(otherId);
        yield* noticeAtWork(harness);
        yield* harness.patchThread(childId, { hierarchyParentThreadId: otherId });
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.patchThread(childId, { hierarchyParentThreadId: parentId });
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("refuses the settle when a newer run, another parent or a hold came first", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const { orchestrator } = harness;
        const firstRunId = yield* harness.launch(childId);
        yield* harness.endRun(childId);
        yield* harness.startRun(childId, fromProvider);
        yield* harness.endRun(childId);
        const lastRunId = (yield* harness.runs(childId)).at(-1)!.id;
        const settle = (settledByThreadId: ThreadId, expectedLatestRunId: RunId) =>
          Effect.gen(function* () {
            return yield* orchestrator.dispatch({
              type: "thread.auto-settle",
              commandId: CommandId.make(harness.nextId("auto-settle")),
              threadId: childId,
              snapshotAt: yield* DateTime.now,
              settledByThreadId,
              expectedLatestRunId,
            });
          });
        for (const stale of [
          settle(parentId, firstRunId),
          settle(ThreadId.make("thread:other-parent"), lastRunId),
        ]) {
          assert.instanceOf(yield* Effect.flip(stale), Orchestrator.OrchestratorDispatchError);
          assert.isFalse(yield* harness.isSettled(childId));
        }
        const outside: Outside = {
          terminalBusy: false,
          changedFiles: false,
          afterMessageRead: null,
        };
        for (const hold of holds.filter(({ atCommit }) => atCommit)) {
          yield* hold.set(harness, outside);
          assert.instanceOf(
            yield* Effect.flip(settle(parentId, lastRunId)),
            Orchestrator.OrchestratorDispatchError,
          );
          yield* hold.end(harness, outside);
        }
        yield* settle(parentId, lastRunId);
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );
  it.effect("ends the Constitution helper of each thread that closes, and in each sweep", () =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        yield* harness.sweep;
        assert.include(outside.endedHelpers ?? [], "sweep");
        assert.notInclude(outside.endedHelpers ?? [], parentId);
        yield* orchestrator.dispatch({
          type: "thread.archive",
          threadId: parentId,
          commandId: CommandId.make("archive:helper-target"),
        });
        yield* harness.sweep;
        assert.include(outside.endedHelpers ?? [], parentId);
      }),
    ),
  );
  it.effect("sends no more statements in a sweep without a launched child", () => {
    const statements: Array<string> = [];
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (endTime, exit) => {
          end(endTime, exit);
          const query = span.attributes.get("db.query.text");
          if (typeof query === "string") statements.push(query);
        };
        return span;
      },
    });
    return withServer((harness) =>
      Effect.gen(function* () {
        const countSweep = Effect.gen(function* () {
          statements.length = 0;
          yield* harness.sweep;
          return statements.length;
        });
        yield* harness.startRun(parentId, {});
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        // main sends this number for the same threads.
        assert.strictEqual(yield* countSweep, SWEEP_STATEMENTS_ON_MAIN);
        yield* harness.launch(childId);
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        assert.isAbove(yield* countSweep, SWEEP_STATEMENTS_ON_MAIN);
      }),
    ).pipe(Effect.withTracer(tracer));
  });
});
