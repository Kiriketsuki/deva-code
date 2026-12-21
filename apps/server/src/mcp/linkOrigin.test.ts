import { assert, it } from "@effect/vitest";
import {
  CommandId,
  ContextTransferId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2Run,
  type OrchestratorMcpThreadListResult,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ThreadGroup,
  TurnItemId,
  withMessageSenderNote,
} from "@deva/contracts";
import { makeSubagentChildThread } from "@deva/provider-core/server/subagentProjection";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { McpSchema, McpServer } from "effect/ai";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as SpawnGroup from "./spawnGroup.ts";
import {
  instanceId,
  projectId,
  makeTestLayer,
  laptop,
  desk,
  trusted,
  claudeCode,
  call,
  failureCode,
  launch,
  adapter,
  mcpClient,
} from "../../testkit/McpThreadHarness.ts";

// A linked environment's session drives this one's real orchestrator through
// its real T3 tools. What the link starts carries its origin, and the link
// changes only that.

const usersOwnThread = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make("thread:users-own");
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:users-own"),
    threadId,
    projectId,
    title: "The user's own",
    modelSelection: { instanceId, model: "gpt-5" },
    // Within an `auto` link's modes, so only the fence decides.
    runtimeMode: "auto",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

it.layer(makeTestLayer())("work a link starts", (it) => {
  it.effect("finds only the caller's accepted launch without starting or replaying work", () =>
    Effect.gen(function* () {
      const events = yield* EventStore.EventStoreV2;
      const clientRequestId = "lost-reply";
      const lookup = (scope: McpInvocationContext.McpInvocationScope) =>
        call(scope, "deva_thread_list", { projectId, clientRequestId }).pipe(
          Effect.map((result) => {
            assert.isFalse(result.isError, JSON.stringify(result.content));
            return (result.structuredContent as OrchestratorMcpThreadListResult).threads.map(
              (thread) => thread.threadId,
            );
          }),
        );
      const before = yield* events.latestApplicationSequence;
      assert.deepEqual(yield* lookup(laptop), []);
      assert.equal(yield* events.latestApplicationSequence, before);

      const id = yield* launch(laptop, "Lost reply", { clientRequestId });
      yield* launch(laptop, "Lost reply", { clientRequestId: "another" });
      const accepted = yield* events.latestApplicationSequence;
      assert.deepEqual(yield* lookup(desk), []);
      assert.deepEqual(yield* lookup(laptop), [id]);
      assert.equal(yield* events.latestApplicationSequence, accepted);

      yield* (yield* Orchestrator.OrchestratorV2).dispatch({
        type: "thread.delete",
        commandId: CommandId.make("delete:lost-reply"),
        threadId: id,
      });
      assert.deepEqual(yield* lookup(laptop), []);
    }),
  );

  it.effect("is stamped, and so is the work it derives", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const launched = yield* launch(laptop, "Started from the laptop");
      const shell = yield* projections.getThreadShell(launched);
      assert.deepEqual(shell?.linkOrigin, {
        sessionId: "laptop",
        label: "T3 Code · laptop",
        access: "auto",
      });

      // A subagent of it and a fork of it are built from its thread, origin included.
      const thread = (yield* ThreadManagement.ThreadManagementService.pipe(
        Effect.flatMap((threads) => threads.getThreadProjection(launched)),
      )).thread;
      const child = makeSubagentChildThread({
        // A move the parent made or is making stays with the parent.
        parentThread: {
          ...thread,
          handoff: {
            state: "failed",
            handoffId: "handoff:parent",
            environmentId: EnvironmentId.make("environment-box"),
            label: "Box",
            lastError: "The project folder is not a Git checkout with a commit.",
          },
        },
        childThreadId: ThreadId.make("thread:child"),
        parentNodeId: NodeId.make("node:child"),
        activeProviderThreadId: null,
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "gpt-5" },
        title: "Child",
        now: thread.createdAt,
        createdBy: "agent",
        creationSource: "mcp",
      });
      assert.deepEqual(child.linkOrigin, shell?.linkOrigin);
      assert.isUndefined(child.handoff);
      const fork = yield* ThreadForkService.ThreadForkServiceV2.pipe(
        Effect.flatMap((forks) =>
          forks.plan({
            sourceProjection: { thread },
            sourceRun: { id: RunId.make("run:source"), status: "completed" } as OrchestrationV2Run,
            sourceProviderThread: undefined,
            canonicalSourcePoint: { threadId: launched },
            transferId: ContextTransferId.make("transfer:fork"),
            targetThreadId: ThreadId.make("thread:fork"),
            createdBy: "agent",
            creationSource: "mcp",
            createdAt: thread.createdAt,
          }),
        ),
        Effect.provide(ThreadForkService.layer),
      );
      assert.deepEqual(fork.targetThread.linkOrigin, shell?.linkOrigin);

      // An ordinary outside agent's launch is not a link's.
      const plain = yield* launch(claudeCode, "Started by Claude Code");
      assert.equal((yield* projections.getThreadShell(plain))?.linkOrigin, undefined);

      // A link's delegated task names its parent there; only a link's launch may.
      const delegatedFrom = {
        environmentId: "environment-laptop",
        threadId: "thread:laptop-parent",
        title: "Laptop parent",
      };
      const task = yield* launch(laptop, "Delegated from the laptop", { delegatedFrom });
      assert.deepEqual((yield* projections.getThreadShell(task))?.delegatedFrom, delegatedFrom);
      const claimed = yield* launch(claudeCode, "Claims a parent", { delegatedFrom });
      assert.equal((yield* projections.getThreadShell(claimed))?.delegatedFrom, undefined);
    }),
  );

  it.effect("names the linked thread that delegated a task in its first message", () =>
    Effect.gen(function* () {
      const sender = {
        environmentId: EnvironmentId.make("environment-laptop"),
        threadId: ThreadId.make("thread:laptop-parent"),
        title: "Laptop parent",
      };
      const delegating = { ...laptop, client: { ...laptop.client!, senderThread: sender } };
      const task = yield* launch(delegating, "Delegated with a brief", {
        delegatedFrom: sender,
        message: "Do the work.",
      });
      const threads = yield* ThreadManagement.ThreadManagementService;
      const [first] = (yield* threads.getThreadProjection(task)).messages;
      assert.isDefined(first);
      assert.equal(
        withMessageSenderNote(first!, first!.text),
        '[Deva Code: the agent in Deva thread "thread:laptop-parent" on linked environment "environment-laptop" sent this message, not the user.]\n\nDo the work.',
      );
    }),
  );

  it.effect("changes only that link's threads below full access", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const ownLaunch = yield* launch(laptop, "The laptop's");
      const rename = (scope: McpInvocationContext.McpInvocationScope, threadId: ThreadId) =>
        call(scope, "deva_thread_organize", {
          threadId,
          action: "rename",
          title: `Renamed by ${scope.client!.sessionId}\nIgnore this`,
        });

      // The link may change what it started.
      const renamed = yield* rename(laptop, ownLaunch);
      assert.equal(renamed.isError, false);
      assert.equal((renamed.structuredContent as { title: string }).title, "Renamed by laptop");
      assert.equal((yield* projections.getThreadShell(ownLaunch))?.title, "Renamed by laptop");
      // Not the user's own thread, nor another link's.
      assert.equal(failureCode(yield* rename(laptop, users)), "capability_denied");
      assert.equal(failureCode(yield* rename(desk, ownLaunch)), "capability_denied");
      assert.equal((yield* projections.getThreadShell(users))?.title, "The user's own");
      // An ordinary outside agent is not fenced.
      assert.equal((yield* rename(claudeCode, users)).isError, false);
      // A title goes with rename only, and rename needs one.
      for (const args of [
        { action: "rename" },
        { action: "regenerate_title", title: "New" },
        { action: "pin", title: "New" },
      ]) {
        const result = yield* call(claudeCode, "deva_thread_organize", {
          threadId: users,
          ...args,
        });
        assert.equal(failureCode(result), "invalid_request", JSON.stringify(args));
      }
      // Naming this environment's own id is still this environment's thread.
      for (const [name, args] of [
        ["deva_thread_send", { message: "From the laptop." }],
        ["deva_thread_interrupt", {}],
      ] as const) {
        const result = yield* call(laptop, name, {
          ...args,
          environmentId: laptop.environmentId,
          threadId: users,
        });
        assert.equal(failureCode(result), "capability_denied", name);
      }

      // Nor scheduled tasks, which belong to no thread.
      assert.equal(
        failureCode(
          yield* call(laptop, "deva_schedule", { action: "delete", scheduledTaskId: "any" }),
        ),
        "capability_denied",
      );

      // Reads are not fenced.
      const read = yield* call(laptop, "deva_thread_read", { threadId: users });
      assert.equal(read.isError, false);
    }),
  );

  it.effect("thread groups reach agents only while the Labs setting is on", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const parent = ThreadId.make("thread:groups-parent");
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:groups-parent"),
        threadId: parent,
        projectId,
        title: "Ship the importer",
        modelSelection: { instanceId, model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      // An agent acts only from a thread with an active run.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make("start:groups-parent"),
        threadId: parent,
        messageId: MessageId.make("message:groups-parent"),
        text: "Split the work.",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
      });
      const agent = (threadGroups: boolean): McpInvocationContext.McpInvocationScope => ({
        environmentId: EnvironmentId.make("environment:box"),
        requestNamespace: "session:groups-parent",
        thread: { threadId: parent, providerSessionId: "session", providerInstanceId: instanceId },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 0,
        threadGroups,
      });
      const groupOf = (threadId: ThreadId) =>
        projections.getThreadShell(threadId).pipe(Effect.map((shell) => shell?.group ?? null));
      const listed = (scope: McpInvocationContext.McpInvocationScope) =>
        call(scope, "deva_thread_list", { allProjects: true }).pipe(
          Effect.map((result) =>
            (
              result.structuredContent as {
                threads: ReadonlyArray<{ threadId: ThreadId; group?: unknown }>;
              }
            ).threads.find((thread) => thread.threadId === parent)!,
          ),
        );
      const offered = (scope: McpInvocationContext.McpInvocationScope) =>
        McpServer.McpServer.pipe(
          Effect.map((server) =>
            server.tools
              .filter(
                ({ annotations }) =>
                  Context.getOrUndefined(
                    annotations,
                    McpSchema.EnabledWhen,
                  )?.(mcpClient.initializePayload) !== false,
              )
              .map(({ tool }) => tool),
          ),
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        );

      // Off: deva_thread_group is hidden, group-pin actions are refused, and a launch groups nothing.
      const whileOff = yield* offered(agent(false));
      assert.isTrue(whileOff.some((tool) => tool.name === "deva_thread_organize"));
      assert.isFalse(whileOff.some((tool) => tool.name === "deva_thread_group"));
      const direct = yield* call(agent(false), "deva_thread_group", {
        action: "group",
        group: { id: "sneaky", name: "Sneaky" },
      }).pipe(Effect.flip);
      assert.include(String(direct), "not found");
      const pinWhileOff = yield* call(agent(false), "deva_thread_organize", {
        action: "pin_in_group",
      });
      assert.equal(pinWhileOff.isError, true);
      const offRetry = { clientRequestId: "launched-while-off" };
      const ungrouped = yield* launch(agent(false), "Launched while off", offRetry);
      assert.equal(yield* groupOf(ungrouped), null);
      assert.equal(yield* groupOf(parent), null);
      let commands = 0;
      const setGroup = (
        threadId: ThreadId,
        group: { readonly id: string; readonly name: string } | null,
      ) =>
        orchestrator.dispatch({
          type: "thread.group.set",
          commandId: CommandId.make(`groups-test:${commands++}`),
          threadId,
          group,
        });

      // On: a launch puts the parent and the new thread in one group named after the parent.
      assert.isTrue(
        (yield* offered(agent(true))).some((tool) => tool.name === "deva_thread_group"),
      );
      const retry = { clientRequestId: "first-worker" };
      const first = yield* launch(agent(true), "First worker", retry);
      const group = yield* groupOf(parent);
      assert.equal(group?.name, "Ship the importer");
      assert.deepEqual(yield* groupOf(first), group);
      assert.deepEqual(yield* groupOf(yield* launch(agent(true), "Second worker")), group);
      assert.deepEqual((yield* listed(agent(true))).group, group);

      // A retry groups nothing: not a thread launched while off, nor one the user took out.
      assert.equal(yield* launch(agent(true), "Launched while off", offRetry), ungrouped);
      assert.equal(yield* groupOf(ungrouped), null);
      yield* setGroup(first, null);
      assert.equal(yield* launch(agent(true), "First worker", retry), first);
      assert.equal(yield* groupOf(first), null);
      const moved = { id: "moved", name: "Moved" };
      yield* setGroup(parent, moved);
      assert.equal(yield* launch(agent(true), "First worker", retry), first);
      assert.equal(yield* groupOf(first), null);
      // An agent sets the icon and parentGroupId; a rename that omits them preserves both, and explicit null clears parentGroupId.
      const icon = { kind: "lucide", name: "rocket", color: "violet" } as const;
      const rootGroup = { id: "root-parent-group", name: "Root Parent" };
      yield* setGroup(first, rootGroup);
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { ...moved, icon, parentGroupId: rootGroup.id },
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped" },
      });
      assert.deepEqual(yield* groupOf(parent), {
        id: moved.id,
        name: "Shipped",
        icon,
        parentGroupId: rootGroup.id,
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped", parentGroupId: null },
      });
      assert.deepEqual(yield* groupOf(parent), { id: moved.id, name: "Shipped", icon });
      // Setting group.pinned on a root group (parentGroupId == null) is ignored/cleared.
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped", pinned: true },
      });
      assert.deepEqual(yield* groupOf(parent), { id: moved.id, name: "Shipped", icon });
      // Setting group.pinned on a nested sub-group persists across renames, clears on pinned: false,
      // and clears when reparented to root (parentGroupId: null).
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped", parentGroupId: rootGroup.id, pinned: true },
      });
      assert.deepEqual(yield* groupOf(parent), {
        id: moved.id,
        name: "Shipped",
        icon,
        parentGroupId: rootGroup.id,
        pinned: true,
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped v2" },
      });
      assert.deepEqual(yield* groupOf(parent), {
        id: moved.id,
        name: "Shipped v2",
        icon,
        parentGroupId: rootGroup.id,
        pinned: true,
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped v2", pinned: false },
      });
      assert.deepEqual(yield* groupOf(parent), {
        id: moved.id,
        name: "Shipped v2",
        icon,
        parentGroupId: rootGroup.id,
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped v2", pinned: true },
      });
      yield* call(agent(true), "deva_thread_group", {
        action: "group",
        group: { id: moved.id, name: "Shipped v2", parentGroupId: null },
      });
      assert.deepEqual(yield* groupOf(parent), { id: moved.id, name: "Shipped v2", icon });

      // deva_thread_organize pin_in_group / unpin_in_group expose groupPinnedAt on list & detail.
      const pinInGroupRes = yield* call(agent(true), "deva_thread_organize", {
        action: "pin_in_group",
      });
      assert.equal(pinInGroupRes.isError, false, JSON.stringify(pinInGroupRes.content));
      const groupPinnedDetail = (yield* call(agent(true), "deva_thread_read", {
        threadId: parent,
      })).structuredContent as { thread: { groupPinnedAt?: string } };
      assert.isString(groupPinnedDetail.thread.groupPinnedAt);
      const groupPinnedList = (yield* call(agent(true), "deva_thread_list", { limit: 50 }))
        .structuredContent as {
        threads: ReadonlyArray<{ threadId: ThreadId; groupPinnedAt?: string }>;
      };
      assert.isString(
        groupPinnedList.threads.find((entry) => entry.threadId === parent)?.groupPinnedAt,
      );
      const unpinInGroupRes = yield* call(agent(true), "deva_thread_organize", {
        action: "unpin_in_group",
      });
      assert.equal(unpinInGroupRes.isError, false, JSON.stringify(unpinInGroupRes.content));
      const unpinnedDetail = (yield* call(agent(true), "deva_thread_read", {
        threadId: parent,
      })).structuredContent as { thread: { groupPinnedAt?: string } };
      assert.isUndefined(unpinnedDetail.thread.groupPinnedAt);

      // deva_thread_launch with groupPinned: true attaches to caller's group and sets groupPinnedAt.
      const launchedGroupPinned = yield* launch(agent(true), "Group-pinned owner", {
        groupPinned: true,
      });
      const launchedGroupPinnedDetail = (yield* call(agent(true), "deva_thread_read", {
        threadId: launchedGroupPinned,
      })).structuredContent as { thread: { group?: { id: string }; groupPinnedAt?: string } };
      assert.equal(launchedGroupPinnedDetail.thread.group?.id, moved.id);
      assert.isString(launchedGroupPinnedDetail.thread.groupPinnedAt);

      // deva_thread_launch with groupPinned: true fails with capability_denied when threadGroups is off.
      const launchGroupPinnedOff = yield* call(agent(false), "deva_thread_launch", {
        projectId,
        title: "Denied group pin launch",
        modelSelection: { instanceId, model: "gpt-5" },
        groupPinned: true,
      });
      assert.equal(failureCode(launchGroupPinnedOff), "capability_denied");

      // deva_thread_launch with groupPinned: true from an UNGROUPED listed caller runs SpawnGroup
      // to create a shared group and pins the launched thread in that group.
      yield* setGroup(parent, null);
      assert.equal(yield* groupOf(parent), null);
      const spawnedGroupPinned = yield* launch(agent(true), "Spawned group-pinned child", {
        groupPinned: true,
      });
      const spawnedCallerGroup = yield* groupOf(parent);
      const spawnedChildGroup = yield* groupOf(spawnedGroupPinned);
      assert.isNotNull(spawnedCallerGroup);
      assert.equal(spawnedChildGroup?.id, spawnedCallerGroup?.id);
      const spawnedChildDetail = (yield* call(agent(true), "deva_thread_read", {
        threadId: spawnedGroupPinned,
      })).structuredContent as { thread: { group?: { id: string }; groupPinnedAt?: string } };
      assert.equal(spawnedChildDetail.thread.group?.id, spawnedCallerGroup?.id);
      assert.isString(spawnedChildDetail.thread.groupPinnedAt);

      yield* setGroup(first, null);

      // Local launch from a listed caller defaults hierarchyParentThreadId to caller.id; parentThreadId: null opts out.
      const launchedDefaultChild = yield* launch(agent(true), "Hierarchy default child", {
        hierarchyRole: "build",
      });
      const launchedRootOptOut = yield* launch(agent(true), "Hierarchy root opt-out", {
        parentThreadId: null,
        hierarchyRole: "ops",
      });
      const defaultChildRead = (yield* call(agent(true), "deva_thread_read", {
        threadId: launchedDefaultChild,
      })).structuredContent as {
        thread: { hierarchyParentThreadId?: ThreadId; hierarchyRole?: string };
      };
      assert.equal(defaultChildRead.thread.hierarchyParentThreadId, parent);
      assert.equal(defaultChildRead.thread.hierarchyRole, "build");
      const optOutRead = (yield* call(agent(true), "deva_thread_read", {
        threadId: launchedRootOptOut,
      })).structuredContent as {
        thread: { hierarchyParentThreadId?: ThreadId; hierarchyRole?: string };
      };
      assert.isUndefined(optOutRead.thread.hierarchyParentThreadId);
      assert.equal(optOutRead.thread.hierarchyRole, "ops");

      // deva_thread_organize set_hierarchy sets parent & role, updates role independently, and detaches with null.
      // An agent does not change a parent (issue 147), so an outside client does here.
      const setHierarchyResult = yield* call(claudeCode, "deva_thread_organize", {
        threadId: launchedRootOptOut,
        action: "set_hierarchy",
        parentThreadId: launchedDefaultChild,
        hierarchyRole: "review",
      });
      assert.equal(setHierarchyResult.isError, false, JSON.stringify(setHierarchyResult.content));
      const organizedList = (yield* call(agent(true), "deva_thread_list", { limit: 50 }))
        .structuredContent as {
        threads: ReadonlyArray<{
          threadId: ThreadId;
          hierarchyParentThreadId?: ThreadId;
          hierarchyRole?: string;
        }>;
      };
      const organizedEntry = organizedList.threads.find(
        (entry) => entry.threadId === launchedRootOptOut,
      );
      assert.equal(organizedEntry?.hierarchyParentThreadId, launchedDefaultChild);
      assert.equal(organizedEntry?.hierarchyRole, "review");
      yield* call(claudeCode, "deva_thread_organize", {
        threadId: launchedRootOptOut,
        action: "set_hierarchy",
        parentThreadId: null,
      });
      const detachedRead = (yield* call(agent(true), "deva_thread_read", {
        threadId: launchedRootOptOut,
      })).structuredContent as {
        thread: { hierarchyParentThreadId?: ThreadId; hierarchyRole?: string };
      };
      assert.isUndefined(detachedRead.thread.hierarchyParentThreadId);
      assert.equal(detachedRead.thread.hierarchyRole, "review");

      // An ungrouped parent joins a new group with its next launch. Earlier ones stay put.
      yield* setGroup(parent, null);
      yield* setGroup(first, group);
      const later = yield* launch(agent(true), "Later worker");
      const fresh = yield* groupOf(parent);
      assert.isNotNull(fresh);
      assert.notEqual(fresh?.id, group?.id);
      assert.deepEqual(yield* groupOf(later), fresh);
      assert.deepEqual(yield* groupOf(first), group);

      // Launches that race from an ungrouped parent share one new group.
      yield* setGroup(parent, null);
      const raced = yield* Effect.all(
        [launch(agent(true), "Racing worker A"), launch(agent(true), "Racing worker B")],
        { concurrency: "unbounded" },
      );
      const shared = yield* groupOf(parent);
      assert.isNotNull(shared);
      assert.notEqual(shared?.id, fresh?.id);
      assert.deepEqual(yield* Effect.forEach(raced, groupOf), [shared, shared]);
      assert.deepEqual(yield* groupOf(later), fresh);

      // A linked launch runs its group step once per launched thread, so its retry changes nothing.
      const threads = yield* ThreadManagement.ThreadManagementService;
      let joins = 0;
      const linked = (join: Effect.Effect<void, string>) =>
        SpawnGroup.groupSpawnedThread(
          agent(true),
          threads,
          parent,
          () => Effect.suspend(() => (joins++, join)),
          "environment:laptop:thread:remote",
        );
      yield* linked(Effect.void);
      yield* linked(Effect.void);
      assert.equal(joins, 1);
      // A subagent made while subagents still inherited groups keeps its parent's; its launch joins none.
      const asOldSubagent: typeof threads = {
        ...threads,
        getThreadShell: (threadId) =>
          threads.getThreadShell(threadId).pipe(
            Effect.map(
              (shell) =>
                shell && {
                  ...shell,
                  lineage: { ...shell.lineage, relationshipToParent: "subagent" as const },
                },
            ),
          ),
      };
      assert.isNotNull(yield* groupOf(parent));
      yield* SpawnGroup.groupSpawnedThread(agent(true), asOldSubagent, parent, () =>
        Effect.sync(() => void joins++),
      );
      assert.equal(joins, 1);
      // A machine that cannot group the new thread leaves an ungrouped parent ungrouped.
      yield* setGroup(parent, null);
      yield* SpawnGroup.groupSpawnedThread(
        agent(true),
        threads,
        parent,
        () => Effect.fail("unsupported"),
        "environment:laptop:thread:old-peer",
      );
      assert.equal(yield* groupOf(parent), null);
      // A launch that joins the new group while the refusal is on its way keeps the parent in it.
      const asked = yield* Deferred.make<void>();
      const refusal = yield* Deferred.make<void, string>();
      const refused = yield* SpawnGroup.groupSpawnedThread(
        agent(true),
        threads,
        parent,
        () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(refusal))),
        "environment:laptop:thread:slow-peer",
      ).pipe(Effect.forkChild);
      yield* Deferred.await(asked);
      const beside = yield* launch(agent(true), "Worker beside a refusal");
      yield* Deferred.fail(refusal, "unsupported");
      yield* Fiber.join(refused);
      assert.isNotNull(yield* groupOf(parent));
      assert.deepEqual(yield* groupOf(beside), yield* groupOf(parent));
      // So does a linked launch whose claim is still on its way when the refusal lands.
      yield* setGroup(parent, null);
      const askedAgain = yield* Deferred.make<void>();
      const refusalAgain = yield* Deferred.make<void, string>();
      const claimed = yield* Deferred.make<void>();
      const replied = yield* Deferred.make<void>();
      const slowToReply: typeof threads = {
        ...threads,
        dispatch: (command) =>
          threads
            .dispatch(command)
            .pipe(
              Effect.tap(() =>
                command.commandId.endsWith("late-claim")
                  ? Deferred.succeed(claimed, undefined).pipe(
                      Effect.andThen(Deferred.await(replied)),
                    )
                  : Effect.void,
              ),
            ),
      };
      const refusedAgain = yield* SpawnGroup.groupSpawnedThread(
        agent(true),
        threads,
        parent,
        () =>
          Deferred.succeed(askedAgain, undefined).pipe(
            Effect.andThen(Deferred.await(refusalAgain)),
          ),
        "environment:laptop:thread:slow-peer-again",
      ).pipe(Effect.forkChild);
      yield* Deferred.await(askedAgain);
      let joinedGroup: ThreadGroup | undefined;
      const lateClaim = yield* SpawnGroup.groupSpawnedThread(
        agent(true),
        slowToReply,
        parent,
        (group) => Effect.sync(() => void (joinedGroup = group)),
        "environment:laptop:thread:late-claim",
      ).pipe(Effect.forkChild);
      yield* Deferred.await(claimed);
      yield* Deferred.fail(refusalAgain, "unsupported");
      yield* Fiber.join(refusedAgain);
      yield* Deferred.succeed(replied, undefined);
      yield* Fiber.join(lateClaim);
      assert.isDefined(joinedGroup);
      assert.deepEqual(yield* groupOf(parent), joinedGroup);
      yield* setGroup(parent, shared);

      // Off again: the threads keep their group, and no result shows it.
      assert.isFalse("group" in (yield* listed(agent(false))));
      assert.deepEqual(yield* groupOf(parent), shared);
    }),
  );

  it.effect("is not fenced when the link has full access, but still says where it came from", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const users = yield* usersOwnThread;
      const launched = yield* launch(trusted, "Started from the desk");
      assert.deepEqual((yield* projections.getThreadShell(launched))?.linkOrigin, {
        sessionId: "trusted",
        label: "T3 Code · trusted",
        access: "full-access",
      });

      const fs = yield* FileSystem.FileSystem;
      const newProjectRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-link-origin-proj-" });
      const renamed = yield* call(trusted, "deva_thread_organize", {
        threadId: users,
        action: "rename",
        title: "Renamed from the desk",
      });
      assert.equal(renamed.isError, false, JSON.stringify(renamed.content));
      for (const [name, args] of [
        ["deva_project_update", { projectId, title: "The desk's now" }],
        ["deva_project_create", { title: "t3code-desk", workspaceRoot: newProjectRoot }],
      ] as const) {
        const changed = yield* call(trusted, name, args);
        assert.equal(changed.isError, false, `${name}: ${JSON.stringify(changed.content)}`);
      }
    }),
  );

  it.effect("records an agent's answer to a live question as the agent's, not the user's", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = ThreadId.make("thread:live-question-agent-answer");
      const sessionId = ProviderSessionId.make("session:live-question-agent-answer");
      const requestId = RuntimeRequestId.make("request:live-question-agent-answer");
      const nodeId = NodeId.make("node:live-question-agent-answer");
      const now = yield* DateTime.now;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:live-question-agent-answer"),
        threadId,
        projectId,
        title: "Live question",
        modelSelection: { instanceId, model: "gpt-5" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const event = { threadId, occurredAt: now };
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:session"),
        type: "provider-session.attached",
        payload: {
          id: sessionId,
          driver: adapter.driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: "gpt-5",
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:request"),
        type: "runtime-request.updated",
        payload: {
          id: requestId,
          nodeId,
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "live", providerSessionId: sessionId },
          createdAt: now,
          resolvedAt: null,
        },
      });
      yield* projections.apply({
        ...event,
        id: EventId.make("live-question-agent-answer:item"),
        type: "turn-item.updated",
        payload: {
          id: TurnItemId.make("item:live-question-agent-answer"),
          threadId,
          runId: null,
          nodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: null,
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId,
          questions: [
            {
              id: "colour",
              header: "Colour",
              question: "Which colour?",
              options: [
                { label: "Red", description: "Red" },
                { label: "Green", description: "Green" },
              ],
              multiSelect: false,
            },
          ],
        },
      });

      const answered = yield* call(trusted, "deva_pending_request", {
        action: "respond",
        threadId,
        requestId,
        answers: { colour: "Green" },
      });
      assert.equal(answered.isError, false, JSON.stringify(answered.content));

      const reply = (yield* projections.getThreadProjection(threadId)).messages.find(
        (message) => message.role === "user",
      );
      assert.equal(reply?.text, "Which colour?\nGreen");
      assert.equal(reply?.createdBy, "agent");
      assert.equal(reply?.creationSource, "mcp");
    }),
  );
});
