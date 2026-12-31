import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // The intent doubles as the durable job and terminal receipt. The native index never grants visibility.
  yield* sql`
    CREATE TABLE bot_fact_intents (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      home_id TEXT NOT NULL,
      bot_id TEXT NOT NULL,
      store_id TEXT NOT NULL REFERENCES bot_memory_provisions(store_id),
      generation INTEGER NOT NULL,
      audience_id TEXT NOT NULL,
      source_kind TEXT NOT NULL CHECK(source_kind IN ('private_auto','manual')),
      source_id TEXT NOT NULL,
      ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
      principal_id TEXT NOT NULL,
      method TEXT NOT NULL,
      input_digest TEXT NOT NULL,
      policy_revision INTEGER NOT NULL,
      active_revision INTEGER NOT NULL,
      epoch INTEGER NOT NULL,
      evidence_json TEXT,
      project_id TEXT,
      fact_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision > 0),
      event_id TEXT UNIQUE NOT NULL,
      event_ts TEXT NOT NULL,
      event_digest TEXT,
      body TEXT CHECK(length(CAST(body AS BLOB)) BETWEEN 1 AND 2048),
      status TEXT NOT NULL CHECK(status IN ('pending','failed','saved','skipped','quarantined')),
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      CHECK(status != 'saved' OR (event_digest IS NOT NULL AND body IS NOT NULL)),
      CHECK(source_kind != 'private_auto' OR evidence_json IS NOT NULL),
      FOREIGN KEY(home_id,bot_id,generation) REFERENCES bot_memory_provisions(home_id,bot_id,generation)
    )`;
  yield* sql`CREATE UNIQUE INDEX bot_fact_sources
    ON bot_fact_intents(store_id,generation,audience_id,source_id,ordinal) WHERE source_kind='private_auto'`;
  yield* sql`CREATE UNIQUE INDEX bot_fact_commands
    ON bot_fact_intents(home_id,principal_id,method,source_id) WHERE source_kind='manual'`;
  yield* sql`CREATE INDEX bot_fact_jobs ON bot_fact_intents(home_id,status,attempts,sequence)`;
  yield* sql`
    CREATE TABLE bot_fact_visibility (
      store_id TEXT NOT NULL,
      generation INTEGER NOT NULL,
      audience_id TEXT NOT NULL,
      fact_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      event_id TEXT NOT NULL UNIQUE REFERENCES bot_fact_intents(event_id),
      sensitivity TEXT NOT NULL CHECK(sensitivity='private'),
      status TEXT NOT NULL CHECK(status IN ('active','retired','superseded')),
      expires_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(store_id,generation,audience_id,fact_id,revision)
    )`;
  yield* sql`CREATE UNIQUE INDEX bot_fact_active ON bot_fact_visibility(store_id,generation,audience_id,fact_id)
    WHERE status='active'`;
  // Consumers still apply current audience, project, expiry and operator checks before ranking.
  yield* sql`CREATE VIEW bot_fact_data AS
    SELECT i.home_id,i.bot_id,v.store_id,v.generation,v.audience_id,v.fact_id,v.revision,
      i.project_id,i.source_kind,i.source_id,i.evidence_json,v.sensitivity,v.expires_at,v.updated_at,i.body AS text
    FROM bot_fact_visibility v JOIN bot_fact_intents i
      USING(store_id,generation,audience_id,fact_id,revision,event_id)
    JOIN bot_memory_assignments a ON a.home_id=i.home_id AND a.bot_id=i.bot_id AND a.generation=i.generation
    JOIN bot_memory_provisions p ON p.home_id=a.home_id AND p.bot_id=a.bot_id AND p.generation=a.generation
      AND p.store_id=v.store_id
    WHERE v.status='active' AND i.status='saved'`;
});
