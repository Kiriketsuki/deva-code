import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { botPreferenceKey } from "../../bots/botPreferenceKey.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Each generation owns a distinct store. Keep the old root identity after detaching it.
  yield* sql`ALTER TABLE bot_memory_provisions ADD COLUMN retained_identity TEXT`;
  yield* sql`ALTER TABLE bot_memory_provisions ADD COLUMN stage TEXT`;
  yield* sql`CREATE TABLE bot_memory_backups (
    store_id TEXT NOT NULL, copy_id TEXT PRIMARY KEY NOT NULL
  )`;
  yield* sql`CREATE TABLE bot_memory_revocations (
    home_id TEXT NOT NULL, bot_id TEXT NOT NULL, generation INTEGER NOT NULL,
    store_id TEXT NOT NULL UNIQUE, operation_id TEXT, identity TEXT,
    PRIMARY KEY(home_id,bot_id,generation),
    CHECK ((operation_id IS NULL) = (identity IS NULL))
  )`;
  yield* sql`ALTER TABLE bot_fact_intents ADD COLUMN preference_key TEXT`;
  let after = 0;
  while (true) {
    const saved = yield* sql<{ sequence: number; body: string }>`
      SELECT sequence,body FROM bot_fact_intents
      WHERE status='saved' AND sequence>${after} ORDER BY sequence LIMIT 256`;
    for (const row of saved) {
      yield* sql`UPDATE bot_fact_intents SET preference_key=${botPreferenceKey(row.body)}
        WHERE sequence=${row.sequence}`;
      after = row.sequence;
    }
    if (saved.length < 256) break;
  }
  yield* sql`CREATE INDEX bot_fact_preference_keys ON bot_fact_intents(
    store_id,generation,audience_id,preference_key,project_id
  ) WHERE status='saved'`;
  // A status change advances the displayed version without rewriting the original event or receipt.
  yield* sql`ALTER TABLE bot_fact_visibility ADD COLUMN changes INTEGER NOT NULL DEFAULT 0 CHECK(changes>=0)`;
  yield* sql`DROP VIEW bot_fact_data`;
  yield* sql`CREATE VIEW bot_fact_current AS
    SELECT i.home_id,i.bot_id,v.store_id,v.generation,v.audience_id,v.fact_id,v.revision+v.changes AS revision,
      i.project_id,i.source_kind,i.source_id,i.evidence_json,v.sensitivity,v.expires_at,v.updated_at,i.body AS text,
      v.status,i.event_ts,i.event_id
    FROM bot_fact_visibility v JOIN bot_fact_intents i
      USING(store_id,generation,audience_id,fact_id,revision,event_id)
    JOIN bot_memory_assignments a ON a.home_id=i.home_id AND a.bot_id=i.bot_id AND a.generation=i.generation
    JOIN bot_memory_provisions p ON p.home_id=a.home_id AND p.bot_id=a.bot_id AND p.generation=a.generation
      AND p.store_id=v.store_id
    WHERE v.status IN ('active','retired') AND i.status='saved' AND p.retained_identity IS NULL`;
  yield* sql`CREATE VIEW bot_fact_data AS SELECT * FROM bot_fact_current WHERE status='active'`;
  yield* sql`CREATE TABLE bot_memory_citations (
    store_id TEXT NOT NULL REFERENCES bot_memory_provisions(store_id),
    invocation_id TEXT NOT NULL, binding TEXT NOT NULL, fact_id TEXT NOT NULL,
    revision INTEGER NOT NULL, sensitivity TEXT NOT NULL, source_run_id TEXT,
    expires_at TEXT, kind TEXT NOT NULL, bytes INTEGER NOT NULL,
    PRIMARY KEY(store_id,invocation_id,kind,fact_id)
  )`;
  yield* sql`CREATE TABLE bot_memory_confirmations (
    token TEXT PRIMARY KEY, home_id TEXT NOT NULL, bot_id TEXT NOT NULL,
    principal_id TEXT NOT NULL, digest TEXT NOT NULL, expires_at TEXT NOT NULL
  )`;
});
