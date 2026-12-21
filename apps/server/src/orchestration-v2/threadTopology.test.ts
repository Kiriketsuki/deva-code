import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadGroupId,
  ThreadId,
  type ModelSelection,
  type ThreadGroup,
} from "@deva/contracts";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";

const instanceId = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:topology");
const modelSelection: ModelSelection = { instanceId, model: "gpt-5.4" };

const adapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("No provider process needed for topology tests"),
};

const makeTopologyLayer = (options?: { readonly threadGroupsEnabled?: boolean }) => {
  const layerDatabase = SqlitePersistence.layerMemory.pipe(Layer.provide(NodeServices.layer));
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-topology" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    {
      databaseLayer: layerDatabase,
      runEffectWorker: false,
      ...(options?.threadGroupsEnabled === undefined
        ? {}
        : { threadGroupsEnabled: options.threadGroupsEnabled }),
    },
  );
  return Layer.mergeAll(layerDatabase, layerOrchestrator);
};

let seq = 0;
const nextCommandId = (prefix: string) => CommandId.make(`${prefix}:${++seq}`);

const createThread = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  id: string,
  extra?: {
    readonly group?: ThreadGroup;
    readonly groupPinned?: boolean;
    readonly hierarchyParentThreadId?: ThreadId | null;
    readonly hierarchyRole?:
      | "owner"
      | "orch"
      | "build"
      | "fix"
      | "test"
      | "review"
      | "diagnose"
      | "plan"
      | "research"
      | "ops"
      | "scratch"
      | "worker"
      | "custom"
      | null;
    readonly workflowRun?: {
      readonly environmentId: import("@deva/contracts").EnvironmentId;
      readonly runId: string;
      readonly workflow: string;
      readonly step: string;
    };
  },
) =>
  orchestrator.dispatch({
    type: "thread.create",
    createdBy: "user",
    creationSource: "web",
    commandId: nextCommandId(`create:${id}`),
    threadId: ThreadId.make(id),
    projectId,
    title: `Thread ${id}`,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    ...extra,
  });

