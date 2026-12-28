import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { resolveOwnCoordinationRowStatus } from "./threadCoordination.ts";
import type { CoordinationThreadLike, ThreadCoordinationState } from "./threadCoordination.ts";
import type { ThreadListStatus } from "./threadStatus.ts";

/** The longest delegation chain the ancestor walk follows. Lists nest fewer levels than this. */
const DELEGATED_TASK_MAX_DEPTH = 8;

export type DelegatedTaskStatusBucket = "needs_attention" | "working" | "waiting" | "done" | "idle";

/**
 * A thread row as the clients hold it. `creationSource` lives on `source` for store rows. A row
 * that carries neither reads as app-owned, the same default `sideThreadKindOf` uses.
 */
export interface DelegatedTaskThreadLike extends CoordinationThreadLike {
  readonly creationSource?: string | null | undefined;
  readonly lineage?:
    | (NonNullable<CoordinationThreadLike["lineage"]> & {
        readonly sideChat?: boolean | undefined;
        readonly workflowStep?: boolean | undefined;
      })
    | null
    | undefined;
  readonly source?:
    | (NonNullable<CoordinationThreadLike["source"]> & {
        readonly creationSource?: string | null | undefined;
      })
    | undefined;
  readonly updatedAt?: string | undefined;
}

export interface DelegatedTaskItem<T extends DelegatedTaskThreadLike = DelegatedTaskThreadLike> {
  readonly threadKey: string;
  readonly parentKey: string;
  readonly thread: T;
  readonly bucket: DelegatedTaskStatusBucket;
  readonly status: ThreadListStatus;
}

export interface DelegatedTaskSummary {
  readonly totalCount: number;
  readonly runningCount: number;
  readonly attentionCount: number;
  readonly completedCount: number;
}

export interface ResolveDelegatedTasksOptions {
  readonly openNeedsYouThreadKeys?: ReadonlySet<string> | undefined;
  readonly lastVisitedAtByKey?: Readonly<Record<string, string>> | undefined;
}

