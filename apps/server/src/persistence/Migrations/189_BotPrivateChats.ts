import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE bot_invocations ADD COLUMN retry_of TEXT REFERENCES bot_invocations(invocation_id)`;
  yield* sql`CREATE UNIQUE INDEX bot_retry_successor ON bot_invocations(retry_of) WHERE retry_of IS NOT NULL`;
  // A local run interruption does not prove that the provider stopped.
  yield* sql`CREATE TABLE bot_private_attempts (
    invocation_id TEXT PRIMARY KEY REFERENCES bot_invocations(invocation_id),
    run_id TEXT NOT NULL UNIQUE REFERENCES bot_run_grants(run_id),
    attempt_id TEXT NOT NULL, fence INTEGER NOT NULL, terminal TEXT, memory_used_json TEXT
  )`;
});
