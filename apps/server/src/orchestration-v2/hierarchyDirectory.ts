import {
  HierarchyCapabilityDenied,
  type ThreadId,
  type ThreadGroup,
  collectThreadGroups,
  type HierarchyBroadcastRoot,
  type ProjectId,
  type OrchestrationV2AppThread,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import type { HierarchyCandidate } from "./hierarchyBroadcastRecipients.ts";
import { resolveParentThreadId } from "./OrchestrationEventBus.ts";

export type HierarchyActor =
  | { readonly kind: "user" }
  | { readonly kind: "agent"; readonly threadId: ThreadId };
export const targetId = (target: HierarchyBroadcastRoot) =>
  target.kind === "thread" ? target.threadId : target.groupId;

export const checkHierarchyRoot = Effect.fn("checkHierarchyRoot")(function* (
  target: HierarchyBroadcastRoot,
  actor: HierarchyActor,
) {
  if (actor.kind === "user") return;
  if (target.kind !== "thread" || target.threadId !== actor.threadId)
    return yield* new HierarchyCapabilityDenied({
      message: "Agents can target only their own thread.",
    });
});
export const authorizeHierarchy = Effect.fn("authorizeHierarchy")(function* (
  service: ThreadConstitutionService["Service"],
  target: HierarchyBroadcastRoot,
  actor: HierarchyActor,
) {
  yield* checkHierarchyRoot(target, actor);
  if (actor.kind === "user") return;
  const authority = yield* service.authorityFor(actor.threadId);
  if (!authority.canWrite || !authority.canSpawn)
    return yield* new HierarchyCapabilityDenied({
      message: "Hierarchy directives require write and spawn authority.",
    });
});

// A group with no live members can still link two live subtrees. Prefer live
// metadata, then the most recent retained parent edge for an empty group.
export const readHierarchyGroups = Effect.fn("readHierarchyGroups")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<ThreadGroup>`
    SELECT json_extract(payload_json,'$.group.id') AS id,
      json_extract(payload_json,'$.group.name') AS name,
      json_extract(payload_json,'$.group.parentGroupId') AS parentGroupId
    FROM orchestration_v2_projection_threads
    WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.group.id') END IS NOT NULL
    ORDER BY deleted_at IS NOT NULL, deleted_at DESC, thread_id`;
  return collectThreadGroups(rows.map((group) => ({ group })));
});

type Row = Omit<
  HierarchyCandidate,
  "parentId" | "settled" | "group" | "humanTurn" | "supportsActiveSteering"
> & {
  readonly projectId: ProjectId;
  readonly settledAt: string | null;
  readonly hierarchyParentThreadId: ThreadId | null;
  readonly lineageParent: ThreadId | null;
  readonly relationship: OrchestrationV2AppThread["lineage"]["relationshipToParent"];
  readonly groupId: string | null;
  readonly groupName: string | null;
  readonly parentGroupId: string | null;
  readonly human: number;
  readonly activeSteering: number | null;
};

export const readHierarchy = Effect.fn("readHierarchy")(function* (
  sql: SqlClient.SqlClient,
  id?: ThreadId,
) {
  const rows = yield* sql<Row>`
    SELECT t.thread_id AS id, t.project_id AS projectId, t.title,
      t.archived_at AS archivedAt, t.deleted_at AS deletedAt,
      json_extract(t.payload_json, '$.settledAt') AS settledAt,
      json_extract(t.payload_json, '$.hierarchyRole') AS hierarchyRole,
      json_extract(t.payload_json, '$.hierarchyParentThreadId') AS hierarchyParentThreadId,
      json_extract(t.payload_json, '$.lineage.parentThreadId') AS lineageParent,
      json_extract(t.payload_json, '$.lineage.relationshipToParent') AS relationship,
      json_extract(t.payload_json, '$.group.id') AS groupId,
      json_extract(t.payload_json, '$.group.name') AS groupName,
      json_extract(t.payload_json, '$.group.parentGroupId') AS parentGroupId,
      CASE WHEN pt.provider_turn_id IS NOT NULL THEN r.run_id END AS activeRunId,
      json_extract(s.payload_json, '$.capabilities.turns.supportsActiveSteering') AS activeSteering,
      COALESCE(json_extract(m.payload_json, '$.envelope.origin') = 'human',
               json_extract(m.payload_json, '$.createdBy') = 'user', 1) AS human
    FROM orchestration_v2_projection_threads t
    LEFT JOIN orchestration_v2_projection_runs r
      ON r.thread_id=t.thread_id AND r.status='running'
    LEFT JOIN orchestration_v2_projection_provider_turns pt
      ON pt.thread_id=t.thread_id AND pt.status='running'
      AND pt.run_attempt_id=json_extract(r.payload_json,'$.activeAttemptId')
    LEFT JOIN orchestration_v2_projection_provider_threads provider
      ON provider.provider_thread_id=r.provider_thread_id
    LEFT JOIN orchestration_v2_projection_provider_sessions s
      ON s.provider_session_id=provider.provider_session_id
    LEFT JOIN orchestration_v2_projection_messages m
      ON m.message_id = json_extract(r.payload_json, '$.userMessageId')
    WHERE t.deleted_at IS NULL ${id === undefined ? sql`` : sql`AND t.thread_id = ${id}`}
    ORDER BY t.thread_id, activeRunId IS NOT NULL DESC, r.ordinal DESC
  `;
  return rows
    .filter((row, index) => row.id !== rows[index - 1]?.id)
    .map((row) => ({
      ...row,
      settled: row.settledAt !== null,
      humanTurn: row.human === 1,
      supportsActiveSteering: row.activeSteering === 1,
      group:
        row.groupId === null
          ? null
          : {
              id: row.groupId,
              name: row.groupName ?? row.groupId,
              parentGroupId: row.parentGroupId,
            },
      parentId: resolveParentThreadId({
        hierarchyParentThreadId: row.hierarchyParentThreadId,
        lineage: { parentThreadId: row.lineageParent, relationshipToParent: row.relationship },
      }),
    }));
});