it.effect(
  "enforces thread group cycles, max depth 3, and subtree height on create and reparent",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const g1: ThreadGroup = { id: "g1", name: "Level 1" };
      const g2: ThreadGroup = { id: "g2", name: "Level 2", parentGroupId: "g1" };
      const g3: ThreadGroup = { id: "g3", name: "Level 3", parentGroupId: "g2" };
      const g4: ThreadGroup = { id: "g4", name: "Level 4", parentGroupId: "g3" };

      yield* createThread(orchestrator, "t-g1", { group: g1 });
      yield* createThread(orchestrator, "t-g2", { group: g2 });
      yield* createThread(orchestrator, "t-g3", { group: g3 });

      assert.instanceOf(
        yield* createThread(orchestrator, "bad-monogram", {
          group: { ...g2, icon: { kind: "monogram", text: "ABC", color: "blue" } },
        }).pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Depth 4 rejected on create.
      assert.instanceOf(
        yield* createThread(orchestrator, "t-g4", { group: g4 }).pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Missing parent rejected on create.
      assert.instanceOf(
        yield* createThread(orchestrator, "t-missing", {
          group: { id: "gm", name: "Missing", parentGroupId: "no-such-group" },
        }).pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Direct self-cycle rejected.
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.group.set",
            commandId: nextCommandId("self-cycle"),
            threadId: ThreadId.make("t-g1"),
            group: { id: "g1", name: "Level 1", parentGroupId: "g1" },
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Indirect 3-node cycle (g1 -> g2 -> g3, then g1 under g3) rejected.
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.group.set",
            commandId: nextCommandId("indirect-cycle"),
            threadId: ThreadId.make("t-g1"),
            group: { id: "g1", name: "Level 1", parentGroupId: "g3" },
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Subtree height check: detach g3 so g1 -> g2 has height 1.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("detach-g3"),
        threadId: ThreadId.make("t-g3"),
        group: { id: "g3", name: "Level 3", parentGroupId: null },
      });
      const x1: ThreadGroup = { id: "x1", name: "X1" };
      const x2: ThreadGroup = { id: "x2", name: "X2", parentGroupId: "x1" };
      yield* createThread(orchestrator, "t-x1", { group: x1 });
      yield* createThread(orchestrator, "t-x2", { group: x2 });

      // Reparenting height-1 subtree g1 under depth-2 x2 => max depth 4 (rejected).
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.group.set",
            commandId: nextCommandId("reparent-too-deep"),
            threadId: ThreadId.make("t-g1"),
            group: { id: "g1", name: "Level 1", parentGroupId: "x2" },
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Reparenting height-1 subtree g1 under depth-1 x1 => max depth 3 (allowed).
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("reparent-ok"),
        threadId: ThreadId.make("t-g1"),
        group: { id: "g1", name: "Level 1", parentGroupId: "x1" },
      });
      const g1Thread = (yield* orchestrator.getThreadProjection(ThreadId.make("t-g1"))).thread;
      assert.equal(g1Thread.group?.parentGroupId, "x1");
    }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect(
  "atomically promotes child sub-groups when a group becomes empty, including moving sole member into its own child group",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const g1: ThreadGroup = { id: "g1", name: "Root" };
      const g2: ThreadGroup = { id: "g2", name: "Mid", parentGroupId: "g1" };
      const g3: ThreadGroup = { id: "g3", name: "Leaf", parentGroupId: "g2" };

      const t1 = ThreadId.make("promo-t1");
      const t2 = ThreadId.make("promo-t2");
      const t3 = ThreadId.make("promo-t3");
      yield* createThread(orchestrator, t1, { group: g1 });
      yield* createThread(orchestrator, t2, { group: g2 });
      yield* createThread(orchestrator, t3, { group: g3 });

      const beforeT3UpdatedAt = (yield* orchestrator.getThreadProjection(t3)).thread.updatedAt;

      // Ungroup sole member of g2 -> g3 promotes atomically to parent g1.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("ungroup-t2"),
        threadId: t2,
        group: null,
      });
      const afterT3 = (yield* orchestrator.getThreadProjection(t3)).thread;
      assert.deepEqual(afterT3.group, { id: "g3", name: "Leaf", parentGroupId: "g1" });
      assert.equal(
        DateTime.toEpochMillis(afterT3.updatedAt),
        DateTime.toEpochMillis(beforeT3UpdatedAt),
      );

      // Sole member of g1 moves into its own child group g3 -> g1 empties, g3 promotes to root on BOTH t1 and t3.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("move-into-own-child"),
        threadId: t1,
        group: { id: "g3", name: "Leaf", parentGroupId: "g1" },
      });
      const afterT1 = (yield* orchestrator.getThreadProjection(t1)).thread;
      const afterT3Root = (yield* orchestrator.getThreadProjection(t3)).thread;
      assert.deepEqual(afterT1.group, { id: "g3", name: "Leaf" });
      assert.deepEqual(afterT3Root.group, { id: "g3", name: "Leaf" });
    }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect(
  "enforces thread hierarchy invariants, idempotency, listed visibility, fork coexistence, and atomic delete promotion",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const eventSink = yield* EventSink.EventSinkV2;

      const t1 = ThreadId.make("hier-t1");
      const t2 = ThreadId.make("hier-t2");
      const t3 = ThreadId.make("hier-t3");

      yield* createThread(orchestrator, t1, { hierarchyRole: "owner" });
      yield* createThread(orchestrator, t2, {
        hierarchyParentThreadId: t1,
        hierarchyRole: "orch",
        group: { id: "grp-parent", name: "Parent Group" },
      });
      yield* createThread(orchestrator, t3, {
        hierarchyParentThreadId: t2,
        hierarchyRole: "build",
        group: { id: "grp-child", name: "Child Group", parentGroupId: "grp-parent" },
      });

      // Shell omits hierarchy fields when unset and carries them when set.
      const t1Shell = yield* projectionStore.getThreadShell(t1);
      const t3Shell = yield* projectionStore.getThreadShell(t3);
      assert.isFalse("hierarchyParentThreadId" in t1Shell!);
      assert.equal(t1Shell?.hierarchyRole, "owner");
      assert.equal(t3Shell?.hierarchyParentThreadId, t2);
      assert.equal(t3Shell?.hierarchyRole, "build");

      // Self-cycle and indirect 3-node cycle rejected.
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.hierarchy.set",
            commandId: nextCommandId("h-self"),
            threadId: t1,
            parentThreadId: t1,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.hierarchy.set",
            commandId: nextCommandId("h-cycle"),
            threadId: t1,
            parentThreadId: t3,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Stale expectedParentThreadId rejected.
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.hierarchy.set",
            commandId: nextCommandId("h-stale"),
            threadId: t3,
            parentThreadId: t1,
            expectedParentThreadId: null,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Idempotent 0-event no-op preserves snapshot sequence and updatedAt.
      const beforeNoopSeq = (yield* orchestrator.getShellSnapshot()).snapshotSequence;
      const beforeT3UpdatedAt = (yield* orchestrator.getThreadProjection(t3)).thread.updatedAt;
      const noopCmd = nextCommandId("h-noop");
      const noop1 = yield* orchestrator.dispatch({
        type: "thread.hierarchy.set",
        commandId: noopCmd,
        threadId: t3,
        parentThreadId: t2,
        role: "build",
        expectedParentThreadId: t2,
      });
      const noop2 = yield* orchestrator.dispatch({
        type: "thread.hierarchy.set",
        commandId: noopCmd,
        threadId: t3,
        parentThreadId: t2,
        role: "build",
        expectedParentThreadId: t2,
      });
      assert.isUndefined(noop1.replayed);
      assert.isTrue(noop2.replayed);
      assert.equal((yield* orchestrator.getShellSnapshot()).snapshotSequence, beforeNoopSeq);

      // Fork + hierarchy coexistence: lineage stays immutable while hierarchy changes independently.
      const forkSourceRunId = RunId.make("run:hier-t1:1");
      const forkNow = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("hier-t1-run-completed"),
            type: "run.created",
            threadId: t1,
            runId: forkSourceRunId,
            providerInstanceId: instanceId,
            occurredAt: forkNow,
            payload: {
              id: forkSourceRunId,
              threadId: t1,
              ordinal: 1,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make("msg:hier-t1:1"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              requestedAt: forkNow,
              startedAt: forkNow,
              completedAt: forkNow,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
        ],
      });
      const forkedId = ThreadId.make("hier-fork");
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: nextCommandId("h-fork"),
        sourceThreadId: t1,
        targetThreadId: forkedId,
        sourcePoint: { type: "run", runId: forkSourceRunId },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "thread.hierarchy.set",
        commandId: nextCommandId("h-fork-parent"),
        threadId: forkedId,
        parentThreadId: t3,
        role: "review",
      });
      const forked = (yield* orchestrator.getThreadProjection(forkedId)).thread;
      assert.equal(forked.lineage.relationshipToParent, "fork");
      assert.equal(forked.lineage.parentThreadId, t1);
      assert.equal(forked.hierarchyParentThreadId, t3);
      assert.equal(forked.hierarchyRole, "review");

      // Unlisted threads (subagent / sideChat) cannot be hierarchy parents or children.
      const subagentId = ThreadId.make("hier-subagent");
      const t1Record = (yield* orchestrator.getThreadProjection(t1)).thread;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("hier-subagent-created"),
            type: "thread.created",
            threadId: subagentId,
            occurredAt: yield* DateTime.now,
            payload: {
              ...t1Record,
              id: subagentId,
              lineage: {
                parentThreadId: t1,
                rootThreadId: t1,
                relationshipToParent: "subagent",
              },
            },
          },
        ],
      });
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.hierarchy.set",
            commandId: nextCommandId("h-subagent-child"),
            threadId: subagentId,
            parentThreadId: t1,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.hierarchy.set",
            commandId: nextCommandId("h-subagent-parent"),
            threadId: t3,
            parentThreadId: subagentId,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Deleting t2 NEVER deletes t3; atomically promotes BOTH t3.hierarchyParentThreadId -> t1
      // AND t3.group.parentGroupId -> root in one commit while preserving t3.updatedAt & role.
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: nextCommandId("delete-t2"),
        threadId: t2,
      });
      const survivingT3 = (yield* orchestrator.getThreadProjection(t3)).thread;
      assert.isNull(survivingT3.deletedAt);
      assert.equal(survivingT3.hierarchyParentThreadId, t1);
      assert.equal(survivingT3.hierarchyRole, "build");
      assert.deepEqual(survivingT3.group, { id: "grp-child", name: "Child Group" });
      assert.equal(
        DateTime.toEpochMillis(survivingT3.updatedAt),
        DateTime.toEpochMillis(beforeT3UpdatedAt),
      );

      // Deleting root t1 promotes t3 to top-level (null), omitted on shell.
      yield* orchestrator.dispatch({
        type: "thread.delete",
        commandId: nextCommandId("delete-t1"),
        threadId: t1,
      });
      const rootPromotedT3 = (yield* orchestrator.getThreadProjection(t3)).thread;
      assert.isNull(rootPromotedT3.hierarchyParentThreadId);
      const rootPromotedShell = yield* projectionStore.getThreadShell(t3);
      assert.isFalse("hierarchyParentThreadId" in rootPromotedShell!);
    }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect(
  "serializes concurrent A->B vs B->A hierarchy and group races so no cycle can commit",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const a = ThreadId.make("race-a");
      const b = ThreadId.make("race-b");
      yield* createThread(orchestrator, a, { group: { id: "rg-a", name: "A" } });
      yield* createThread(orchestrator, b, { group: { id: "rg-b", name: "B" } });

      const [h1, h2] = yield* Effect.all(
        [
          Effect.exit(
            orchestrator.dispatch({
              type: "thread.hierarchy.set",
              commandId: nextCommandId("race-h-ab"),
              threadId: a,
              parentThreadId: b,
            }),
          ),
          Effect.exit(
            orchestrator.dispatch({
              type: "thread.hierarchy.set",
              commandId: nextCommandId("race-h-ba"),
              threadId: b,
              parentThreadId: a,
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal([h1, h2].filter(Exit.isSuccess).length, 1);
      assert.equal([h1, h2].filter(Exit.isFailure).length, 1);

      const [g1, g2] = yield* Effect.all(
        [
          Effect.exit(
            orchestrator.dispatch({
              type: "thread.group.set",
              commandId: nextCommandId("race-g-ab"),
              threadId: a,
              group: { id: "rg-a", name: "A", parentGroupId: "rg-b" },
            }),
          ),
          Effect.exit(
            orchestrator.dispatch({
              type: "thread.group.set",
              commandId: nextCommandId("race-g-ba"),
              threadId: b,
              group: { id: "rg-b", name: "B", parentGroupId: "rg-a" },
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );
      assert.equal([g1, g2].filter(Exit.isSuccess).length, 1);
      assert.equal([g1, g2].filter(Exit.isFailure).length, 1);
    }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect("enforces thread hierarchy max depth 16", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    let previous: ThreadId | null = null;
    for (let depth = 1; depth <= 16; depth += 1) {
      const id = ThreadId.make(`depth-${depth}`);
      yield* createThread(
        orchestrator,
        id,
        previous === null ? undefined : { hierarchyParentThreadId: previous },
      );
      previous = id;
    }
    assert.instanceOf(
      yield* createThread(orchestrator, "depth-17", {
        hierarchyParentThreadId: previous!,
      }).pipe(Effect.flip),
      Orchestrator.OrchestratorDispatchError,
    );
  }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect("uses migration 151 partial covering indexes for all four topology queries", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const planText = (rows: ReadonlyArray<{ readonly detail: string }>) =>
      rows.map((row) => row.detail).join("\n");

    const groupTopologyPlan = planText(
      yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
        SELECT
          (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END) AS group_id,
          (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.parentGroupId') END) AS parent_group_id
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END) IS NOT NULL`,
    );
    assert.match(
      groupTopologyPlan,
      /USING (?:COVERING )?INDEX orchestration_v2_projection_threads_group_topology_idx/,
    );

    const childGroupMembersPlan = planText(
      yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
        SELECT thread_id
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END) IS NOT NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.parentGroupId') END) = 'g1'`,
    );
    assert.match(
      childGroupMembersPlan,
      /SEARCH orchestration_v2_projection_threads USING (?:COVERING )?INDEX orchestration_v2_projection_threads_group_topology_idx/,
    );

    const hierarchyParentsPlan = planText(
      yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
        SELECT
          thread_id,
          (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END) AS parent_thread_id
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END) IS NOT NULL`,
    );
    assert.match(
      hierarchyParentsPlan,
      /USING (?:COVERING )?INDEX orchestration_v2_projection_threads_hierarchy_parent_idx/,
    );

    const hierarchyChildrenPlan = planText(
      yield* sql<{ readonly detail: string }>`EXPLAIN QUERY PLAN
        SELECT thread_id
        FROM orchestration_v2_projection_threads
        WHERE deleted_at IS NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END) IS NOT NULL
          AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END) = 't1'
        ORDER BY thread_id`,
    );
    assert.match(
      hierarchyChildrenPlan,
      /SEARCH orchestration_v2_projection_threads USING (?:COVERING )?INDEX orchestration_v2_projection_threads_hierarchy_parent_idx/,
    );
  }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect(
  "supports thread.group-pin.set pin/unpin, idempotency, guards, group-change clearing, and thread.create groupPinned",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const rootGroup: ThreadGroup = { id: "gp-root", name: "Root" };
      const otherGroup: ThreadGroup = { id: "gp-other", name: "Other" };
      const tOwner = ThreadId.make("gp-owner");
      const tLoose = ThreadId.make("gp-loose");
      const tPrePinned = ThreadId.make("gp-pre-pinned");

      // thread.create with groupPinned: true requires a group.
      assert.instanceOf(
        yield* createThread(orchestrator, "gp-no-group", { groupPinned: true }).pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // thread.create with group + groupPinned: true sets groupPinnedAt.
      yield* createThread(orchestrator, tPrePinned, { group: rootGroup, groupPinned: true });
      const prePinnedShell = yield* projectionStore.getThreadShell(tPrePinned);
      assert.isDefined(prePinnedShell?.groupPinnedAt);
      assert.isNotNull(prePinnedShell?.groupPinnedAt);

      yield* createThread(orchestrator, tOwner, { group: rootGroup });
      yield* createThread(orchestrator, tLoose);

      // Unpinned shell omits groupPinnedAt.
      const beforeShell = yield* projectionStore.getThreadShell(tOwner);
      assert.isFalse("groupPinnedAt" in beforeShell!);

      // Refuses pinning an ungrouped thread.
      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.group-pin.set",
            commandId: nextCommandId("gp-loose-fail"),
            threadId: tLoose,
            pinned: true,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );

      // Pinning sets groupPinnedAt without bumping updatedAt.
      const beforeUpdatedAt = (yield* orchestrator.getThreadProjection(tOwner)).thread.updatedAt;
      const pinRes = yield* orchestrator.dispatch({
        type: "thread.group-pin.set",
        commandId: nextCommandId("gp-pin"),
        threadId: tOwner,
        pinned: true,
      });
      const pinnedProj = (yield* orchestrator.getThreadProjection(tOwner)).thread;
      assert.isNotNull(pinnedProj.groupPinnedAt);
      assert.strictEqual(
        DateTime.formatIso(pinnedProj.updatedAt),
        DateTime.formatIso(beforeUpdatedAt),
      );
      const pinnedShell = yield* projectionStore.getThreadShell(tOwner);
      assert.isNotNull(pinnedShell?.groupPinnedAt);

      // Re-pinning is an idempotent 0-event no-op (sequence does not advance).
      const pinNoopRes = yield* orchestrator.dispatch({
        type: "thread.group-pin.set",
        commandId: nextCommandId("gp-pin-noop"),
        threadId: tOwner,
        pinned: true,
      });
      assert.strictEqual(pinNoopRes.sequence, pinRes.sequence);

      // Same-group rename preserves groupPinnedAt; root groups strip group.pinned.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("gp-same-group-edit"),
        threadId: tOwner,
        group: { id: rootGroup.id, name: "Root Renamed", pinned: true },
      });
      const afterSameGroup = (yield* orchestrator.getThreadProjection(tOwner)).thread;
      assert.isNotNull(afterSameGroup.groupPinnedAt);
      assert.isUndefined(afterSameGroup.group?.pinned);

      // Moving to a different group clears groupPinnedAt.
      const move = yield* orchestrator.dispatch({
        type: "thread.group.set",
        expectedGroup: afterSameGroup.group ?? null,
        commandId: nextCommandId("gp-move-group"),
        threadId: tOwner,
        group: otherGroup,
      });
      assert.deepEqual(
        move.storedEvents.map(({ event }) => event.type),
        ["thread.tags-updated"],
      );
      const afterMove = (yield* orchestrator.getThreadProjection(tOwner)).thread;
      assert.deepEqual(afterMove.group, otherGroup);
      assert.isNull(afterMove.groupPinnedAt);
      const afterMoveShell = yield* projectionStore.getThreadShell(tOwner);
      assert.isFalse("groupPinnedAt" in afterMoveShell!);

      // Re-pin then ungroup clears groupPinnedAt.
      yield* orchestrator.dispatch({
        type: "thread.group-pin.set",
        commandId: nextCommandId("gp-repin"),
        threadId: tOwner,
        pinned: true,
      });
      assert.isNotNull((yield* orchestrator.getThreadProjection(tOwner)).thread.groupPinnedAt);
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("gp-ungroup"),
        threadId: tOwner,
        group: null,
      });
      assert.isNull((yield* orchestrator.getThreadProjection(tOwner)).thread.groupPinnedAt);

      // Explicit unpin + idempotent unpin no-op.
      const unpinRes = yield* orchestrator.dispatch({
        type: "thread.group-pin.set",
        commandId: nextCommandId("gp-unpin"),
        threadId: tPrePinned,
        pinned: false,
      });
      assert.isNull((yield* orchestrator.getThreadProjection(tPrePinned)).thread.groupPinnedAt);
      const unpinNoopRes = yield* orchestrator.dispatch({
        type: "thread.group-pin.set",
        commandId: nextCommandId("gp-unpin-noop"),
        threadId: tPrePinned,
        pinned: false,
      });
      assert.strictEqual(unpinNoopRes.sequence, unpinRes.sequence);
    }).pipe(Effect.provide(makeTopologyLayer())),
);

it.effect(
  "refuses thread.group-pin.set and thread.create groupPinned when thread groups is off",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const rootGroup: ThreadGroup = { id: "gp-off-root", name: "Root" };
      const tExisting = ThreadId.make("gp-off-existing");
      yield* createThread(orchestrator, tExisting);

      assert.instanceOf(
        yield* orchestrator
          .dispatch({
            type: "thread.group-pin.set",
            commandId: nextCommandId("gp-disabled"),
            threadId: tExisting,
            pinned: true,
          })
          .pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );
      assert.instanceOf(
        yield* createThread(orchestrator, "gp-disabled-create", {
          group: rootGroup,
          groupPinned: true,
        }).pipe(Effect.flip),
        Orchestrator.OrchestratorDispatchError,
      );
    }).pipe(Effect.provide(makeTopologyLayer({ threadGroupsEnabled: false }))),
);

it.effect(
  "canonicalizes group.pinned strictly to nested sub-groups across create, reparent, and emptied-group promotion",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const rootId = ThreadGroupId.make("pin-root");
      const midId = ThreadGroupId.make("pin-mid");
      const leafId = ThreadGroupId.make("pin-leaf");
      const childOfRootId = ThreadGroupId.make("pin-child-of-root");

      const tRoot = ThreadId.make("pin-t-root");
      const tMid = ThreadId.make("pin-t-mid");
      const tLeaf = ThreadId.make("pin-t-leaf");
      const tChild = ThreadId.make("pin-t-child");

      // thread.create strips pinned on a root group (parentGroupId == null).
      yield* createThread(orchestrator, tRoot, {
        group: { id: rootId, name: "Root", pinned: true },
      });
      assert.isUndefined((yield* orchestrator.getThreadProjection(tRoot)).thread.group?.pinned);

      // Nested sub-groups keep pinned: true.
      yield* createThread(orchestrator, tMid, {
        group: { id: midId, name: "Mid", parentGroupId: rootId, pinned: true },
      });
      yield* createThread(orchestrator, tLeaf, {
        group: { id: leafId, name: "Leaf", parentGroupId: midId, pinned: true },
      });
      yield* createThread(orchestrator, tChild, {
        group: { id: childOfRootId, name: "Child", parentGroupId: rootId, pinned: true },
      });
      assert.strictEqual(
        (yield* orchestrator.getThreadProjection(tMid)).thread.group?.pinned,
        true,
      );
      assert.strictEqual(
        (yield* orchestrator.getThreadProjection(tLeaf)).thread.group?.pinned,
        true,
      );

      // Reparenting a pinned sub-group to root via thread.group.set clears pinned.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("pin-reparent-to-root"),
        threadId: tChild,
        group: { id: childOfRootId, name: "Child", parentGroupId: null, pinned: true },
      });
      const reparentedChild = (yield* orchestrator.getThreadProjection(tChild)).thread.group;
      assert.deepEqual(reparentedChild, { id: childOfRootId, name: "Child" });

      // Emptying mid promotes pinned leaf to root (still a nested sub-group), preserving pinned: true.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("pin-empty-mid"),
        threadId: tMid,
        group: null,
      });
      const promotedLeaf = (yield* orchestrator.getThreadProjection(tLeaf)).thread.group;
      assert.deepEqual(promotedLeaf, {
        id: leafId,
        name: "Leaf",
        parentGroupId: rootId,
        pinned: true,
      });

      // Emptying root promotes pinned leaf to top-level (parentGroupId == null), clearing pinned.
      yield* orchestrator.dispatch({
        type: "thread.group.set",
        commandId: nextCommandId("pin-empty-root"),
        threadId: tRoot,
        group: null,
      });
      const rootPromotedLeaf = (yield* orchestrator.getThreadProjection(tLeaf)).thread.group;
      assert.deepEqual(rootPromotedLeaf, { id: leafId, name: "Leaf" });
      const rootPromotedLeafShell = yield* projectionStore.getThreadShell(tLeaf);
      assert.isUndefined(rootPromotedLeafShell?.group?.pinned);
    }).pipe(Effect.provide(makeTopologyLayer())),
);
