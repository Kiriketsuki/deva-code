import {
  idleCompactionOf,
  OrchestrationV2ConversationMessageJson,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  IsoDateTime,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import {
  monitorHoldsWakeCompletion,
  backgroundWorkHoldsCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));
const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrchestrationV2ConversationMessageJson),
);

// A restart or a limit continuation runs the same request again under a new run ID.
const MAX_CONTINUATION_HOPS = 16;

/**
 * A message a parent sent with the MCP send tools. They stamp the envelope relation `parent`
 * only when the authenticated sender was the target's resolved parent at dispatch. A broadcast
 * carries `parent_broadcast`, so it never matches.
 */
const parentSendSender = (
  message: Pick<
    OrchestrationV2ConversationMessage,
    "role" | "createdBy" | "creationSource" | "senderThreadId" | "envelope"
  >,
): ThreadId | null => {
  const envelope = message.envelope;
  if (
    message.role !== "user" ||
    message.createdBy !== "agent" ||
    message.creationSource !== "mcp" ||
    message.senderThreadId === undefined ||
    envelope?.origin !== "inter_thread" ||
    envelope.relation !== "parent" ||
    envelope.broadcastId !== undefined ||
    envelope.senderThreadId !== message.senderThreadId
  ) {
    return null;
  }
  return message.senderThreadId;
};

/**
 * A stored event after which background work on its thread can have ended. A thread wait that a
 * run end could not resolve gets another check then. It mirrors the settlement sweep triggers.
 */
export const storedEventCanEndBackgroundWork = (event: OrchestrationV2DomainEvent): boolean => {
  switch (event.type) {
    case "turn-item.updated":
      return turnItemUpdateCanEndBackgroundWork(event.payload);
    case "subagent.updated":
      return !isOrchestrationV2WorkActive(event.payload.status);
    case "provider-thread.updated":
      return !backgroundWorkHoldsCompletion(event.payload.pendingBackgroundTasks ?? []);
    case "run.background-work-cancelled":
      return true;
    default:
      return false;
  }
};

/**
 * SQL that is true while the target has a run that started and has not ended, or a queued run
 * that no person holds. The wait UPDATE runs it in its own transaction, so a run that arrives
 * after the drain read keeps the wait open.
 */
export const targetHasRunWork = (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  idleRunId: RunId | null,
) => sql`
  EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId}
      AND run_id IS NOT ${idleRunId}
      AND (status IN ('preparing', 'starting', 'running', 'waiting')
        OR (status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0))
  )
`;

export interface DrainedWaitTarget {
  readonly threadId: ThreadId;
  /** The later of the last run end and the last stored event that can end background work. */
  readonly workEndedAt: IsoDateTime;
}

/** The stored event types that `storedEventCanEndBackgroundWork` can accept. */
const BACKGROUND_END_EVENT_TYPES = [
  "turn-item.updated",
  "subagent.updated",
  "provider-thread.updated",
  "run.background-work-cancelled",
] as const;

export interface DrainedThreadWait {
  readonly idleRunId: RunId | null;
  readonly waitId: string;
  readonly ownerThreadId: ThreadId;
  readonly wakeOnResolve: boolean;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;

  const getRun = (threadId: ThreadId, runId: RunId) =>
    projections.getRun(threadId, runId).pipe(Effect.orElseSucceed(() => undefined));

