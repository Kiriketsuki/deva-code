import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS priority_quota_group_priorities (
      scope_kind TEXT NOT NULL,
      scope_id TEXT NOT NULL,
      parent_group_id TEXT,
      priority TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (scope_kind, scope_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS priority_quota_reroute_events (
      event_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      from_provider_instance_id TEXT NOT NULL,
      from_model TEXT,
      to_provider_instance_id TEXT NOT NULL,
      to_model TEXT,
      quota_kind TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL,
      reason TEXT NOT NULL,
      decision_id TEXT,
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS priority_quota_reroutes_thread_idx
      ON priority_quota_reroute_events (thread_id, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS priority_quota_reroutes_status_idx
      ON priority_quota_reroute_events (status, created_at DESC)
  `;
});
