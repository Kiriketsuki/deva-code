import { promptRefusalItemId } from "./PromptRefusal.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  IssueTrackerKind,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  ThreadConstitutionValidationError,
  type ServerProvider,
  TurnItemId,
} from "@deva/contracts";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import { AgentScope } from "@deva/shared/AgentScope";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  ThreadWorktreeRestore,
  WorktreeRecreateError,
} from "../workspace/restoreMissingWorktree.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as AnswererService from "./AnswererService.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
import { HierarchyPolicyService } from "./HierarchyPolicyService.ts";
import { HierarchyBroadcastService } from "./HierarchyBroadcastService.ts";
import * as EventSink from "./EventSink.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const driver = ProviderDriverKind.make("codex");
const codexInstanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId: codexInstanceId, model: "gpt-5.4" };

const makeStubAdapter = (
  instanceId: ProviderInstanceId,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("ThreadManagementService test does not execute provider turns"),
});

const makeLayer = (options?: {
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly adapters?: ReadonlyArray<ProviderAdapter.ProviderAdapter["Service"]>;
  readonly worktreeRestore?: Layer.Layer<ThreadWorktreeRestore>;
  readonly agentScope?: Layer.Layer<never>;
  readonly runEffectWorker?: boolean;
}) => {
  const layerDb = SqlitePersistence.layerMemory;
  const layerSettings = ServerSettings.layerTest(options?.settings);
  const layerCore = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-management-test" },
    ProviderAdapterRegistry.layerFromAdapters(
      options?.adapters ?? [makeStubAdapter(codexInstanceId)],
    ),
    {
      databaseLayer: layerDb,
      runEffectWorker: options?.runEffectWorker ?? false,
      ...(options?.settings === undefined ? {} : { settings: options.settings }),
    },
  );
  const layerReceipts = CommandReceiptStore.layer.pipe(Layer.provide(layerDb));
  const layerMgmt = Layer.fresh(ThreadManagementService.layerWithLegacyImporter).pipe(
    Layer.provide(
      options?.worktreeRestore === undefined
        ? Layer.mergeAll(layerCore, layerReceipts, layerSettings)
        : Layer.mergeAll(
            layerCore,
            layerReceipts,
            layerSettings,
            LegacyV1ThreadImporter.layer.pipe(Layer.provide(Layer.mergeAll(layerCore, layerDb))),
            options.worktreeRestore,
          ),
    ),
  );
  const base = Layer.mergeAll(layerCore, layerReceipts, layerSettings, layerMgmt).pipe(
    Layer.provideMerge(NodeCrypto.layer),
  );
  return options?.agentScope === undefined ? base : base.pipe(Layer.provide(options.agentScope));
};

const provider = (name: string, model: string, enabled = true): ServerProvider => ({
  instanceId: ProviderInstanceId.make(name),
  driver: ProviderDriverKind.make(name),
  enabled,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-09-13T00:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
});

