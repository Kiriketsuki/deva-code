import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_child_results (
      child_id TEXT PRIMARY KEY,
      parent_id TEXT NOT NULL,
      run_id TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      wait_through TEXT,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      pending INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX child_results_pending ON orchestration_v2_child_results(ended_at) WHERE pending = 1
  `;
  yield* sql`CREATE INDEX child_results_parent ON orchestration_v2_child_results(parent_id) WHERE pending = 1`;
  yield* sql`CREATE INDEX child_results_schedules ON scheduled_tasks(thread_id) WHERE enabled = 1`;
  // Only a transition in the live projection counts. Imports, old children and later checkpoint
  // updates never seed a result. The next end replaces any intermediate answer in the same commit.
  yield* sql`
    CREATE TRIGGER orchestration_v2_child_run_ended
    AFTER UPDATE OF completed_at ON orchestration_v2_projection_runs
    WHEN OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL
      AND NEW.status IN ('completed','failed','cancelled','interrupted')
      AND json_extract(NEW.payload_json, '$.delegatedTaskId') IS NULL
      AND NOT (NEW.status = 'cancelled' AND json_extract(NEW.payload_json, '$.startedAt') IS NULL
        AND EXISTS (SELECT 1 FROM orchestration_v2_projection_messages
          WHERE message_id = json_extract(NEW.payload_json, '$.userMessageId') AND run_id <> NEW.run_id))
    BEGIN
      INSERT INTO orchestration_v2_child_results(child_id,parent_id,run_id,ended_at,pending)
      SELECT thread_id, json_extract(payload_json,'$.hierarchyParentThreadId'), NEW.run_id, NEW.completed_at, 1
      FROM orchestration_v2_projection_threads
      WHERE thread_id = NEW.thread_id AND deleted_at IS NULL AND archived_at IS NULL
        AND json_extract(payload_json,'$.hierarchyParentThreadId') <> thread_id
        AND json_extract(payload_json,'$.lineage.relationshipToParent') IS NOT 'subagent'
      ON CONFLICT(child_id) DO UPDATE SET parent_id = excluded.parent_id,
        run_id = excluded.run_id, ended_at = excluded.ended_at, wait_through = NULL, acknowledged = 0, pending = 1;
    END
  `;
});
