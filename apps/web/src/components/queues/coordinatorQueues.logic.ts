import {
  aggregateCoordinatorQueueCounts,
  type CoordinatorQueuesAggregateCounts,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  CoordinatorQueueConflictError,
  type CoordinatorDecisionItem,
  type CoordinatorNeedsYouCategory,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouPriority,
  type CoordinatorQueueCounts,
  type CoordinatorSteerStatus,
  type CoordinatorWaitItem,
  type CoordinatorWaitKind,
  type CoordinatorWaitStatus,
  type EnvironmentId,
} from "@deva/contracts";
import { copySorted } from "@deva/shared/Array";
import * as Schema from "effect/Schema";
import { msg, type Msg } from "gt-react";

export interface ScopedCoordinatorNeedsYouItem {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
}

export interface ScopedCoordinatorWaitItem {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorWaitItem;
}

export interface ScopedCoordinatorDecisionItem {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorDecisionItem;
}

export type CoordinatorQueuesTab = "needs-you" | "waiting-for" | "made-decisions";

export type CoordinatorQueuesTabStatus = "needs_you" | "waiting" | null;

const NEEDS_YOU_PRIORITY_RANK: Readonly<Record<CoordinatorNeedsYouPriority, number>> = {
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3,
};

function compareIsoDesc(left: string, right: string): number {
  if (left === right) return 0;
  return left > right ? -1 : 1;
}

export function sortNeedsYouItems(
  items: ReadonlyArray<ScopedCoordinatorNeedsYouItem>,
): ReadonlyArray<ScopedCoordinatorNeedsYouItem> {
  return copySorted(items, (left, right) => {
    const leftOpen = left.item.status === "open" ? 0 : 1;
    const rightOpen = right.item.status === "open" ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    const priorityDelta =
      NEEDS_YOU_PRIORITY_RANK[left.item.priority] - NEEDS_YOU_PRIORITY_RANK[right.item.priority];
    if (priorityDelta !== 0) return priorityDelta;
    const recency = compareIsoDesc(left.item.updatedAt, right.item.updatedAt);
    if (recency !== 0) return recency;
    return left.item.id.localeCompare(right.item.id);
  });
}

export function sortWaitItems(
  items: ReadonlyArray<ScopedCoordinatorWaitItem>,
): ReadonlyArray<ScopedCoordinatorWaitItem> {
  return copySorted(items, (left, right) => {
    const leftOpen = left.item.status === "open" ? 0 : 1;
    const rightOpen = right.item.status === "open" ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    const recency = compareIsoDesc(left.item.updatedAt, right.item.updatedAt);
    if (recency !== 0) return recency;
    return left.item.id.localeCompare(right.item.id);
  });
}

export function sortDecisionItems(
  items: ReadonlyArray<ScopedCoordinatorDecisionItem>,
): ReadonlyArray<ScopedCoordinatorDecisionItem> {
  return copySorted(items, (left, right) => {
    const recency = compareIsoDesc(left.item.updatedAt, right.item.updatedAt);
    if (recency !== 0) return recency;
    return left.item.id.localeCompare(right.item.id);
  });
}

export function formatQueueBadgeCount(count: number): string | null {
  if (count <= 0) return null;
  return count > 99 ? "99+" : String(count);
}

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

export function steerStatusPresentation(status: CoordinatorSteerStatus): {
  readonly showBadge: boolean;
  readonly canRetry: boolean;
  readonly variant: "info" | "success" | "error" | "secondary";
} {
  switch (status) {
    case "none":
      return { showBadge: false, canRetry: false, variant: "secondary" };
    case "pending":
      return { showBadge: true, canRetry: false, variant: "info" };
    case "sent":
      return { showBadge: true, canRetry: false, variant: "success" };
    case "skipped":
      return { showBadge: true, canRetry: false, variant: "secondary" };
    case "failed":
      return { showBadge: true, canRetry: true, variant: "error" };
  }
}

export const NEEDS_YOU_CATEGORY_LABELS: Readonly<
  Record<CoordinatorNeedsYouCategory, string | Msg>
