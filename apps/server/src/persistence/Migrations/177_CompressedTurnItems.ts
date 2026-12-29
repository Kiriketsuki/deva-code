import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Holds the complete text of an old tool item, compressed. Maintenance fills it in small pages, so
 * startup only adds the column. A server without this migration cannot read such an item.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    ALTER TABLE orchestration_v2_projection_turn_items
    ADD COLUMN payload_zstd BLOB
  `;
});
