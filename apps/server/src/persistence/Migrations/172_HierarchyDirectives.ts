import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_hierarchy_policies (
 target_kind TEXT NOT NULL, target_id TEXT NOT NULL, text TEXT NOT NULL, revision INTEGER NOT NULL,
 updated_by TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY(target_kind,target_id))`;
  yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_hierarchy_broadcasts (
 broadcast_id TEXT PRIMARY KEY, sender_kind TEXT NOT NULL, sender_thread_id TEXT, root_kind TEXT NOT NULL,
 root_id TEXT NOT NULL, scope TEXT NOT NULL, delivery TEXT NOT NULL, include_settled INTEGER NOT NULL,
 request_digest TEXT NOT NULL, created_at TEXT NOT NULL,
 omitted_skips_json TEXT NOT NULL DEFAULT '{}')`;
  yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_hierarchy_broadcast_recipients (
 broadcast_id TEXT NOT NULL, recipient_thread_id TEXT NOT NULL, outcome TEXT NOT NULL, skip_reason TEXT,
 command_id TEXT, run_id TEXT, created_at TEXT NOT NULL, PRIMARY KEY(broadcast_id,recipient_thread_id))`;
  yield* sql`CREATE INDEX IF NOT EXISTS hierarchy_broadcast_recipient_idx ON orchestration_v2_hierarchy_broadcast_recipients(recipient_thread_id,created_at)`;
  yield* sql`CREATE TABLE IF NOT EXISTS orchestration_v2_hierarchy_policy_deliveries (
 thread_id TEXT PRIMARY KEY, last_digest TEXT NOT NULL, updated_at TEXT NOT NULL)`;
});