it.effect("reuses a paired Answerer and queues only an explicit handoff behind the Owner run", () =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const handoffs: Array<Parameters<typeof threads.sendToThread>[0]> = [];
    const answers = yield* AnswererService.make.pipe(
      Effect.provideService(ThreadManagementService.ThreadManagementService, {
        ...threads,
        sendToThread: (input) => {
          handoffs.push(input);
          return threads.sendToThread(input);
        },
      }),
      Effect.provide(ProviderRegistryMock.layer([provider("codex", "other-model")])),
    );
    const actor = { kind: "user" } as const;
    const ownerId = ThreadId.make("answerer-owner");
    const projectId = ProjectId.make("answerer-project");
    const create = {
      type: "thread.create",
      commandId: CommandId.make("pair-create"),
      threadId: ownerId,
      projectId,
      title: "Owner: auth",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
      constitution: { threadRole: "owner" },
    } as const;
    yield* threads.dispatch(create);
    const mismatch = yield* Effect.flip(
      threads.dispatch({
        ...create,
        threadId: ThreadId.make("mismatched-child"),
        commandId: CommandId.make("pair-mismatch"),
        hierarchyParentThreadId: ThreadId.make("other-parent"),
        constitution: { threadRole: "answerer", pairedOwnerThreadId: ownerId },
      }),
    );
    expect(mismatch).toMatchObject({ cause: "The paired Owner must match the hierarchy parent." });
    yield* threads.dispatch({
      type: "thread.issue.link",
      commandId: CommandId.make("link"),
      threadId: ownerId,
      projectId,
      tracker: IssueTrackerKind.make("github"),
      host: "github.com",
      scope: "org/repo",
      key: "111",
      displayKey: "#111",
      url: "https://github.com/org/repo/issues/111",
      source: "manual",
      title: "Login",
    });
    const send = (threadId: ThreadId, text: string) =>
      threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`send-${threadId}`),
        threadId,
        messageId: MessageId.make(`message-${threadId}`),
        text,
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
    yield* send(ownerId, "Keep working");
    const ask = answers.execute({ threadId: ownerId, action: "ask" }, actor);
    const child = yield* ask;
    expect(yield* ask).toEqual(child);
    const projection = yield* threads.getThreadRecords(child.threadId, []);
    expect(projection.thread).toMatchObject({
      modelSelection,
      hierarchyParentThreadId: ownerId,
      hierarchyRole: "answerer",
      runtimeMode: "approval-required",
      constitutionSummary: { threadRole: "answerer", pairedOwnerThreadId: ownerId },
      projectId,
    });
    const constitutions = yield* ThreadConstitutionService;
    expect((yield* constitutions.forProvider(child.threadId))?.renderedText).toContain(
      "org/repo#111",
    );
    yield* send(child.threadId, "Please fix the login button");
    const before = yield* threads.getThreadRecords(ownerId, ["runs", "messages"]);
    expect(before.messages).toHaveLength(1);
    yield* answers.execute({ ...child, action: "handoff" }, actor);
    expect(handoffs).toMatchObject([
      { threadId: ownerId, senderThreadId: child.threadId, mode: "queue" },
    ]);
    const after = yield* threads.getThreadRecords(ownerId, ["runs", "messages"]);
    expect(after.runs[0]?.id).toBe(before.runs[0]?.id);
    expect(after.runs[0]?.status).toBe(before.runs[0]?.status);
    expect(after.runs[1]?.status).toBe("queued");
    expect(after.messages[1]?.text).toContain("Please fix the login button");
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: CommandId.make("move-owner"),
      threadId: ownerId,
      worktreePath: "/worktrees/new",
    });
    const stale = yield* Effect.flip(answers.execute({ ...child, action: "handoff" }, actor));
    expect(stale).toBeInstanceOf(ThreadConstitutionValidationError);
    expect(stale.message).toContain("no longer active");
    expect(handoffs).toHaveLength(1);
    expect((yield* threads.getThreadRecords(ownerId, ["messages"])).messages).toHaveLength(2);
    const replacement = yield* ask;
    expect(replacement.threadId).not.toBe(child.threadId);
    expect((yield* threads.getThreadRecords(replacement.threadId, [])).thread.worktreePath).toBe(
      "/worktrees/new",
    );
    expect(yield* ask).toEqual(replacement);
  }).pipe(Effect.provide(makeLayer())),
);

