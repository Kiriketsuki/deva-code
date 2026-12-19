import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  PullRequestWatchHealth,
  type PullRequestWatchChecksTally,
  type PullRequestWatchStatusRecord,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class PullRequestWatchStateStoreError extends Schema.TaggedError<PullRequestWatchStateStoreError>()(
  "PullRequestWatchStateStoreError",
  {
    operation: Schema.Literals([
      "get",
      "list",
      "upsert",
      "mark-webhook-received",
      "clear-backoff",
      "prune-inactive",
      "record-webhook-delivery",
      "get-hook",
      "upsert-hook",
      "delete-hook",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Pull request watch state store ${this.operation} failed.`;
  }
}

const ChecksSummaryJson = Schema.fromJsonString(
  Schema.Struct({
    passed: NonNegativeInt,
    failed: NonNegativeInt,
    pending: NonNegativeInt,
    transitionSeq: Schema.optional(NonNegativeInt),
  }),
);
const decodeChecksSummaryJson = Schema.decodeUnknownResult(ChecksSummaryJson);
const encodeChecksSummaryJson = Schema.encodeSync(ChecksSummaryJson);
const decodeWatchHealth = Schema.decodeUnknownResult(PullRequestWatchHealth);

interface WatchStateSqlRow {
  readonly watch_key: string;
  readonly project_id: string;
  readonly host: string;
  readonly repository: string;
  readonly pr_number: number;
  readonly pr_url: string;
  readonly head_sha: string | null;
  readonly pr_state: string;
  readonly mergeable_state: string | null;
  readonly rebase_required: number;
  readonly checks_digest: string | null;
  readonly checks_state: string | null;
  readonly checks_summary_json: string;
  readonly review_state: string | null;
  readonly review_digest: string | null;
  readonly health: string;
  readonly consecutive_errors: number;
  readonly last_error: string | null;
  readonly last_error_code: string | null;
  readonly degraded_emitted_at: string | null;
  readonly last_checked_at: string | null;
  readonly last_webhook_at: string | null;
  readonly next_poll_at: string | null;
  readonly next_retry_at: string | null;
  readonly updated_at: string;
}

interface WatchHookSqlRow {
  readonly hook_id: string;
  readonly host: string;
  readonly repository: string;
  readonly token_hash: string;
  readonly secret_ref: string;
  readonly enabled: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PullRequestWatchStateRecord {
  readonly watchKey: string;
  readonly projectId: ProjectId;
  readonly host: string;
  readonly repository: string;
  readonly number: typeof PositiveInt.Type;
  readonly url: string;
  readonly headSha: string | null;
  readonly prState: string;
  readonly mergeableState: string | null;
  readonly rebaseRequired: boolean;
  readonly checksDigest: string | null;
  readonly checksState: string | null;
  readonly checksTally: PullRequestWatchChecksTally;
  readonly checksTransitionSeq: number;
  readonly reviewState: string | null;
  readonly reviewDigest: string | null;
  readonly health: PullRequestWatchHealth;
  readonly consecutiveErrors: typeof NonNegativeInt.Type;
  readonly lastError: string | null;
  readonly lastErrorCode: string | null;
  readonly degradedEmittedAt: IsoDateTime | null;
  readonly lastCheckedAt: IsoDateTime | null;
  readonly lastWebhookAt: IsoDateTime | null;
  readonly nextPollAt: IsoDateTime | null;
  readonly nextRetryAt: IsoDateTime | null;
  readonly updatedAt: IsoDateTime;
}

export interface PullRequestWatchHookRecord {
  readonly hookId: string;
  readonly host: string;
  readonly repository: string;
  readonly tokenHash: string;
  readonly secretRef: string;
  readonly enabled: boolean;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
}

export function toPullRequestWatchStatusRecord(
  record: PullRequestWatchStateRecord,
): PullRequestWatchStatusRecord {
  return {
    watchKey: record.watchKey,
    projectId: record.projectId,
    host: record.host,
    repository: record.repository,
    number: record.number,
    url: record.url,
    headSha: record.headSha,
    prState: record.prState,
    mergeableState: record.mergeableState,
    rebaseRequired: record.rebaseRequired,
    checksDigest: record.checksDigest,
    checksState: record.checksState,
    checksTally: record.checksTally,
    reviewState: record.reviewState,
    health: record.health,
    consecutiveErrors: record.consecutiveErrors,
    lastError: record.lastError,
    lastErrorCode: record.lastErrorCode,
    lastCheckedAt: record.lastCheckedAt,
    lastWebhookAt: record.lastWebhookAt,
    nextPollAt: record.nextPollAt,
    nextRetryAt: record.nextRetryAt,
    updatedAt: record.updatedAt,
  };
}

const fromWatchStateRow = (row: WatchStateSqlRow): PullRequestWatchStateRecord => {
  const decodedSummary = decodeChecksSummaryJson(row.checks_summary_json);
  const summary = Result.isSuccess(decodedSummary)
    ? decodedSummary.success
    : {
        passed: NonNegativeInt.make(0),
        failed: NonNegativeInt.make(0),
        pending: NonNegativeInt.make(0),
        transitionSeq: NonNegativeInt.make(0),
      };
  const decodedHealth = decodeWatchHealth(row.health);
  const health: PullRequestWatchHealth = Result.isSuccess(decodedHealth)
    ? decodedHealth.success
    : "healthy";
  return {
    watchKey: row.watch_key,
    projectId: ProjectId.make(row.project_id),
    host: row.host,
    repository: row.repository,
    number: PositiveInt.make(Math.max(1, row.pr_number)),
    url: row.pr_url,
    headSha: row.head_sha,
    prState: row.pr_state,
    mergeableState: row.mergeable_state,
    rebaseRequired: row.rebase_required !== 0,
    checksDigest: row.checks_digest,
    checksState: row.checks_state,
    checksTally: {
      passed: summary.passed,
      failed: summary.failed,
      pending: summary.pending,
    },
    checksTransitionSeq: summary.transitionSeq ?? 0,
    reviewState: row.review_state,
    reviewDigest: row.review_digest,
    health,
    consecutiveErrors: NonNegativeInt.make(Math.max(0, row.consecutive_errors)),
    lastError: row.last_error,
    lastErrorCode: row.last_error_code,
    degradedEmittedAt:
      row.degraded_emitted_at === null ? null : IsoDateTime.make(row.degraded_emitted_at),
    lastCheckedAt: row.last_checked_at === null ? null : IsoDateTime.make(row.last_checked_at),
    lastWebhookAt: row.last_webhook_at === null ? null : IsoDateTime.make(row.last_webhook_at),
    nextPollAt: row.next_poll_at === null ? null : IsoDateTime.make(row.next_poll_at),
    nextRetryAt: row.next_retry_at === null ? null : IsoDateTime.make(row.next_retry_at),
    updatedAt: IsoDateTime.make(row.updated_at),
  };
};

const fromWatchHookRow = (row: WatchHookSqlRow): PullRequestWatchHookRecord => ({
  hookId: row.hook_id,
  host: row.host,
  repository: row.repository,
  tokenHash: row.token_hash,
  secretRef: row.secret_ref,
  enabled: row.enabled !== 0,
  createdAt: IsoDateTime.make(row.created_at),
  updatedAt: IsoDateTime.make(row.updated_at),
});

export class PullRequestWatchStateStore extends Context.Service<
  PullRequestWatchStateStore,
  {
    readonly get: (
      watchKey: string,
    ) => Effect.Effect<Option.Option<PullRequestWatchStateRecord>, PullRequestWatchStateStoreError>;
    readonly list: (filter?: {
      readonly projectId?: ProjectId | undefined;
      readonly host?: string | undefined;
      readonly repository?: string | undefined;
      readonly number?: number | undefined;
    }) => Effect.Effect<
      ReadonlyArray<PullRequestWatchStateRecord>,
      PullRequestWatchStateStoreError
    >;
    readonly upsert: (
      record: PullRequestWatchStateRecord,
    ) => Effect.Effect<void, PullRequestWatchStateStoreError>;
    readonly markWebhookReceived: (input: {
      readonly watchKeys: ReadonlyArray<string>;
      readonly receivedAt: IsoDateTime;
      readonly nextPollAt: IsoDateTime;
    }) => Effect.Effect<void, PullRequestWatchStateStoreError>;
    readonly clearBackoff: (input: {
      readonly watchKeys: ReadonlyArray<string>;
      readonly nowIso: IsoDateTime;
    }) => Effect.Effect<void, PullRequestWatchStateStoreError>;
    readonly pruneInactive: (
      activeWatchKeys: ReadonlySet<string>,
    ) => Effect.Effect<void, PullRequestWatchStateStoreError>;
    readonly recordWebhookDeliveryIfNew: (input: {
      readonly deliveryKey: string;
      readonly eventName: string;
      readonly receivedAt: IsoDateTime;
      readonly expiresAt: IsoDateTime;
    }) => Effect.Effect<boolean, PullRequestWatchStateStoreError>;
    readonly getHook: (
      hookId: string,
    ) => Effect.Effect<Option.Option<PullRequestWatchHookRecord>, PullRequestWatchStateStoreError>;
    readonly upsertHook: (
      record: PullRequestWatchHookRecord,
    ) => Effect.Effect<void, PullRequestWatchStateStoreError>;
    readonly deleteHook: (hookId: string) => Effect.Effect<void, PullRequestWatchStateStoreError>;
  }
>()("deva/orchestration-v2/PullRequestWatchStateStore") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const mapError = (operation: PullRequestWatchStateStoreError["operation"]) => (cause: unknown) =>
    new PullRequestWatchStateStoreError({ operation, cause });

  const get: PullRequestWatchStateStore["Service"]["get"] = Effect.fn(
    "PullRequestWatchStateStore.get",
  )(function* (watchKey) {
    const rows = yield* sql<WatchStateSqlRow>`
      SELECT *
      FROM orchestration_v2_pr_watch_state
      WHERE watch_key = ${watchKey}
      LIMIT 1
    `.pipe(Effect.mapError(mapError("get")));
    return rows[0] === undefined ? Option.none() : Option.some(fromWatchStateRow(rows[0]));
  });

  const list: PullRequestWatchStateStore["Service"]["list"] = Effect.fn(
    "PullRequestWatchStateStore.list",
  )(function* (filter) {
    const rows = yield* sql<WatchStateSqlRow>`
      SELECT *
      FROM orchestration_v2_pr_watch_state
      ORDER BY updated_at DESC, watch_key ASC
    `.pipe(Effect.mapError(mapError("list")));
    const normalizedHost = filter?.host?.trim().toLowerCase();
    const normalizedRepo = filter?.repository?.trim().toLowerCase();
    return rows
      .map(fromWatchStateRow)
      .filter(
        (record) =>
          (filter?.projectId === undefined || record.projectId === filter.projectId) &&
          (normalizedHost === undefined || record.host.toLowerCase() === normalizedHost) &&
          (normalizedRepo === undefined || record.repository.toLowerCase() === normalizedRepo) &&
          (filter?.number === undefined || record.number === filter.number),
      );
  });

  const upsert: PullRequestWatchStateStore["Service"]["upsert"] = Effect.fn(
    "PullRequestWatchStateStore.upsert",
  )(function* (record) {
    const checksSummaryJson = encodeChecksSummaryJson({
      passed: record.checksTally.passed,
      failed: record.checksTally.failed,
      pending: record.checksTally.pending,
      transitionSeq: NonNegativeInt.make(Math.max(0, record.checksTransitionSeq)),
    });
    yield* sql`
      INSERT INTO orchestration_v2_pr_watch_state (
        watch_key,
        project_id,
        host,
        repository,
        pr_number,
        pr_url,
        head_sha,
        pr_state,
        mergeable_state,
        rebase_required,
        checks_digest,
        checks_state,
        checks_summary_json,
        review_state,
        review_digest,
        health,
        consecutive_errors,
        last_error,
        last_error_code,
        degraded_emitted_at,
        last_checked_at,
        last_webhook_at,
        next_poll_at,
        next_retry_at,
        updated_at
      )
      VALUES (
        ${record.watchKey},
        ${record.projectId},
        ${record.host},
        ${record.repository},
        ${record.number},
        ${record.url},
        ${record.headSha},
        ${record.prState},
        ${record.mergeableState},
        ${record.rebaseRequired ? 1 : 0},
        ${record.checksDigest},
        ${record.checksState},
        ${checksSummaryJson},
        ${record.reviewState},
        ${record.reviewDigest},
        ${record.health},
        ${record.consecutiveErrors},
        ${record.lastError},
        ${record.lastErrorCode},
        ${record.degradedEmittedAt},
        ${record.lastCheckedAt},
        ${record.lastWebhookAt},
        ${record.nextPollAt},
        ${record.nextRetryAt},
        ${record.updatedAt}
      )
      ON CONFLICT(watch_key) DO UPDATE SET
        project_id = excluded.project_id,
        host = excluded.host,
        repository = excluded.repository,
        pr_number = excluded.pr_number,
        pr_url = excluded.pr_url,
        head_sha = excluded.head_sha,
        pr_state = excluded.pr_state,
        mergeable_state = excluded.mergeable_state,
        rebase_required = excluded.rebase_required,
        checks_digest = excluded.checks_digest,
        checks_state = excluded.checks_state,
        checks_summary_json = excluded.checks_summary_json,
        review_state = excluded.review_state,
        review_digest = excluded.review_digest,
        health = excluded.health,
        consecutive_errors = excluded.consecutive_errors,
        last_error = excluded.last_error,
        last_error_code = excluded.last_error_code,
        degraded_emitted_at = excluded.degraded_emitted_at,
        last_checked_at = excluded.last_checked_at,
        last_webhook_at = excluded.last_webhook_at,
        next_poll_at = excluded.next_poll_at,
        next_retry_at = excluded.next_retry_at,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(mapError("upsert")));
  });

  const markWebhookReceived: PullRequestWatchStateStore["Service"]["markWebhookReceived"] =
    Effect.fn("PullRequestWatchStateStore.markWebhookReceived")(function* (input) {
      if (input.watchKeys.length === 0) return;
      yield* sql
        .withTransaction(
          Effect.forEach(
            input.watchKeys,
            (watchKey) => sql`
              UPDATE orchestration_v2_pr_watch_state
              SET last_webhook_at = ${input.receivedAt},
                  next_poll_at = ${input.nextPollAt},
                  next_retry_at = NULL,
                  updated_at = ${input.receivedAt}
              WHERE watch_key = ${watchKey}
            `,
            { discard: true },
          ),
        )
        .pipe(Effect.mapError(mapError("mark-webhook-received")));
    });

  const clearBackoff: PullRequestWatchStateStore["Service"]["clearBackoff"] = Effect.fn(
    "PullRequestWatchStateStore.clearBackoff",
  )(function* (input) {
    if (input.watchKeys.length === 0) return;
    yield* sql
      .withTransaction(
        Effect.forEach(
          input.watchKeys,
          (watchKey) => sql`
            UPDATE orchestration_v2_pr_watch_state
            SET next_retry_at = NULL,
                next_poll_at = ${input.nowIso},
                updated_at = ${input.nowIso}
            WHERE watch_key = ${watchKey}
          `,
          { discard: true },
        ),
      )
      .pipe(Effect.mapError(mapError("clear-backoff")));
  });

  const pruneInactive: PullRequestWatchStateStore["Service"]["pruneInactive"] = Effect.fn(
    "PullRequestWatchStateStore.pruneInactive",
  )(
    function* (activeWatchKeys) {
      const rows = yield* sql<{ readonly watch_key: string }>`
      SELECT watch_key
      FROM orchestration_v2_pr_watch_state
    `;
      const staleKeys = rows.map((row) => row.watch_key).filter((key) => !activeWatchKeys.has(key));
      if (staleKeys.length === 0) return;
      yield* sql.withTransaction(
        Effect.forEach(
          staleKeys,
          (watchKey) => sql`
          DELETE FROM orchestration_v2_pr_watch_state
          WHERE watch_key = ${watchKey}
        `,
          { discard: true },
        ),
      );
    },
    Effect.mapError(mapError("prune-inactive")),
  );

  const recordWebhookDeliveryIfNew: PullRequestWatchStateStore["Service"]["recordWebhookDeliveryIfNew"] =
    Effect.fn("PullRequestWatchStateStore.recordWebhookDeliveryIfNew")(function* (input) {
      return yield* sql
        .withTransaction(
          Effect.gen(function* () {
            yield* sql`
              DELETE FROM orchestration_v2_pr_watch_webhook_deliveries
              WHERE expires_at <= ${input.receivedAt}
            `;
            const existing = yield* sql<{ readonly delivery_key: string }>`
              SELECT delivery_key
              FROM orchestration_v2_pr_watch_webhook_deliveries
              WHERE delivery_key = ${input.deliveryKey}
              LIMIT 1
            `;
            if (existing.length > 0) return false;
            yield* sql`
              INSERT OR IGNORE INTO orchestration_v2_pr_watch_webhook_deliveries (
                delivery_key,
                event_name,
                received_at,
                expires_at
              )
              VALUES (
                ${input.deliveryKey},
                ${input.eventName},
                ${input.receivedAt},
                ${input.expiresAt}
              )
            `;
            return true;
          }),
        )
        .pipe(Effect.mapError(mapError("record-webhook-delivery")));
    });

  const getHook: PullRequestWatchStateStore["Service"]["getHook"] = Effect.fn(
    "PullRequestWatchStateStore.getHook",
  )(function* (hookId) {
    const rows = yield* sql<WatchHookSqlRow>`
      SELECT *
      FROM orchestration_v2_pr_watch_hooks
      WHERE hook_id = ${hookId}
      LIMIT 1
    `.pipe(Effect.mapError(mapError("get-hook")));
    return rows[0] === undefined ? Option.none() : Option.some(fromWatchHookRow(rows[0]));
  });

  const upsertHook: PullRequestWatchStateStore["Service"]["upsertHook"] = Effect.fn(
    "PullRequestWatchStateStore.upsertHook",
  )(function* (record) {
    yield* sql`
      INSERT INTO orchestration_v2_pr_watch_hooks (
        hook_id,
        host,
        repository,
        token_hash,
        secret_ref,
        enabled,
        created_at,
        updated_at
      )
      VALUES (
        ${record.hookId},
        ${record.host},
        ${record.repository},
        ${record.tokenHash},
        ${record.secretRef},
        ${record.enabled ? 1 : 0},
        ${record.createdAt},
        ${record.updatedAt}
      )
      ON CONFLICT(hook_id) DO UPDATE SET
        host = excluded.host,
        repository = excluded.repository,
        token_hash = excluded.token_hash,
        secret_ref = excluded.secret_ref,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `.pipe(Effect.mapError(mapError("upsert-hook")));
  });

  const deleteHook: PullRequestWatchStateStore["Service"]["deleteHook"] = Effect.fn(
    "PullRequestWatchStateStore.deleteHook",
  )(function* (hookId) {
    yield* sql`
      DELETE FROM orchestration_v2_pr_watch_hooks
      WHERE hook_id = ${hookId}
    `.pipe(Effect.mapError(mapError("delete-hook")));
  });

  return PullRequestWatchStateStore.of({
    get,
    list,
    upsert,
    markWebhookReceived,
    clearBackoff,
    pruneInactive,
    recordWebhookDeliveryIfNew,
    getHook,
    upsertHook,
    deleteHook,
  });
});

export const layer = Layer.effect(PullRequestWatchStateStore, make);
