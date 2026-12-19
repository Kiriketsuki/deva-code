import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_event_subscriptions (
      subscription_id TEXT PRIMARY KEY,
      subscriber_thread_id TEXT NOT NULL,
      source_thread_id TEXT,
      source_project_id TEXT,
      event_types_json TEXT NOT NULL,
      one_shot INTEGER NOT NULL DEFAULT 0,
      coalesce_window_ms INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_subscriptions_subscriber_status_idx
      ON orchestration_v2_event_subscriptions(subscriber_thread_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_subscriptions_source_thread_status_idx
      ON orchestration_v2_event_subscriptions(source_thread_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_subscriptions_source_project_status_idx
      ON orchestration_v2_event_subscriptions(source_project_id, status)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_subscriptions_status_expires_idx
      ON orchestration_v2_event_subscriptions(status, expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_event_deliveries (
      delivery_id TEXT PRIMARY KEY,
      dedupe_key TEXT NOT NULL UNIQUE,
      subscription_id TEXT,
      subscriber_thread_id TEXT NOT NULL,
      source_thread_id TEXT,
      event_type TEXT NOT NULL,
      bus_event_id TEXT NOT NULL,
      event_sequence INTEGER,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL,
      batch_command_id TEXT,
      suppression_reason TEXT,
      chain_depth INTEGER NOT NULL DEFAULT 1,
      available_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      dispatched_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_deliveries_status_available_idx
      ON orchestration_v2_event_deliveries(status, available_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_deliveries_subscriber_status_idx
      ON orchestration_v2_event_deliveries(subscriber_thread_id, status, available_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_deliveries_source_subscriber_idx
      ON orchestration_v2_event_deliveries(source_thread_id, subscriber_thread_id, created_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_event_deliveries_subscription_idx
      ON orchestration_v2_event_deliveries(subscription_id)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_human_presence (
      scope_key TEXT PRIMARY KEY,
      last_human_interaction_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_pr_watch_state (
      watch_key TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      pr_number INTEGER NOT NULL,
      pr_url TEXT NOT NULL,
      head_sha TEXT,
      pr_state TEXT NOT NULL,
      mergeable_state TEXT,
      rebase_required INTEGER NOT NULL DEFAULT 0,
      checks_digest TEXT,
      checks_state TEXT,
      checks_summary_json TEXT NOT NULL,
      review_state TEXT,
      review_digest TEXT,
      health TEXT NOT NULL,
      consecutive_errors INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_error_code TEXT,
      degraded_emitted_at TEXT,
      last_checked_at TEXT,
      last_webhook_at TEXT,
      next_poll_at TEXT,
      next_retry_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_pr_watch_state_next_poll_idx
      ON orchestration_v2_pr_watch_state(next_poll_at)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_pr_watch_state_pr_idx
      ON orchestration_v2_pr_watch_state(host, repository, pr_number)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_pr_watch_state_head_sha_idx
      ON orchestration_v2_pr_watch_state(host, repository, head_sha)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_pr_watch_webhook_deliveries (
      delivery_key TEXT PRIMARY KEY,
      event_name TEXT NOT NULL,
      received_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_pr_watch_webhook_deliveries_expires_idx
      ON orchestration_v2_pr_watch_webhook_deliveries(expires_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS orchestration_v2_pr_watch_hooks (
      hook_id TEXT PRIMARY KEY,
      host TEXT NOT NULL,
      repository TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      secret_ref TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;
});
