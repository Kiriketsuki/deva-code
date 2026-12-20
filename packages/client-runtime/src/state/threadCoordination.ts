import type { ThreadPullRequestLink } from "@deva/contracts";
import { visibleThreadPullRequests } from "@deva/shared/threadPullRequests";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";
import type { HierarchyThreadLike } from "./threadTopology.ts";

export type ThreadCoordinationStatus =
  | "child_needs_attention"
  | "working"
  | "waiting_on_children"
  | "waiting_on_pr"
  | "settled"
  | "idle";

export type ThreadCoordinationChildReason =
  | "approval"
  | "input"
  | "action"
  | "failed"
  | "limited"
  | "working"
  | "waiting";

export interface ThreadCoordinationChildSummary {
  readonly threadKey: string;
  readonly title: string;
  readonly status: "needs_attention" | "working" | "waiting";
  readonly reason: ThreadCoordinationChildReason;
}

export interface ThreadCoordinationState {
  readonly status: ThreadCoordinationStatus;
  readonly runningChildCount: number;
  readonly attentionChildCount: number;
  readonly totalActiveChildCount: number;
  readonly watchedPullRequestCount: number;
  readonly activeChildren: readonly ThreadCoordinationChildSummary[];
}

export interface CoordinationThreadLike extends HierarchyThreadLike {
  readonly archivedAt?: string | null | undefined;
  readonly deletedAt?: string | null | undefined;
  readonly settledOverride?: "settled" | "active" | null | undefined;
  readonly snoozedUntil?: string | null | undefined;
  readonly snoozedAt?: string | null | undefined;
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
  readonly pendingUserInputAt?: string | null | undefined;
  readonly pendingSubagentRequest?: EnvironmentThreadShell["pendingSubagentRequest"] | undefined;
  readonly runtime?: EnvironmentThreadShell["runtime"] | undefined;
  readonly blockedOnThreadWait?: boolean | undefined;
  readonly connectionPhase?: EnvironmentThreadShell["connectionPhase"] | undefined;
  readonly remoteWorking?: boolean | undefined;
  readonly pendingBackgroundTasks?: EnvironmentThreadShell["pendingBackgroundTasks"] | undefined;
  readonly latestRun?: EnvironmentThreadShell["latestRun"] | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly source?: ThreadListRowStatusInput["source"] | undefined;
  readonly runningSubagentCount?: number | undefined;
  readonly pullRequests?: ReadonlyArray<ThreadPullRequestLink> | undefined;
}

export interface ResolveThreadCoordinationOptions {
  /** Without it, snoozes are not checked: an unparseable clock would read every snooze as live. */
  readonly now?: string | undefined;
  readonly lastVisitedAtByKey?: Readonly<Record<string, string>> | undefined;
}

const COORDINATION_CHILD_STATUS_RANK: Record<ThreadCoordinationChildSummary["status"], number> = {
  needs_attention: 0,
  working: 1,
  waiting: 2,
};

type AttentionRowStatus = "approval" | "input" | "action" | "failed" | "limited";

function isAttentionRowStatus(status: ThreadListStatus): status is AttentionRowStatus {
  return (
    status === "approval" ||
    status === "input" ||
    status === "action" ||
    status === "failed" ||
    status === "limited"
  );
}

function isRunningRowStatus(status: ThreadListStatus): boolean {
  return status === "preparing" || status === "working" || status === "waiting";
}

/**
 * The shell copies a descendant's pending request and remote work onto each ancestor. Its own
 * status must not show them, or an idle Orch reads as needing approval or as working. A settled
 * or idle state shows no child badge, so the row keeps them there.
 */
export function coordinationOwnStatusThread<
  T extends Pick<ThreadListRowStatusInput, "pendingSubagentRequest" | "remoteWorking">,
