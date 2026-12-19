import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import type {
  ThreadCoordinationChildSummary,
  ThreadCoordinationState,
} from "@deva/client-runtime/state/thread-topology";

const GROUP_CHILD_STATUS_RANK: Record<ThreadCoordinationChildSummary["status"], number> = {
  needs_attention: 0,
  working: 1,
  waiting: 2,
};

/** The member's coordinated parent, which already counts the member's unloaded children. */
function coordinatedParentKey(member: EnvironmentThreadShell): string | null {
  if (member.hierarchyParentThreadId != null) {
    return scopedThreadKey(scopeThreadRef(member.environmentId, member.hierarchyParentThreadId));
  }
  if (
    member.lineage?.parentThreadId != null &&
    member.lineage.relationshipToParent === "subagent"
  ) {
    return scopedThreadKey(scopeThreadRef(member.environmentId, member.lineage.parentThreadId));
  }
  if (member.delegatedFrom != null) {
    return scopedThreadKey(
      scopeThreadRef(member.delegatedFrom.environmentId, member.delegatedFrom.threadId),
    );
  }
  return null;
}

export function summarizeGroupCoordination(
  members: readonly EnvironmentThreadShell[],
  coordinationByThreadKey: ReadonlyMap<string, ThreadCoordinationState> | undefined,
): {
  readonly status: "child_needs_attention" | "waiting_on_children";
  readonly count: number;
  readonly activeChildren: readonly ThreadCoordinationChildSummary[];
} | null {
  if (!coordinationByThreadKey) return null;
  let hasAttention = false;
  let hasWaiting = false;
  // Children the shell reports but the client has not loaded, summed across members.
  let unloadedAttentionCount = 0;
  let unloadedRunningCount = 0;
  const childByKey = new Map<string, ThreadCoordinationChildSummary>();
  const memberKeys = new Set(
    members.map((member) => scopedThreadKey(scopeThreadRef(member.environmentId, member.id))),
  );

  for (const member of members) {
    const key = scopedThreadKey(scopeThreadRef(member.environmentId, member.id));
    const state = coordinationByThreadKey.get(key);
    if (!state) continue;
    if (state.status === "child_needs_attention") {
      hasAttention = true;
    } else if (state.status === "waiting_on_children") {
      hasWaiting = true;
    } else {
      continue;
    }
    const parentKey = coordinatedParentKey(member);
    // A parent in a working state is skipped above, so it counts none of this member's children.
    const parentState =
      parentKey !== null && memberKeys.has(parentKey)
        ? coordinationByThreadKey.get(parentKey)
        : undefined;
    const parentCountsChildren =
      parentState?.status === "child_needs_attention" ||
      parentState?.status === "waiting_on_children";
    if (!parentCountsChildren) {
      let loadedAttention = 0;
      for (const child of state.activeChildren) {
        if (child.status === "needs_attention") loadedAttention += 1;
      }
      const loadedRunning = state.activeChildren.length - loadedAttention;
      unloadedAttentionCount += Math.max(0, state.attentionChildCount - loadedAttention);
      unloadedRunningCount += Math.max(0, state.runningChildCount - loadedRunning);
    }
    for (const child of state.activeChildren) {
      const existing = childByKey.get(child.threadKey);
      if (
        !existing ||
        GROUP_CHILD_STATUS_RANK[child.status] < GROUP_CHILD_STATUS_RANK[existing.status]
      ) {
        childByKey.set(child.threadKey, child);
      }
    }
  }

  if (!hasAttention && !hasWaiting) return null;

  const activeChildren = [...childByKey.values()].sort((a, b) => {
    const rankDiff = GROUP_CHILD_STATUS_RANK[a.status] - GROUP_CHILD_STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    const titleDiff = a.title.localeCompare(b.title);
    if (titleDiff !== 0) return titleDiff;
    return a.threadKey.localeCompare(b.threadKey);
  });
  let loadedAttentionCount = 0;
  for (const child of activeChildren) {
    if (child.status === "needs_attention") loadedAttentionCount += 1;
  }

  if (hasAttention) {
    return {
      status: "child_needs_attention",
      count: loadedAttentionCount + unloadedAttentionCount,
      activeChildren,
    };
  }
  return {
    status: "waiting_on_children",
    count: activeChildren.length - loadedAttentionCount + unloadedRunningCount,
    activeChildren,
  };
}
