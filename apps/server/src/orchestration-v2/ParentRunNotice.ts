import {
  isProviderNativeSubagentThread,
  type IsoDateTime,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import { backgroundWorkHoldsCompletion } from "@deva/shared/orchestrationV2PendingBackgroundWork";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Orchestrator from "./Orchestrator.ts";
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

  return { noticeParents, drainedThreadWaits } as const;
});
