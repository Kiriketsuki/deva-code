import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ name: string }>`PRAGMA table_info(thread_constitutions)`;
  if (!columns.some((column) => column.name === "standing_authority")) {
    yield* sql`ALTER TABLE thread_constitutions ADD COLUMN standing_authority TEXT`;
  }
  yield* sql`CREATE TABLE IF NOT EXISTS away_digest_state (
    scope_key TEXT PRIMARY KEY,
    away_started_at TEXT,
    away_watermark_at TEXT,
    last_digest_ack_at TEXT,
    pending_json TEXT,
    updated_at TEXT NOT NULL
  )`;
});
