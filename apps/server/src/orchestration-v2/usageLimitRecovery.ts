import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2InternalCommand,
  type OrchestrationV2LimitRecovery,
  type OrchestrationV2Run,
  type ThreadId,
  type RunId,
} from "@deva/contracts";
import { limitEndsAt } from "@deva/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import type { LimitWindow } from "../usage/QuotaHealthService.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;
// Some providers tell the reset only to the minute.
const SLACK_MS = 2 * 60 * 1000;

/** A run that continued early and met the limit again keeps the old mark, so it cannot loop. */
export function carriedQuotaReturn(
  recovery: OrchestrationV2LimitRecovery | null | undefined,
  run: OrchestrationV2Run,
): Pick<OrchestrationV2LimitRecovery, "quotaReturnedAt"> {
  return recovery?.quotaReturnedAt !== undefined &&
    (recovery.runId === run.id || recovery.runId === run.usageLimitContinuationOfRunId) &&
    Date.parse(recovery.resetAt) > DateTime.toEpochMillis(run.requestedAt)
    ? { quotaReturnedAt: recovery.quotaReturnedAt }
    : {};
}

/** Stores which windows ran out, and later that a new healthy reading contains all of them. */
export function quotaObservation(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  windows: ReadonlyArray<LimitWindow>,
  failedMs: number,
  nowMs: number,
): OrchestrationV2InternalCommand | null {
  const recovery = thread.limitRecovery;
  if (
    recovery?.runId !== thread.latestRunId ||
    recovery.resetAt !== thread.usageLimitResetAt ||
    recovery.quotaReturnedAt !== undefined ||
    thread.appliedRerouteId ||
    thread.lastErrorQuotaKind === "credits_exhausted" ||
    Date.parse(recovery.resetAt) <= nowMs
  )
    return null;
  const { runId, resetAt, requestId, windowIds } = recovery;
  const isTold = (w: LimitWindow) => Math.abs(w.resetsAtMs - Date.parse(resetAt)) <= SLACK_MS;
  const ranOut = windows.filter(isTold).map((w) => w.id);
  const back = windows.flatMap((w) => (w.healthyAtMs > failedMs ? [w.id] : []));
  const returned = windowIds?.every((id) => back.includes(id));
  if (returned === undefined ? !ranOut.length : !returned) return null;
  return {
    type: "thread.limit-recovery.observe",
    commandId: CommandId.make(`limit-observe:${runId}:${resetAt}:${requestId}:${returned}`),
    threadId: thread.id,
    runId,
    resetAt,
    ...(returned ? {} : { windowIds: ranOut }),
  };
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.priority === "hold" ||
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const snoozed =
    thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs;
  if (thread.appliedRerouteId) {
    if (snoozed) return null;
    return resumeCommand(
      thread.id,
      thread.latestRunId,
      thread.appliedRerouteId,
      CommandId.make(thread.appliedRerouteId),
    );
  }
  if (thread.lastErrorQuotaKind === "credits_exhausted" || !thread.usageLimitResetAt) return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  const failedMs = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
  if (!Number.isFinite(resetMs) || resetMs <= failedMs) return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  const endsMs = Date.parse(limitEndsAt(recovery.resetAt, failedMs, recovery));
  if (!recovery.autoResume || endsMs > nowMs || snoozed) return null;
  return resumeCommand(
    thread.id,
    thread.latestRunId,
    `${identity}:${recovery.requestId ?? "legacy"}`,
    recovery.requestId,
  );
}

function resumeCommand(
  threadId: ThreadId,
  runId: RunId,
  deliveryIdentity: string,
  requestId?: CommandId,
): OrchestrationV2Command {
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId,
    usageLimitContinuationOfRunId: runId,
    ...(requestId === undefined ? {} : { usageLimitRecoveryRequestId: requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}
