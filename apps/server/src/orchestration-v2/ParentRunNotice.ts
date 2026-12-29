import {
  CommandId,
  idleCompactionOf,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  IsoDateTime,
  MessageId,
  type OrchestratorMcpThreadTimelineItem,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  type OrchestrationBusEvent,
  ThreadId,
} from "@deva/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import {
  SUBAGENT_RESULT_TURN_ITEM_TYPES,
  subagentResultForRun,
  subagentStopNotice,
} from "@deva/provider-core/server/subagentProjection";
import { formatThreadLink } from "@deva/shared/threadLinks";
import * as Option from "effect/Option";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { ServerSettingsService } from "../serverSettings.ts";
import { fallbackChain } from "./QuotaRerouteService.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { promptRefusalItemId } from "./PromptRefusal.ts";

// A restart or a limit continuation runs the same request again under a new run ID.
const MAX_CONTINUATION_HOPS = 16;

export const RESULT_QUIET_PERIOD = Duration.minutes(3);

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

/** The message that a batch command of the event bus stores. The two ids share one digest. */
export const busWakeMessageId = (batchCommandId: string): MessageId =>
  MessageId.make(batchCommandId.replace(/^server:/, "message:"));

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
  readonly createdAt: string;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;

  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
  const environmentId = Option.isSome(identity) ? yield* identity.value.getEnvironmentId : null;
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
   * The last direct message that the child sent this parent after `askedAt` and shortly before
   * `endedAt`, and that the parent still has. A stored message names no sender run, so the times
   * decide. Equal times and an unknown send time do not count, because an extra notice loses nothing.
   */
  const lastReportTo = Effect.fn("ParentRunNotice.lastReportTo")(function* (input: {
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
    let last: { message: OrchestrationV2ConversationMessage; at: string } | undefined;
    for (const message of messages.values()) {
      if (directMessageSender(message) !== input.childId) continue;
      // Maintenance removes the event after a day. The receipt of the same command stays.
      const [sent] = yield* sql<{ readonly at: string }>`
        SELECT sent_at AS "at" FROM (
          SELECT occurred_at AS sent_at FROM orchestration_events
          WHERE command_id = ${threadSendCommandId(message.id)}
            AND stream_id = ${input.parentId}
            AND event_type = 'message.updated'
          UNION ALL
          SELECT accepted_at FROM orchestration_command_receipts
          WHERE command_id = ${threadSendCommandId(message.id)} AND status = 'accepted'
        )
        WHERE sent_at > ${askedAt}
          AND sent_at >= ${coversFrom}
          AND sent_at <= ${DateTime.formatIso(input.endedAt)}
        LIMIT 1
      `;
      if (sent === undefined || (last !== undefined && last.at > sent.at)) continue;
      const carrier =
        message.runId === null ? undefined : yield* getRun(input.parentId, message.runId);
      // A run that ended before it started never gave the report to the parent.
      if (carrier?.startedAt === null && carrier.completedAt !== null) continue;
      last = { message, at: sent.at };
    }
    return last;
  });

  /** The run and the runs that it continues, newest first, with their user messages. */
  const requestOf = Effect.fn("ParentRunNotice.requestOf")(function* (run: OrchestrationV2Run) {
    const runs: Array<OrchestrationV2Run> = [run];
    let current = run;
    for (let hops = 0; hops < MAX_CONTINUATION_HOPS; hops += 1) {
      const previousId =
        current.restartContinuationOfRunId ??
        current.usageLimitContinuationOfRunId ??
        current.manualContinuationOfRunId;
      if (previousId === undefined) break;
      const previous = yield* getRun(run.threadId, previousId);
      if (previous === undefined || previous.delegatedTaskId !== undefined) break;
      runs.push(previous);
      current = previous;
    }
    const { messages } = yield* projections
      .getThreadRecords(run.threadId, ["messages"], {
        messageRoles: ["user"],
        messageRunIds: runs.map((entry) => entry.id),
      })
      .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
    // The time from which the child can answer a message. A queued message waits for its run, and
    // a report on the run before it is no answer.
    const askedAt = (message: OrchestrationV2ConversationMessage) =>
      DateTime.max(
        message.createdAt,
        runs.find((entry) => entry.id === message.runId)?.startedAt ??
          run.startedAt ??
          message.createdAt,
      );
    return { runs, messages, askedAt };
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
    const { messages, askedAt: askedAtOf } = yield* requestOf(run);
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
    // The time from which the child can answer the last message of each parent.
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
      const askedAt = askedAtOf(message);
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
        (yield* lastReportTo({
          parentId: sender,
          childId: sourceThread.id,
          askedAt,
          endedAt: run.completedAt,
        }).pipe(Effect.orElseSucceed(() => undefined))) !== undefined;
      if (!reported) parents.push(sender);
    }
    return parents;
  });

  /** True when a run that read this message completed, or a continuation of the cut run did. */
  const messageUsed = Effect.fn("ParentRunNotice.messageUsed")(function* (
    { createdAt, id, runId, threadId }: OrchestrationV2ConversationMessage,
    sentAfter: DateTime.Utc,
  ) {
    // A provider can hold a steered message back. The server then gives it to a later run.
    if (runId === null || (yield* orchestrator.hasUnreadSteer(threadId, id))) return false;
    let run = yield* projections.getRun(threadId, runId);
    // An edit replaces the text, and a move hides that. The receipt names no message, so all count.
    const takenAt = DateTime.max(createdAt, run?.startedAt ?? createdAt);
    const edits = yield* sql`
      SELECT 1 FROM orchestration_command_receipts
      WHERE aggregate_kind = 'thread' AND aggregate_id = ${threadId}
        AND command_type = 'queued-run.edit' AND status = 'accepted'
        AND accepted_at BETWEEN ${DateTime.formatIso(sentAfter)} AND ${DateTime.formatIso(takenAt)}
      LIMIT 1
    `;
    if (edits.length > 0) return false;
    for (let hops = 0; hops <= MAX_CONTINUATION_HOPS; hops += 1) {
      if (run === undefined || run.completedAt === null) return false;
      if (run.status === "completed") return true;
      const [next] = yield* sql<{ readonly runId: RunId }>`
        SELECT run_id AS "runId" FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId} AND ${run.id} IN (
          json_extract(payload_json, '$.restartContinuationOfRunId'),
          json_extract(payload_json, '$.usageLimitContinuationOfRunId'),
          json_extract(payload_json, '$.manualContinuationOfRunId')
        )
        ORDER BY ordinal DESC
        LIMIT 1
      `;
      if (next === undefined) return false;
      run = yield* projections.getRun(threadId, next.runId);
    }
    return false;
  });

  /**
   * True when a completed run of this parent got the end notice of the child run, or the last
   * report on it. The result of a run that a person started is for that person, so it gives false.
   */
  const parentUsedResult = Effect.fn("ParentRunNotice.parentUsedResult")(
    function* (parentId: ThreadId, childId: ThreadId, runId: RunId) {
      const run = yield* projections.getRun(childId, runId);
      if (run === undefined || run.completedAt === null || run.status === "rolled_back")
        return false;
      const { runs, messages, askedAt } = yield* requestOf(run);
      const openings = messages.filter(({ id }) =>
        runs.some((entry) => entry.userMessageId === id),
      );
      const byPerson = openings.some((sent) => sent.createdBy === "user" && !sent.scheduledTaskId);
      if (openings.length === 0 || byPerson) return false;
      const notices = yield* sql<{ readonly batchCommandId: string }>`
        SELECT batch_command_id AS "batchCommandId"
        FROM orchestration_v2_event_deliveries
        WHERE source_thread_id = ${childId}
          AND subscriber_thread_id = ${parentId}
          AND event_type IN ('thread.run_completed', 'thread.failed')
          AND status = 'dispatched' AND bus_event_id NOT LIKE 'quota:%' AND bus_event_id NOT LIKE 'reply:%'
          AND json_extract(payload_json, '$.runId') = ${run.id}
      `;
      const wakes = yield* projections.getMessagesById(
        parentId,
        notices.map((notice) => busWakeMessageId(notice.batchCommandId)),
      );
      const sentAfter = DateTime.subtractDuration(run.completedAt, REPORT_COVERS_RUN_END_FOR);
      for (const wake of wakes.values()) {
        if (yield* messageUsed(wake, sentAfter)) return true;
      }
      if (run.status !== "completed" || run.startedAt === null) return false;
      const asked = messages.filter((message) => directMessageSender(message) === parentId);
      const report = yield* lastReportTo({
        parentId,
        childId,
        askedAt: asked
          .map(askedAt)
          .reduce((a, b) => DateTime.max(a, b), runs.at(-1)?.startedAt ?? run.startedAt),
        endedAt: run.completedAt,
      });
      return report !== undefined && (yield* messageUsed(report.message, sentAfter));
    },
    // One snapshot for all reads. The server can move an unread message between two of them.
    (effect) => sql.withTransaction(effect).pipe(NodeSqliteClient.readOnly),
  );

  /** The children of this parent that can still settle. */
  const openChildren = Effect.fn("ParentRunNotice.openChildren")(function* (
    parentId: ThreadId,
    since?: string,
  ) {
    // The parent expression matches the index of migration 168.
    const parent = sql`(CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.hierarchyParentThreadId') END)`;
    const rows = yield* sql<{ readonly threadId: ThreadId }>`
      SELECT thread_id AS "threadId"
      FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL
        AND ${parent} IS NOT NULL AND ${parent} = ${parentId}
        AND ((archived_at IS NULL AND json_extract(payload_json, '$.settledOverride') IS NOT 'settled')
          OR archived_at >= ${since ?? null} OR json_extract(payload_json, '$.settledAt') >= ${since ?? null})
    `;
    return rows.map((row) => row.threadId);
  });

  /** True when another open thread works in this folder. */
  const sharesFolder = Effect.fn("ParentRunNotice.sharesFolder")(function* (
    threadId: ThreadId,
    folder: string,
  ) {
    // The expression matches the index on the work folder.
    const rows = yield* sql`
      SELECT 1 FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id <> ${threadId}
        AND (CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END) = ${folder}
        AND json_extract(payload_json, '$.settledOverride') IS NOT 'settled'
      LIMIT 1
    `;
    return rows.length > 0;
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
      readonly createdAt: string;
    }>`
      SELECT item_id AS "waitId", thread_id AS "ownerThreadId", wake_on_resolve AS "wakeOnResolve", created_at AS "createdAt"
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
      createdAt: row.createdAt,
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

  const resultOwner = Effect.fn("ParentRunNotice.resultOwner")(function* (childId: ThreadId) {
    const [row] = yield* sql<{ parent: ThreadId; pending: number; ended: string }>`
      SELECT parent_id AS parent, pending, ended_at AS ended FROM orchestration_v2_child_results WHERE child_id = ${childId}
    `;
    return row;
  });

  const quotaPending = Effect.fn("ParentRunNotice.quotaPending")(function* (
    id: ThreadId,
    now: DateTime.Utc,
  ) {
    const prefs = Option.isSome(settings) ? yield* settings.value.getSettings : undefined;
    const autoResume = prefs?.autoResumeLimitedThreads ?? false;
    const [candidate] = yield* projections.getLimitRecoveryCandidates({
      threadId: id,
      now,
      includeFallbacks: true,
      includePendingResumes: true,
      autoResume,
      snooze: prefs?.snoozeLimitedThreads ?? false,
    });
    if (!candidate || candidate.priority === "hold") return false;
    if (limitRecoveryCommand(candidate, autoResume, DateTime.toEpochMillis(now)) !== null)
      return true;
    // Give the recovery worker one quiet period to choose a fallback, even without a reset time.
    const chain = prefs && candidate.thread && fallbackChain(prefs, candidate.thread);
    return (
      !!chain &&
      chain.mode !== "off" &&
      !candidate.fallbackHandled &&
      DateTime.isGreaterThan(
        candidate.latestRunCompletedAt ?? candidate.updatedAt,
        DateTime.subtractDuration(now, RESULT_QUIET_PERIOD),
      )
    );
  });

  // A read result cannot wake its parent. Still visit the worker itself and its descendants
  // in case work continues, and count deliveries that the bus has already reserved.
  const hasWork = Effect.fn("ParentRunNotice.hasWork")(function* (
    root: ThreadId,
    now: DateTime.Utc,
    since?: string,
  ) {
    const remaining = [root];
    const seen = new Set<ThreadId>();
    for (const id of remaining) {
      if (seen.has(id)) continue;
      seen.add(id);
      // A worker can finish between a direct send and the child's own run end.
      if (since && id !== root) {
        const ended = yield* sql`
          SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id = ${id} AND completed_at >= ${since} LIMIT 1
        `;
        if (ended.length) return true;
      }
      const busy = yield* sql`
        SELECT 1 WHERE ${targetHasRunWork(sql, id)} OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_subagents WHERE thread_id = ${id}
            AND completion_delivery_state IN ('claimed','pending')
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_event_deliveries
          WHERE subscriber_thread_id = ${id} AND status = 'pending' AND result_rejections < 3
        ) OR EXISTS (
          SELECT 1 FROM orchestration_v2_child_results
          WHERE parent_id = ${id} AND pending = 1 AND acknowledged = 0
        )
      `;
      if (busy.length > 0) return true;
      const shell = yield* projections.getThreadShell(id);
      if (shell === null) continue;
      if (
        shell.activeRunId !== null ||
        shell.pendingRuntimeRequest !== null ||
        backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? []) ||
        (shell.runningSubagentCount ?? 0) > 0 ||
        (shell.limitRecovery?.autoResume && shell.limitRecovery.runId === shell.latestRunId) ||
        (shell.lastErrorClass === "usage_limit" && (yield* quotaPending(id, now)))
      )
        return true;
      if (shell.latestRunId !== null) {
        const latest = yield* projections.getRun(id, shell.latestRunId);
        if (latest && (yield* continuationPending(latest))) return true;
      }
      remaining.push(...(yield* openChildren(id, since)));
    }
    return false;
  });

  // A passive wait can last forever. Tell the parent why the child has paused.
  const pauses = Effect.fn("ParentRunNotice.pauses")(function* (
    child: ThreadId,
    thread: OrchestrationV2AppThread,
    now: DateTime.Utc,
  ) {
    const reasons = yield* sql<{ reason: string }>`
      SELECT 'Waiting for ' || label AS reason FROM coordinator_wait_items
        WHERE thread_id = ${child} AND status = 'open'
      UNION ALL SELECT 'Scheduled: ' || title FROM scheduled_tasks
        WHERE thread_id = ${child} AND enabled = 1
      UNION ALL SELECT 'Queue on hold' WHERE EXISTS (
        SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ${child}
        AND status = 'queued' AND json_extract(payload_json, '$.queueHeld') = 1)
      LIMIT 3
    `;
    const labels = reasons.map(({ reason }) => reason.slice(0, 160));
    if (thread.snoozedUntil && DateTime.isGreaterThan(thread.snoozedUntil, now))
      labels.push(`Snoozed until ${DateTime.formatIso(thread.snoozedUntil)}`);
    return labels;
  });

  const readyResults = Effect.fn("ParentRunNotice.readyResults")(function* (
    now: DateTime.Utc,
    immediate?: { child: ThreadId; runId: RunId },
  ) {
    // Unary + removes the TEXT affinity on the right. Without it SQLite scans the entire
    // hierarchy expression index for every child instead of seeking to one parent's workers.
    const candidates = yield* sql<{
      child: ThreadId;
      parent: ThreadId;
      runId: RunId;
      ended: string;
    }>`
      SELECT child_id AS child, parent_id AS parent, run_id AS "runId", ended_at AS ended
      FROM orchestration_v2_child_results AS result
      WHERE pending = 1 AND ${
        immediate
          ? sql`child_id = ${immediate.child} AND run_id = ${immediate.runId}`
          : sql`(next_sweep = 1 OR ended_at <= ${DateTime.formatIso(DateTime.subtractDuration(now, RESULT_QUIET_PERIOD))})`
      }
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = result.child_id
            AND status IN ('preparing','starting','running','waiting')
        )
        AND (${immediate ? 1 : 0} OR EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id = result.run_id AND status = 'failed'
        ) OR (NOT EXISTS (
          SELECT 1 FROM orchestration_v2_child_results
          WHERE parent_id = result.child_id AND pending = 1 AND acknowledged = 0
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads AS worker
          WHERE worker.deleted_at IS NULL AND worker.archived_at IS NULL
            AND (CASE WHEN json_valid(worker.payload_json) THEN json_extract(worker.payload_json, '$.hierarchyParentThreadId') END) = +result.child_id
            AND json_extract(worker.payload_json, '$.settledOverride') IS NOT 'settled'
            AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = worker.thread_id
                AND status IN ('preparing','starting','running','waiting')
            )
        )))
      ORDER BY ended_at
    `;
    const ready: Array<{
      parent: ThreadId;
      event: Extract<OrchestrationBusEvent, { type: "thread.run_completed" | "thread.failed" }>;
      silent: boolean;
      reported: boolean;
      progress: boolean;
      interim: boolean;
    }> = [];
    const inspect = Effect.fn("ParentRunNotice.inspect")(function* ({
      child,
      parent,
      runId,
      ended,
    }: (typeof candidates)[number]) {
      const run = yield* projections.getRun(child, runId);
      const source = yield* projections.findThread(child);
      const target = yield* projections.findThread(parent);
      if (
        !run ||
        run.completedAt === null ||
        (run.status !== "completed" &&
          run.status !== "failed" &&
          run.status !== "cancelled" &&
          run.status !== "interrupted") ||
        source?.hierarchyParentThreadId !== parent ||
        source.archivedAt !== null ||
        source.deletedAt !== null ||
        target?.archivedAt !== null ||
        target.deletedAt !== null
      ) {
        yield* sql`DELETE FROM orchestration_v2_child_results WHERE child_id = ${child} AND run_id = ${runId}`;
        return;
      }
      const recovery = source.limitRecovery;
      // A short pause can clear before a person could help. Give reroutes the first quiet period.
      const pauseUntil =
        !immediate &&
        run.status === "failed" &&
        recovery?.autoResume &&
        recovery.runId === runId &&
        !recovery.quotaReturnedAt &&
        Date.parse(recovery.resetAt) - Date.parse(ended) >= 10 * 60_000 &&
        Date.parse(recovery.resetAt) >
          DateTime.toEpochMillis(now) + Duration.toMillis(RESULT_QUIET_PERIOD)
          ? recovery.resetAt
          : undefined;
      const interim = yield* hasWork(child, now);
      if (interim && !pauseUntil) {
        if (!immediate || run.status !== "completed" || (yield* continuationPending(run))) return;
      }
      const { runs, messages, askedAt } = yield* requestOf(run);
      // Only the original opener can silence a result. A steer can ask for an answer.
      const opener = messages.find((message) => message.id === runs.at(-1)?.userMessageId);
      const personSteered = messages.some(
        (message) =>
          message.createdBy === "user" &&
          !message.scheduledTaskId &&
          !runs.some((entry) => entry.userMessageId === message.id),
      );
      const sends = messages.filter((message) => directMessageSender(message) === parent);
      const requests = sends.filter(
        (message) =>
          message.envelope?.origin === "inter_thread" &&
          message.envelope.notifyOnCompletion !== false,
      );
      const since = requests
        .map(askedAt)
        .reduce((a, b) => DateTime.max(a, b), runs.at(-1)?.startedAt ?? run.requestedAt);
      const report =
        run.status === "completed"
          ? yield* lastReportTo({
              childId: child,
              parentId: parent,
              askedAt: since,
              endedAt: run.completedAt,
            })
          : undefined;
      if (immediate && !report) {
        if (!requests.length) return;
        // An initial launch can hand work to builders. A later question still deserves an
        // immediate answer while those builders run, without resolving the final wait.
        const followUp = requests.some(
          (request) =>
            !runs.some((entry) => entry.ordinal === 1 && entry.userMessageId === request.id),
        );
        if (!followUp && (interim || (yield* pauses(child, source, now)).length)) return;
        if (!followUp && run.ordinal === 1) {
          // Batch launches behind an active parent. Its turn may end before the
          // next sweep, so remember the decision on the result itself.
          const deferred = yield* sql`
            UPDATE orchestration_v2_child_results SET next_sweep = 1
            WHERE child_id = ${child} AND run_id = ${runId} AND parent_id = ${parent}
              AND pending = 1 AND (next_sweep = 1 OR ${targetHasRunWork(sql, parent)})
            RETURNING child_id
          `;
          if (deferred.length) return;
        }
      }
      const steered = personSteered || requests.some((request) => request !== opener);
      const silent =
        !steered &&
        opener !== undefined &&
        (idleCompactionOf(opener) !== undefined ||
          (opener.envelope?.origin === "inter_thread" &&
            (opener.envelope.relation === "parent_broadcast" ||
              (run.status === "completed" &&
                opener.envelope.notifyOnCompletion === false &&
                directMessageSender(opener) === parent))));
      const base = {
        sourceThreadId: child,
        runId,
        occurredAt: IsoDateTime.make(ended),
        busEventId: `${pauseUntil ? "quota" : interim ? "reply" : "result"}:${runId}`,
        projectId: source.projectId,
      };
      const event: OrchestrationBusEvent =
        run.status === "failed"
          ? { ...base, type: "thread.failed", ...(pauseUntil ? { reason: pauseUntil } : {}) }
          : { ...base, type: "thread.run_completed", status: run.status };
      const progress = report
        ? interim || (yield* hasWork(child, now, report.at))
        : interim && !silent && !pauseUntil;
      ready.push({ parent, event, silent, reported: report !== undefined, interim, progress });
    });
    for (const candidate of candidates) {
      yield* inspect(candidate).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not check a child result", { child: candidate.child, cause }),
        ),
      );
    }
    return ready;
  });

  const resultRecords = (child: ThreadId, runId: RunId) =>
    projections.getThreadRecords(child, ["messages", "turnItems"], {
      messageRoles: ["assistant"],
      messageRunIds: [runId],
      turnItemRunIds: [runId],
      turnItemTypes: SUBAGENT_RESULT_TURN_ITEM_TYPES,
    });
  const acknowledgeRead = Effect.fn("ParentRunNotice.acknowledgeRead")(
    function* (
      parent: ThreadId,
      child: ThreadId,
      items: ReadonlyArray<
        Pick<
          OrchestratorMcpThreadTimelineItem,
          "sourceThreadId" | "itemId" | "messageId" | "text" | "textTruncated" | "type" | "runId"
        >
      >,
    ) {
      const [row] = yield* sql<{ runId: RunId }>`
      SELECT run_id AS runId FROM orchestration_v2_child_results
      WHERE child_id = ${child} AND parent_id = ${parent} AND pending = 1 AND acknowledged = 0
    `;
      if (!row) return;
      const shown = items.filter(
        (item) =>
          item.sourceThreadId === child &&
          item.runId === row.runId &&
          item.text &&
          !item.textTruncated,
      );
      if (!shown.length) return;
      const run = yield* projections.getRun(child, row.runId);
      if (!run) return;
      const records = yield* resultRecords(child, run.id);
      const result = subagentResultForRun({ ...records, providerTurns: [] }, run);
      const notice = subagentStopNotice(records, run);
      if (notice && !shown.some((item) => item.itemId === notice.id)) return;
      if (
        !shown.some(
          (item) =>
            item.itemId === result.turnItemId ||
            (result.messageId !== null &&
              item.type === "assistant_message" &&
              item.messageId === result.messageId),
        )
      )
        return;
      const progress = yield* hasWork(child, yield* DateTime.now);
      yield* sql`UPDATE orchestration_v2_child_results
        SET progress_run_id = CASE WHEN ${progress ? 1 : 0} THEN run_id ELSE progress_run_id END,
            acknowledged = CASE WHEN ${progress ? 1 : 0} OR progress_run_id = run_id THEN 0 ELSE 1 END
      WHERE child_id = ${child} AND parent_id = ${parent} AND run_id = ${run.id} AND pending = 1
        AND acknowledged = 0`;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not acknowledge child result", { cause }),
    ),
  );

  const resultText = Effect.fn("ParentRunNotice.resultText")(function* (
    event: Extract<OrchestrationBusEvent, { type: "thread.run_completed" | "thread.failed" }>,
  ) {
    const { sourceThreadId: child, runId } = event;
    const run = yield* projections.getRun(child, runId);
    const thread = yield* projections.findThread(child);
    if (!run || !thread) return;
    const link = formatThreadLink({ environmentId, threadId: child }, thread.title);
    if (event.busEventId.startsWith("rest:")) {
      return {
        summary: `${thread.title} is now idle.`,
        heading: `${link} is now idle.`,
        answer: "",
      };
    }
    if (event.type === "thread.failed" && event.busEventId.startsWith("quota:") && event.reason) {
      return {
        summary: `${thread.title} paused for quota.`,
        heading: `${link} paused for quota.`,
        answer: `Automatic resume is on. Quota resets at ${event.reason}.`,
      };
    }
    const records = yield* resultRecords(child, runId);
    const answer =
      records.messages.length || records.turnItems.length
        ? subagentResultForRun({ ...records, providerTurns: [] }, run).text.trim()
        : "No final answer.";
    const status = event.busEventId.startsWith("reply:")
      ? "replied"
      : run.status === "interrupted" || run.status === "cancelled"
        ? "stopped"
        : run.status;
    const reasons = yield* pauses(child, thread, yield* DateTime.now);
    if (run.status === "failed") {
      const shell = yield* projections.getThreadShell(child);
      if (shell?.lastErrorClass === "usage_limit" && shell.usageLimitResetAt)
        reasons.push(`Quota resets at ${shell.usageLimitResetAt}`);
    }
    const preview =
      answer.length <= 1600
        ? answer
        : `${answer.slice(0, 1600).replace(/[\uD800-\uDBFF]$/u, "")}… (Open the child for the full answer.)`;
    return {
      summary: `${thread.title} ${status}.`,
      heading: [`${link} ${status}.`, ...reasons].join("\n"),
      answer: preview,
    };
  });

  return {
    noticeParents,
    resultOwner,
    readyResults,
    resultText,
    acknowledgeRead,
    parentUsedResult,
    openChildren,
    sharesFolder,
    refusedSend,
    drainedThreadWaits,
    openWaitTargets,
  } as const;
});
