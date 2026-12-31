import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Neither event pruning nor removal of a grant may turn a private thread into an ordinary one.
  yield* sql`
    CREATE TABLE bot_thread_origins (
      thread_id TEXT PRIMARY KEY,
      origin_json TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE bot_run_origins (
      run_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      command_id TEXT NOT NULL UNIQUE,
      message_id TEXT NOT NULL UNIQUE,
      attempt_id TEXT NOT NULL UNIQUE,
      directive INTEGER NOT NULL CHECK (directive IN (0, 1))
    )
  `;
  yield* sql`CREATE INDEX bot_run_thread ON bot_run_origins(thread_id)`;
  yield* sql`
    CREATE TABLE bot_run_grants (
      run_id TEXT PRIMARY KEY REFERENCES bot_run_origins(run_id),
      home_id TEXT NOT NULL,
      invocation_id TEXT NOT NULL,
      grant_json TEXT NOT NULL,
      UNIQUE(home_id, invocation_id)
    )
  `;
});
