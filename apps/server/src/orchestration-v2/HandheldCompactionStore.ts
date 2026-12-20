import { HandheldCompactionError, HandheldCompactionSession, ThreadId } from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const SessionJsonCodec = Schema.fromJsonString(HandheldCompactionSession);
const decodeSessionJson = Schema.decodeUnknownEffect(SessionJsonCodec);
const encodeSessionJson = Schema.encodeEffect(SessionJsonCodec);

interface SessionRow {
  readonly threadId: string;
  readonly payloadJson: string;
}

export class HandheldCompactionStore extends Context.Service<
  HandheldCompactionStore,
  {
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<HandheldCompactionSession | null, HandheldCompactionError>;
    readonly upsert: (
      session: HandheldCompactionSession,
    ) => Effect.Effect<void, HandheldCompactionError>;
    readonly delete: (threadId: ThreadId) => Effect.Effect<boolean, HandheldCompactionError>;
    readonly listActive: () => Effect.Effect<
      ReadonlyArray<HandheldCompactionSession>,
      HandheldCompactionError
    >;
    readonly isPaused: (threadId: ThreadId) => Effect.Effect<boolean, HandheldCompactionError>;
    /** Marks a thread as pending pause at turn completion so queued runs cannot sneak past it. */
    readonly markPendingPause: (threadId: ThreadId) => Effect.Effect<void>;
    readonly clearPendingPause: (threadId: ThreadId) => Effect.Effect<void>;
    readonly hasPendingPause: (threadId: ThreadId) => Effect.Effect<boolean>;
  }
>()("deva/orchestration-v2/HandheldCompactionStore") {}

const persistenceError = (threadId: ThreadId, cause: unknown) =>
  new HandheldCompactionError({ code: "persistence_error", threadId, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const pendingPauseThreads = new Set<ThreadId>();
  // The queued-run start checks the pause on every run end. A SQLite read there yields to other
  // fibers, so a run end on one thread could wait behind work on another. This store is the only
  // writer, so a copy in memory stays exact. A failed load falls back to the read.
  const pausedThreads = yield* sql<{ readonly threadId: string }>`
    SELECT thread_id AS "threadId" FROM handheld_compaction_sessions WHERE paused = 1
  `.pipe(
    Effect.map((rows) => new Set(rows.map((row) => ThreadId.make(row.threadId)))),
    Effect.catchCause((cause) =>
      Effect.logWarning("handheld compaction paused threads did not load", {
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(undefined)),
    ),
  );

  const get = Effect.fn("HandheldCompactionStore.get")(function* (threadId: ThreadId) {
    const rows = yield* sql<SessionRow>`
      SELECT thread_id AS "threadId", payload_json AS "payloadJson"
      FROM handheld_compaction_sessions
      WHERE thread_id = ${threadId}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => persistenceError(threadId, cause)),
    );
    const row = rows[0];
    if (row === undefined) return null;
    return yield* decodeSessionJson(row.payloadJson).pipe(
      Effect.mapError((cause) => persistenceError(threadId, cause)),
    );
  });

  const upsert = Effect.fn("HandheldCompactionStore.upsert")(function* (
    session: HandheldCompactionSession,
  ) {
    const payloadJson = yield* encodeSessionJson(session).pipe(
      Effect.mapError((cause) => persistenceError(session.threadId, cause)),
    );
    const updatedAt = DateTime.formatIso(session.updatedAt);
    const paused = 1;
    yield* sql`
      INSERT INTO handheld_compaction_sessions (thread_id, status, paused, updated_at, payload_json)
      VALUES (${session.threadId}, ${session.status}, ${paused}, ${updatedAt}, ${payloadJson})
      ON CONFLICT(thread_id) DO UPDATE SET
        status = excluded.status,
        paused = excluded.paused,
        updated_at = excluded.updated_at,
        payload_json = excluded.payload_json
    `.pipe(Effect.mapError((cause) => persistenceError(session.threadId, cause)));
    pausedThreads?.add(session.threadId);
    pendingPauseThreads.delete(session.threadId);
  });

  const remove = Effect.fn("HandheldCompactionStore.delete")(function* (threadId: ThreadId) {
    pendingPauseThreads.delete(threadId);
    const deleted = yield* sql<{ readonly threadId: string }>`
      DELETE FROM handheld_compaction_sessions
      WHERE thread_id = ${threadId}
      RETURNING thread_id AS "threadId"
    `.pipe(Effect.mapError((cause) => persistenceError(threadId, cause)));
    pausedThreads?.delete(threadId);
    return deleted.length > 0;
  });

  const listActive = Effect.fn("HandheldCompactionStore.listActive")(function* () {
    const rows = yield* sql<SessionRow>`
      SELECT thread_id AS "threadId", payload_json AS "payloadJson"
      FROM handheld_compaction_sessions
      WHERE paused = 1
      ORDER BY updated_at DESC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => persistenceError(ThreadId.make("list"), cause)),
    );
    const sessions: Array<HandheldCompactionSession> = [];
    for (const row of rows) {
      const decoded = yield* decodeSessionJson(row.payloadJson).pipe(
        Effect.mapError((cause) => persistenceError(ThreadId.make(row.threadId), cause)),
      );
      sessions.push(decoded);
    }
    return sessions;
  });

  const isPaused = Effect.fn("HandheldCompactionStore.isPaused")(function* (threadId: ThreadId) {
    if (pendingPauseThreads.has(threadId)) return true;
    if (pausedThreads !== undefined) return pausedThreads.has(threadId);
    const rows = yield* sql<{ readonly paused: number }>`
      SELECT paused
      FROM handheld_compaction_sessions
      WHERE thread_id = ${threadId} AND paused = 1
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => persistenceError(threadId, cause)),
    );
    return rows.length > 0;
  });

  const markPendingPause = Effect.fn("HandheldCompactionStore.markPendingPause")(
    (threadId: ThreadId) =>
      Effect.sync(() => {
        pendingPauseThreads.add(threadId);
      }),
  );

  const clearPendingPause = Effect.fn("HandheldCompactionStore.clearPendingPause")(
    (threadId: ThreadId) =>
      Effect.sync(() => {
        pendingPauseThreads.delete(threadId);
      }),
  );

  const hasPendingPause = Effect.fn("HandheldCompactionStore.hasPendingPause")(
    (threadId: ThreadId) => Effect.sync(() => pendingPauseThreads.has(threadId)),
  );

  return HandheldCompactionStore.of({
    get,
    upsert,
    delete: remove,
    listActive,
    isPaused,
    markPendingPause,
    clearPendingPause,
    hasPendingPause,
  });
});

export const layer = Layer.effect(HandheldCompactionStore, make);