>(thread: T, coordination: ThreadCoordinationState | null | undefined): T {
  if (
    coordination == null ||
    (coordination.status !== "child_needs_attention" &&
      coordination.status !== "waiting_on_children" &&
      coordination.status !== "working")
  ) {
    return thread;
  }
  if (thread.pendingSubagentRequest == null && thread.remoteWorking !== true) return thread;
  return { ...thread, pendingSubagentRequest: null, remoteWorking: false };
}

export function resolveOwnCoordinationRowStatus(
  thread: CoordinationThreadLike,
  threadKey: string,
  lastVisitedAtByKey: Readonly<Record<string, string>> | undefined,
): ThreadListStatus {
  const lastVisitedAt =
    thread.lastVisitedAt === undefined
      ? lastVisitedAtByKey?.[threadKey]
      : (thread.lastVisitedAt ?? undefined);
  return resolveThreadListRowStatus({
    hasPendingApprovals: thread.hasPendingApprovals ?? false,
    hasPendingUserInput: thread.hasPendingUserInput ?? false,
    pendingSubagentRequest: null,
    runtime: thread.runtime ?? null,
    latestRun: thread.latestRun ?? null,
    remoteWorking: false,
    ...(thread.blockedOnThreadWait !== undefined
      ? { blockedOnThreadWait: thread.blockedOnThreadWait }
      : {}),
    ...(thread.connectionPhase !== undefined ? { connectionPhase: thread.connectionPhase } : {}),
    ...(thread.pendingBackgroundTasks !== undefined
      ? { pendingBackgroundTasks: thread.pendingBackgroundTasks }
      : {}),
    ...(lastVisitedAt !== undefined ? { lastVisitedAt } : {}),
    ...(thread.source !== undefined ? { source: thread.source } : {}),
  });
}

function isSnoozed(thread: CoordinationThreadLike, now: string | undefined): boolean {
  if (now === undefined || thread.snoozedUntil == null) return false;
  return effectiveSnoozed(
    {
      snoozedUntil: thread.snoozedUntil,
      snoozedAt: thread.snoozedAt ?? null,
      hasPendingApprovals: thread.hasPendingApprovals ?? false,
      hasPendingUserInput: thread.hasPendingUserInput ?? false,
      pendingUserInputAt: thread.pendingUserInputAt ?? null,
      pendingSubagentRequest: thread.pendingSubagentRequest ?? null,
      runtime: thread.runtime ?? null,
      latestRun: thread.latestRun ?? null,
      ...(thread.source !== undefined ? { source: thread.source } : {}),
    },
    { now },
  );
}

function coordinatedParentKeyOf(thread: CoordinationThreadLike): string | null {
  if (thread.hierarchyParentThreadId != null) {
    return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.hierarchyParentThreadId));
  }
  if (
    thread.lineage?.parentThreadId != null &&
    thread.lineage.relationshipToParent === "subagent"
  ) {
    return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId));
  }
  if (thread.delegatedFrom != null) {
    return scopedThreadKey(
      scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId),
    );
  }
  return null;
}

function countWatchedPullRequests(
  pullRequests: ReadonlyArray<ThreadPullRequestLink> | undefined,
): number {
  if (!pullRequests || pullRequests.length === 0) return 0;
  let count = 0;
  for (const link of visibleThreadPullRequests(pullRequests)) {
    const watch = link.watch;
    if (watch == null) continue;
    // A watch held until merge keeps its thread waiting after checks pass, like the pending work.
    const awaitsMerge =
      watch.until === "merged" &&
      link.snapshot?.state !== "merged" &&
      link.snapshot?.state !== "closed";
    if (
      watch.passed !== true ||
      watch.failedChecks.length > 0 ||
      watch.conflicting === true ||
      awaitsMerge
    ) {
      count += 1;
    }
  }
  return count;
}

interface CoordinationNodeFacts {
  readonly thread: CoordinationThreadLike;
  readonly ownStatus: ThreadListStatus;
  readonly settled: boolean;
  /** Attention reported by the shell for descendants that are not loaded. */
  readonly attentionFallback: number;
  /** Work reported by the shell for descendants that are not loaded. */
  readonly runningFallback: number;
}

