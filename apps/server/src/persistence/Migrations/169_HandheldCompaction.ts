import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS handheld_compaction_sessions (
      thread_id TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      paused INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_handheld_compaction_sessions_paused_updated
      ON handheld_compaction_sessions (paused, updated_at)
  `;
});