it.effect(
  "refuses Ask without a compatible instance and prefers Claude over Codex for a Pi Owner",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const constitutions = yield* ThreadConstitutionService;
      const pi = provider("pi", "pi-model");
      const ownerId = ThreadId.make("pi-owner");
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make("pi-create"),
        threadId: ownerId,
        projectId: ProjectId.make("pi-project"),
        title: "Owner",
        modelSelection: { instanceId: pi.instanceId, model: "pi-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
        constitution: { threadRole: "owner" },
      });
      const ask = (...providers: ServerProvider[]) =>
        AnswererService.make.pipe(
          Effect.provide(ProviderRegistryMock.layer([pi, ...providers])),
          Effect.flatMap((answers) =>
            answers.execute({ threadId: ownerId, action: "ask" }, { kind: "user" }),
          ),
        );
      const failure = yield* Effect.flip(ask(provider("claudeAgent", "disabled", false)));
      expect(failure).toBeInstanceOf(ThreadConstitutionValidationError);
      expect(failure.message).toContain("Enable a Claude or Codex instance");
      expect(yield* constitutions.findAnswerer(ownerId)).toBeUndefined();
      const codex = provider("codex", "codex-model");
      const child = yield* ask(codex, provider("claudeAgent", "claude-model"));
      expect((yield* threads.getThreadRecords(child.threadId, [])).thread.modelSelection).toEqual({
        instanceId: "claudeAgent",
        model: "claude-model",
      });
      yield* threads.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("pi-move"),
        threadId: ownerId,
        worktreePath: "/other",
      });
      const second = yield* ask(codex);
      expect((yield* threads.getThreadRecords(second.threadId, [])).thread.modelSelection).toEqual({
        instanceId: "codex",
        model: "codex-model",
      });
    }).pipe(
      Effect.provide(
        makeLayer({
          settings: {
            providerInstances: { [ProviderInstanceId.make("pi")]: { driver: "pi", enabled: true } },
          },
          adapters: ["pi", "claudeAgent", "codex"].map((name) => ({
            ...makeStubAdapter(ProviderInstanceId.make(name)),
            driver: ProviderDriverKind.make(name),
          })),
        }),
      ),
    ),
);

it.effect("retains a policy clear notice after a refused turn until the provider accepts it", () =>
  Effect.gen(function* () {
    const captured = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const base = makeCapturingCodexAdapter(captured, { modelSelection, response: "ok" });
    const prompts: string[] = [];
    const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
      ...base,
      openSession: (input) =>
        base.openSession(input).pipe(
          Effect.map((session) => ({
            ...session,
            startTurn: (turn: ProviderAdapter.ProviderAdapterTurnInput) => {
              prompts.push(turn.message.text);
              return prompts.length === 2
                ? Effect.fail(
                    new ProviderAdapter.ProviderAdapterTurnStartError({
                      driver,
                      threadId: turn.threadId,
                      providerThreadId: turn.providerThread.id,
                      runId: turn.runId,
                      cause: "Prompt refused",
                      refusedBeforePrompt: true,
                    }),
                  )
                : session.startTurn(turn);
            },
          })),
        ),
    };
    yield* Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const policies = yield* HierarchyPolicyService;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const worker = yield* OrchestrationEffectWorkerV2;
      const parent = ThreadId.make("policy-parent");
      const child = ThreadId.make("policy-child");
      const projectId = ProjectId.make("policy-project");
      for (const threadId of [parent, child]) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-" + threadId),
          threadId,
          projectId,
          title: threadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          ...(threadId === child ? { hierarchyParentThreadId: parent } : {}),
        });
      }
      const send = Effect.fnUntraced(function* (text: string) {
        const { run } = yield* threads.sendToThread({
          commandId: CommandId.make(text),
          projectId,
          threadId: child,
          messageId: MessageId.make(text),
          text,
          attachments: [],
          mode: "auto",
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        const terminal = yield* threads
          .streamStoredEventsFrom({ threadId: child, afterSequence: 0, eventType: "run.updated" })
          .pipe(
            Stream.filterMap(({ event }) =>
              event.type === "run.updated" &&
              event.payload.id === run.id &&
              (event.payload.status === "completed" || event.payload.status === "failed")
                ? Result.succeed(event.payload.status)
                : Result.fail(undefined),
            ),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
          );
        // The terminal event schedules checkpoint capture before the next turn can start.
        yield* worker.drain();
        if (terminal === "failed") {
          const error = yield* threads
            .streamStoredEventsFrom({
              threadId: child,
              afterSequence: 0,
              eventType: "turn-item.updated",
            })
            .pipe(
              Stream.filterMap(({ event }) =>
                event.type === "turn-item.updated" &&
                event.payload.runId === run.id &&
                event.payload.type === "error"
                  ? Result.succeed(event.payload)
                  : Result.fail(undefined),
              ),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
          expect(error.id).toBe(promptRefusalItemId(run.id));
        }
        return terminal;
      });
      const target = { kind: "thread", threadId: parent } as const;
      const user = { kind: "user" } as const;
      yield* policies.set({ target, text: "Test the change", expectedRevision: 0 }, user);
      expect(yield* send("first")).toBe("completed");
      yield* policies.clear({ target, expectedRevision: 1 }, user);
      expect(yield* send("refused")).toBe("failed");
      expect(yield* send("accepted")).toBe("completed");
      expect(yield* send("next")).toBe("completed");
      expect(prompts[0]).toContain("Test the change");
      expect(prompts[1]).toContain("inherited_policy: cleared");
      expect(prompts[2]).toContain("inherited_policy: cleared");
      expect(prompts[3]).not.toContain("inherited_policy:");
    }).pipe(Effect.provide(makeLayer({ adapters: [adapter] })));
  }),
);

