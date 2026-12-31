import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bots (
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      active_revision INTEGER,
      epoch INTEGER NOT NULL CHECK (epoch >= 0),
      state TEXT NOT NULL CHECK (state IN ('draft','active','paused','archived')),
      updated_at TEXT NOT NULL,
      PRIMARY KEY (home_id, bot_id),
      CHECK ((state = 'active') = (active_revision IS NOT NULL)),
      CHECK (active_revision BETWEEN 1 AND revision)
    )
  `;
  yield* sql`
    CREATE TABLE bot_revisions (
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      definition_json TEXT NOT NULL,
      PRIMARY KEY (home_id, bot_id, revision),
      FOREIGN KEY (home_id, bot_id) REFERENCES bots(home_id, bot_id)
    )
  `;
  yield* sql`
    CREATE TABLE bot_receipts (
      home_id TEXT NOT NULL,
      principal_id TEXT NOT NULL,
      method TEXT NOT NULL,
      command_id TEXT NOT NULL,
      bot_id TEXT,
      input_digest TEXT NOT NULL,
      result_json TEXT NOT NULL,
      PRIMARY KEY (home_id, principal_id, method, command_id),
      FOREIGN KEY (home_id, bot_id) REFERENCES bots(home_id, bot_id)
    )
  `;
  yield* sql`
    CREATE TABLE bot_audit (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      epoch INTEGER NOT NULL,
      principal_id TEXT NOT NULL,
      method TEXT NOT NULL,
      command_id TEXT NOT NULL,
      at TEXT NOT NULL,
      FOREIGN KEY (home_id, bot_id, revision) REFERENCES bot_revisions(home_id, bot_id, revision)
    )
  `;
  yield* sql`CREATE INDEX bot_audit_history ON bot_audit(home_id, bot_id, sequence)`;
});
