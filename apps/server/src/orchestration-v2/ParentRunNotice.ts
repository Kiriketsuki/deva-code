import {
  idleCompactionOf,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Run,
  MessageId,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "./Orchestrator.ts";
import { RETAINED_EVENT_HISTORY } from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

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
export const targetHasRunWork = (sql: SqlClient.SqlClient, threadId: ThreadId) => sql`
  EXISTS (
    SELECT 1 FROM orchestration_v2_projection_runs
    WHERE thread_id = ${threadId}
      AND (status IN ('preparing', 'starting', 'running', 'waiting')
        OR (status = 'queued' AND COALESCE(json_extract(payload_json, '$.queueHeld'), 0) = 0))
  )
`;

const decodeTaskList = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(OrchestrationV2PendingBackgroundTask)),
);

/** The oldest time from which the event store is sure to hold each event. */
const historyStart = (nowMs: number): string =>
  DateTime.formatIso(DateTime.makeUnsafe(nowMs - Duration.toMillis(RETAINED_EVENT_HISTORY)));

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
    if (shell === null || shell.activeRunId !== null) return false;
    if (backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks ?? [])) return false;
    // A live monitor wakes its thread for each line, so a progress wake run ends no work.
    if (monitorHoldsWakeCompletion(shell)) return false;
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

  /** The end of the newest run at or after `since` that did more than compact an idle thread. */
  const lastRunEndSince = Effect.fn("ParentRunNotice.lastRunEndSince")(function* (
    threadId: ThreadId,
    since: string,
  ) {
    const runs = yield* sql<{ readonly completedAt: string; readonly userMessageId: string }>`
      SELECT completed_at AS "completedAt",
        json_extract(payload_json, '$.userMessageId') AS "userMessageId"
      FROM orchestration_v2_projection_runs
      WHERE thread_id = ${threadId} AND completed_at >= ${since} AND status <> 'rolled_back'
      ORDER BY completed_at DESC
    `;
    for (const run of runs) {
      const { messages } = yield* projections
        .getThreadRecords(threadId, ["messages"], {
          messageIds: [MessageId.make(run.userMessageId)],
        })
        .pipe(Effect.orElseSucceed(() => ({ messages: [] })));
      const opening = messages.find((message) => message.id === run.userMessageId);
      if (opening === undefined || idleCompactionOf(opening) === undefined) return run.completedAt;
    }
    return null;
  });

  /**
   * The end of the newest item at or after `since` that held completion while it was active. The
   * projection keeps this time after maintenance deletes the events.
   */
  const lastItemEndSince = Effect.fn("ParentRunNotice.lastItemEndSince")(function* (
    threadId: ThreadId,
    since: string,
    monitorsHold: boolean,
  ) {
    const items = yield* sql<{ readonly itemId: string; readonly completedAt: string }>`
      SELECT turn_item_id AS "itemId", json_extract(payload_json, '$.completedAt') AS "completedAt"
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND type IN ('dynamic_tool', 'subagent', 'command_execution')
        AND json_extract(payload_json, '$.completedAt') >= ${since}
        AND CASE type
          WHEN 'dynamic_tool' THEN json_extract(payload_json, '$.input.persistent') IS NOT 1
          WHEN 'subagent' THEN 1
          ELSE ${monitorsHold ? 1 : 0} AND json_extract(payload_json, '$.monitor') IS 1
        END
      ORDER BY 2 DESC
    `;
    for (const item of items) {
      // A provider can store an ended item again with a new end time.
      const endedBefore = yield* sql`
        SELECT 1 FROM orchestration_events event
        WHERE event.aggregate_kind = 'thread'
          AND event.stream_id = ${threadId}
          AND event.application_event_version = 2
          AND event.event_type = 'turn-item.updated'
          AND event.occurred_at < ${since}
          AND json_extract(event.payload_json, '$.id') = ${item.itemId}
          AND json_extract(event.payload_json, '$.completedAt') IS NOT NULL
        LIMIT 1
      `;
      if (endedBefore.length === 0) return item.completedAt;
    }
    return null;
  });

  /**
   * The newest stored event at or after `since` that took a provider's task list from holding
   * completion to not holding it. A cleared list that held nothing is no such end.
   */
  const lastTaskListEndSince = Effect.fn("ParentRunNotice.lastTaskListEndSince")(function* (
    threadId: ThreadId,
    since: string,
    latestRunBackgroundWake: boolean,
  ) {
    const holds = (json: string | null) =>
      json === null
        ? Effect.succeed(false)
        : decodeTaskList(json).pipe(
            Effect.map(
              (tasks) =>
                backgroundWorkHoldsCompletion(tasks) ||
                monitorHoldsWakeCompletion({
                  latestRunBackgroundWake,
                  pendingBackgroundTasks: [...tasks],
                }),
            ),
            Effect.orElseSucceed(() => false),
          );
    const taskList = sql`json_extract(event.payload_json, '$.pendingBackgroundTasks')`;
    const providerThreadId = sql`json_extract(event.payload_json, '$.id')`;
    const events = yield* sql<{
      readonly sequence: number;
      readonly providerThreadId: string;
      readonly createdAt: string;
      readonly occurredAt: string;
      readonly tasks: string | null;
    }>`
      SELECT event.sequence, ${providerThreadId} AS "providerThreadId",
        json_extract(event.payload_json, '$.createdAt') AS "createdAt",
        event.occurred_at AS "occurredAt", ${taskList} AS "tasks"
      FROM orchestration_events event
      WHERE event.aggregate_kind = 'thread'
        AND event.stream_id = ${threadId}
        AND event.application_event_version = 2
        AND event.event_type = 'provider-thread.updated'
        AND event.occurred_at >= ${since}
      ORDER BY event.sequence ASC
    `;
    // Each event supplies the earlier state for the next one, so only the first event of a
    // provider thread reads the older history.
    const heldBy = new Map<string, boolean>();
    let endedAt: string | null = null;
    for (const event of events) {
      const held = yield* holds(event.tasks);
      let heldBefore = heldBy.get(event.providerThreadId);
      if (heldBefore === undefined && !held) {
        const [before] = yield* sql<{ readonly tasks: string | null }>`
          SELECT ${taskList} AS "tasks"
          FROM orchestration_events event
          WHERE event.aggregate_kind = 'thread'
            AND event.stream_id = ${threadId}
            AND event.application_event_version = 2
            AND event.event_type = 'provider-thread.updated'
            AND event.sequence < ${event.sequence}
            AND ${providerThreadId} = ${event.providerThreadId}
          ORDER BY event.sequence DESC
          LIMIT 1
        `;
        // Maintenance can have deleted the list of an old provider thread, so an end is possible.
        heldBefore =
          before === undefined
            ? event.createdAt <= historyStart(Date.parse(event.occurredAt))
            : yield* holds(before.tasks);
      }
      if (heldBefore === true && !held) endedAt = event.occurredAt;
      heldBy.set(event.providerThreadId, held);
    }
    return endedAt;
  });

  /**
   * True when the store has the first end of a run that the bus has not processed. That event does
   * its own check. The checkpoint stores an ended run again, and such a repeat does not count.
   */
  const runEndStoredAfter = Effect.fn("ParentRunNotice.runEndStoredAfter")(function* (
    threadId: ThreadId,
    sequence: number,
  ) {
    const ended = (alias: string) => {
      const event = sql.literal(alias);
      return sql`${event}.application_event_version = 2
        AND ${event}.aggregate_kind = 'thread'
        AND ${event}.event_type = 'run.updated'
        AND ${event}.stream_id = ${threadId}
        AND json_extract(${event}.payload_json, '$.completedAt') IS NOT NULL`;
    };
    const rows = yield* sql`
      SELECT 1 FROM orchestration_events later
      WHERE ${ended("later")}
        AND later.sequence > ${sequence}
        AND json_extract(later.payload_json, '$.status') <> 'rolled_back'
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_events earlier
          WHERE ${ended("earlier")}
            AND earlier.sequence <= ${sequence}
            AND json_extract(earlier.payload_json, '$.id')
              = json_extract(later.payload_json, '$.id')
        )
      LIMIT 1
    `;
    return rows.length > 0;
  });

  /**
   * Open thread waits on this thread, once its runs, its queue and its background work have
   * drained. A wait needs an end of work after it was made, so a wait on an idle target stays
   * open. `sequence` is the last event that the bus processed, the current one included. Nothing
   * can disprove an end of work before the kept history, so a wait that old resolves too.
   */
  const drainedThreadWaits = Effect.fn("ParentRunNotice.drainedThreadWaits")(function* (
    threadId: ThreadId,
    sequence: number,
  ) {
    const rows = yield* sql<{
      readonly waitId: string;
      readonly ownerThreadId: string;
      readonly wakeOnResolve: number;
      readonly createdAt: string;
    }>`
      SELECT item_id AS "waitId", thread_id AS "ownerThreadId",
        wake_on_resolve AS "wakeOnResolve", created_at AS "createdAt"
      FROM coordinator_wait_items
      WHERE kind = 'thread'
        AND status = 'open'
        AND (target_thread_id = ${threadId}
          OR (target_thread_id IS NULL AND target_key = ${threadId}))
      ORDER BY created_at ASC, item_id ASC
    `;
    const oldest = rows[0];
    if (oldest === undefined || !(yield* threadDrained(threadId))) return [];
    if (yield* runEndStoredAfter(threadId, sequence)) return [];
    const runEnd = yield* lastRunEndSince(threadId, oldest.createdAt);
    const workEnds = [runEnd, historyStart(yield* Clock.currentTimeMillis)];
    const afterRun = rows.find((row) =>
      workEnds.every((end) => end === null || row.createdAt > end),
    );
    // Only a wait newer than the last run end needs the background work.
    if (afterRun !== undefined) {
      const shell = yield* projections
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      const backgroundWake = shell?.latestRunBackgroundWake === true;
      workEnds.push(
        yield* lastItemEndSince(threadId, afterRun.createdAt, backgroundWake),
        yield* lastTaskListEndSince(threadId, afterRun.createdAt, backgroundWake),
      );
    }
    return rows
      .filter((row) => workEnds.some((end) => end !== null && row.createdAt <= end))
      .map((row): DrainedThreadWait => ({
        waitId: row.waitId,
        ownerThreadId: ThreadId.make(row.ownerThreadId),
        wakeOnResolve: row.wakeOnResolve === 1,
      }));
  });

  /**
   * The targets of open thread waits. A restart checks them again, because the bus cursor can
   * already be past the event that drained the target.
   */
  const openWaitTargets = Effect.fn("ParentRunNotice.openWaitTargets")(function* () {
    const rows = yield* sql<{ readonly threadId: string }>`
      SELECT DISTINCT COALESCE(target_thread_id, target_key) AS "threadId"
      FROM coordinator_wait_items
      WHERE kind = 'thread' AND status = 'open'
      ORDER BY 1 ASC
    `;
    return rows.map((row) => ThreadId.make(row.threadId));
  });

  /** The threads that already have a delivery for this run end, by any route. */
  const threadsToldOfRunEnd = Effect.fn("ParentRunNotice.threadsToldOfRunEnd")(function* (
    threadId: ThreadId,
    runId: RunId,
  ) {
    const rows = yield* sql<{ readonly subscriberThreadId: string }>`
      SELECT DISTINCT subscriber_thread_id AS "subscriberThreadId"
      FROM orchestration_v2_event_deliveries
      WHERE source_thread_id = ${threadId}
        AND event_type IN ('thread.run_completed', 'thread.failed')
        AND json_extract(payload_json, '$.runId') = ${runId}
    `;
    return new Set(rows.map((row) => row.subscriberThreadId));
  });

  /**
   * True when an earlier stored event already ended this run. The checkpoint stores it again.
   * Maintenance can delete that earlier event, so a delivery or an old end counts too.
   */
  const runEndedBefore = Effect.fn("ParentRunNotice.runEndedBefore")(function* (
    run: OrchestrationV2Run,
    occurredAt: DateTime.Utc,
    sequence: number,
  ) {
    if (run.completedAt === null) return false;
    const age = DateTime.toEpochMillis(occurredAt) - DateTime.toEpochMillis(run.completedAt);
    if (age >= Duration.toMillis(RETAINED_EVENT_HISTORY)) return true;
    const [previous] = yield* sql<{ readonly completedAt: string | null }>`
      SELECT json_extract(payload_json, '$.completedAt') AS "completedAt"
      FROM orchestration_events
      WHERE application_event_version = 2
        AND aggregate_kind = 'thread'
        AND event_type = 'run.updated'
        AND stream_id = ${run.threadId}
        AND sequence < ${sequence}
        AND json_extract(payload_json, '$.id') = ${run.id}
      ORDER BY sequence DESC
      LIMIT 1
    `;
    if (previous !== undefined && previous.completedAt !== null) return true;
    return (yield* threadsToldOfRunEnd(run.threadId, run.id)).size > 0;
  });

  return {
    noticeParents,
    drainedThreadWaits,
    openWaitTargets,
    runEndedBefore,
    threadsToldOfRunEnd,
  } as const;
});