it.effect(
  "dispatches a queued broadcast through the real orchestrator and refuses a stale steer",
  () =>
    Effect.gen(function* () {
      const broadcasts = yield* HierarchyBroadcastService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parent = ThreadId.make("parent");
      const child = ThreadId.make("child");
      for (const threadId of [parent, child]) {
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create-" + threadId),
          threadId,
          projectId: ProjectId.make("project"),
          title: threadId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          ...(threadId === child ? { hierarchyParentThreadId: parent } : {}),
        });
      }
      const request = {
        root: { kind: "thread", threadId: parent },
        delivery: "queue_next_turn",
        scope: "direct_children",
        text: "Check the code",
        broadcastId: "test",
        includeSettled: false,
      } as const;
      const actor = { kind: "agent", threadId: parent } as const;
      const first = yield* broadcasts.send(request, actor);
      expect(first.outcomes).toHaveLength(1);
      expect((yield* broadcasts.send(request, actor)).replayed).toBe(true);
      const projection = yield* orchestrator.getThreadProjection(child);
      expect(projection.runs).toHaveLength(1);
      expect(projection.messages[0]?.envelope).toMatchObject({
        relation: "parent_broadcast",
        broadcastId: "test",
        senderThreadId: parent,
      });
      const run = projection.runs[0]!;
      const completedAt = yield* DateTime.now;
      const sink = yield* EventSink.EventSinkV2;
      yield* sink.write({
        events: [
          {
            id: EventId.make("complete"),
            type: "run.updated",
            threadId: child,
            runId: run.id,
            occurredAt: completedAt,
            payload: { ...run, status: "completed", completedAt },
          },
        ],
      });
      const stale = yield* Effect.result(
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("late"),
          messageId: MessageId.make("late"),
          threadId: child,
          text: "Stale",
          createdBy: "agent",
          creationSource: "mcp",
          attachments: [],
          envelope: { origin: "inter_thread", relation: "parent_broadcast", broadcastId: "late" },
          dispatchMode: { type: "steer_active", targetRunId: run.id },
        }),
      );
      expect(stale._tag).toBe("Failure");
      expect((yield* orchestrator.getThreadProjection(child)).runs).toHaveLength(1);
    }).pipe(Effect.provide(makeLayer())),
);

it("stamps authoritative provenance on commands that create threads or messages", () => {
  const command: OrchestrationV2Command = {
    type: "thread.create",
    createdBy: "agent",
    creationSource: "mcp",
    commandId: CommandId.make("command:thread-management:create"),
    threadId: ThreadId.make("thread:thread-management:create"),
    projectId: ProjectId.make("project:thread-management"),
    title: "Thread management",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    reviewPullRequest: {
      host: "github.com",
      repository: "acme/app",
      number: 42,
      url: "https://github.com/acme/app/pull/42",
    },
    linkOrigin: { sessionId: "forged", label: "Somewhere else" },
    delegatedFrom: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      threadId: ThreadId.make("thread:elsewhere"),
      title: "Somewhere else",
    },
    initialMessage: {
      messageId: MessageId.make("message:thread-management:forged"),
      text: "Forged",
      attachments: [],
    },
    workflowRun: {
      environmentId: EnvironmentId.make("environment:elsewhere"),
      runId: "run-1",
      workflow: "fix",
      step: "write",
    },
  };

  const stamped = ThreadManagementService.withCreationProvenance(command, {
    createdBy: "user",
    creationSource: "web",
  });
  expect(stamped).toMatchObject({ createdBy: "user", creationSource: "web" });
  expect(stamped).not.toHaveProperty("reviewPullRequest");
  expect(stamped).not.toHaveProperty("linkOrigin");
  expect(stamped).not.toHaveProperty("delegatedFrom");
  expect(stamped).not.toHaveProperty("initialMessage");
  expect(stamped).not.toHaveProperty("workflowRun");
});

