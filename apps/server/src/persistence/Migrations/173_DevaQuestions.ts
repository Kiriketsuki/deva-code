import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN questions_json TEXT`;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN dedupe_key TEXT`;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN revision INTEGER NOT NULL DEFAULT 1`;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN answers_json TEXT`;
  yield* sql`
    CREATE UNIQUE INDEX idx_coord_needs_you_open_key
    ON coordinator_needs_you_items(thread_id, dedupe_key)
    WHERE status = 'open' AND dedupe_key IS NOT NULL
  `;
});
