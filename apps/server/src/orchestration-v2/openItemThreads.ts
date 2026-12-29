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

/** The potentially omitted threads with an open item. It reads only the threads that have one. */
export const listOpenItemThreadIds = Effect.fn("openItemThreads.listOpenItemThreadIds")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly omitIdleSubagents?: boolean | undefined;
    readonly omitOlderSettled?: boolean | undefined;
  },
) {
  const rows = yield* sql<{ readonly id: ThreadId }>`
    SELECT t.thread_id AS "id" FROM orchestration_v2_projection_threads t
    WHERE t.thread_id IN (${openItemThreadIdsSql(sql)})
      AND t.deleted_at IS NULL AND t.archived_at IS NULL
      AND (
        (${options.omitIdleSubagents ? 1 : 0} AND json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent')
        OR (${options.omitOlderSettled ? 1 : 0}
          AND json_extract(t.payload_json, '$.settledOverride') = 'settled'
          AND json_extract(t.payload_json, '$.settledAt') IS NOT NULL
          AND json_extract(t.payload_json, '$.lineage.relationshipToParent') IS NOT 'subagent'
          AND json_extract(t.payload_json, '$.lineage.sideChat') IS NOT 1
          AND json_extract(t.payload_json, '$.lineage.workflowStep') IS NOT 1
          AND json_extract(t.payload_json, '$.delegatedFrom') IS NULL)
      )
    ORDER BY t.thread_id
  `.pipe(NodeSqliteClient.readOnly);
  return rows.map((row) => row.id);
});
