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
import * as Duration from "effect/Duration";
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
import * as QuietChildren from "./QuietChildren.ts";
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
  isRepo?: boolean;
  onDequeue?: Effect.Effect<void>;
  runScript?: ProjectSetupScriptRunner.ProjectSetupScriptRunner["Service"]["runForThread"];
  /** How often the service asked git for changed files. */
  statusReads?: number;
  /** Git waits for this before it answers for the present folder of the process. */
  slowGit?: Effect.Effect<void, string>;
  /** Runs once, after the service asked for the programs in the terminal of a thread. */
  afterTerminalCheck?: ((threadId: ThreadId) => Effect.Effect<unknown>) | null;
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
      localStatus: ({ cwd }: { readonly cwd: string }) =>
        Effect.gen(function* () {
          outside.statusReads = (outside.statusReads ?? 0) + 1;
          if (cwd === process.cwd()) yield* outside.slowGit ?? Effect.void;
          return { isRepo: outside.isRepo ?? true, hasWorkingTreeChanges: outside.changedFiles };
        }),
    } as unknown as GitManager.GitManager["Service"]),
    Layer.succeed(PullRequestService.PullRequestService, {
      subscribeMerges: Effect.succeed(Stream.never),
      subscribeRefreshes: Stream.never,
    } as unknown as PullRequestService.PullRequestService["Service"]),
    Layer.succeed(TerminalManager.TerminalManager, {
      hasActiveSubprocess: ({ threadId }: { readonly threadId: string }) =>
        Effect.gen(function* () {
          const busy = outside.terminalBusy;
          const hook = outside.afterTerminalCheck;
          outside.afterTerminalCheck = null;
          if (hook) yield* hook(ThreadId.make(threadId));
          return busy;
        }),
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
        runForThread: (input) =>
          outside.runScript?.(input) ?? Effect.succeed({ status: "no-script" as const }),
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
      const pending = Context.get(services, PendingSettleScripts.PendingSettleScripts);
      const settlement = yield* ThreadSettlementService.make.pipe(
        Effect.provideService(PendingSettleScripts.PendingSettleScripts, {
          ...pending,
          settle: (id, at) =>
            pending.settle(id, at).pipe(Effect.tap(() => outside.onDequeue ?? Effect.void)),
        }),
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

    /** Lets time pass with the sweep of each minute. */
    const pass = Effect.fnUntraced(function* (duration: Duration.Input) {
      yield* TestClock.adjust(duration);
      yield* sweep;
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
    /** The launch subscription is optional. The hierarchy still delivers the final result. */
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
      pass,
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
  it.effect.each([
    "changed files",
    "no repository",
    "a Git error",
    "a change during shell startup",
  ])("drops the settle script on %s and allows a new settlement after a commit", (reason) =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        yield* harness.createThread(childId, { worktreePath: process.cwd() });
        let writes = 0;
        let starts = 0;
        outside.runScript = ({ canWriteCommand }) =>
          Effect.gen(function* () {
            starts++;
            if (reason === "a change during shell startup" && starts === 1)
              outside.changedFiles = true;
            const written = yield* canWriteCommand ?? Effect.succeed(true);
            if (written) writes++;
            return {
              status: "started" as const,
              commandWritten: Effect.succeed(written),
              terminalId: "cleanup",
              scriptId: "cleanup",
              scriptName: "Cleanup",
              scriptCommand: "cleanup",
              cwd: process.cwd(),
              async: true,
            };
          });
        const settle = Effect.gen(function* () {
          const done = yield* Deferred.make<void>();
          outside.onDequeue = Deferred.succeed(done, undefined).pipe(Effect.asVoid);
          yield* harness.orchestrator.dispatch({
            type: "thread.settle",
            commandId: CommandId.make(harness.nextId("settle")),
            threadId: childId,
          });
          yield* Deferred.await(done);
          assert.isEmpty(yield* harness.sql`SELECT * FROM pending_settle_scripts`);
        });
        outside.changedFiles = reason === "changed files";
        outside.isRepo = reason !== "no repository";
        if (reason === "a Git error") outside.slowGit = Effect.fail("git status failed");
        yield* settle;
        assert.strictEqual(writes, 0);
        assert.strictEqual(starts, reason === "a change during shell startup" ? 1 : 0);
        assert.isTrue(yield* harness.isSettled(childId));
        outside.changedFiles = false;
        outside.isRepo = true;
        outside.slowGit = Effect.void;
        yield* harness.orchestrator.dispatch({
          type: "thread.unsettle",
          reason: "user",
          commandId: CommandId.make("unsettle"),
          threadId: childId,
        });
        yield* TestClock.adjust("1 second");
        yield* settle;
        assert.strictEqual(writes, 1);
      }),
    ),
  );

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
    pendingBackgroundTasks: ReadonlyArray<{ taskId: string; kind: "background_task" | "command" }>,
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
  /** A command that runs keeps the child from the quiet hour, so only a proof can settle it. */
  const holdOnlyTheHour = (harness: Harness) =>
    background(harness, [{ taskId: "command-1", kind: "command" }]);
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

  /** The open run of the child reaches its usage limit. */
  const reachLimit = (harness: Harness, resetIn: { readonly hours: number }) =>
    Effect.gen(function* () {
      const runId = (yield* harness.runs(childId)).at(-1)!.id;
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
            resetAt: DateTime.formatIso(DateTime.add(now, resetIn)),
          },
        }),
      );
    });

  it.effect("keeps a child that waits for the reset of its usage limit", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId);
        yield* reachLimit(harness, { hours: 1 });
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
        yield* holdOnlyTheHour(harness);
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
        yield* holdOnlyTheHour(harness);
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

  it.effect("requires the parent to use the final result after a report aged out", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.launch(childId, { notify: false });
        yield* harness.send(childId, parentId, "child");
        yield* harness.endRun(parentId);
        yield* TestClock.adjust("6 minutes");
        yield* harness.endRun(childId);
        yield* harness.deliverNotices;
        const wakes = yield* harness.wakes;
        assert.lengthOf(wakes, 1);
        assert.include(wakes[0]!, "completed.");
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(parentId);
        yield* harness.sweep;
        assert.isTrue(yield* harness.isSettled(childId));
        assert.deepEqual(yield* harness.wakes, wakes);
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
  /** The child ended. Its parent asked for no notice and still works on its own turn. */
  const endedInLongTurn = Effect.fnUntraced(function* (
    harness: Harness,
    overrides: Partial<OrchestrationV2AppThread> = {},
  ) {
    yield* harness.startRun(parentId, {});
    yield* harness.launch(childId, { notify: false, overrides });
    yield* harness.endRun(childId);
  });

  /** An agent queues a second turn behind the running one and cancels it. */
  const withdrawTurn = Effect.fnUntraced(function* (harness: Harness, threadId: ThreadId) {
    const now = yield* DateTime.now;
    const queued = makeRun(threadId, RunId.make(harness.nextId("withdrawn")), now, {
      ordinal: 2,
      status: "queued",
      queuePosition: 1,
      startedAt: null,
    });
    yield* harness.write(
      messageUpdatedEvent(
        harness.nextId("withdrawn"),
        makeMessage(threadId, MessageId.make(harness.nextId("withdrawn")), now, {
          role: "user",
          runId: queued.id,
          createdBy: "agent",
          creationSource: "mcp",
        }),
      ),
      runEvent(harness.nextId("withdrawn"), "run.created", queued),
      runEvent(harness.nextId("withdrawn"), "run.updated", {
        ...queued,
        status: "cancelled",
        queuePosition: null,
        completedAt: now,
      }),
    );
  });

  it.effect(
    "queues one result batch and settles ten children after an hour while the parent works",
    () =>
      withServer((harness) =>
        Effect.gen(function* () {
          const children = Array.from({ length: 10 }, (_, index) =>
            ThreadId.make(`child:${index}`),
          );
          // Queuing the batch needs the provider thread that a real parent dispatch creates.
          yield* harness.orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(harness.nextId("parent")),
            threadId: parentId,
            messageId: MessageId.make(harness.nextId("parent")),
            text: "Start work",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
            envelope: { origin: "human", channel: "web" },
          });
          const active = (yield* harness.runs(parentId))[0]!;
          yield* harness.write(
            runEvent(harness.nextId("parent-running"), "run.updated", {
              ...active,
              status: "running",
              startedAt: yield* DateTime.now,
            }),
          );
          for (const child of children) yield* harness.launch(child, { notify: false });
          for (const child of children) yield* harness.endRun(child);
          yield* harness.deliverNotices;
          assert.isEmpty(yield* harness.wakes);
          yield* harness.pass("58 minutes");
          for (const child of children) assert.isFalse(yield* harness.isSettled(child));
          yield* harness.pass("2 minutes");
          for (const child of children) assert.isTrue(yield* harness.isSettled(child));
          yield* harness.deliverNotices;
          const wakes = yield* harness.wakes;
          assert.lengthOf(wakes, 1);
          for (const child of children) assert.include(wakes[0]!, `/${child}) completed.`);
          assert.notInclude(wakes[0]!, "[thread.settled]");
          const runs = yield* harness.runs(parentId);
          assert.lengthOf(runs, 2);
          assert.equal(runs[1]?.status, "queued");
        }),
      ),
  );

  it.effect.each(["failed", "cancelled", "interrupted"] as const)(
    "settles a child one quiet hour after a run that ended as %s",
    (status) =>
      withServer((harness) =>
        Effect.gen(function* () {
          yield* harness.startRun(parentId, {});
          yield* harness.launch(childId, { notify: false });
          yield* harness.endRun(childId, status);
          yield* harness.pass("61 minutes");
          assert.isTrue(yield* harness.isSettled(childId));
        }),
      ),
  );

  const hourHolds: typeof holds = [
    ...holds.filter(
      ({ name }) =>
        name !== "a snooze" &&
        name !== "changed files in a worktree that it shares with its parent",
    ),
    {
      name: "a command that it left running",
      set: (harness) => background(harness, [{ taskId: "command-1", kind: "command" }]),
      end: (harness) => background(harness, []),
    },
  ];
  it.effect.each(hourHolds)("keeps an ended child for hours for $name", (hold) =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        yield* endedInLongTurn(harness);
        yield* hold.set(harness, outside);
        yield* harness.pass("2 hours");
        assert.isFalse(yield* harness.isSettled(childId));
        yield* hold.end(harness, outside);
        yield* harness.pass("61 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("starts the hour again at the end of a snooze", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* endedInLongTurn(harness);
        yield* harness.patchThread(childId, {
          snoozedAt: DateTime.add(start, { minutes: 1 }),
          snoozedUntil: DateTime.add(start, { hours: 3 }),
        });
        yield* harness.pass("210 minutes");
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.pass("31 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("starts the hour again after a message, and opens a settled child for one run", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* endedInLongTurn(harness);
        yield* harness.pass("50 minutes");
        yield* harness.send(parentId, childId, "parent", false);
        yield* harness.endRun(childId);
        yield* harness.pass("50 minutes");
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.pass("10 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
        yield* harness.send(parentId, childId, "parent", false);
        assert.isFalse(yield* harness.isSettled(childId));
        assert.lengthOf(yield* harness.runs(childId), 3);
        yield* harness.pass("2 hours");
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.endRun(childId);
        yield* harness.pass("61 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each([
    { hold: "files", line: "has files that are not in a commit. Save them." },
    { hold: "terminal", line: "runs a program in its terminal. Stop it if done." },
    { hold: "background", line: "runs background work. Stop it if it is done." },
  ] as const)("tells the parent that $hold keep the child open", ({ hold, line }) =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        const quietChildren = yield* QuietChildren.QuietChildren;
        const note = quietChildren.note({
          parentId,
          runId: RunId.make("run:next"),
          previousTurnAt: null,
          deliveredRunIds: new Set(),
        });
        outside.changedFiles = hold === "files";
        outside.terminalBusy = hold === "terminal";
        yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, {
          notify: false,
          overrides: { worktreePath: process.cwd() },
        });
        yield* withdrawTurn(harness, childId);
        yield* harness.endRunOf(childId, 1, "completed");
        if (hold === "background") yield* holdOnlyTheHour(harness);
        assert.strictEqual(yield* note, "");
        yield* harness.pass("61 minutes");
        assert.include(yield* note, line);
        outside.changedFiles = false;
        outside.terminalBusy = false;
        yield* background(harness, []);
        yield* harness.pass("16 minutes");
        assert.include(yield* note, "is settled. Read its result");
      }),
    ),
  );

  it.effect("counts the hour from the last end, not from the end of a cancelled queued turn", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, { notify: false });
        yield* withdrawTurn(harness, childId);
        yield* harness.pass("2 hours");
        yield* harness.endRunOf(childId, 1, "completed");
        yield* harness.pass("50 minutes");
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.pass("10 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("settles a child that ended before a restart of the server", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        yield* endedInLongTurn(harness);
        yield* harness.pass("30 minutes");
        yield* harness.stopServer;
        yield* TestClock.adjust("20 minutes");
        yield* harness.startServer;
        yield* harness.sweep;
        assert.isFalse(yield* harness.isSettled(childId));
        yield* harness.pass("10 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("keeps the threads of a person and settles only those that an agent drives", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const started = ThreadId.make("thread:started-by-person");
        const steered = ThreadId.make("thread:steered-by-person");
        const remote = ThreadId.make("thread:parent-elsewhere");
        const alone = ThreadId.make("thread:without-parent");
        const overtaken = ThreadId.make("thread:asked-by-person-behind-agents");
        const withdrawn = ThreadId.make("thread:asked-by-person-before-a-cancelled-turn");
        yield* endedInLongTurn(harness);
        for (const [threadId, overrides] of [
          [started, { createdBy: "user", creationSource: "web" }],
          [steered, {}],
          [remote, { hierarchyParentThreadId: ThreadId.make("thread:on-another-server") }],
          [alone, { hierarchyParentThreadId: null }],
          [overtaken, {}],
        ] as const) {
          yield* harness.launch(threadId, { notify: false, overrides });
          yield* harness.endRun(threadId);
        }
        // The person asks, and then a wake of the server starts the last run.
        yield* harness.startRun(steered, {});
        yield* harness.endRun(steered);
        yield* harness.startRun(steered, { createdBy: "agent", creationSource: "server" });
        yield* harness.endRun(steered);
        // The queued message of an agent never started a run, so the person asked last.
        const askedRunId = yield* harness.launch(withdrawn, { notify: false });
        const now = yield* DateTime.now;
        yield* withdrawTurn(harness, withdrawn);
        yield* harness.write(
          messageUpdatedEvent(
            harness.nextId("ask"),
            makeMessage(withdrawn, MessageId.make(harness.nextId("ask")), now, {
              role: "user",
              runId: askedRunId,
            }),
          ),
        );
        yield* harness.endRun(withdrawn);
        // A message of the agent joined an earlier turn. That gave it a later time than the request.
        yield* harness.startRun(overtaken, {});
        yield* harness.endRun(overtaken);
        const { messages } = yield* harness.orchestrator.getThreadProjection(overtaken);
        const joined = messages.find((message) => message.createdBy === "agent")!;
        yield* harness.write(
          messageUpdatedEvent(harness.nextId("joined"), {
            ...joined,
            updatedAt: yield* DateTime.now,
          }),
        );
        yield* harness.pass("3 hours");
        for (const threadId of [childId, remote, alone]) {
          assert.isTrue(yield* harness.isSettled(threadId), threadId);
        }
        for (const threadId of [parentId, started, steered, overtaken, withdrawn]) {
          assert.isFalse(yield* harness.isSettled(threadId), threadId);
        }
        yield* harness.send(parentId, steered, "parent", false);
        yield* harness.endRun(steered);
        yield* harness.pass("61 minutes");
        assert.isTrue(yield* harness.isSettled(steered));
      }),
    ),
  );

  it.effect("asks git only after the hour, and then at most each 15 minutes", () =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        outside.changedFiles = true;
        yield* endedInLongTurn(harness, { worktreePath: process.cwd() });
        yield* harness.pass("58 minutes");
        assert.isUndefined(outside.statusReads);
        yield* harness.pass("10 minutes");
        assert.strictEqual(outside.statusReads, 1);
        outside.changedFiles = false;
        const done = yield* Deferred.make<void>();
        outside.onDequeue = Deferred.succeed(done, undefined).pipe(Effect.asVoid);
        yield* harness.pass("10 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
        yield* Deferred.await(done);
        // Two quiet-hour checks and one fresh check before the script runner.
        assert.strictEqual(outside.statusReads, 3);
      }),
    ),
  );

  it.effect.each(["its parent", "another open thread"] as const)(
    "does not count changed files in a folder that the child shares with %s",
    (owner) =>
      withServer((harness, outside) =>
        Effect.gen(function* () {
          outside.changedFiles = true;
          yield* endedInLongTurn(harness, { worktreePath: process.cwd() });
          if (owner === "its parent") {
            yield* harness.patchThread(parentId, { worktreePath: process.cwd() });
          } else {
            yield* harness.createThread(ThreadId.make("thread:same-folder"), {
              worktreePath: process.cwd(),
            });
          }
          yield* harness.pass("61 minutes");
          assert.isTrue(yield* harness.isSettled(childId));
          assert.isUndefined(outside.statusReads);
        }),
      ),
  );

  it.effect("leaves one of the children open that share a folder with changed files", () =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        const children = Array.from({ length: 5 }, (_, index) => ThreadId.make(`child:${index}`));
        const settled = Effect.forEach(children, harness.isSettled).pipe(
          Effect.map((all) => all.filter(Boolean).length),
        );
        outside.changedFiles = true;
        yield* harness.startRun(parentId, {});
        for (const child of children) {
          yield* harness.launch(child, {
            notify: false,
            overrides: { worktreePath: process.cwd() },
          });
        }
        for (const child of children) yield* harness.endRun(child);
        yield* harness.stopServer;
        yield* TestClock.adjust("2 hours");
        yield* harness.startServer;
        yield* harness.sweep;
        assert.strictEqual(yield* settled, 4);
        assert.strictEqual(outside.statusReads, 1);
        outside.changedFiles = false;
        yield* harness.pass("16 minutes");
        assert.strictEqual(yield* settled, 5);
      }),
    ),
  );

  it.effect("asks git for a folder right before its settle, not before the other folders", () =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "child-settlement-" });
        const quick = ThreadId.make("thread:quick-folder");
        const answer = yield* Deferred.make<void>();
        outside.slowGit = Deferred.await(answer);
        yield* endedInLongTurn(harness, { worktreePath: process.cwd() });
        yield* harness.launch(quick, { notify: false, overrides: { worktreePath: folder } });
        yield* harness.endRun(quick);
        yield* TestClock.adjust("2 hours");
        const [first] = yield* harness.settledAtOnce(1);
        assert.strictEqual(first?.threadId, quick);
        assert.isFalse(yield* harness.isSettled(childId));
        yield* Deferred.succeed(answer, undefined);
        yield* harness.sweepsDone;
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect.each([
    { name: "is archived before its own settle", leaves: "same" },
    { name: "leaves while the server looks at the terminal", leaves: "other" },
  ] as const)("keeps changed files when one child of the folder $name", ({ leaves }) =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        const children = [childId, ThreadId.make("thread:same-folder")];
        const overrides = { worktreePath: process.cwd() };
        outside.changedFiles = true;
        yield* harness.startRun(parentId, {});
        for (const child of children) yield* harness.launch(child, { notify: false, overrides });
        for (const child of children) yield* harness.endRun(child);
        yield* harness.stopServer;
        yield* TestClock.adjust("2 hours");
        outside.afterTerminalCheck = (checkedId) =>
          harness.orchestrator
            .dispatch({
              type: "thread.archive",
              commandId: CommandId.make("archive:same-folder"),
              threadId: children.find((child) => (child === checkedId) === (leaves === "same"))!,
            })
            .pipe(Effect.orDie);
        yield* harness.startServer;
        yield* harness.sweep;
        const threads = yield* Effect.forEach(children, harness.thread);
        assert.lengthOf(
          threads.filter((thread) => thread.archivedAt !== null),
          1,
        );
        assert.lengthOf(
          threads.filter((thread) => thread.settledOverride === "settled"),
          0,
        );
      }),
    ),
  );

  it.effect("keeps a child whose terminal starts a program while git reads its folder", () =>
    withServer((harness, outside) =>
      Effect.gen(function* () {
        outside.slowGit = Effect.sync(() => void (outside.terminalBusy = true));
        yield* endedInLongTurn(harness, { worktreePath: process.cwd() });
        yield* harness.pass("2 hours");
        assert.isAtLeast(outside.statusReads ?? 0, 1);
        assert.isFalse(yield* harness.isSettled(childId));
        outside.slowGit = Effect.void;
        outside.terminalBusy = false;
        yield* harness.pass("16 minutes");
        assert.isTrue(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect(
    "delivers the result to the original parent only across settlement and reparenting",
    () =>
      withServer((harness) =>
        Effect.gen(function* () {
          const laterId = ThreadId.make("thread:later-parent");
          yield* harness.createThread(laterId);
          const runId = yield* harness.launch(childId, { notify: false });
          yield* harness.endRun(childId);
          yield* harness.deliverNotices;
          const original = yield* harness.wakes;
          assert.lengthOf(original, 1);
          assert.include(original[0]!, "completed.");
          yield* harness.stopServer;
          yield* harness.orchestrator.dispatch({
            type: "thread.auto-settle",
            commandId: CommandId.make(harness.nextId("auto-settle")),
            threadId: childId,
            snapshotAt: yield* DateTime.now,
            expectedLatestRunId: runId,
          });
          yield* harness.patchThread(childId, { hierarchyParentThreadId: laterId });
          yield* harness.startServer;
          yield* harness.pass("6 minutes");
          yield* harness.deliverNotices;
          assert.isTrue(yield* harness.isSettled(childId));
          assert.deepEqual(yield* harness.wakes, original);
          assert.lengthOf(yield* harness.runs(laterId), 0);
        }),
      ),
  );

  it.effect("sends no wake to a parent that the child got after the sweep read it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const runId = yield* harness.launch(childId, {
          notify: false,
          overrides: { hierarchyParentThreadId: null },
        });
        yield* harness.endRun(childId);
        yield* harness.patchThread(childId, { hierarchyParentThreadId: parentId });
        yield* harness.orchestrator.dispatch({
          type: "thread.auto-settle",
          commandId: CommandId.make(harness.nextId("auto-settle")),
          threadId: childId,
          snapshotAt: yield* DateTime.now,
          expectedLatestRunId: runId,
        });
        assert.isTrue(yield* harness.isSettled(childId));
        yield* harness.deliverNotices;
        assert.lengthOf(yield* harness.wakes, 0);
      }),
    ),
  );

  it.effect("keeps a child at its usage limit while the server will resume it", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const failed = ThreadId.make("thread:failed");
        yield* harness.startRun(parentId, {});
        yield* harness.launch(childId, { notify: false });
        yield* reachLimit(harness, { hours: 5 });
        yield* harness.endRun(childId, "failed");
        yield* harness.launch(failed, { notify: false });
        yield* harness.endRun(failed, "failed");
        yield* harness.pass("2 hours");
        assert.isTrue(yield* harness.isSettled(failed));
        assert.isFalse(yield* harness.isSettled(childId));
      }),
    ),
  );

  it.effect("refuses the settle of the hour when a newer run came first", () =>
    withServer((harness) =>
      Effect.gen(function* () {
        const { orchestrator } = harness;
        const firstRunId = yield* harness.launch(childId, { notify: false });
        yield* harness.endRun(childId);
        yield* harness.startRun(childId, fromProvider);
        yield* harness.endRun(childId);
        const error = yield* orchestrator
          .dispatch({
            type: "thread.auto-settle",
            commandId: CommandId.make(harness.nextId("auto-settle")),
            threadId: childId,
            snapshotAt: yield* DateTime.now,
            expectedLatestRunId: firstRunId,
          })
          .pipe(Effect.flip);
        assert.instanceOf(error, Orchestrator.OrchestratorDispatchError);
        assert.isFalse(yield* harness.isSettled(childId));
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
