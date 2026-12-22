import type {
  CoordinatorNeedsYouPriority,
  CoordinatorQueueCounts,
  CoordinatorWaitStatus,
} from "@deva/contracts";

export {
  coordinatorQueueBadges,
  formatQueueBadgeCount,
  isCoordinatorQueueConflictError,
  isSafeExternalUrl,
  mergeScopedSnapshots,
  NEEDS_YOU_CATEGORY_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  STEER_STATUS_LABELS,
  steerStatusPresentation,
  WAIT_KIND_LABELS,
  WAIT_STATUS_LABELS,
  type CoordinatorQueuesTab,
  type ScopedCoordinatorDecisionItem,
  type ScopedCoordinatorNeedsYouItem,
  type ScopedCoordinatorWaitItem,
} from "@deva/client-runtime/state/coordinator-queue-items";

export type CoordinatorQueuesTabStatus = "needs_you" | "waiting" | null;

export function needsYouPriorityVariant(
  priority: CoordinatorNeedsYouPriority,
): "destructive" | "warning" | "info" | "secondary" {
  switch (priority) {
    case "urgent":
      return "destructive";
    case "high":
      return "warning";
    case "normal":
      return "info";
    case "low":
      return "secondary";
  }
}

// An open wait is passive, so it never takes the warning or destructive colour (issue 152).
export function waitStatusVariant(status: CoordinatorWaitStatus): "success" | "secondary" {
  switch (status) {
    case "open":
      return "secondary";
    case "resolved":
      return "success";
    case "cancelled":
      return "secondary";
  }
}

export function threadQueueTabStatus(
  counts: CoordinatorQueueCounts | null | undefined,
): CoordinatorQueuesTabStatus {
  if (counts === null || counts === undefined) return null;
  if (counts.openNeedsYou > 0) return "needs_you";
  if (counts.openWaits > 0) return "waiting";
  return null;
}

export function threadQueueTabDotTone(
  status: CoordinatorQueuesTabStatus,
): "urgent" | "muted" | null {
  if (status === "needs_you") return "urgent";
  if (status === "waiting") return "muted";
  return null;
}
