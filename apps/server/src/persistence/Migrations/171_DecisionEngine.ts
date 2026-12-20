import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS decision_engine_log (
      decision_id TEXT PRIMARY KEY,
      project_id TEXT,
      source_thread_id TEXT,
      prompt_digest TEXT NOT NULL,
      tier TEXT NOT NULL,
      provider TEXT NOT NULL,
      calibration TEXT NOT NULL,
      action TEXT NOT NULL,
      fits_existing_thread INTEGER NOT NULL,
      fits_existing_probability REAL NOT NULL,
      target_thread_id TEXT,
      target_role TEXT,
      target_template_id TEXT,
      confidence REAL NOT NULL,
      auto_routed INTEGER NOT NULL DEFAULT 0,
      privacy_downgraded INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL,
      outcome TEXT,
      chosen_thread_id TEXT,
      chosen_role TEXT,
      chosen_template_id TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS decision_engine_log_created_at_idx ON decision_engine_log(created_at)`;
  yield* sql`CREATE INDEX IF NOT EXISTS decision_engine_log_project_id_idx ON decision_engine_log(project_id)`;
  yield* sql`CREATE INDEX IF NOT EXISTS decision_engine_log_outcome_idx ON decision_engine_log(outcome)`;
});
