import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_constitutions (
      thread_id TEXT PRIMARY KEY,
      role TEXT NOT NULL DEFAULT 'none',
      role_preset_overrides_json TEXT,
      thread_doc TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )
  `;
});
