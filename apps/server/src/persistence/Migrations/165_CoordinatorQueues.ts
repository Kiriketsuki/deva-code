import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS coordinator_wait_items (
      item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT,
      label TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('thread', 'pr', 'external', 'event')),
      target_key TEXT NOT NULL,
      target_thread_id TEXT,
      target_url TEXT,
      summary TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'cancelled')),
      wake_on_resolve INTEGER NOT NULL DEFAULT 1 CHECK (wake_on_resolve IN (0, 1)),
      resolution_summary TEXT,
      resolved_by_event_id TEXT,
      wake_status TEXT NOT NULL DEFAULT 'none' CHECK (wake_status IN ('none', 'pending', 'sent', 'skipped', 'failed')),
      wake_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;
  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_coord_wait_open_dedupe
    ON coordinator_wait_items (thread_id, kind, target_key)
    WHERE status = 'open'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_wait_open_target
    ON coordinator_wait_items (kind, target_key)
    WHERE status = 'open'
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_wait_thread_status
    ON coordinator_wait_items (thread_id, status, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS coordinator_needs_you_items (
      item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('ui', 'architecture', 'product', 'risk', 'other')),
      priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
      options_json TEXT NOT NULL,
      allow_custom_answer INTEGER NOT NULL DEFAULT 1 CHECK (allow_custom_answer IN (0, 1)),
      default_taken TEXT,
      visual_artifact_json TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
      chosen_option_id TEXT,
      human_note TEXT,
      steer_status TEXT NOT NULL DEFAULT 'none' CHECK (steer_status IN ('none', 'pending', 'sent', 'skipped', 'failed')),
      steer_delivery TEXT CHECK (steer_delivery IS NULL OR steer_delivery IN ('started', 'queued', 'steered', 'restarted')),
      steer_run_id TEXT,
      steer_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_needs_you_status
    ON coordinator_needs_you_items (status, priority, created_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_needs_you_thread_status
    ON coordinator_needs_you_items (thread_id, status, updated_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS coordinator_decisions (
      decision_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_id TEXT,
      source_needs_you_id TEXT UNIQUE,
      actor TEXT NOT NULL CHECK (actor IN ('agent', 'user')),
      category TEXT NOT NULL CHECK (category IN ('ui', 'architecture', 'product', 'risk', 'other')),
      title TEXT NOT NULL,
      chosen_option TEXT NOT NULL,
      rationale TEXT NOT NULL,
      alternatives_json TEXT NOT NULL,
      reversible INTEGER NOT NULL DEFAULT 1 CHECK (reversible IN (0, 1)),
      visual_artifact_json TEXT,
      status TEXT NOT NULL CHECK (status IN ('active', 'overridden')),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
      override_choice TEXT,
      override_note TEXT,
      overridden_at TEXT,
      steer_status TEXT NOT NULL DEFAULT 'none' CHECK (steer_status IN ('none', 'pending', 'sent', 'skipped', 'failed')),
      steer_delivery TEXT CHECK (steer_delivery IS NULL OR steer_delivery IN ('started', 'queued', 'steered', 'restarted')),
      steer_run_id TEXT,
      steer_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_decisions_thread
    ON coordinator_decisions (thread_id, status, updated_at DESC)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_coord_decisions_status
    ON coordinator_decisions (status, updated_at DESC)
  `;
});