interface CoordinationRollup {
  readonly attention: number;
  readonly running: number;
}

/**
 * Counts each coordinated descendant once. A shell fallback covers only what loaded descendants
 * do not already show, so a request rolled up onto every ancestor never counts twice. A settled
 * thread passes its descendants through but does not count itself.
 */
function rollUpDescendants(
  key: string,
  facts: ReadonlyMap<string, CoordinationNodeFacts>,
  childrenByParentKey: ReadonlyMap<string, readonly string[]>,
  visited: Set<string>,
  activeChildren: ThreadCoordinationChildSummary[] | null,
): CoordinationRollup {
  let attention = 0;
  let running = 0;
  for (const childKey of childrenByParentKey.get(key) ?? []) {
    if (visited.has(childKey)) continue;
    visited.add(childKey);
    const child = facts.get(childKey)!;
    const below = rollUpDescendants(childKey, facts, childrenByParentKey, visited, activeChildren);
    if (child.settled) {
      attention += below.attention;
      running += below.running;
      continue;
    }
    attention += Math.max(below.attention, child.attentionFallback);
    running += Math.max(below.running, child.runningFallback);
    const title = child.thread.title?.trim() || child.thread.id;
    if (isAttentionRowStatus(child.ownStatus)) {
      attention += 1;
      activeChildren?.push({
        threadKey: childKey,
        title,
        status: "needs_attention",
        reason: child.ownStatus,
      });
    } else if (isRunningRowStatus(child.ownStatus)) {
      running += 1;
      const waiting = child.ownStatus === "waiting";
      activeChildren?.push({
        threadKey: childKey,
        title,
        status: waiting ? "waiting" : "working",
        reason: waiting ? "waiting" : "working",
      });
    }
  }
  return { attention, running };
}

function compareActiveChildren(
  a: ThreadCoordinationChildSummary,
  b: ThreadCoordinationChildSummary,
): number {
  const rankDiff =
    COORDINATION_CHILD_STATUS_RANK[a.status] - COORDINATION_CHILD_STATUS_RANK[b.status];
  if (rankDiff !== 0) return rankDiff;
  const titleDiff = a.title.localeCompare(b.title);
  if (titleDiff !== 0) return titleDiff;
  return a.threadKey.localeCompare(b.threadKey);
}

function resolveCoordinationStatus(input: {
  readonly facts: CoordinationNodeFacts;
  readonly attentionChildCount: number;
  readonly runningChildCount: number;
  readonly watchedPullRequestCount: number;
  readonly snoozed: boolean;
}): ThreadCoordinationStatus {
  const { facts } = input;
  if (input.attentionChildCount > 0) return "child_needs_attention";
  if (facts.ownStatus === "working" || facts.ownStatus === "preparing") return "working";
  // A settled thread keeps its label until it works again or a child needs the user.
  if (facts.settled) return "settled";
  if (input.runningChildCount > 0 || facts.thread.blockedOnThreadWait === true) {
    return "waiting_on_children";
  }
  if (input.watchedPullRequestCount > 0 && !input.snoozed) return "waiting_on_pr";
  return "idle";
}

/**
 * Resolves cycle-safe, deterministic parent/child coordination state for every unarchived,
 * non-deleted thread, rolling up active and attention-needing coordinated descendants
 * (excluding independent forks and settled/archived children).
 */