> = {
  ui: msg({ context: "coordinator decision category" })`UI`,
  architecture: msg({ context: "coordinator decision category" })`Architecture`,
  product: msg({ context: "coordinator decision category" })`Product`,
  risk: msg({ context: "coordinator decision category" })`Risk`,
  other: msg({ context: "coordinator decision category" })`Other`,
};

export const NEEDS_YOU_PRIORITY_LABELS: Readonly<
  Record<CoordinatorNeedsYouPriority, string | Msg>
> = {
  urgent: msg({ context: "coordinator decision priority" })`Urgent`,
  high: msg({ context: "coordinator decision priority" })`High`,
  normal: msg({ context: "coordinator decision priority" })`Normal`,
  low: msg({ context: "coordinator decision priority" })`Low`,
};

export const WAIT_KIND_LABELS: Readonly<Record<CoordinatorWaitKind, string | Msg>> = {
  thread: msg({ context: "coordinator wait target kind" })`Thread`,
  pr: msg({ context: "coordinator wait target kind" })`Pull request`,
  external: msg({ context: "coordinator wait target kind" })`External`,
  event: msg({ context: "coordinator wait target kind" })`Event`,
};

export const WAIT_STATUS_LABELS: Readonly<Record<CoordinatorWaitStatus, string | Msg>> = {
  open: msg({ context: "coordinator wait status" })`Waiting`,
  resolved: msg({ context: "coordinator wait status" })`Resolved`,
  cancelled: msg({ context: "coordinator wait status" })`Cancelled`,
};

export const STEER_STATUS_LABELS: Readonly<Record<CoordinatorSteerStatus, string | Msg>> = {
  none: msg({ context: "coordinator steer delivery status" })`Not steered`,
  pending: msg({ context: "coordinator steer delivery status" })`Steering`,
  sent: msg({ context: "coordinator steer delivery status" })`Steered`,
  skipped: msg({ context: "coordinator steer delivery status" })`Steer skipped`,
  failed: msg({ context: "coordinator steer delivery status" })`Steer failed`,
};

const isConflict = Schema.is(CoordinatorQueueConflictError);

export function isCoordinatorQueueConflictError(error: unknown): boolean {
  return isConflict(error);
}

export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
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

export interface CoordinatorQueueBadges {
  readonly needsYou: string | null;
  readonly waits: string | null;
}

// Needs You renders red and waits render muted, so the two counts never share one badge.
export function coordinatorQueueBadges(
  counts: Pick<CoordinatorQueueCounts, "openNeedsYou" | "openWaits"> | null | undefined,
): CoordinatorQueueBadges {
  return {
    needsYou: formatQueueBadgeCount(counts?.openNeedsYou ?? 0),
    waits: formatQueueBadgeCount(counts?.openWaits ?? 0),
  };
}

export function threadQueueTabDotTone(
  status: CoordinatorQueuesTabStatus,
): "urgent" | "muted" | null {
  if (status === "needs_you") return "urgent";
  if (status === "waiting") return "muted";
  return null;
}

export function mergeScopedSnapshots(
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
): {
  readonly counts: CoordinatorQueuesAggregateCounts;
  readonly needsYou: ReadonlyArray<ScopedCoordinatorNeedsYouItem>;
  readonly waits: ReadonlyArray<ScopedCoordinatorWaitItem>;
  readonly decisions: ReadonlyArray<ScopedCoordinatorDecisionItem>;
} {
  const needsYou: Array<ScopedCoordinatorNeedsYouItem> = [];
  const waits: Array<ScopedCoordinatorWaitItem> = [];
  const decisions: Array<ScopedCoordinatorDecisionItem> = [];

  for (const { environmentId, snapshot } of snapshots) {
    for (const item of snapshot.needsYou) {
      needsYou.push({ environmentId, item });
    }
    for (const item of snapshot.waits) {
      waits.push({ environmentId, item });
    }
    for (const item of snapshot.decisions) {
      decisions.push({ environmentId, item });
    }
  }

  return {
    counts: aggregateCoordinatorQueueCounts(snapshots),
    needsYou: sortNeedsYouItems(needsYou),
    waits: sortWaitItems(waits),
    decisions: sortDecisionItems(decisions),
  };
}
