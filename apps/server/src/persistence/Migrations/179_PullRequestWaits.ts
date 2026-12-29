import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A pre-upgrade wait can wake its owner only after we first see its PR open.
  yield* sql`ALTER TABLE coordinator_wait_items ADD COLUMN pr_armed INTEGER NOT NULL DEFAULT 0`;
  yield* sql`ALTER TABLE coordinator_wait_items ADD COLUMN pr_check_after INTEGER`;
  yield* sql`
    CREATE INDEX idx_coord_wait_pr_wakes ON coordinator_wait_items (wake_status, pr_check_after)
    WHERE kind = 'pr' AND status = 'resolved' AND wake_status IN ('pending', 'failed')
  `;
});
