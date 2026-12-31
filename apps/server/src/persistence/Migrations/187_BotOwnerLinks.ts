import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_owner_links (
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      environment_id TEXT NOT NULL CHECK (environment_id = home_id),
      project_id TEXT NOT NULL,
      owner_thread_id TEXT NOT NULL,
      incarnation TEXT NOT NULL UNIQUE,
      revision INTEGER NOT NULL CHECK (revision > 0),
      epoch INTEGER NOT NULL CHECK (epoch >= 0),
      constitution_revision INTEGER NOT NULL CHECK (constitution_revision >= 0),
      policy_digest TEXT NOT NULL,
      rights_json TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('active','revoked','expired')),
      expires_at TEXT,
      PRIMARY KEY (home_id, bot_id, link_id),
      FOREIGN KEY (home_id, bot_id) REFERENCES bots(home_id, bot_id)
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX bot_active_owner ON bot_owner_links
      (home_id, bot_id, environment_id, project_id, owner_thread_id) WHERE state = 'active'
  `;
  yield* sql`
    CREATE TRIGGER bot_owner_terminal BEFORE UPDATE ON bot_owner_links
    WHEN OLD.state <> 'active' OR NEW.state = 'active'
    BEGIN SELECT RAISE(ABORT, 'Owner links can only end'); END
  `;
});
