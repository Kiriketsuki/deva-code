import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN links_json TEXT`;
  yield* sql`ALTER TABLE coordinator_needs_you_items ADD COLUMN attachment_hint_sent INTEGER NOT NULL DEFAULT 0`;
});
