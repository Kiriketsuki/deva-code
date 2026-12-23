import { coordinationOwnStatusThread, type ThreadCoordinationState } from "./threadCoordination.ts";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

export interface ThreadRowStateInput {
  /** The thread's own status, without a request or work that a child's shell copied onto it. */
  readonly status: ThreadListStatus;
  /** Open questions for this thread in the coordinator queue. */
  readonly openQuestionCount: number;
  /** A message on this device still waits to reach the thread's machine. */
  readonly pendingSync: boolean;
  readonly snoozed: boolean;
  /** The last run finished after the user last saw the thread. */
  readonly unread: boolean;
  /** The snooze ended after the user last saw the thread. */
  readonly woke: boolean;
}

export type ThreadRowState =
  | { readonly kind: "needs-you"; readonly reason: "approval" | "input" | "action" | "queue" }
  | { readonly kind: "pending" | "failed" | "limited" | "snoozed" | "done" | "woke" }
  | {
      readonly kind: "connection";
      readonly status: "connecting" | "reconnecting" | "offline";
    }
  | { readonly kind: "working"; readonly status: "preparing" | "working" };

/** The one status a compact thread row shows, or null for a quiet thread. The first match wins. */
export function resolveThreadRowState(input: ThreadRowStateInput): ThreadRowState | null {
  const { status } = input;
  if (status === "approval" || status === "input" || status === "action") {
    return { kind: "needs-you", reason: status };
  }
  if (input.openQuestionCount > 0) return { kind: "needs-you", reason: "queue" };
  if (input.pendingSync) return { kind: "pending" };
  if (status === "failed" || status === "limited") return { kind: status };
  if (status === "connecting" || status === "reconnecting" || status === "offline") {
    return { kind: "connection", status };
  }
  if (status === "preparing" || status === "working") return { kind: "working", status };
  if (input.snoozed) return { kind: "snoozed" };
  // A parent that only waits shows no status: line two says what it waits for.
  if (status === "waiting") return null;
  if (input.unread) return { kind: "done" };
  return input.woke ? { kind: "woke" } : null;
}

/** The status input that a list knows for one of its rows. The row and its group tile share it. */
export function threadRowStateInput(input: {
  readonly thread: ThreadListRowStatusInput & Parameters<typeof hasUnseenCompletion>[0];
  readonly coordination: ThreadCoordinationState | null | undefined;
  readonly openQuestionCount: number;
  readonly pendingSync: boolean;
  /** The machine still checks in, so a completion can be old news. */
  readonly syncing: boolean;
}): Omit<ThreadRowStateInput, "snoozed" | "woke"> {
  const { thread, openQuestionCount, pendingSync } = input;
  const status = resolveThreadListRowStatus(
    coordinationOwnStatusThread(thread, input.coordination),
  );
  return {
    status,
    openQuestionCount,
    pendingSync,
    unread: status === "ready" && hasUnseenCompletion(thread) && !input.syncing,
  };
}

export type ThreadRowActivity =
  | { readonly kind: "children-need-you" | "children-at-work"; readonly count: number }
  | { readonly kind: "waiting-on-pr" | "waiting" };

/** What line two of a compact row says after the machine, or null for nothing. */
export function resolveThreadRowActivity(
  coordination:
    | Pick<ThreadCoordinationState, "status" | "attentionChildCount" | "runningChildCount">
    | null
    | undefined,
  status: ThreadListStatus,
): ThreadRowActivity | null {
  if (coordination?.status === "child_needs_attention") {
    return { kind: "children-need-you", count: Math.max(1, coordination.attentionChildCount) };
  }
  if (coordination != null && coordination.runningChildCount > 0) {
    return { kind: "children-at-work", count: coordination.runningChildCount };
  }
  if (coordination?.status === "waiting_on_pr") return { kind: "waiting-on-pr" };
  return status === "waiting" ? { kind: "waiting" } : null;
}
