import {
  idleCompactionOf,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2Run,
  ThreadPullRequestLink,
  MessageId,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import {
  backgroundWorkHoldsCompletion,
  derivePendingBackgroundWork,
  monitorHoldsWakeCompletion,
  turnItemUpdateCanEndBackgroundWork,
} from "@deva/shared/orchestrationV2PendingBackgroundWork";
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

/** The tasks that a pull request watch keeps pending. A link without a watch keeps none. */
const pullRequestWatchTasksOf = (link: ThreadPullRequestLink) =>
  derivePendingBackgroundWork({
    latestRun: null,
    providerThreads: [],
    turnItems: [],
    pullRequests: [link],
  });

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
    case "thread.pull-request-link-updated":
      return !backgroundWorkHoldsCompletion(pullRequestWatchTasksOf(event.payload));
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

/** The stored event types that show background work start, change and end. */
const BACKGROUND_WORK_EVENT_TYPES = [
  "turn-item.updated",
  "subagent.updated",
  "provider-thread.updated",
  "thread.pull-request-link-updated",
] as const;

/** The parts of a stored background work event that say whether its work holds completion. */
const BackgroundWorkState = Schema.Struct({
  type: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
  monitor: Schema.NullOr(Schema.Boolean),
  persistent: Schema.NullOr(Schema.Unknown),
  tasks: Schema.NullOr(Schema.Array(OrchestrationV2PendingBackgroundTask)),
  link: Schema.NullOr(ThreadPullRequestLink),
  /** When the provider thread or the link first existed. */
  createdAt: Schema.NullOr(Schema.String),
});
const decodeBackgroundWorkState = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BackgroundWorkState),
);

const backgroundWorkStateColumns = (sql: SqlClient.SqlClient, alias: string) => {
  const payload = sql.literal(`${alias}.payload_json`);
  return sql`json_object(
    'type', json_extract(${payload}, '$.type'),
    'status', json_extract(${payload}, '$.status'),
    'monitor', json(${payload} -> '$.monitor'),
    'persistent', json(${payload} -> '$.input.persistent'),
    'tasks', json(${payload} -> '$.pendingBackgroundTasks'),
    'link', CASE WHEN ${sql.literal(`${alias}.event_type`)} = 'thread.pull-request-link-updated'
      THEN json(${payload}) END,
    'createdAt', COALESCE(
      json_extract(${payload}, '$.createdAt'), json_extract(${payload}, '$.linkedAt')
    )
  )`;
};