export function resolveThreadCoordinationStates<T extends CoordinationThreadLike>(
  threads: readonly T[],
  options?: ResolveThreadCoordinationOptions,
): ReadonlyMap<string, ThreadCoordinationState> {
  const facts = new Map<string, CoordinationNodeFacts>();
  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (facts.has(key)) continue;
    facts.set(key, {
      thread,
      ownStatus: resolveOwnCoordinationRowStatus(thread, key, options?.lastVisitedAtByKey),
      settled: thread.settledOverride === "settled",
      attentionFallback: thread.pendingSubagentRequest != null ? 1 : 0,
      runningFallback: Math.max(thread.runningSubagentCount ?? 0, thread.remoteWorking ? 1 : 0),
    });
  }
  if (facts.size === 0) return new Map();

  const childrenByParentKey = new Map<string, string[]>();
  for (const [key, fact] of facts) {
    const parentKey = coordinatedParentKeyOf(fact.thread);
    if (parentKey === null || parentKey === key || !facts.has(parentKey)) continue;
    const list = childrenByParentKey.get(parentKey);
    if (list) list.push(key);
    else childrenByParentKey.set(parentKey, [key]);
  }

  const result = new Map<string, ThreadCoordinationState>();
  for (const [key, fact] of facts) {
    const activeChildren: ThreadCoordinationChildSummary[] = [];
    const below = rollUpDescendants(
      key,
      facts,
      childrenByParentKey,
      new Set([key]),
      activeChildren,
    );
    const attentionChildCount = Math.max(below.attention, fact.attentionFallback);
    const runningChildCount = Math.max(below.running, fact.runningFallback);
    activeChildren.sort(compareActiveChildren);
    const watchedPullRequestCount = countWatchedPullRequests(fact.thread.pullRequests);
    result.set(key, {
      status: resolveCoordinationStatus({
        facts: fact,
        attentionChildCount,
        runningChildCount,
        watchedPullRequestCount,
        snoozed: isSnoozed(fact.thread, options?.now),
      }),
      runningChildCount,
      attentionChildCount,
      totalActiveChildCount: attentionChildCount + runningChildCount,
      watchedPullRequestCount,
      activeChildren,
    });
  }
  return result;
}

export type CoordinationBadgeKind =
  | "child_needs_attention"
  | "waiting_on_children"
  | "waiting_on_pr"
  | "working";

/** The thread's own status already asks for the user, so a quiet wait badge only adds noise. */
function ownStatusIsUrgent(status: ThreadListStatus): boolean {
  return isAttentionRowStatus(status) || status === "offline";
}

/** The coordination badge a row shows beside its own status, or null for none. */
export function resolveCoordinationBadge(
  coordination: ThreadCoordinationState | null | undefined,
  ownStatus: ThreadListStatus,
): CoordinationBadgeKind | null {
  switch (coordination?.status) {
    case "child_needs_attention":
      return "child_needs_attention";
    case "waiting_on_children":
      return ownStatusIsUrgent(ownStatus) ? null : "waiting_on_children";
    case "waiting_on_pr":
      return ownStatusIsUrgent(ownStatus) ? null : "waiting_on_pr";
    case "working":
      return coordination.runningChildCount > 0 ? "working" : null;
    default:
      return null;
  }
}

/** A "Waiting" status beside a "Waiting · N" badge says the same thing twice. */
export function hidesOwnWaitingStatus(
  badge: CoordinationBadgeKind | null,
  ownStatus: ThreadListStatus,
): boolean {
  return badge === "waiting_on_children" && ownStatus === "waiting";
}

export function threadCoordinationStatesEqual(
  a: ThreadCoordinationState | null | undefined,
  b: ThreadCoordinationState | null | undefined,
): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  if (
    a.status !== b.status ||
    a.runningChildCount !== b.runningChildCount ||
    a.attentionChildCount !== b.attentionChildCount ||
    a.totalActiveChildCount !== b.totalActiveChildCount ||
    a.watchedPullRequestCount !== b.watchedPullRequestCount ||
    a.activeChildren.length !== b.activeChildren.length
  ) {
    return false;
  }
  for (let i = 0; i < a.activeChildren.length; i += 1) {
    const left = a.activeChildren[i]!;
    const right = b.activeChildren[i]!;
    if (
      left.threadKey !== right.threadKey ||
      left.title !== right.title ||
      left.status !== right.status ||
      left.reason !== right.reason
    ) {
      return false;
    }
  }
  return true;
}
