import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A purge removes the source provision. Descendant archives must still fail the ancestry check.
  yield* sql`ALTER TABLE bot_memory_provisions ADD COLUMN restored_from TEXT`;
  yield* sql`CREATE INDEX bot_memory_latest_policy ON bot_fact_visibility(fact_id,audience_id,generation DESC)
    WHERE status!='superseded'`;
});
