import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type ThreadId,
  type RunId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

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
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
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
  if (!recovery.autoResume || resetMs > nowMs || snoozed) return null;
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