/** The tasks that one stored state keeps pending. It mirrors `derivePendingBackgroundWork`. */
const pendingTasksOf = (
  state: typeof BackgroundWorkState.Type,
): ReadonlyArray<OrchestrationV2PendingBackgroundTask> => {
  if (state.link !== null) return pullRequestWatchTasksOf(state.link);
  if (state.status === null || state.tasks !== null) return state.tasks ?? [];
  const active =
    state.status === "pending" || state.status === "running" || state.status === "waiting";
  if (!active || state.persistent === true) return [];
  switch (state.type) {
    case "command_execution":
      return [{ taskId: "item", kind: state.monitor === true ? "monitor" : "command" }];
    case "dynamic_tool":
      return [{ taskId: "item", kind: "background_task" }];
    // A subagent record has no type.
    case "subagent":
    case null:
      return [{ taskId: "item", kind: "subagent" }];
    default:
      return [];
  }
};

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
   * The newest stored event at or after `since` that took work from holding completion to not
   * holding it. A repeated event and a cleared list that held nothing are no such end. The
   * `through` bound leaves events that the bus has not processed to their own check.
   */
  const lastBackgroundEndSince = Effect.fn("ParentRunNotice.lastBackgroundEndSince")(function* (
    threadId: ThreadId,
    since: string,
    through: number,
  ) {
    const shell = yield* projections
      .getThreadShell(threadId)
      .pipe(Effect.orElseSucceed(() => null));
    const holds = (state: typeof BackgroundWorkState.Type) => {
      const tasks = pendingTasksOf(state);
      return (
        backgroundWorkHoldsCompletion(tasks) ||
        monitorHoldsWakeCompletion({
          latestRunBackgroundWake: shell?.latestRunBackgroundWake,
          pendingBackgroundTasks: [...tasks],
        })
      );
    };
    // An ended item says by its kind if it held completion while it was active.
    const heldWhileActive = (state: typeof BackgroundWorkState.Type) =>
      holds({ ...state, status: "running" });
    // Maintenance can delete the start of old work. An ended item of a kind that holds completion
    // still proves its end. So does a task list or a watch that is older than the wait.
    const heldBeforeHistory = (state: typeof BackgroundWorkState.Type) => {
      if (state.createdAt === null) return heldWhileActive(state);
      const watched = state.link === null || (state.link.watch ?? state.link.endedWatch);
      return watched !== undefined && state.createdAt <= since;
    };
    // A pull request link has no ID, so its URL names it.
    const entityId = sql`COALESCE(
      json_extract(event.payload_json, '$.id'), json_extract(event.payload_json, '$.url')
    )`;
    // The item types that can hold completion. Text, checkpoint and compaction items never do.
    const events = yield* sql<{
      readonly sequence: number;
      readonly eventType: string;
      readonly entityId: string;
      readonly occurredAt: string;
      readonly state: string;
    }>`
      SELECT event.sequence, event.event_type AS "eventType",
        ${entityId} AS "entityId",
        event.occurred_at AS "occurredAt",
        ${backgroundWorkStateColumns(sql, "event")} AS "state"
      FROM orchestration_events event
      WHERE event.aggregate_kind = 'thread'
        AND event.stream_id = ${threadId}
        AND event.application_event_version = 2
        AND event.sequence <= ${through}
        AND event.event_type IN ${sql.in(BACKGROUND_WORK_EVENT_TYPES)}
        AND event.occurred_at >= ${since}
        AND (event.event_type <> 'turn-item.updated'
          OR json_extract(event.payload_json, '$.type')
            IN ('command_execution', 'dynamic_tool', 'subagent'))
      ORDER BY event.sequence ASC
    `;
    // Each event supplies the earlier state for the next one, so only the first event of an
    // entity reads the older history.
    const heldByEntity = new Map<string, boolean>();
    let endedAt: string | null = null;
    for (const event of events) {
      const state = yield* decodeBackgroundWorkState(event.state).pipe(
        Effect.orElseSucceed(() => null),
      );
      if (state === null) continue;
      const key = `${event.eventType}:${event.entityId}`;
      const held = holds(state);
      let heldBefore = heldByEntity.get(key);
      if (
        heldBefore === undefined &&
        !held &&
        (state.createdAt !== null || heldWhileActive(state))
      ) {
        const [before] = yield* sql<{ readonly state: string }>`
          SELECT ${backgroundWorkStateColumns(sql, "event")} AS "state"
          FROM orchestration_events event
          WHERE event.aggregate_kind = 'thread'
            AND event.stream_id = ${threadId}
            AND event.application_event_version = 2
            AND event.event_type = ${event.eventType}
            AND event.sequence < ${event.sequence}
            AND ${entityId} = ${event.entityId}
          ORDER BY event.sequence DESC
          LIMIT 1
        `;
        heldBefore =
          before === undefined
            ? heldBeforeHistory(state)
            : yield* decodeBackgroundWorkState(before.state).pipe(
                Effect.map(holds),
                Effect.orElseSucceed(() => false),
              );
      }
      if (heldBefore === true && !held) endedAt = event.occurredAt;
      heldByEntity.set(key, held);
    }
    return endedAt;
  });

  /** True when a run end is stored that the bus has not processed. Its own check comes later. */
  const runEndStoredAfter = Effect.fn("ParentRunNotice.runEndStoredAfter")(function* (
    threadId: ThreadId,
    sequence: number,
  ) {
    const rows = yield* sql`
      SELECT 1 FROM orchestration_events
      WHERE application_event_version = 2
        AND aggregate_kind = 'thread'
        AND event_type = 'run.updated'
        AND stream_id = ${threadId}
        AND sequence > ${sequence}
        AND json_extract(payload_json, '$.completedAt') IS NOT NULL
        AND json_extract(payload_json, '$.status') <> 'rolled_back'
      LIMIT 1
    `;
    return rows.length > 0;
  });

  /**
   * Open thread waits on this thread, once its runs, its queue and its background work have
   * drained. A wait needs an end of work after it was made, so a wait on an idle target stays
   * open. `sequence` is the last event that the bus processed, the current one included.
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
    const afterRun = rows.find((row) => runEnd === null || row.createdAt > runEnd);
    // Only a wait newer than the last run end needs the event history.
    const backgroundEnd =
      afterRun === undefined
        ? null
        : yield* lastBackgroundEndSince(threadId, afterRun.createdAt, sequence);
    const workEnd = backgroundEnd ?? runEnd;
    if (workEnd === null) return [];
    return rows
      .filter((row) => row.createdAt <= workEnd)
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
