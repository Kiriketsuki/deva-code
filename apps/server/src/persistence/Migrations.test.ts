import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@deva/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@deva/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isTrue(steps.some((step) => step?.long));
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks the provider thread that owns a native id, past malformed payloads", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 163 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id, thread_id, provider, status, updated_at, payload_json, driver, provider_instance_id)
        VALUES
          ('owned', 'thread-a', 'codex', 'idle', '2026-01-01', '{"nativeThreadRef":{"nativeId":"n1"}}', 'codex', 'codex'),
          ('broken', 'thread-b', 'codex', 'idle', '2026-01-01', 'not json', 'codex', 'codex')
      `;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT 1 FROM orchestration_v2_projection_provider_threads
        WHERE driver = 'codex'
          AND provider_instance_id = 'codex'
          AND thread_id IS NOT 'thread-c'
          AND (
            CASE
              WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.nativeThreadRef.nativeId')
            END
          ) = 'n1'
        LIMIT 1
      `;
      const details = rows.map((row) => row.detail).join("\n");
      assert.include(details, "orchestration_v2_projection_provider_threads_native_id_idx");
      assert.include(details, "<expr>=?");
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("creates the thread constitution and governance tables at 167", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 166 });
      const before = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_constitutions'
      `;
      assert.strictEqual(before.length, 0);
      yield* runMigrations({ toMigrationInclusive: 167 });

      const columns = (table: string) =>
        sql<{ readonly name: string }>`SELECT name FROM pragma_table_info(${table})`.pipe(
          Effect.map((rows) => rows.map((row) => row.name)),
        );
      assert.deepStrictEqual(yield* columns("thread_constitutions"), [
        "thread_id",
        "thread_role",
        "custom_role_id",
        "owner_scope_json",
        "stakeholders_json",
        "main_merge_grant_json",
        "prompt_snapshot",
        "prompt_revision",
        "prompt_source_hash",
        "role_preset_overrides_json",
        "thread_doc",
        "revision",
        "updated_at",
      ]);
      assert.deepStrictEqual(yield* columns("governance_merge_approvals"), [
        "id",
        "thread_id",
        "pr_url",
        "head_sha",
        "base_ref",
        "capping_owner_thread_ids_json",
        "owner_decisions_json",
        "status",
        "decided_by_actor",
        "decision_note",
        "created_at",
        "decided_at",
      ]);
      assert.deepStrictEqual(yield* columns("governance_main_merge_daily_usage"), [
        "owner_thread_id",
        "usage_date",
        "merge_count",
      ]);
      assert.deepStrictEqual(yield* columns("governance_gate_reviews"), [
        "id",
        "thread_id",
        "repository",
        "pr_url",
        "head_sha",
        "base_sha",
        "diff_hash",
        "reviewer_provider",
        "reviewer_model",
        "verdict",
        "test_quality_ok",
        "findings_json",
        "created_at",
      ]);
      const usageKey = yield* sql<{ readonly name: string; readonly pk: number }>`
        SELECT name, pk FROM pragma_table_info('governance_main_merge_daily_usage') WHERE pk > 0
        ORDER BY pk
      `;
      assert.deepStrictEqual(
        usageKey.map((row) => row.name),
        ["owner_thread_id", "usage_date"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds standing authority and durable digest state at 174", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 174),
        [174, "AwayAlertsDigest"],
      );
      yield* runMigrations({ toMigrationInclusive: 173 });
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 174 }), [
        [174, "AwayAlertsDigest"],
      ]);
      yield* sql`SELECT standing_authority FROM thread_constitutions`;
      assert.deepStrictEqual(
        yield* sql`SELECT away_started_at,away_watermark_at,last_digest_ack_at,pending_json FROM away_digest_state`,
        [],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("backfills the same preference key across batches of saved Bot revisions", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 184 });
      yield* sql`INSERT INTO bots VALUES ('home','bot',1,NULL,0,'paused','2026-12-31')`;
      yield* sql`INSERT INTO bot_memory_provisions VALUES ('home','bot','store',1,'create')`;
      yield* sql`
        WITH RECURSIVE versions(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM versions WHERE n<257)
        INSERT INTO bot_fact_intents
          (home_id,bot_id,store_id,generation,audience_id,source_kind,source_id,ordinal,principal_id,
           method,input_digest,policy_revision,active_revision,epoch,fact_id,revision,event_id,
           event_ts,event_digest,body,status)
        SELECT 'home','bot','store',1,'private','manual','command-'||n,0,'manager',
          'bots.memory.edit','input',1,1,0,'fact',n,'event-'||n,'2026-12-31','digest',
          CASE WHEN n=257 THEN 'I prefer dark themes.' ELSE 'Dark theme.' END,'saved' FROM versions`;
      yield* runMigrations({ toMigrationInclusive: 185 });
      assert.deepStrictEqual(
        yield* sql`SELECT count(preference_key) AS saved, count(DISTINCT preference_key) AS subjects FROM bot_fact_intents`,
        [{ saved: 257, subjects: 1 }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps old PR waits due and quiet until the first open result", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.strictEqual(BUILD_MIGRATION_HEAD, 193);
      assert.deepStrictEqual(migrationManifest.at(-1), [193, "BotChanges"]);
      yield* runMigrations({ toMigrationInclusive: 178 });
      yield* sql`
        INSERT INTO coordinator_wait_items (
          item_id, thread_id, label, kind, target_key, status, created_at, updated_at
        ) VALUES ('wait', 'thread', 'Merge', 'pr', 'sample-org/app#12', 'open', '2026-12-22', '2026-12-22')
      `;
      assert.deepStrictEqual(yield* runMigrations(), [
        [179, "PullRequestWaits"],
        [180, "QuestionLinks"],
        [181, "BotProfilesAndReceipts"],
        [182, "BotRunAuthority"],
        [183, "BotMemoryStores"],
        [184, "BotFactLearning"],
        [185, "BotMemoryControls"],
        [186, "BotAdmissionAndCapacity"],
        [187, "BotOwnerLinks"],
        [188, "BotMemoryArchives"],
        [189, "BotPrivateChats"],
        [190, "BotDecisionsAndDelivery"],
        [191, "BotRuntimeApprovals"],
        [192, "BotDirectives"],
        [193, "BotChanges"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT status, wake_on_resolve, pr_armed, pr_check_after FROM coordinator_wait_items`,
        [{ status: "open", wake_on_resolve: 1, pr_armed: 0, pr_check_after: null }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "keeps existing action handles, pending deliveries and revocation triggers at 191",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 190 });
        yield* sql`INSERT INTO bots VALUES('home','office',1,1,0,'active','2026-12-30')`;
        yield* sql`INSERT INTO bot_actions VALUES('home','office','brief',1,'{}')`;
        yield* sql`INSERT INTO bot_decision_offers(decision_id,home_id,bot_id,action_id,revision,digest,offer_json,expires_at,status)
        VALUES('card','home','office','brief',1,'digest','{}',1,'approved')`;
        yield* sql`INSERT INTO bot_dm_handles VALUES('handle','card',1,'option','grant','message','ready',1)`;
        yield* sql`INSERT INTO bot_deliveries VALUES('card','owner',0,NULL,'ready')`;
        yield* runMigrations();
        assert.deepStrictEqual(yield* sql`PRAGMA foreign_key_check`, []);
        assert.deepStrictEqual(yield* sql`SELECT status FROM bot_deliveries`, [
          { status: "ready" },
        ]);
        yield* sql`UPDATE bots SET epoch=1`;
        assert.deepStrictEqual(yield* sql`SELECT status FROM bot_deliveries`, [
          { status: "cancelled" },
        ]);
        assert.deepStrictEqual(yield* sql`SELECT message_id,last_status FROM bot_dm_handles`, [
          { message_id: "message", last_status: null },
        ]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the column of a compressed turn item at 177 and keeps each stored text", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 177),
        [177, "CompressedTurnItems"],
      );
      yield* runMigrations({ toMigrationInclusive: 176 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        ) VALUES (
          'item', 'thread-1', 1, 'reasoning', 'completed', '2026-12-28T00:00:00.000Z', '{"a":1}'
        )`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 177 }), [
        [177, "CompressedTurnItems"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT payload_json, payload_zstd FROM orchestration_v2_projection_turn_items`,
        [{ payload_json: '{"a":1}', payload_zstd: null }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the column of a proposed Constitution at 176 and keeps each card", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 175 });
      yield* sql`
        INSERT INTO coordinator_needs_you_items (
          item_id, thread_id, title, summary, category, priority, options_json, status,
          allow_custom_answer, steer_status, created_at, updated_at
        ) VALUES (
          'card', 'thread-1', 'Title', 'Summary', 'other', 'normal', '[]', 'open',
          1, 'none', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z'
        )`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 176 }), [
        [176, "ConstitutionProposals"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT item_id, constitution_proposal_json FROM coordinator_needs_you_items`,
        [{ item_id: "card", constitution_proposal_json: null }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("records only new child run ends after the update", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 178),
        [178, "ChildResults"],
      );
      yield* runMigrations({ toMigrationInclusive: 177 });
      yield* sql`
        INSERT INTO orchestration_v2_projection_threads (
          thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
          created_at, updated_at, payload_json
        ) VALUES ('child','app','Build','test','auto','default','a','a','{"hierarchyParentThreadId":"parent"}')
      `;
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json
        ) VALUES ('old','child',1,'test','completed','a','b','{}'),
                 ('new','child',2,'test','running','c',NULL,'{}')
      `;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 178 }), [
        [178, "ChildResults"],
      ]);
      yield* sql`UPDATE orchestration_v2_projection_runs SET completed_at = 'b' WHERE run_id = 'old'`;
      assert.isEmpty(yield* sql`SELECT run_id FROM orchestration_v2_child_results`);
      yield* sql`UPDATE orchestration_v2_projection_runs SET completed_at = 'd', status = 'completed' WHERE run_id = 'new'`;
      assert.deepStrictEqual(
        yield* sql`SELECT run_id, pending FROM orchestration_v2_child_results`,
        [{ run_id: "new", pending: 1 }],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds merge approval details and failure state at 175", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 174 });
      yield* sql`
        INSERT INTO governance_merge_approvals (
          id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
          owner_decisions_json, status, decided_by_actor, decision_note, created_at, decided_at
        ) VALUES (
          'pre-175', 'thread-1', 'https://github.com/acme/app/pull/7',
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', '[]', '{}',
          'pending', NULL, 'note-1', '2026-12-20T00:00:00.000Z', NULL
        )
      `;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 175 }), [
        [175, "GovernanceMergeApprovalDetails"],
      ]);
      assert.deepStrictEqual(
        yield* sql`
          SELECT
            id, thread_id, pr_url, head_sha, base_ref, status, decision_note, created_at,
            request_details_json, last_merge_error, updated_at
          FROM governance_merge_approvals
          WHERE id = 'pre-175'
        `,
        [
          {
            id: "pre-175",
            thread_id: "thread-1",
            pr_url: "https://github.com/acme/app/pull/7",
            head_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            base_ref: "main",
            status: "pending",
            decision_note: "note-1",
            created_at: "2026-12-20T00:00:00.000Z",
            request_details_json: null,
            last_merge_error: null,
            updated_at: null,
          },
        ],
      );
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 175 }), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the thread topology indexes at 168", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 168),
        [168, "ThreadTopologyIndexes"],
      );
      const topologyIndexes = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index'
          AND name IN (
            'orchestration_v2_projection_threads_group_topology_idx',
            'orchestration_v2_projection_threads_hierarchy_parent_idx'
          )
        ORDER BY name
      `;
      yield* runMigrations({ toMigrationInclusive: 167 });
      assert.deepStrictEqual(yield* topologyIndexes, []);
      yield* runMigrations({ toMigrationInclusive: 168 });
      assert.deepStrictEqual(
        (yield* topologyIndexes).map((row) => row.name),
        [
          "orchestration_v2_projection_threads_group_topology_idx",
          "orchestration_v2_projection_threads_hierarchy_parent_idx",
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds question batches and dedupe keys at 173", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 173),
        [173, "DevaQuestions"],
      );
      yield* runMigrations({ toMigrationInclusive: 172 });
      yield* sql`INSERT INTO coordinator_needs_you_items
        (item_id,thread_id,title,summary,category,priority,options_json,status,steer_status,created_at,updated_at)
        VALUES ('old','t','Legacy','','other','normal','[]','open','none','now','now')`;
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 173 }), [
        [173, "DevaQuestions"],
      ]);
      assert.deepStrictEqual(
        yield* sql`SELECT revision,questions_json,answers_json,dedupe_key FROM coordinator_needs_you_items`,
        [{ revision: 1, questions_json: null, answers_json: null, dedupe_key: null }],
      );
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 173 }), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the handheld compaction sessions table at 169", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 169),
        [169, "HandheldCompaction"],
      );
      const handheldTable = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE name IN (
          'handheld_compaction_sessions',
          'idx_handheld_compaction_sessions_paused_updated'
        )
        ORDER BY name
      `;
      yield* runMigrations({ toMigrationInclusive: 168 });
      assert.deepStrictEqual(yield* handheldTable, []);
      yield* runMigrations({ toMigrationInclusive: 169 });
      assert.deepStrictEqual(
        (yield* handheldTable).map((row) => row.name),
        ["handheld_compaction_sessions", "idx_handheld_compaction_sessions_paused_updated"],
      );
      const columns = yield* sql<{ readonly name: string }>`
        SELECT name FROM pragma_table_info('handheld_compaction_sessions') ORDER BY cid
      `;
      assert.deepStrictEqual(
        columns.map((row) => row.name),
        ["thread_id", "status", "paused", "updated_at", "payload_json"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds group priorities and reroute events at 170", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 170),
        [170, "PriorityQuotaScheduler"],
      );
      const tables = sql<{ readonly name: string }>`SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN ('priority_quota_group_priorities', 'priority_quota_reroute_events')
        ORDER BY name`;
      yield* runMigrations({ toMigrationInclusive: 169 });
      assert.deepStrictEqual(yield* tables, []);
      yield* runMigrations({ toMigrationInclusive: 170 });
      assert.deepStrictEqual(
        (yield* tables).map((row) => row.name),
        ["priority_quota_group_priorities", "priority_quota_reroute_events"],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the decision log and its indexes at 171", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 171),
        [171, "DecisionEngine"],
      );
      const objects = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE tbl_name = 'decision_engine_log'
          AND name NOT LIKE 'sqlite_%' ORDER BY name
      `;
      yield* runMigrations({ toMigrationInclusive: 169 });
      assert.deepStrictEqual(yield* objects, []);
      yield* runMigrations();
      assert.deepStrictEqual(
        (yield* objects).map((row) => row.name),
        [
          "decision_engine_log",
          "decision_engine_log_created_at_idx",
          "decision_engine_log_outcome_idx",
          "decision_engine_log_project_id_idx",
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("adds the hierarchy directive tables at 172", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.deepStrictEqual(
        migrationManifest.find(([id]) => id === 172),
        [172, "HierarchyDirectives"],
      );
      const hierarchyTables = sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name LIKE 'orchestration_v2_hierarchy_%'
        ORDER BY name
      `;
      yield* runMigrations({ toMigrationInclusive: 171 });
      assert.deepStrictEqual(yield* hierarchyTables, []);
      yield* runMigrations({ toMigrationInclusive: 172 });
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM pragma_table_info('orchestration_v2_hierarchy_broadcasts') WHERE name='omitted_skips_json'`,
        [{ name: "omitted_skips_json" }],
      );
      assert.deepStrictEqual(
        (yield* hierarchyTables).map((row) => row.name),
        [
          "orchestration_v2_hierarchy_broadcast_recipients",
          "orchestration_v2_hierarchy_broadcasts",
          "orchestration_v2_hierarchy_policies",
          "orchestration_v2_hierarchy_policy_deliveries",
        ],
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// A migration that the registry does not name never runs.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
