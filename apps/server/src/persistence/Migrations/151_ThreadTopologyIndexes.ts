import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // Covers listLiveThreadGroupTopology and listLiveChildGroupMemberThreadIds without scanning ungrouped threads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_group_topology_idx
    ON orchestration_v2_projection_threads(
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.parentGroupId') END),
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END),
      thread_id
    )
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.group.id') END) IS NOT NULL
  `;

  // Covers listLiveHierarchyParents and listLiveHierarchyChildThreadIds without scanning root threads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_hierarchy_parent_idx
    ON orchestration_v2_projection_threads(
      (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END),
      thread_id
    )
    WHERE deleted_at IS NULL
      AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END) IS NOT NULL
  `;
});