it.effect(
  "refuses continuation dispatch on a project-disabled instance but allows replaying an accepted command",
  () => {
    const projectId = ProjectId.make("project:thread-management:chokepoint");
    const threadId = ThreadId.make("thread:thread-management:chokepoint");
    const instanceId = ProviderInstanceId.make("codex_work");
    const layer = makeLayer({
      adapters: [makeStubAdapter(instanceId)],
      settings: {
        providerInstances: { [instanceId]: { driver: "codex", enabled: true } },
        projectSettingsOverrides: {
          [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
        },
      },
    });

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("command:chokepoint:create"),
        threadId,
        projectId,
        title: "Chokepoint",
        modelSelection: { instanceId, model: "gpt-5.4" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });

      const error = yield* Effect.flip(
        threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:chokepoint:disabled"),
          threadId,
          messageId: MessageId.make("message:chokepoint:disabled"),
          text: "Background task completed.",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        }),
      );
      expect(error).toBeInstanceOf(
        ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
      );
      expect(error).toMatchObject({ projectId, instanceId });
      expect((yield* orchestrator.getThreadProjection(threadId)).runs).toHaveLength(0);

      const replayCommandId = CommandId.make("command:chokepoint:replay");
      yield* receipts.insertIfAbsent({
        commandId: replayCommandId,
        threadId,
        commandType: "message.dispatch",
        acceptedAt: yield* DateTime.now,
        resultSequence: 1,
        status: "accepted",
        error: null,
      });

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: replayCommandId,
        threadId,
        messageId: MessageId.make("message:chokepoint:replay"),
        text: "Replay accepted.",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each([
  { label: "fails a send that starts a turn", running: false },
  { label: "still steers a running turn", running: true },
])("sendToThread with an unrecoverable missing worktree $label", ({ running }) => {
  const projectId = ProjectId.make(`project:worktree-gone:${running}`);
  const threadId = ThreadId.make(`thread:worktree-gone:${running}`);
  const layer = makeLayer({
    worktreeRestore: Layer.succeed(ThreadWorktreeRestore, {
      markSetupPending: () => Effect.void,
      pendingSetup: () => Effect.undefined,
      setupDone: () => Effect.void,
      runSetupOnce: (_worktreePath, setup) => setup,
      restoreLeased: () => Effect.void,
      restore: () =>
        Effect.fail(
          new WorktreeRecreateError({
            worktreePath: "/worktrees/gone",
            branch: "t3/gone",
            cause: new Error("branch_checked_out_in_worktree"),
          }),
        ),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Missing worktree",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: "t3/gone",
      worktreePath: "/worktrees/gone",
      createdBy: "user",
      creationSource: "web",
    });

    if (running) {
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:first`),
        threadId,
        messageId: MessageId.make(`${threadId}:first`),
        text: "Running turn",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      const projection = yield* orchestrator.getThreadProjection(threadId);
      const run = projection.runs[0]!;
      const now = yield* DateTime.now;
      const providerThreadId = run.providerThreadId ?? ProviderThreadId.make(`${threadId}:pt`);
      yield* eventSink.write({
        events: [
          {
            id: EventId.make(`${threadId}:run-running`),
            type: "run.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: { ...run, status: "running", startedAt: now },
          },
          {
            id: EventId.make(`${threadId}:turn-running`),
            type: "provider-turn.updated",
            threadId,
            runId: run.id,
            occurredAt: now,
            payload: {
              id: ProviderTurnId.make(`${threadId}:turn`),
              providerThreadId,
              nodeId: run.rootNodeId!,
              runAttemptId: run.activeAttemptId,
              nativeTurnRef: null,
              ordinal: 1,
              status: "running",
              startedAt: now,
              completedAt: null,
            },
          },
        ],
      });
    }

    const result = yield* Effect.result(
      threads.sendToThread({
        projectId,
        threadId,
        commandId: CommandId.make(`${threadId}:send`),
        messageId: MessageId.make(`${threadId}:send`),
        text: "Reply with ok.",
        attachments: [],
        mode: "auto",
        createdBy: "agent",
        creationSource: "mcp",
      }),
    );

    if (running) {
      expect(result._tag).toBe("Success");
    } else {
      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure") {
        expect(result.failure._tag).toBe("ThreadManagementWorktreeRestoreError");
      }
    }
  }).pipe(Effect.provide(layer));
});

it.effect(
  "waitForThread waits past an ended run for delegated work, not for an independent queued message",
  () => {
    const projectId = ProjectId.make("project:thread-management:wait");
    const parentId = ThreadId.make("thread:thread-management:wait-parent");
    const layer = makeLayer();

    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;

      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("wait:parent:create"),
        threadId: parentId,
        projectId,
        title: "Parent",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:first"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:first"),
        text: "Delegate work",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("wait:parent:queued"),
        threadId: parentId,
        messageId: MessageId.make("wait:parent:queued"),
        text: "Independent queued send",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      const firstRun = (yield* orchestrator.getThreadProjection(parentId)).runs[0]!;

      yield* orchestrator.dispatch({
        type: "delegated_task.request",
        commandId: CommandId.make("wait:delegate"),
        parentThreadId: parentId,
        parentRunId: firstRun.id,
        parentNodeId: firstRun.rootNodeId!,
        task: "Do child work",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        completionWake: "always",
        createdBy: "agent",
        creationSource: "mcp",
      });
      const parentAfterDelegate = yield* orchestrator.getThreadProjection(parentId);
      const subagent = parentAfterDelegate.subagents[0]!;
      const childId = subagent.childThreadId!;

      // Parent's first run completes while its delegated child is still running.
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:parent:run1-complete"),
            type: "run.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: { ...firstRun, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // Waiting with untilDelegatedWorkSettled stays open while the child is still running.
      const waiter = yield* threads
        .waitForThread({
          projectId,
          threadId: parentId,
          runId: firstRun.id,
          untilDelegatedWorkSettled: true,
          timeoutMs: 60_000,
        })
        .pipe(Effect.forkChild);
      yield* TestClock.adjust("50 millis");
      expect(waiter.pollUnsafe()).toBeUndefined();

      // Completing the delegated child (without finishing the unrelated queued run) resolves the wait.
      const childRun = (yield* orchestrator.getThreadProjection(childId)).runs[0]!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("wait:child:complete"),
            type: "run.updated",
            threadId: childId,
            runId: childRun.id,
            occurredAt: now,
            payload: { ...childRun, status: "completed", completedAt: now },
          },
          {
            id: EventId.make("wait:task:complete"),
            type: "subagent.updated",
            threadId: parentId,
            runId: firstRun.id,
            occurredAt: now,
            payload: {
              ...subagent,
              status: "completed",
              result: "Done",
              completedAt: now,
              updatedAt: now,
            },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "delegated_task.completion-delivery.dispose",
        commandId: CommandId.make("wait:task:dispose"),
        parentThreadId: parentId,
        taskId: subagent.id,
      });

      const waited = yield* Fiber.join(waiter);
      expect(waited.run?.id).toBe(firstRun.id);
      expect(waited.run?.status).toBe("completed");
    }).pipe(Effect.provide(layer));
  },
);

it.effect("forceStopThread refuses once a newer run has started without killing anything", () => {
  const projectId = ProjectId.make("project:thread-management:force-stop");
  const threadId = ThreadId.make("thread:thread-management:force-stop");
  let killed = false;
  const layer = makeLayer({
    agentScope: Layer.succeed(AgentScope, {
      ...AgentScope.defaultValue(),
      kill: () => Effect.sync(() => (killed = true)),
    }),
  });

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("force-stop:create"),
      threadId,
      projectId,
      title: "Force stop",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run1"),
      threadId,
      messageId: MessageId.make("force-stop:run1"),
      text: "First run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });
    const run1 = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("force-stop:run1-done"),
          type: "run.updated",
          threadId,
          runId: run1.id,
          occurredAt: now,
          payload: { ...run1, status: "completed", completedAt: now },
        },
      ],
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make("force-stop:run2"),
      threadId,
      messageId: MessageId.make("force-stop:run2"),
      text: "Newer run",
      attachments: [],
      dispatchMode: { type: "start_immediately" },
      createdBy: "user",
      creationSource: "web",
    });

    const error = yield* Effect.flip(threads.forceStopThread({ threadId, runId: run1.id }));
    expect(error.reason).toBe("superseded");
    expect(killed).toBe(false);
  }).pipe(Effect.provide(layer));
});

it.effect.each(["queued", "starting", "no background work"] as const)(
  "tells a sender whether background work holds its message back (%s)",
  (outcome) => {
    const projectId = ProjectId.make("project:thread-management:turn-start");
    const threadId = ThreadId.make("thread:thread-management:turn-start");
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("turn-start:create"),
        threadId,
        projectId,
        title: "Turn start",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("turn-start:send"),
        threadId,
        messageId: MessageId.make("turn-start:send"),
        text: "Review",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "agent",
        creationSource: "mcp",
      });
      const { runs, providerThreads } = yield* orchestrator.getThreadProjection(threadId);
      const run = runs[0]!;
      if (outcome !== "no background work") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("turn-start:roster"),
              type: "provider-thread.updated",
              threadId,
              driver,
              occurredAt: now,
              payload: {
                ...providerThreads[0]!,
                pendingBackgroundTasks: [{ taskId: "build", kind: "command" }],
              },
            },
          ],
        });
      }
      const start = yield* Effect.forkChild(threads.awaitTurnStart({ threadId, run }), {
        startImmediately: true,
      });
      if (outcome === "queued") {
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("turn-start:returned"),
              type: "run.updated",
              threadId,
              runId: run.id,
              occurredAt: now,
              // Held, or the server starts the run again at once: this test runs no provider.
              payload: { ...run, status: "queued", queueHeld: true, waitsFor: "background_work" },
            },
          ],
        });
      }
      if (outcome === "starting") yield* TestClock.adjust("10 seconds");
      expect(yield* Fiber.join(start)).toBe(outcome === "no background work" ? "started" : outcome);
    }).pipe(Effect.provide(makeLayer()));
  },
);

it.effect("item, timeline and transcript reads carry a running command's live output", () => {
  const projectId = ProjectId.make("project:thread-management:live-output");
  const threadId = ThreadId.make("thread:thread-management:live-output");
  const itemId = TurnItemId.make("item:thread-management:live-output");
  const layer = makeLayer();

  return Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const now = yield* DateTime.now;

    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`${threadId}:create`),
      threadId,
      projectId,
      title: "Live output",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });

    const command: OrchestrationV2TurnItem = {
      id: itemId,
      threadId,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: now,
      completedAt: null,
      updatedAt: now,
      type: "command_execution",
      input: "serve",
      output: "starting\n",
    };
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${threadId}:item`),
          type: "turn-item.updated",
          threadId,
          occurredAt: now,
          payload: command,
        },
      ],
    });
    yield* hub.append({ threadId, itemId, chunk: "starting\nready\n" });

    const outputOf = (item: OrchestrationV2TurnItem | null | undefined) =>
      item?.type === "command_execution" ? item.output : undefined;
    expect(outputOf((yield* threads.getTurnItem({ threadId, itemId })).item)).toBe(
      "starting\nready\n",
    );
    const page = yield* threads.getTimelinePage(threadId, { view: "activity", limit: 10 });
    expect(outputOf(page.items[0]?.item)).toBe("starting\nready\n");
    const transcript = yield* threads.getThreadTranscript(threadId);
    expect(outputOf(transcript.items[0]?.item)).toBe("starting\nready\n");
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:live-output")),
    }),
  );
});
