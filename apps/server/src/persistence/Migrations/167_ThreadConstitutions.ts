import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS thread_constitutions (
      thread_id TEXT PRIMARY KEY,
      thread_role TEXT NOT NULL DEFAULT 'none',
      custom_role_id TEXT,
      owner_scope_json TEXT,
      stakeholders_json TEXT NOT NULL DEFAULT '[]',
      main_merge_grant_json TEXT,
      prompt_snapshot TEXT NOT NULL DEFAULT '',
      prompt_revision INTEGER NOT NULL DEFAULT 0,
      prompt_source_hash TEXT NOT NULL DEFAULT '',
      role_preset_overrides_json TEXT,
      thread_doc TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS governance_merge_approvals (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      pr_url TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      base_ref TEXT NOT NULL,
      capping_owner_thread_ids_json TEXT NOT NULL DEFAULT '[]',
      owner_decisions_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      decided_by_actor TEXT,
      decision_note TEXT,
      created_at TEXT NOT NULL,
      decided_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_governance_merge_approvals_status
    ON governance_merge_approvals (status, created_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_governance_merge_approvals_thread
    ON governance_merge_approvals (thread_id, status)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS governance_main_merge_daily_usage (
      owner_thread_id TEXT NOT NULL,
      usage_date TEXT NOT NULL,
      merge_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (owner_thread_id, usage_date)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS governance_gate_reviews (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      repository TEXT NOT NULL,
      pr_url TEXT NOT NULL,
      head_sha TEXT NOT NULL,
      base_sha TEXT NOT NULL,
      diff_hash TEXT NOT NULL,
      reviewer_provider TEXT NOT NULL,
      reviewer_model TEXT NOT NULL,
      verdict TEXT NOT NULL,
      test_quality_ok INTEGER NOT NULL DEFAULT 0,
      findings_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_governance_gate_reviews_repository_head
    ON governance_gate_reviews (repository, head_sha)
  `;
});
