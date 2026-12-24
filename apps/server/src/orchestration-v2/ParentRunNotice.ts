import {
  CommandId,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  IsoDateTime,
  type MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { promptRefusalItemId } from "./PromptRefusal.ts";

// A restart or a limit continuation runs the same request again under a new run ID.
const MAX_CONTINUATION_HOPS = 16;

// A child can say "starting now" and then work on. An old report must not hide the end of its run.
const REPORT_COVERS_RUN_END_FOR = Duration.minutes(5);

// Only direct MCP sends carry a matching sender and a non-broadcast envelope.
const directMessageSender = (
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
    envelope.relation === "parent_broadcast" ||
    envelope.broadcastId !== undefined ||
    envelope.senderThreadId !== message.senderThreadId
  ) {
    return null;
  }
  return message.senderThreadId;
};

/**
 * The command that stored a `deva_thread_send` message. The two ids share one key, so the event of
 * the send stays findable after the server moves the message and gives it a new `createdAt`.
 */
export const threadSendCommandId = (messageId: MessageId): CommandId =>
  CommandId.make(messageId.replace(/^message:/, "command:"));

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
export const targetHasRunWork = (sql: SqlClient.SqlClient, threadId: ThreadId) => sql`
  EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId}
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
   * True when the child sent this parent a direct message after `askedAt` and shortly before
   * `endedAt`, and the parent still has it. A stored message names no sender run, so the times decide. Equal
   * times and a missing send event give false, because an extra notice loses nothing.
   */
  const reportedTo = Effect.fn("ParentRunNotice.reportedTo")(function* (input: {
    readonly parentId: ThreadId;
    readonly childId: ThreadId;
    readonly askedAt: DateTime.Utc;
    readonly endedAt: DateTime.Utc;
  }) {
    const askedAt = DateTime.formatIso(input.askedAt);
    const coversFrom = DateTime.formatIso(
      DateTime.subtractDuration(input.endedAt, REPORT_COVERS_RUN_END_FOR),
    );
    // A move only makes `created_at` later, so this range holds each report.
    const rows = yield* sql<{ readonly messageId: MessageId }>`
      SELECT message_id AS "messageId"
      FROM orchestration_v2_projection_messages
      WHERE thread_id = ${input.parentId}
        AND created_at > ${askedAt}
        AND role = 'user'
        AND json_extract(payload_json, '$.senderThreadId') = ${input.childId}
    `;
    const messages = yield* projections.getMessagesById(
      input.parentId,
      rows.map((row) => row.messageId),
    );
    for (const message of messages.values()) {
      if (directMessageSender(message) !== input.childId) continue;
      const sent = yield* sql`
        SELECT 1 FROM orchestration_events
        WHERE command_id = ${threadSendCommandId(message.id)}
          AND stream_id = ${input.parentId}
          AND event_type = 'message.updated'
          AND occurred_at > ${askedAt}
          AND occurred_at >= ${coversFrom}
          AND occurred_at <= ${DateTime.formatIso(input.endedAt)}
        LIMIT 1
      `;
      if (sent.length === 0) continue;
      const carrier =
        message.runId === null ? undefined : yield* getRun(input.parentId, message.runId);
      // A run that ended before it started never gave the report to the parent.
      if (carrier?.startedAt === null && carrier.completedAt !== null) continue;
      return true;
    }
    return false;
  });

  /**
   * The parents that asked for this run with a send. A continuation answers for the runs it
   * continues, so their sends count too. The task route owns a delegated run. A completed run
   * leaves out a parent that has the child's recent report on its last message.
   */
  const noticeParents = Effect.fn("ParentRunNotice.noticeParents")(function* (
    sourceThread: OrchestrationV2AppThread,
    runId: RunId,
  ) {
    if (isProviderNativeSubagentThread(sourceThread)) return [];
    const run = yield* getRun(sourceThread.id, runId);
    if (run === undefined || run.delegatedTaskId !== undefined) return [];
    const runs: Array<OrchestrationV2Run> = [run];
    let current = run;
    for (let hops = 0; hops < MAX_CONTINUATION_HOPS; hops += 1) {
      const previousId =
        current.restartContinuationOfRunId ??
        current.usageLimitContinuationOfRunId ??
        current.manualContinuationOfRunId;
      if (previousId === undefined) break;
      const previous = yield* getRun(sourceThread.id, previousId);
      if (previous === undefined || previous.delegatedTaskId !== undefined) break;
      runs.push(previous);
      current = previous;
    }
    const { messages } = yield* projections
      .getThreadRecords(sourceThread.id, ["messages"], {
        messageRoles: ["user"],
        messageRunIds: runs.map((entry) => entry.id),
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
    // The time from which the child can answer the last message of each parent. A queued message
    // waits for its run, and a report on the run before it is no answer.
    const askedAtBySender = new Map<ThreadId, DateTime.Utc>();
    for (const message of messages) {
      if (
        message.id === launchMessageId ||
        message.envelope?.origin !== "inter_thread" ||
        message.envelope.relation !== "parent"
      )
        continue;
      if (run.status === "completed" && message.envelope.notifyOnCompletion === false) continue;
      const sender = directMessageSender(message);
      if (sender === null || sender === sourceThread.id) continue;
      const askedRun = runs.find((entry) => entry.id === message.runId);
      const askedAt = DateTime.max(
        message.createdAt,
        askedRun?.startedAt ?? run.startedAt ?? message.createdAt,
      );
      const earlier = askedAtBySender.get(sender);
      askedAtBySender.set(sender, earlier === undefined ? askedAt : DateTime.max(earlier, askedAt));
    }
    if (askedAtBySender.size === 0) return [];
    // A cut run hands its request to the continuation, which sends the notice when it ends.
    if (yield* continuationPending(run)) return [];
    const parents: Array<ThreadId> = [];
    for (const [sender, askedAt] of askedAtBySender) {
      const parent = yield* projections.findThread(sender).pipe(Effect.orElseSucceed(() => null));
      if (parent === null || parent.archivedAt !== null || parent.deletedAt !== null) continue;
      const reported =
        run.status === "completed" &&
        run.startedAt !== null &&
        run.completedAt !== null &&
        (yield* reportedTo({
          parentId: sender,
          childId: sourceThread.id,
          askedAt,
          endedAt: run.completedAt,
        }).pipe(Effect.orElseSucceed(() => false)));
      if (!reported) parents.push(sender);
    }
    return parents;
  });

  const refusedSend = Effect.fn("ParentRunNotice.refusedSend")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const item = yield* projections.getTurnItem({ threadId, itemId: promptRefusalItemId(runId) });
    if (item?.type !== "error" || item.runId !== runId) return;
    const run = yield* projections.getRun(threadId, runId);
    // As in sendCompletionNotice, launches and delegated tasks own their notifications.
    if (run?.userMessageId == null || run.ordinal === 1 || run.delegatedTaskId !== undefined)
      return;
    const source = yield* projections.findThread(threadId);
    if (
      source === null ||
      isProviderNativeSubagentThread(source) ||
      (yield* continuationPending(run))
    )
      return;
    const message = (yield* projections.getMessagesById(threadId, [run.userMessageId])).get(
      run.userMessageId,
    );
    if (message?.runId !== runId) return;
    const sender = directMessageSender(message);
    if (sender === null || sender === threadId) return;
    const target = yield* projections.findThread(sender);
    if (target?.archivedAt !== null || target.deletedAt !== null) return;
    return { sender, reason: item.failure.message };
  });

  const threadDrained = Effect.fn("ParentRunNotice.threadDrained")(function* (threadId: ThreadId) {
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.activeRunId !== null) return false;
    if (monitorHoldsWakeCompletion(shell)) return false;
    if (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])) return false;
    // A queue held after Stop waits for a person, so it does not hold the wait open.
    const queued = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId}
        AND status = 'queued'
        AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0
      LIMIT 1
    `;
    if (queued.length > 0) return false;
    if (shell.latestRunId === null) return true;
    const latest = yield* getRun(threadId, shell.latestRunId);
    return latest === undefined || !(yield* continuationPending(latest));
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
    if (rows.length === 0 || !(yield* threadDrained(threadId))) return [];
    return rows.map((row): DrainedThreadWait => ({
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
    const rows = yield* sql<{
      readonly threadId: string;
      readonly endedAt: string | null;
      readonly backgroundEndedAt: string | null;
    }>`
      SELECT target.thread_id AS "threadId", (
        SELECT MAX(run.completed_at) FROM orchestration_v2_projection_runs run
        WHERE run.thread_id = target.thread_id AND run.completed_at IS NOT NULL
      ) AS "endedAt", (
        SELECT event.occurred_at FROM orchestration_events event
        WHERE event.aggregate_kind = 'thread'
          AND event.stream_id = target.thread_id
          AND event.application_event_version = 2
          AND event.event_type IN ${sql.in(BACKGROUND_END_EVENT_TYPES)}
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

  return { noticeParents, refusedSend, drainedThreadWaits, openWaitTargets } as const;
});
