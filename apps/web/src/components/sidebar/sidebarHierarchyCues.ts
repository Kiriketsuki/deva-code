import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@deva/client-runtime/state/thread-list";
import {
  delegatedTasksEqual,
  resolveDelegatedTaskSummary,
  resolveDelegatedTasksByParent,
  resolveThreadCoordinationStates,
  resolveThreadHierarchy,
  threadCoordinationStatesEqual,
  type DelegatedTaskItem,
  type DelegatedTaskSummary,
  type ThreadCoordinationState,
} from "@deva/client-runtime/state/thread-topology";

import type { SidebarThreadHierarchyCue } from "./SidebarThreadRow";

export interface SidebarHierarchyCues {
  readonly coordinationByThreadKey: ReadonlyMap<string, ThreadCoordinationState>;
  readonly hierarchyCueByKey: ReadonlyMap<string, SidebarThreadHierarchyCue>;
  /** App-owned `delegate_task` children by parent key. Provider-native lookups never appear. */
  readonly delegatedTasksByParentKey: ReadonlyMap<
    string,
    readonly DelegatedTaskItem<EnvironmentThreadShell>[]
  >;
}

interface SidebarHierarchyCueInput {
  readonly openNeedsYouThreadKeys?: ReadonlySet<string>;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly now: string;
}

function hasDisplayableCoordination(coordination: ThreadCoordinationState | undefined): boolean {
  if (!coordination) return false;
  return (
    coordination.status === "child_needs_attention" ||
    coordination.status === "waiting_on_children" ||
    coordination.status === "waiting_on_pr" ||
    (coordination.status === "working" && coordination.runningChildCount > 0)
  );
}

function buildSidebarHierarchyCues(
  threads: readonly EnvironmentThreadShell[],
  coordinationByThreadKey: ReadonlyMap<string, ThreadCoordinationState>,
  delegatedTasksByParentKey: ReadonlyMap<string, readonly DelegatedTaskItem[]>,
): Map<string, SidebarThreadHierarchyCue> {
  const index = resolveThreadHierarchy(threads, { includeSubagents: false });
  const cues = new Map<string, SidebarThreadHierarchyCue>();
  for (const [key, node] of index.nodesByKey) {
    const hasParent =
      node.parentKey !== null && (node.edgeKind === "child" || node.edgeKind === "delegated");
    const parentTitle = hasParent
      ? (index.nodesByKey.get(node.parentKey!)?.thread.title ?? null)
      : null;
    let childCount = 0;
    for (const childKey of node.childKeys) {
      const child = index.nodesByKey.get(childKey);
      if (child && (child.edgeKind === "child" || child.edgeKind === "delegated")) {
        childCount += 1;
      }
    }
    const coordination = coordinationByThreadKey.get(key);
    const tasks = delegatedTasksByParentKey.get(key);
    if (
      !hasParent &&
      childCount === 0 &&
      node.hierarchyRole === null &&
      tasks === undefined &&
      !hasDisplayableCoordination(coordination)
    ) {
      continue;
    }
    cues.set(key, {
      hasParent,
      parentTitle,
      childCount,
      role: node.hierarchyRole,
      coordination,
      ...(tasks !== undefined ? { delegatedTaskSummary: resolveDelegatedTaskSummary(tasks) } : {}),
    });
  }
  return cues;
}

function taskSummariesEqual(
  a: DelegatedTaskSummary | undefined,
  b: DelegatedTaskSummary | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.totalCount === b.totalCount &&
    a.runningCount === b.runningCount &&
    a.attentionCount === b.attentionCount &&
    a.completedCount === b.completedCount
  );
}

function cuesEqual(a: SidebarThreadHierarchyCue, b: SidebarThreadHierarchyCue): boolean {
  return (
    a.hasParent === b.hasParent &&
    a.parentTitle === b.parentTitle &&
    a.childCount === b.childCount &&
    a.role === b.role &&
    a.coordination === b.coordination &&
    taskSummariesEqual(a.delegatedTaskSummary, b.delegatedTaskSummary)
  );
}

/** Keeps each previous value whose content is unchanged, and the previous map when all are. */
function stabilizeMap<V>(
  previous: ReadonlyMap<string, V>,
  next: Map<string, V>,
  equal: (a: V, b: V) => boolean,
): ReadonlyMap<string, V> {
  let changed = previous.size !== next.size;
  for (const [key, value] of next) {
    const old = previous.get(key);
    if (old !== undefined && equal(old, value)) {
      next.set(key, old);
    } else {
      changed = true;
    }
  }
  return changed ? next : previous;
}

/**
 * Memoized rows compare their cue by reference. Each render builds new cue objects, so this cache
 * hands back the previous object for every unchanged row: a thread switch, a Mod hold or a drag
 * tick then re-renders no row whose cue stayed the same.
 */
export function createSidebarHierarchyCueCache() {
  let previousInput: SidebarHierarchyCueInput | null = null;
  let previous: SidebarHierarchyCues = {
    coordinationByThreadKey: new Map(),
    hierarchyCueByKey: new Map(),
    delegatedTasksByParentKey: new Map(),
  };
  return (input: SidebarHierarchyCueInput): SidebarHierarchyCues => {
    if (
      previousInput !== null &&
      previousInput.threads === input.threads &&
      previousInput.openNeedsYouThreadKeys === input.openNeedsYouThreadKeys &&
      previousInput.delegatedUnderParent === input.delegatedUnderParent &&
      previousInput.now === input.now
    ) {
      return previous;
    }
    previousInput = input;
    const coordinationByThreadKey = stabilizeMap(
      previous.coordinationByThreadKey,
      new Map(
        resolveThreadCoordinationStates(input.threads, {
          now: input.now,
          openNeedsYouThreadKeys: input.openNeedsYouThreadKeys,
        }),
      ),
      threadCoordinationStatesEqual,
    );
    // The raw list feeds the tasks: the visible list has already dropped every subagent.
    const delegatedTasksByParentKey = stabilizeMap(
      previous.delegatedTasksByParentKey,
      new Map(
        resolveDelegatedTasksByParent(input.threads, {
          openNeedsYouThreadKeys: input.openNeedsYouThreadKeys,
        }),
      ),
      delegatedTasksEqual,
    );
    const hierarchyCueByKey = stabilizeMap(
      previous.hierarchyCueByKey,
      buildSidebarHierarchyCues(
        filterVisibleThreadListThreads(input.threads, {
          delegatedUnderParent: input.delegatedUnderParent,
        }),
        coordinationByThreadKey,
        delegatedTasksByParentKey,
      ),
      cuesEqual,
    );
    if (
      coordinationByThreadKey !== previous.coordinationByThreadKey ||
      hierarchyCueByKey !== previous.hierarchyCueByKey ||
      delegatedTasksByParentKey !== previous.delegatedTasksByParentKey
    ) {
      previous = { coordinationByThreadKey, hierarchyCueByKey, delegatedTasksByParentKey };
    }
    return previous;
  };
}