function threadKeyOf(thread: Pick<DelegatedTaskThreadLike, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function creationSourceOf(thread: DelegatedTaskThreadLike): string | null | undefined {
  return thread.creationSource ?? thread.source?.creationSource;
}

function isLive(thread: DelegatedTaskThreadLike): boolean {
  return thread.archivedAt == null && thread.deletedAt == null;
}

/** A subagent the provider spawned itself. It is a read-only lookup helper, not a task. */
export function isProviderNativeSubagentLike(thread: DelegatedTaskThreadLike): boolean {
  return (
    thread.lineage?.relationshipToParent === "subagent" && creationSourceOf(thread) === "provider"
  );
}

/** A thread that `delegate_task` started: a local subagent or a cross-environment delegate. */
export function isAppOwnedDelegatedThread(thread: DelegatedTaskThreadLike): boolean {
  if (!isLive(thread)) return false;
  if (thread.lineage?.sideChat === true || thread.lineage?.workflowStep === true) return false;
  if (isProviderNativeSubagentLike(thread)) return false;
  const localTask =
    thread.lineage?.relationshipToParent === "subagent" && thread.lineage.parentThreadId != null;
  return localTask || thread.delegatedFrom != null;
}

/** Scoped key of the thread that delegated `thread`, or null when it is not a delegated task. */
export function delegatedTaskParentKeyOf(thread: DelegatedTaskThreadLike): string | null {
  if (!isAppOwnedDelegatedThread(thread)) return null;
  if (
    thread.lineage?.relationshipToParent === "subagent" &&
    thread.lineage.parentThreadId != null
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

function bucketOf(
  status: ThreadListStatus,
  thread: DelegatedTaskThreadLike,
): DelegatedTaskStatusBucket {
  switch (status) {
    case "approval":
    case "input":
    case "action":
    case "failed":
    case "limited":
      return "needs_attention";
    case "preparing":
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "ready":
      return thread.latestRun?.status === "completed" ? "done" : "idle";
    case "connecting":
    case "reconnecting":
    case "offline":
      return "idle";
  }
}

const BUCKET_RANK: Record<DelegatedTaskStatusBucket, number> = {
  needs_attention: 0,
  working: 1,
  waiting: 1,
  done: 2,
  idle: 2,
};

function activityMs(thread: DelegatedTaskThreadLike): number {
  const parsed = Date.parse(thread.updatedAt ?? thread.createdAt ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The sort rank of a task in its list. Tasks with the same rank sort by time. */
export function delegatedTaskRank(task: Pick<DelegatedTaskItem, "bucket">): number {
  return BUCKET_RANK[task.bucket];
}

function compareItems(a: DelegatedTaskItem, b: DelegatedTaskItem): number {
  const rank = delegatedTaskRank(a) - delegatedTaskRank(b);
  if (rank !== 0) return rank;
  const recency = activityMs(b.thread) - activityMs(a.thread);
  if (recency !== 0) return recency;
  return a.threadKey.localeCompare(b.threadKey);
}

/**
 * Direct app-owned delegated children for each parent that is present and live. Provider-native
 * lookups, side chats, workflow steps, archived and deleted threads never appear. A settled task
 * is finished work, so it leaves the nest. A child under a
 * missing parent has no row to nest under, so it is left out here and stays in the lists.
 */
export function resolveDelegatedTasksByParent<T extends DelegatedTaskThreadLike>(
  threads: readonly T[],
  options?: ResolveDelegatedTasksOptions,
): ReadonlyMap<string, readonly DelegatedTaskItem<T>[]> {
  const liveKeys = new Set<string>();
  for (const thread of threads) {
    if (isLive(thread)) liveKeys.add(threadKeyOf(thread));
  }
  const byParent = new Map<string, DelegatedTaskItem<T>[]>();
  const seen = new Set<string>();
  for (const thread of threads) {
    const parentKey = delegatedTaskParentKeyOf(thread);
    if (parentKey === null || !liveKeys.has(parentKey)) continue;
    const threadKey = threadKeyOf(thread);
    if (threadKey === parentKey || seen.has(threadKey)) continue;
    if (thread.settledOverride === "settled") continue;
    seen.add(threadKey);
    const status = resolveOwnCoordinationRowStatus(
      thread,
      threadKey,
      options?.lastVisitedAtByKey,
      options?.openNeedsYouThreadKeys,
    );
    const item: DelegatedTaskItem<T> = {
      threadKey,
      parentKey,
      thread,
      bucket: bucketOf(status, thread),
      status,
    };
    const list = byParent.get(parentKey);
    if (list) list.push(item);
    else byParent.set(parentKey, [item]);
  }
  for (const list of byParent.values()) {
    list.sort(compareItems as (a: DelegatedTaskItem<T>, b: DelegatedTaskItem<T>) => number);
  }
  return byParent;
}

export function resolveDelegatedTaskSummary(
  children: readonly Pick<DelegatedTaskItem, "bucket">[],
): DelegatedTaskSummary {
  let runningCount = 0;
  let attentionCount = 0;
  let completedCount = 0;
  for (const child of children) {
    if (child.bucket === "needs_attention") attentionCount += 1;
    else if (child.bucket === "working" || child.bucket === "waiting") runningCount += 1;
    else if (child.bucket === "done") completedCount += 1;
  }
  return { totalCount: children.length, runningCount, attentionCount, completedCount };
}

/**
 * Compares what a row shows. The thread reference is ignored on purpose: a row re-renders only
 * for a new title, status or order, so a stable result keeps memoized rows from repainting.
 */
export function delegatedTasksEqual(
  a: readonly DelegatedTaskItem[] | null | undefined,
  b: readonly DelegatedTaskItem[] | null | undefined,
): boolean {
  if (a === b) return true;
  if (a == null || b == null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (
      left.threadKey !== right.threadKey ||
      left.parentKey !== right.parentKey ||
      left.bucket !== right.bucket ||
      left.status !== right.status ||
      left.thread.title !== right.thread.title
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Keys of the delegated ancestors of `threadKey`, nearest first. Clients expand these rows when
 * the route opens a task directly. The walk stops at a cycle, a missing parent or the depth cap.
 */
export function collectDelegatedTaskAncestorKeys(
  threadKey: string,
  threads: readonly DelegatedTaskThreadLike[],
): readonly string[] {
  const byKey = new Map<string, DelegatedTaskThreadLike>();
  for (const thread of threads) {
    const key = threadKeyOf(thread);
    if (!byKey.has(key)) byKey.set(key, thread);
  }
  const ancestors: string[] = [];
  const visited = new Set<string>([threadKey]);
  let current = byKey.get(threadKey);
  while (current !== undefined && ancestors.length < DELEGATED_TASK_MAX_DEPTH) {
    const parentKey = delegatedTaskParentKeyOf(current);
    if (parentKey === null || visited.has(parentKey) || !byKey.has(parentKey)) break;
    visited.add(parentKey);
    ancestors.push(parentKey);
    current = byKey.get(parentKey);
  }
  return ancestors;
}

/** Same walk as `collectDelegatedTaskAncestorKeys`, for a client that holds the task map and not the raw rows. */
export function collectDelegatedTaskAncestorKeysFromTasks(
  threadKey: string | null,
  tasksByParent: ReadonlyMap<string, readonly Pick<DelegatedTaskItem, "threadKey">[]>,
): readonly string[] {
  if (threadKey === null) return [];
  const parentByChild = new Map<string, string>();
  for (const [parentKey, items] of tasksByParent) {
    for (const item of items) parentByChild.set(item.threadKey, parentKey);
  }
  const ancestors: string[] = [];
  const visited = new Set<string>([threadKey]);
  let parentKey = parentByChild.get(threadKey);
  while (
    parentKey !== undefined &&
    !visited.has(parentKey) &&
    ancestors.length < DELEGATED_TASK_MAX_DEPTH
  ) {
    visited.add(parentKey);
    ancestors.push(parentKey);
    parentKey = parentByChild.get(parentKey);
  }
  return ancestors;
}

/** Compares task maps by what rows show, so a derived atom keeps its identity across unrelated shell updates. */
export function delegatedTaskMapsEqual(
  a: ReadonlyMap<string, readonly DelegatedTaskItem[]>,
  b: ReadonlyMap<string, readonly DelegatedTaskItem[]>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [parentKey, items] of a) {
    if (!delegatedTasksEqual(items, b.get(parentKey))) return false;
  }
  return true;
}

/**
 * Whether a parent's task toggle already says what its working or waiting pill says. A pill that
 * counts more children than the tasks cover, or one that needs the user, still shows.
 */
export function delegatedTasksCoverCoordination(
  coordination:
    | (Pick<ThreadCoordinationState, "totalActiveChildCount"> & {
        readonly nestedActiveCount?: number | undefined;
      })
    | undefined,
  summary: DelegatedTaskSummary | undefined,
): boolean {
  return (
    summary !== undefined &&
    coordination !== undefined &&
    (coordination.nestedActiveCount ?? 0) === 0 &&
    coordination.totalActiveChildCount <= summary.runningCount + summary.attentionCount
  );
}

/**
 * `selected` plus the app-owned delegated descendants of its threads, in `candidates` order. A
 * group filter uses it: a task with no group of its own follows its parent into the view. A task
 * that sits in another group stays out, because that group is not part of the view.
 */
export function withDelegatedTaskDescendants<T extends DelegatedTaskThreadLike>(
  candidates: readonly T[],
  selected: readonly T[],
): readonly T[] {
  const byParent = resolveDelegatedTasksByParent(candidates);
  if (byParent.size === 0) return selected;
  const included = new Set<string>();
  for (const thread of selected) included.add(threadKeyOf(thread));
  const queue = [...included];
  let added = false;
  for (let head = 0; head < queue.length; head += 1) {
    for (const item of byParent.get(queue[head]!) ?? []) {
      if (included.has(item.threadKey) || item.thread.group != null) continue;
      included.add(item.threadKey);
      queue.push(item.threadKey);
      added = true;
    }
  }
  if (!added) return selected;
  return candidates.filter((thread) => included.has(threadKeyOf(thread)));
}