  const idleRun = Effect.fn("ParentRunNotice.idleRun")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const run = yield* getRun(threadId, runId);
    if (!run?.userMessageId) return false;
    const messages = yield* projections.getMessagesById(threadId, [run.userMessageId]);
    const opening = messages.get(run.userMessageId);
    return opening !== undefined && idleCompactionOf(opening) !== undefined;
  });

  // RunExecutionService writes the provider roster after the run and node at the same instant.
  const idleBackgroundEvent = Effect.fn("ParentRunNotice.idleBackgroundEvent")(function* (
    event: OrchestrationV2DomainEvent,
    sequence: number,
    occurredAt: IsoDateTime,
  ) {
    if (event.type === "provider-thread.updated") {
      const [end] = yield* sql<{ runId: RunId; stamp: string; completed: string | null }>`
        SELECT json_extract(payload_json, '$.id') AS runId, occurred_at AS stamp,
          json_extract(payload_json, '$.completedAt') AS completed
        FROM orchestration_events
        WHERE aggregate_kind = 'thread' AND stream_id = ${event.threadId}
          AND application_event_version = 2 AND event_type = 'run.updated' AND sequence < ${sequence}
        ORDER BY sequence DESC LIMIT 1
      `;
      return (
        end?.stamp === occurredAt &&
        end.completed !== null &&
        (yield* idleRun(event.threadId, end.runId))
      );
    }
    const runId =
      event.type === "turn-item.updated" ||
      event.type === "subagent.updated" ||
      event.type === "run.background-work-cancelled"
        ? event.payload.runId
        : undefined;
    return !!runId && (yield* idleRun(event.threadId, runId));
  });

  const continuationPending = Effect.fn("ParentRunNotice.continuationPending")(function* (
    run: OrchestrationV2Run,
  ) {
    const continued = yield* sql`
        SELECT 1 FROM orchestration_v2_projection_runs
        WHERE thread_id = ${run.threadId}
          AND json_extract(payload_json, '$.restartContinuationOfRunId') = ${run.id}
        LIMIT 1
      `;
    if (continued.length > 0) return true;
    return yield* orchestrator.restartContinuationPending(run);
  });

  /**
   * The parents that asked for this run with a send. A continuation answers for the runs it
   * continues, so their sends count too. The task route owns a delegated run.
   */
  const noticeParents = Effect.fn("ParentRunNotice.noticeParents")(function* (
    sourceThread: OrchestrationV2AppThread,
    runId: RunId,
  ) {
    if (isProviderNativeSubagentThread(sourceThread)) return [];
    const run = yield* getRun(sourceThread.id, runId);
    if (run === undefined || run.delegatedTaskId !== undefined) return [];
    const runIds: Array<RunId> = [run.id];
    let current = run;
    for (let hops = 0; hops < MAX_CONTINUATION_HOPS; hops += 1) {
      const previousId =
        current.restartContinuationOfRunId ??
        current.usageLimitContinuationOfRunId ??
        current.manualContinuationOfRunId;
      if (previousId === undefined) break;
      const previous = yield* getRun(sourceThread.id, previousId);
      if (previous === undefined || previous.delegatedTaskId !== undefined) break;
      runIds.push(previous.id);
      current = previous;
    }
    const { messages } = yield* projections
      .getThreadRecords(sourceThread.id, ["messages"], {
        messageRoles: ["user"],
        messageRunIds: runIds,
      })
      .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
    // The message that opened the first run is the launch's. Its notice stays opt-in through
    // `notifyOnCompletion`, so only later sends and steers count.
    const firstRun = yield* sql<{ readonly userMessageId: string | null }>`
      SELECT json_extract(payload_json, '$.userMessageId') AS "userMessageId"
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${sourceThread.id}
      ORDER BY ordinal ASC
      LIMIT 1
    `;
    const launchMessageId = firstRun[0]?.userMessageId ?? null;
    const senders = new Set<ThreadId>();
    for (const message of messages) {
      if (message.id === launchMessageId) continue;
      const sender = parentSendSender(message);
      if (sender !== null && sender !== sourceThread.id) senders.add(sender);
    }
    if (senders.size === 0) return [];
    // A cut run hands its request to the continuation, which sends the notice when it ends.
    if (yield* continuationPending(run)) return [];
    const parents: Array<ThreadId> = [];
    for (const sender of senders) {
      const parent = yield* projections.findThread(sender).pipe(Effect.orElseSucceed(() => null));
      if (parent !== null && parent.archivedAt === null && parent.deletedAt === null) {
        parents.push(sender);
      }
    }
    return parents;
  });

  const threadDrained = Effect.fn("ParentRunNotice.threadDrained")(function* (threadId: ThreadId) {
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null) return null;
    if (monitorHoldsWakeCompletion(shell)) return null;
    if (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])) return null;
    // A run can precede its active pointer in the shell. Ignore only a verified idle
    // run at a real drain, and keep the transaction guard for any new work.
    const runs = yield* sql<{ id: RunId; status: string }>`
      SELECT run_id AS id, status FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId}
        AND (status IN ('preparing', 'starting', 'running', 'waiting')
          OR (status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0))
      LIMIT 2
    `;
    if (runs.length > 1 || runs[0]?.status === "queued") return null;
    const idleRunId = runs[0]?.id ?? shell.activeRunId;
    if (shell.activeRunId !== null && idleRunId !== shell.activeRunId) return null;
    if (idleRunId !== null && !(yield* idleRun(threadId, idleRunId))) return null;
    if (shell.latestRunId === null) return { idleRunId };
    const latest = yield* getRun(threadId, shell.latestRunId);
    if (latest !== undefined && (yield* continuationPending(latest))) return null;
    return { idleRunId };
  });

  /**
   * Open thread waits on this thread, made before the run ended, once its runs, its queue and
   * its background work have drained. The creation bound keeps a replay from resolving a wait
   * that was opened after the event.
   */
  const drainedThreadWaits = Effect.fn("ParentRunNotice.drainedThreadWaits")(function* (
    threadId: ThreadId,
    occurredAt: IsoDateTime,
  ) {
    const rows = yield* sql<{
      readonly waitId: string;
      readonly ownerThreadId: string;
      readonly wakeOnResolve: number;
    }>`
      SELECT item_id AS "waitId", thread_id AS "ownerThreadId", wake_on_resolve AS "wakeOnResolve"
      FROM coordinator_wait_items
      WHERE kind = 'thread'
        AND status = 'open'
        AND (target_thread_id = ${threadId}
          OR (target_thread_id IS NULL AND target_key = ${threadId}))
        AND created_at <= ${occurredAt}
      ORDER BY created_at ASC, item_id ASC
    `;
    if (rows.length === 0) return [];
    const drained = yield* threadDrained(threadId);
    if (!drained) return [];
    return rows.map((row): DrainedThreadWait => ({
      idleRunId: drained.idleRunId,
      waitId: row.waitId,
      ownerThreadId: ThreadId.make(row.ownerThreadId),
      wakeOnResolve: row.wakeOnResolve === 1,
    }));
  });

  /**
   * The targets of open thread waits, each with the end of its last work. A restart checks them
   * again, because the bus cursor can already be past the event that drained the target.
   */
  const openWaitTargets = Effect.fn("ParentRunNotice.openWaitTargets")(function* () {
    const candidates = yield* sql<{ id: string; message: string }>`
      SELECT run.run_id AS id, msg.payload_json AS message
      FROM orchestration_v2_projection_runs run
      JOIN orchestration_v2_projection_messages msg
        ON msg.message_id = json_extract(run.payload_json, '$.userMessageId')
      WHERE run.thread_id IN (
        SELECT COALESCE(target_thread_id, target_key) FROM coordinator_wait_items
        WHERE kind = 'thread' AND status = 'open'
      ) AND msg.role = 'user' AND (json_extract(msg.payload_json, '$.idleCompaction') IS NOT NULL
        OR (json_extract(msg.payload_json, '$.createdBy') = 'agent' AND json_extract(msg.payload_json, '$.creationSource') = 'server'))
    `;
    const idleIds: string[] = [];
    for (const row of candidates) {
      if (idleCompactionOf(yield* decodeMessage(row.message)) !== undefined) idleIds.push(row.id);
    }
    const rows = yield* sql<{
      readonly threadId: string;
      readonly endedAt: string | null;
      readonly backgroundEndedAt: string | null;
    }>`
      WITH idle AS (SELECT value AS id FROM json_each(${encodeIds(idleIds)}))
      SELECT target.thread_id AS "threadId", (
        SELECT MAX(run.completed_at) FROM orchestration_v2_projection_runs run
        WHERE run.thread_id = target.thread_id AND run.completed_at IS NOT NULL AND run.run_id NOT IN (SELECT id FROM idle)
      ) AS "endedAt", (
        SELECT event.occurred_at FROM orchestration_events event
        WHERE event.aggregate_kind = 'thread'
          AND event.stream_id = target.thread_id
          AND event.application_event_version = 2
          AND event.event_type IN ${sql.in(BACKGROUND_END_EVENT_TYPES)}
          AND NOT EXISTS (
            SELECT 1 FROM idle WHERE idle.id = json_extract(event.payload_json, '$.runId')
              OR (event.event_type = 'provider-thread.updated' AND idle.id = (
                SELECT CASE WHEN prior.occurred_at = event.occurred_at
                  AND json_extract(prior.payload_json, '$.completedAt') IS NOT NULL
                  THEN json_extract(prior.payload_json, '$.id') END
                FROM orchestration_events prior
                WHERE prior.aggregate_kind = 'thread' AND prior.stream_id = event.stream_id
                  AND prior.application_event_version = 2 AND prior.event_type = 'run.updated'
                  AND prior.sequence < event.sequence ORDER BY prior.sequence DESC LIMIT 1
              ))
          )
        ORDER BY event.sequence DESC
        LIMIT 1
      ) AS "backgroundEndedAt"
      FROM (
        SELECT DISTINCT COALESCE(target_thread_id, target_key) AS thread_id
        FROM coordinator_wait_items
        WHERE kind = 'thread' AND status = 'open'
      ) target
      ORDER BY target.thread_id ASC
    `;
    // Background work can drain after the last run end. A wait made between the two counts.
    return rows.flatMap((row): ReadonlyArray<DrainedWaitTarget> => {
      if (row.endedAt === null) return [];
      const endedAt = Date.parse(row.endedAt);
      const backgroundEndedAt =
        row.backgroundEndedAt === null ? Number.NaN : Date.parse(row.backgroundEndedAt);
      return [
        {
          threadId: ThreadId.make(row.threadId),
          workEndedAt: IsoDateTime.make(
            backgroundEndedAt > endedAt ? row.backgroundEndedAt! : row.endedAt,
          ),
        },
      ];
    });
  });

  return {
    idleRun,
    idleBackgroundEvent,
    noticeParents,
    drainedThreadWaits,
    openWaitTargets,
  } as const;
});
