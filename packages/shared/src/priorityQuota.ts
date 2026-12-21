import {
  THREAD_GROUP_MAX_DEPTH,
  type GroupPriorityEntry,
  type PrioritySource,
  type QuotaCrunchPolicy,
  type ThreadGroup,
  type ThreadPriority,
} from "@deva/contracts";

const ranks = { P0: 0, P1: 1, P2: 2, P3: 3, hold: 4 } as const;

function priorityRank(priority: ThreadPriority): number {
  return ranks[priority];
}

/** Group id to parent group id, for groups nested deeper than the thread's own group knows. */
export type GroupParents = ReadonlyMap<string, string | null>;

export function resolveEffectivePriority({
  threadPriority,
  group,
  parentEffectivePriority,
  groupPriorities = [],
  groupParents,
}: {
  threadPriority?: ThreadPriority | null;
  group?: ThreadGroup | null;
  parentEffectivePriority?: ThreadPriority | null;
  groupPriorities?: ReadonlyArray<GroupPriorityEntry>;
  groupParents?: GroupParents;
}): { priority: ThreadPriority; source: PrioritySource } {
  if (threadPriority) return { priority: threadPriority, source: "explicit" };
  // The nearest group with a priority wins. A group whose parent is unknown counts as a root.
  let id: string | null = group?.id ?? null;
  let parent = group?.parentGroupId ?? null;
  for (let depth = 0; id !== null && depth < THREAD_GROUP_MAX_DEPTH; depth += 1) {
    const level = id;
    const levelParent = parent;
    const entry = groupPriorities.find((item) =>
      levelParent === null
        ? item.scopeKind === "group" && item.scopeId === level
        : item.scopeKind === "subgroup" &&
          item.scopeId === level &&
          (!item.parentGroupId || item.parentGroupId === levelParent),
    );
    if (entry) return { priority: entry.priority, source: levelParent ? "subgroup" : "group" };
    id = levelParent;
    parent =
      id === null
        ? null
        : groupParents?.has(id)
          ? (groupParents.get(id) ?? null)
          : (groupPriorities.find((item) => item.scopeKind === "subgroup" && item.scopeId === id)
              ?.parentGroupId ?? null);
  }
  if (parentEffectivePriority) return { priority: parentEffectivePriority, source: "parent" };
  return { priority: "P2", source: "default" };
}

export function isPriorityAllowedInCrunch(
  priority: ThreadPriority,
  policy: QuotaCrunchPolicy,
  remainingPct: number | null,
): boolean {
  if (priority === "hold") return false;
  return (
    !policy.enabled ||
    remainingPct === null ||
    remainingPct >= policy.thresholdPct ||
    policy.allowedPriorities.includes(priority)
  );
}

interface RecoveryCandidate {
  readonly priority: ThreadPriority;
  readonly waitingSinceMs: number;
  readonly threadId: string;
}

export function compareRecoveryCandidates(a: RecoveryCandidate, b: RecoveryCandidate): number {
  return (
    priorityRank(a.priority) - priorityRank(b.priority) ||
    a.waitingSinceMs - b.waitingSinceMs ||
    (a.threadId < b.threadId ? -1 : a.threadId > b.threadId ? 1 : 0)
  );
}
