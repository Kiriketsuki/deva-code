import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE bot_conversations (
      home_id TEXT NOT NULL, bot_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      generation INTEGER NOT NULL CHECK (generation > 0), audience_id TEXT NOT NULL,
      thread_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL,
      sequence INTEGER NOT NULL DEFAULT 0, closed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(home_id,bot_id,conversation_id,generation),
      FOREIGN KEY(home_id,bot_id) REFERENCES bots(home_id,bot_id)
    )`;
  yield* sql`CREATE UNIQUE INDEX bot_private_thread ON bot_conversations(home_id,thread_id)
    WHERE kind != 'directive'`;
  yield* sql`
    CREATE TABLE bot_invocations (
      ordinal INTEGER PRIMARY KEY, invocation_id TEXT NOT NULL UNIQUE,
      home_id TEXT NOT NULL, bot_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      generation INTEGER NOT NULL, sequence INTEGER NOT NULL,
      principal_id TEXT NOT NULL, method TEXT NOT NULL, source_key TEXT NOT NULL,
      revision INTEGER NOT NULL, epoch INTEGER NOT NULL, binding_json TEXT NOT NULL,
      command_id TEXT NOT NULL UNIQUE, message_id TEXT NOT NULL UNIQUE,
      input TEXT CHECK(length(CAST(input AS BLOB)) <= 16384),
      status TEXT NOT NULL, reason TEXT, received_at INTEGER NOT NULL,
      due_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
      lease_owner TEXT, lease_until INTEGER, fence INTEGER NOT NULL DEFAULT 0,
      grant_json TEXT, run_id TEXT UNIQUE,
      UNIQUE(home_id,principal_id,method,source_key),
      UNIQUE(home_id,bot_id,conversation_id,generation,sequence),
      FOREIGN KEY(home_id,bot_id,revision) REFERENCES bot_revisions(home_id,bot_id,revision),
      FOREIGN KEY(home_id,bot_id,conversation_id,generation)
        REFERENCES bot_conversations(home_id,bot_id,conversation_id,generation),
      FOREIGN KEY(home_id,principal_id,method,source_key)
        REFERENCES bot_receipts(home_id,principal_id,method,command_id)
    )`;
  // An expired lease still owns the slot until reconciliation proves the outcome.
  yield* sql`CREATE UNIQUE INDEX bot_live_slot ON bot_invocations(home_id,bot_id)
    WHERE lease_owner IS NOT NULL`;
  yield* sql`CREATE UNIQUE INDEX bot_conversation_claim ON bot_invocations(home_id,bot_id,conversation_id,generation)
    WHERE lease_owner IS NOT NULL`;
  yield* sql`CREATE INDEX bot_due ON bot_invocations(home_id,status,due_at,ordinal)`;
  yield* sql`CREATE INDEX bot_backlog ON bot_invocations(home_id,bot_id,status,conversation_id,generation)`;
  yield* sql`CREATE INDEX bot_inbound ON bot_invocations(home_id,bot_id,received_at,principal_id)`;
  yield* sql`
    CREATE TABLE bot_usage (
      invocation_id TEXT PRIMARY KEY REFERENCES bot_invocations(invocation_id),
      home_id TEXT NOT NULL, bot_id TEXT NOT NULL, instance_id TEXT NOT NULL, model TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('reserved','used','refunded')),
      charged_at INTEGER NOT NULL
    )`;
  yield* sql`CREATE INDEX bot_start_window ON bot_usage(home_id,bot_id,state,charged_at)`;
});
