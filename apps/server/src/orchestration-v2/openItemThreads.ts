import type { ThreadId } from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/** The threads with an open item in the "Needs You" list, each branch through its status index. */
export const openItemThreadIdsSql = (sql: SqlClient.SqlClient) => sql`
  SELECT thread_id FROM coordinator_needs_you_items WHERE status = 'open'
  UNION ALL
  SELECT thread_id FROM governance_merge_approvals
  WHERE status = 'pending' AND json_array_length(capping_owner_thread_ids_json) = 0
`;

/** The active subagents with an open item. It reads only the threads that have one. */
export const listOpenItemHelperIds = Effect.fn("openItemThreads.listOpenItemHelperIds")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql<{ readonly id: ThreadId }>`
    SELECT t.thread_id AS "id" FROM orchestration_v2_projection_threads t
    WHERE t.thread_id IN (${openItemThreadIdsSql(sql)})
      AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
    ORDER BY t.thread_id
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => row.id);
});
