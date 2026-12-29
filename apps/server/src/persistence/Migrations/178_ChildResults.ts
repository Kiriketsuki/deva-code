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
      progress_run_id TEXT,
      next_sweep INTEGER NOT NULL DEFAULT 0,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      pending INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX child_results_pending ON orchestration_v2_child_results(ended_at) WHERE pending = 1
  `;
  yield* sql`CREATE INDEX child_results_parent ON orchestration_v2_child_results(parent_id) WHERE pending = 1`;
  yield* sql`CREATE INDEX child_results_schedules ON scheduled_tasks(thread_id) WHERE enabled = 1`;
  yield* sql`ALTER TABLE orchestration_v2_event_deliveries ADD COLUMN result_rejections INTEGER NOT NULL DEFAULT 0`;
  // Only a transition in the live projection counts. Imports, old children and later checkpoint
  // updates never seed a result. A silent opener must not erase an answer still owed to the parent.
  // A direct parent request or human steer makes the same run reportable again.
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
        progress_run_id = CASE WHEN pending = 1 AND acknowledged = 0 AND parent_id = excluded.parent_id
          THEN progress_run_id END,
        run_id = excluded.run_id, ended_at = excluded.ended_at, wait_through = NULL,
        next_sweep = 0, acknowledged = 0, pending = 1
      WHERE pending = 0 OR acknowledged = 1 OR parent_id <> excluded.parent_id OR NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages m
        WHERE m.message_id = json_extract(NEW.payload_json, '$.userMessageId')
          AND m.thread_id = NEW.thread_id AND m.role = 'user'
          AND (
            json_extract(m.payload_json, '$.envelope.relation') = 'parent_broadcast'
            OR (NEW.status = 'completed'
              AND json_extract(m.payload_json, '$.senderThreadId') = excluded.parent_id
              AND json_extract(m.payload_json, '$.envelope.notifyOnCompletion') = 0
              AND NOT EXISTS (
                SELECT 1 FROM coordinator_wait_items WHERE thread_id = excluded.parent_id
                  AND kind = 'thread' AND status = 'open' AND wake_on_resolve = 1
                  AND COALESCE(target_thread_id, target_key) = NEW.thread_id
                  AND created_at > orchestration_v2_child_results.ended_at AND created_at <= NEW.completed_at))
            OR (lower(trim(json_extract(m.payload_json, '$.text'))) = '/compact'
              AND COALESCE(json_array_length(m.payload_json, '$.attachments'), 0) = 0
              AND (json_extract(m.payload_json, '$.idleCompaction') IS NOT NULL
                OR (json_extract(m.payload_json, '$.createdBy') = 'agent'
                  AND json_extract(m.payload_json, '$.creationSource') = 'server')))
          )
      ) OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages steer
        WHERE steer.thread_id = NEW.thread_id AND steer.run_id = NEW.run_id AND steer.role = 'user'
          AND steer.message_id <> json_extract(NEW.payload_json, '$.userMessageId')
          AND (
            (json_extract(steer.payload_json, '$.createdBy') = 'user'
              AND json_extract(steer.payload_json, '$.scheduledTaskId') IS NULL)
            OR (json_extract(steer.payload_json, '$.createdBy') = 'agent'
              AND json_extract(steer.payload_json, '$.creationSource') = 'mcp'
              AND json_extract(steer.payload_json, '$.senderThreadId') = excluded.parent_id
              AND json_extract(steer.payload_json, '$.envelope.origin') = 'inter_thread'
              AND json_extract(steer.payload_json, '$.envelope.senderThreadId') = excluded.parent_id
              AND json_extract(steer.payload_json, '$.envelope.relation') IS NOT 'parent_broadcast'
              AND json_extract(steer.payload_json, '$.envelope.broadcastId') IS NULL
              AND json_extract(steer.payload_json, '$.envelope.notifyOnCompletion') IS NOT 0)
          )
      );
    END
  `;
});
