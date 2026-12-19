import {
  THREAD_GROUP_MAX_DEPTH,
  validateThreadGroupParent,
  type EnvironmentId,
  type OrchestrationV2AppThreadLineage,
  type OrchestrationV2DelegatedFrom,
  type ThreadGroup,
  type ThreadGroupId,
  type ThreadGroupParentMap,
  type ThreadHierarchyRole,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@deva/contracts";
import { visibleThreadPullRequests } from "@deva/shared/threadPullRequests";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveThreadListRowStatus, type ThreadListRowStatusInput } from "./threadStatus.ts";

export interface GroupedThreadLike {
  readonly group?: ThreadGroup | null | undefined;
  readonly groupPinnedAt?: string | null | undefined;
  readonly pinnedAt?: string | null | undefined;
  readonly pinOrderKey?: string | null | undefined;
}

export interface HierarchyThreadLike extends GroupedThreadLike {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly hierarchyParentThreadId?: ThreadId | null | undefined;
  readonly hierarchyRole?: ThreadHierarchyRole | null | undefined;
  readonly lineage?:
    | Pick<OrchestrationV2AppThreadLineage, "parentThreadId" | "relationshipToParent">
    | null
    | undefined;
  readonly delegatedFrom?:
    | Pick<OrchestrationV2DelegatedFrom, "environmentId" | "threadId">
    | null
    | undefined;
  readonly forkedFrom?: EnvironmentThreadShell["forkedFrom"] | null | undefined;
}

export interface ThreadGroupTreeNode<T extends GroupedThreadLike = GroupedThreadLike> {
  readonly group: ThreadGroup;
  readonly parentId: string | null;
  /** 0-based visual depth in the resolved tree (root = 0). */
  readonly depth: number;
  /** Root-to-parent ancestor group ids (empty for root groups). */
  readonly ancestorIds: readonly string[];
  readonly childGroupIds: readonly string[];
  readonly directMembers: readonly T[];
  /** Pre-order members across this group and all descendant sub-groups. */
  readonly allMembers: readonly T[];
  /** Pre-order strict descendant group ids. */
  readonly descendantGroupIds: readonly string[];
  readonly totalMemberCount: number;
  /** Earliest input index among all members in this group's subtree. */
  readonly firstMemberIndex: number;
  /** True when this nested sub-group is pinned above unpinned sibling sub-groups. */
  readonly pinned: boolean;
  /** Number of direct members anchored at the top of this group via `groupPinnedAt`. */
  readonly pinnedMemberCount: number;
}

export interface ThreadGroupTree<T extends GroupedThreadLike = GroupedThreadLike> {
  readonly nodesById: ReadonlyMap<string, ThreadGroupTreeNode<T>>;
  readonly rootGroupIds: readonly string[];
  readonly brokenCycleGroupIds: readonly string[];
}

export interface BuildThreadGroupTreeOptions {
  /** Optional icon overrides keyed by group id (for example, read from all loaded threads). */
  readonly groupIcons?: ReadonlyMap<string, NonNullable<ThreadGroup["icon"]>>;
}

function toThreadGroupParentMap(
  groups: ThreadGroupParentMap | ReadonlyArray<ThreadGroup>,
): ThreadGroupParentMap {
  if (!Array.isArray(groups)) return groups as ThreadGroupParentMap;
  const map = new Map<ThreadGroupId, ThreadGroup>();
  for (const group of groups) {
    if (!map.has(group.id)) map.set(group.id, group);
  }
  return map;
}

function toThreadGroupMap(
  groups:
    | ReadonlyMap<string, ThreadGroup>
    | ReadonlyArray<ThreadGroup>
    | ThreadGroupTree<GroupedThreadLike>,
): ReadonlyMap<string, ThreadGroup> {
  if ("nodesById" in groups) {
    const map = new Map<string, ThreadGroup>();
    for (const [id, node] of groups.nodesById) {
      map.set(id, node.group);
    }
    return map;
  }
  if (!Array.isArray(groups)) return groups as ReadonlyMap<string, ThreadGroup>;
  const map = new Map<string, ThreadGroup>();
  for (const group of groups) {
    if (!map.has(group.id)) map.set(group.id, group);
  }
  return map;
}

/**
 * Builds the canonical nested thread group tree from a section or full thread list.
 * Promotes dangling `parentGroupId` links to roots and deterministically breaks cycles.
 */
export function buildThreadGroupTree<T extends GroupedThreadLike>(
  threads: readonly T[],
  options?: BuildThreadGroupTreeOptions,
): ThreadGroupTree<T> {
  const directMembersById = new Map<
    string,
    Array<{ readonly thread: T; readonly index: number }>
  >();
  const rawGroupById = new Map<string, ThreadGroup>();
  const directFirstIndex = new Map<string, number>();

  for (let index = 0; index < threads.length; index += 1) {
    const thread = threads[index]!;
    const group = thread.group;
    if (!group) continue;
    const members = directMembersById.get(group.id);
    if (members) {
      members.push({ thread, index });
      let existing = rawGroupById.get(group.id)!;
      if (!existing.icon && group.icon) {
        existing = { ...existing, icon: group.icon };
        rawGroupById.set(group.id, existing);
      }
      if (existing.parentGroupId === undefined && group.parentGroupId !== undefined) {
        existing = { ...existing, parentGroupId: group.parentGroupId };
        rawGroupById.set(group.id, existing);
      }
      if (existing.pinned !== true && group.pinned === true) {
        existing = { ...existing, pinned: true };
        rawGroupById.set(group.id, existing);
      }
    } else {
      directMembersById.set(group.id, [{ thread, index }]);
      directFirstIndex.set(group.id, index);
      const overrideIcon = options?.groupIcons?.get(group.id);
      rawGroupById.set(
        group.id,
        overrideIcon && !group.icon ? { ...group, icon: overrideIcon } : group,
      );
    }
  }

  if (directMembersById.size === 0) {
    return {
      nodesById: new Map(),
      rootGroupIds: [],
      brokenCycleGroupIds: [],
    };
  }

  const groupIds = [...directMembersById.keys()].sort((a, b) => {
    const diff = directFirstIndex.get(a)! - directFirstIndex.get(b)!;
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  const parentById = new Map<string, string | null>();
  const brokenCycleSet = new Set<string>();

  for (const id of groupIds) {
    const candidate = rawGroupById.get(id)!.parentGroupId ?? null;
    if (candidate === id) {
      brokenCycleSet.add(id);
      parentById.set(id, null);
    } else if (candidate !== null && directMembersById.has(candidate)) {
      parentById.set(id, candidate);
    } else {
      parentById.set(id, null);
    }
  }

  // Deterministic cycle breaking: walk parent chains and cut at the highest-priority node in any cycle.
  const visitState = new Map<string, 1 | 2>();
  for (const startId of groupIds) {
    if (visitState.get(startId) === 2) continue;
    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let current: string | null = startId;
    while (current !== null && visitState.get(current) !== 2) {
      const cycleStart = pathIndex.get(current);
      if (cycleStart !== undefined) {
        const cycle = path.slice(cycleStart);
        let breakId = cycle[0]!;
        for (let i = 1; i < cycle.length; i += 1) {
          const candidate = cycle[i]!;
          const idxDiff = directFirstIndex.get(candidate)! - directFirstIndex.get(breakId)!;
          if (idxDiff < 0 || (idxDiff === 0 && candidate.localeCompare(breakId) < 0)) {
            breakId = candidate;
          }
        }
        parentById.set(breakId, null);
        brokenCycleSet.add(breakId);
        break;
      }
      pathIndex.set(current, path.length);
      path.push(current);
      visitState.set(current, 1);
      current = parentById.get(current) ?? null;
    }
    for (const id of path) {
      visitState.set(id, 2);
    }
  }

  const rawChildrenById = new Map<string, string[]>();
  const rawRoots: string[] = [];
  for (const id of groupIds) {
    const parentId = parentById.get(id) ?? null;
    if (parentId === null) {
      rawRoots.push(id);
    } else {
      const list = rawChildrenById.get(parentId);
      if (list) list.push(id);
      else rawChildrenById.set(parentId, [id]);
    }
  }

  const subtreePriorityIndex = new Map<string, number>();
  const computePriority = (id: string): number => {
    const cached = subtreePriorityIndex.get(id);
    if (cached !== undefined) return cached;
    let best = directFirstIndex.get(id)!;
    const children = rawChildrenById.get(id);
    if (children) {
      for (const childId of children) {
        best = Math.min(best, computePriority(childId));
      }
    }
    subtreePriorityIndex.set(id, best);
    return best;
  };
  for (const id of groupIds) {
    computePriority(id);
  }

  const compareGroupIds = (a: string, b: string, prioritizePinned: boolean): number => {
    if (prioritizePinned) {
      const pinnedA = rawGroupById.get(a)!.pinned === true;
      const pinnedB = rawGroupById.get(b)!.pinned === true;
      if (pinnedA !== pinnedB) return pinnedA ? -1 : 1;
    }
    const prioDiff = subtreePriorityIndex.get(a)! - subtreePriorityIndex.get(b)!;
    if (prioDiff !== 0) return prioDiff;
    const directDiff = directFirstIndex.get(a)! - directFirstIndex.get(b)!;
    if (directDiff !== 0) return directDiff;
    const nameDiff = rawGroupById.get(a)!.name.localeCompare(rawGroupById.get(b)!.name);
    return nameDiff !== 0 ? nameDiff : a.localeCompare(b);
  };

  const memberPinTier = (thread: T): 0 | 1 | 2 =>
    thread.groupPinnedAt != null ? 0 : thread.pinnedAt != null ? 1 : 2;

  const sortDirectMembers = (
    entries: readonly { readonly thread: T; readonly index: number }[],
  ): readonly T[] => {
    if (entries.length < 2) return entries.map((entry) => entry.thread);
    return [...entries]
      .sort((a, b) => {
        const tierA = memberPinTier(a.thread);
        const tierB = memberPinTier(b.thread);
        if (tierA !== tierB) return tierA - tierB;
        if (tierA === 0) {
          const keyA = a.thread.pinOrderKey ?? null;
          const keyB = b.thread.pinOrderKey ?? null;
          if (keyA !== null && keyB !== null && keyA !== keyB) {
            return keyA < keyB ? -1 : 1;
          }
          if (keyA !== null || keyB !== null) {
            return keyA !== null ? -1 : 1;
          }
          const isoA = a.thread.groupPinnedAt ?? "";
          const isoB = b.thread.groupPinnedAt ?? "";
          const msA = Date.parse(isoA);
          const msB = Date.parse(isoB);
          if (Number.isFinite(msA) && Number.isFinite(msB) && msA !== msB) {
            return msB - msA;
          }
          if (isoA !== isoB) {
            return isoB.localeCompare(isoA);
          }
        }
        return a.index - b.index;
      })
      .map((entry) => entry.thread);
  };

  const rootGroupIds = [...rawRoots].sort((a, b) => compareGroupIds(a, b, false));
  const nodesById = new Map<string, ThreadGroupTreeNode<T>>();

  const buildNode = (id: string, ancestors: readonly string[]): ThreadGroupTreeNode<T> => {
    const childGroupIds = [...(rawChildrenById.get(id) ?? [])].sort((a, b) =>
      compareGroupIds(a, b, true),
    );
    const directMembers = sortDirectMembers(directMembersById.get(id)!);
    const pinnedMemberCount = directMembers.reduce(
      (count, member) => count + (member.groupPinnedAt != null ? 1 : 0),
      0,
    );
    const allMembers: T[] = [...directMembers];
    const descendantGroupIds: string[] = [];
    const childAncestors = [...ancestors, id];
    for (const childId of childGroupIds) {
      const childNode = buildNode(childId, childAncestors);
      descendantGroupIds.push(childId, ...childNode.descendantGroupIds);
      allMembers.push(...childNode.allMembers);
    }
    const rawGroup = rawGroupById.get(id)!;
    const parentId = parentById.get(id) ?? null;
    const overrideIcon = options?.groupIcons?.get(id);
    const icon = rawGroup.icon ?? overrideIcon;
    const pinned = parentId !== null && rawGroup.pinned === true;
    const group: ThreadGroup = {
      id: rawGroup.id,
      name: rawGroup.name,
      ...(icon ? { icon } : {}),
      ...(parentId !== null ? { parentGroupId: parentId as ThreadGroupId } : {}),
      ...(pinned ? { pinned: true } : {}),
    };
    const node: ThreadGroupTreeNode<T> = {
      group,
      parentId,
      depth: ancestors.length,
      ancestorIds: ancestors,
      childGroupIds,
      directMembers,
      allMembers,
      descendantGroupIds,
      totalMemberCount: allMembers.length,
      firstMemberIndex: subtreePriorityIndex.get(id)!,
      pinned,
      pinnedMemberCount,
    };
    nodesById.set(id, node);
    return node;
  };

  for (const rootId of rootGroupIds) {
    buildNode(rootId, []);
  }

  return {
    nodesById,
    rootGroupIds,
    brokenCycleGroupIds: [...brokenCycleSet].sort(),
  };
}

/** Root group id of `groupId` in `tree`, or `groupId` if not present. */
export function rootGroupIdOf(tree: ThreadGroupTree<GroupedThreadLike>, groupId: string): string {
  const node = tree.nodesById.get(groupId);
  return node?.ancestorIds[0] ?? groupId;
}

/** Returns true when setting `groupId`'s parent to `candidateParentId` would introduce a cycle. */
export function wouldCreateGroupCycle(
  groupId: string,
  candidateParentId: string | null | undefined,
  groups: ThreadGroupParentMap | ReadonlyArray<ThreadGroup>,
): boolean {
  if (candidateParentId == null) return false;
  if (candidateParentId === groupId) return true;
  const map = toThreadGroupParentMap(groups);
  const visited = new Set<string>([groupId]);
  let current: string | null | undefined = candidateParentId;
  while (current != null) {
    if (current === groupId) return true;
    if (visited.has(current)) return false;
    visited.add(current);
    const entry: ThreadGroupId | Pick<ThreadGroup, "parentGroupId"> | null | undefined = map.get(
      current as ThreadGroupId,
    );
    if (entry === undefined || entry === null) return false;
    current = typeof entry === "string" ? entry : (entry.parentGroupId ?? null);
  }
  return false;
}

/**
 * Checks whether `groupId` (or a new group when `groupId` is null) can be nested under
 * `parentGroupId` without forming a cycle or exceeding `THREAD_GROUP_MAX_DEPTH`.
 */
export function canNestThreadGroup(
  groupId: string | null,
  parentGroupId: string | null | undefined,
  groups: ThreadGroupParentMap | ReadonlyArray<ThreadGroup>,
  maxDepth: number = THREAD_GROUP_MAX_DEPTH,
): boolean {
  if (parentGroupId == null) return true;
  const map = toThreadGroupParentMap(groups);
  const effectiveId = (groupId ?? "__new_thread_group__") as ThreadGroupId;
  return validateThreadGroupParent({
    groupId: effectiveId,
    parentGroupId: parentGroupId as ThreadGroupId,
    groups: map,
    maxDepth,
  }).ok;
}

/** Root-to-self breadcrumb path of `ThreadGroup` entries (cycle-safe). */
export function groupBreadcrumbPath(
  groupId: string,
  groups:
    | ReadonlyMap<string, ThreadGroup>
    | ReadonlyArray<ThreadGroup>
    | ThreadGroupTree<GroupedThreadLike>,
): readonly ThreadGroup[] {
  const map = toThreadGroupMap(groups);
  const path: ThreadGroup[] = [];
  const visited = new Set<string>();
  let currentId: string | null | undefined = groupId;
  while (currentId != null && !visited.has(currentId)) {
    const group = map.get(currentId);
    if (!group) break;
    visited.add(currentId);
    path.push(group);
    currentId = group.parentGroupId ?? null;
  }
  path.reverse();
  return path;
}

/** Formats a group's root-to-self breadcrumb label (for example, `"Parent / Child"`). */
export function formatGroupBreadcrumb(
  groupId: string,
  groups:
    | ReadonlyMap<string, ThreadGroup>
    | ReadonlyArray<ThreadGroup>
    | ThreadGroupTree<GroupedThreadLike>,
  separator = " / ",
): string {
  return groupBreadcrumbPath(groupId, groups)
    .map((group) => group.name)
    .join(separator);
}

/** Returns `[groupId, ...descendantGroupIds]` for a group in `tree`, or `[]` if absent. */
export function groupSubtreeIds(
  tree: ThreadGroupTree<GroupedThreadLike>,
  groupId: string,
): readonly string[] {
  const node = tree.nodesById.get(groupId);
  return node ? [node.group.id, ...node.descendantGroupIds] : [];
}

export type FlattenedGroupSectionItem<T extends GroupedThreadLike = GroupedThreadLike> =
  | {
      readonly kind: "group";
      readonly groupId: string;
      readonly node: ThreadGroupTreeNode<T>;
      readonly depth: number;
      readonly parentGroupId: string | null;
      readonly ancestorGroupIds: readonly string[];
      readonly collapsed: boolean;
      readonly containsActiveThread: boolean;
    }
  | {
      readonly kind: "thread";
      readonly thread: T;
      readonly threadKey: string;
      readonly groupId: string | null;
      readonly depth: number;
      readonly ancestorGroupIds: readonly string[];
      readonly hidden: boolean;
      readonly isActiveThread: boolean;
      readonly lastVisibleInGroup: boolean;
    };

export interface FlattenGroupTreeForSectionInput<T extends GroupedThreadLike> {
  readonly threads: readonly T[];
  readonly tree?: ThreadGroupTree<T> | undefined;
  readonly isCollapsed: (groupId: string) => boolean;
  readonly getThreadKey: (thread: T) => string;
  readonly activeThreadKey?: string | null | undefined;
  /** Emits all root group trees before ungrouped threads when true. */
  readonly groupsFirst?: boolean | undefined;
  /** Keeps hidden collapsed threads in the output with `hidden: true` when true. */
  readonly includeHiddenThreads?: boolean | undefined;
}

/**
 * Flattens a section's group forest and ungrouped threads in pre-order.
 * Collapsing a parent hides descendant groups and threads except the active thread
 * (`activeThreadKey`) and its direct ancestor group headings.
 */
export function flattenGroupTreeForSection<T extends GroupedThreadLike>(
  input: FlattenGroupTreeForSectionInput<T>,
): readonly FlattenedGroupSectionItem<T>[] {
  const tree = input.tree ?? buildThreadGroupTree(input.threads);
  const activeThreadKey = input.activeThreadKey ?? null;
  const includeHiddenThreads = input.includeHiddenThreads === true;

  const activeAncestorGroups = new Set<string>();
  if (activeThreadKey !== null) {
    const activeThread = input.threads.find(
      (thread) => input.getThreadKey(thread) === activeThreadKey,
    );
    const activeGroupId = activeThread?.group?.id;
    if (activeGroupId) {
      const node = tree.nodesById.get(activeGroupId);
      if (node) {
        activeAncestorGroups.add(activeGroupId);
        for (const ancestorId of node.ancestorIds) {
          activeAncestorGroups.add(ancestorId);
        }
      }
    }
  }

  const out: Array<
    | Extract<FlattenedGroupSectionItem<T>, { kind: "group" }>
    | {
        readonly kind: "thread";
        readonly thread: T;
        readonly threadKey: string;
        readonly groupId: string | null;
        readonly depth: number;
        readonly ancestorGroupIds: readonly string[];
        readonly hidden: boolean;
        readonly isActiveThread: boolean;
        lastVisibleInGroup: boolean;
      }
  > = [];

  const emitGroupSubtree = (groupId: string, ancestorCollapsed: boolean): void => {
    const node = tree.nodesById.get(groupId);
    if (!node) return;
    const containsActiveThread = activeAncestorGroups.has(groupId);
    if (ancestorCollapsed && !containsActiveThread) {
      if (includeHiddenThreads) {
        for (const member of node.directMembers) {
          out.push({
            kind: "thread",
            thread: member,
            threadKey: input.getThreadKey(member),
            groupId,
            depth: node.depth,
            ancestorGroupIds: [...node.ancestorIds, groupId],
            hidden: true,
            isActiveThread: false,
            lastVisibleInGroup: false,
          });
        }
        for (const childId of node.childGroupIds) {
          emitGroupSubtree(childId, true);
        }
      }
      return;
    }

    const collapsed = input.isCollapsed(groupId);
    out.push({
      kind: "group",
      groupId,
      node,
      depth: node.depth,
      parentGroupId: node.parentId,
      ancestorGroupIds: node.ancestorIds,
      collapsed,
      containsActiveThread,
    });

    const effectiveCollapsed = ancestorCollapsed || collapsed;
    const threadAncestorGroupIds = [...node.ancestorIds, groupId];
    let lastVisibleDirectThread: Extract<(typeof out)[number], { kind: "thread" }> | undefined;

    for (const member of node.directMembers) {
      const threadKey = input.getThreadKey(member);
      const isActiveThread = activeThreadKey !== null && threadKey === activeThreadKey;
      const hidden = effectiveCollapsed && !isActiveThread;
      if (hidden && !includeHiddenThreads) continue;
      const entry = {
        kind: "thread" as const,
        thread: member,
        threadKey,
        groupId,
        depth: node.depth,
        ancestorGroupIds: threadAncestorGroupIds,
        hidden,
        isActiveThread,
        lastVisibleInGroup: false,
      };
      out.push(entry);
      if (!hidden) lastVisibleDirectThread = entry;
    }

    let hasVisibleChildHeading = false;
    for (const childId of node.childGroupIds) {
      const beforeLength = out.length;
      emitGroupSubtree(childId, effectiveCollapsed);
      for (let i = beforeLength; i < out.length; i += 1) {
        if (out[i]!.kind === "group") {
          hasVisibleChildHeading = true;
          break;
        }
      }
    }

    if (lastVisibleDirectThread && !hasVisibleChildHeading) {
      lastVisibleDirectThread.lastVisibleInGroup = true;
    }
  };

  if (input.groupsFirst) {
    for (const rootId of tree.rootGroupIds) {
      emitGroupSubtree(rootId, false);
    }
    for (const thread of input.threads) {
      if (thread.group) continue;
      const threadKey = input.getThreadKey(thread);
      out.push({
        kind: "thread",
        thread,
        threadKey,
        groupId: null,
        depth: 0,
        ancestorGroupIds: [],
        hidden: false,
        isActiveThread: activeThreadKey !== null && threadKey === activeThreadKey,
        lastVisibleInGroup: false,
      });
    }
    return out;
  }

  const emittedRoots = new Set<string>();
  for (const thread of input.threads) {
    if (!thread.group) {
      const threadKey = input.getThreadKey(thread);
      out.push({
        kind: "thread",
        thread,
        threadKey,
        groupId: null,
        depth: 0,
        ancestorGroupIds: [],
        hidden: false,
        isActiveThread: activeThreadKey !== null && threadKey === activeThreadKey,
        lastVisibleInGroup: false,
      });
      continue;
    }
    const rootId = rootGroupIdOf(tree, thread.group.id);
    if (emittedRoots.has(rootId)) continue;
    emittedRoots.add(rootId);
    emitGroupSubtree(rootId, false);
  }
  return out;
}

export type ThreadHierarchyEdgeKind = "child" | "fork" | "subagent" | "delegated";

export interface ThreadHierarchyNode<T extends HierarchyThreadLike = HierarchyThreadLike> {
  readonly threadKey: string;
  readonly thread: T;
  readonly parentKey: string | null;
  readonly childKeys: readonly string[];
  readonly descendantCount: number;
  readonly depth: number;
  readonly edgeKind: ThreadHierarchyEdgeKind | null;
  readonly hierarchyRole: ThreadHierarchyRole | null;
}

export interface ThreadHierarchyEdge {
  readonly id: string;
  readonly sourceKey: string;
  readonly targetKey: string;
  readonly kind: ThreadHierarchyEdgeKind;
}

export interface ThreadHierarchyIndex<T extends HierarchyThreadLike = HierarchyThreadLike> {
  readonly nodesByKey: ReadonlyMap<string, ThreadHierarchyNode<T>>;
  readonly rootKeys: readonly string[];
  readonly edges: readonly ThreadHierarchyEdge[];
  readonly brokenCycleKeys: readonly string[];
}

export interface ResolveThreadHierarchyOptions {
  /** Whether to include provider-native/subagent threads (default: true). */
  readonly includeSubagents?: boolean | undefined;
}

function threadKeyOf(thread: Pick<HierarchyThreadLike, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function compareThreadTieBreak(
  a: { readonly createdAt?: string | undefined; readonly key: string },
  b: { readonly createdAt?: string | undefined; readonly key: string },
): number {
  const createdA = a.createdAt ?? "";
  const createdB = b.createdAt ?? "";
  if (createdA !== createdB) return createdA.localeCompare(createdB);
  return a.key.localeCompare(b.key);
}

/**
 * Resolves the cycle-safe parent-child hierarchy indexed by `scopedThreadKey`.
 * Priority: `hierarchyParentThreadId` ("child") > `lineage.parentThreadId` ("fork" | "subagent")
 * > `delegatedFrom` ("delegated") > `forkedFrom.type === "run"` ("fork").
 */
export function resolveThreadHierarchy<T extends HierarchyThreadLike>(
  threads: readonly T[],
  options?: ResolveThreadHierarchyOptions,
): ThreadHierarchyIndex<T> {
  const includeSubagents = options?.includeSubagents !== false;
  const threadByKey = new Map<string, T>();
  const orderedKeys: string[] = [];

  for (const thread of threads) {
    if (!includeSubagents && thread.lineage?.relationshipToParent === "subagent") continue;
    const key = threadKeyOf(thread);
    if (threadByKey.has(key)) continue;
    threadByKey.set(key, thread);
    orderedKeys.push(key);
  }

  if (orderedKeys.length === 0) {
    return {
      nodesByKey: new Map(),
      rootKeys: [],
      edges: [],
      brokenCycleKeys: [],
    };
  }

  const parentByKey = new Map<string, string | null>();
  const edgeKindByKey = new Map<string, ThreadHierarchyEdgeKind | null>();
  const brokenCycleSet = new Set<string>();

  for (const key of orderedKeys) {
    const thread = threadByKey.get(key)!;
    let candidateParentKey: string | null = null;
    let candidateKind: ThreadHierarchyEdgeKind | null = null;

    if (thread.hierarchyParentThreadId != null) {
      candidateParentKey = scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.hierarchyParentThreadId),
      );
      candidateKind = "child";
    } else if (thread.lineage?.parentThreadId != null) {
      candidateParentKey = scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.lineage.parentThreadId),
      );
      candidateKind = thread.lineage.relationshipToParent === "subagent" ? "subagent" : "fork";
    } else if (thread.delegatedFrom != null) {
      candidateParentKey = scopedThreadKey(
        scopeThreadRef(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId),
      );
      candidateKind = "delegated";
    } else if (thread.forkedFrom?.type === "run") {
      candidateParentKey = scopedThreadKey(
        scopeThreadRef(thread.environmentId, thread.forkedFrom.threadId),
      );
      candidateKind = "fork";
    }

    if (candidateParentKey === key) {
      brokenCycleSet.add(key);
      parentByKey.set(key, null);
      edgeKindByKey.set(key, null);
    } else if (candidateParentKey !== null && threadByKey.has(candidateParentKey)) {
      parentByKey.set(key, candidateParentKey);
      edgeKindByKey.set(key, candidateKind);
    } else {
      parentByKey.set(key, null);
      edgeKindByKey.set(key, null);
    }
  }

  // Deterministic cycle breaking across parent chains.
  const sortedKeysForCycleBreak = [...orderedKeys].sort((a, b) =>
    compareThreadTieBreak(
      { createdAt: threadByKey.get(a)!.createdAt, key: a },
      { createdAt: threadByKey.get(b)!.createdAt, key: b },
    ),
  );
  const visitState = new Map<string, 1 | 2>();
  for (const startKey of sortedKeysForCycleBreak) {
    if (visitState.get(startKey) === 2) continue;
    const path: string[] = [];
    const pathIndex = new Map<string, number>();
    let current: string | null = startKey;
    while (current !== null && visitState.get(current) !== 2) {
      const cycleStart = pathIndex.get(current);
      if (cycleStart !== undefined) {
        const cycle = path.slice(cycleStart);
        let breakKey = cycle[0]!;
        for (let i = 1; i < cycle.length; i += 1) {
          const candidate = cycle[i]!;
          if (
            compareThreadTieBreak(
              { createdAt: threadByKey.get(candidate)!.createdAt, key: candidate },
              { createdAt: threadByKey.get(breakKey)!.createdAt, key: breakKey },
            ) < 0
          ) {
            breakKey = candidate;
          }
        }
        parentByKey.set(breakKey, null);
        edgeKindByKey.set(breakKey, null);
        brokenCycleSet.add(breakKey);
        break;
      }
      pathIndex.set(current, path.length);
      path.push(current);
      visitState.set(current, 1);
      current = parentByKey.get(current) ?? null;
    }
    for (const k of path) {
      visitState.set(k, 2);
    }
  }

  const childrenByKey = new Map<string, string[]>();
  const rootKeys: string[] = [];
  const edges: ThreadHierarchyEdge[] = [];

  for (const key of orderedKeys) {
    const parentKey = parentByKey.get(key) ?? null;
    if (parentKey === null) {
      rootKeys.push(key);
    } else {
      const list = childrenByKey.get(parentKey);
      if (list) list.push(key);
      else childrenByKey.set(parentKey, [key]);
      const kind = edgeKindByKey.get(key) ?? "child";
      edges.push({
        id: `${parentKey}->${key}`,
        sourceKey: parentKey,
        targetKey: key,
        kind,
      });
    }
  }

  const nodesByKey = new Map<string, ThreadHierarchyNode<T>>();
  const buildNode = (key: string, depth: number): number => {
    const childKeys = childrenByKey.get(key) ?? [];
    let descendantCount = 0;
    for (const childKey of childKeys) {
      descendantCount += 1 + buildNode(childKey, depth + 1);
    }
    const thread = threadByKey.get(key)!;
    nodesByKey.set(key, {
      threadKey: key,
      thread,
      parentKey: parentByKey.get(key) ?? null,
      childKeys,
      descendantCount,
      depth,
      edgeKind: edgeKindByKey.get(key) ?? null,
      hierarchyRole: thread.hierarchyRole ?? null,
    });
    return descendantCount;
  };

  for (const rootKey of rootKeys) {
    buildNode(rootKey, 0);
  }

  return {
    nodesByKey,
    rootKeys,
    edges,
    brokenCycleKeys: [...brokenCycleSet].sort(),
  };
}

export type TopologyGraphDirection = "LR" | "TB";

export interface TopologyGraphLayoutOptions {
  readonly direction?: TopologyGraphDirection | undefined;
  readonly nodeWidth?: number | undefined;
  readonly nodeHeight?: number | undefined;
  readonly rankGap?: number | undefined;
  readonly nodeGap?: number | undefined;
  readonly componentGap?: number | undefined;
  readonly groupPadding?: number | undefined;
  readonly includeSubagents?: boolean | undefined;
  readonly collapsedGroupIds?: ReadonlySet<string> | undefined;
}

export interface TopologyGraphNode<T extends HierarchyThreadLike = HierarchyThreadLike> {
  readonly id: string;
  readonly threadKey: string;
  readonly thread: T;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rank: number;
  readonly componentIndex: number;
  readonly isSingleton: boolean;
  readonly groupId: string | null;
  readonly groupDepth: number;
  readonly parentKey: string | null;
  readonly childKeys: readonly string[];
  readonly descendantCount: number;
  readonly hierarchyDepth: number;
  readonly edgeKind: ThreadHierarchyEdgeKind | null;
  readonly hierarchyRole: ThreadHierarchyRole | null;
}

export interface TopologyGraphEdge {
  readonly id: string;
  readonly sourceKey: string;
  readonly targetKey: string;
  readonly kind: ThreadHierarchyEdgeKind;
  readonly path: string;
}

export interface GroupClusterBox {
  readonly groupId: string;
  readonly group: ThreadGroup;
  readonly parentGroupId: string | null;
  readonly depth: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly collapsed: boolean;
  readonly memberKeys: readonly string[];
  readonly totalMemberCount: number;
}

export interface ThreadTopologyGraphLayout<T extends HierarchyThreadLike = HierarchyThreadLike> {
  readonly direction: TopologyGraphDirection;
  readonly nodes: readonly TopologyGraphNode<T>[];
  readonly nodesByKey: ReadonlyMap<string, TopologyGraphNode<T>>;
  readonly edges: readonly TopologyGraphEdge[];
  readonly groupBoxes: readonly GroupClusterBox[];
  readonly groupBoxesById: ReadonlyMap<string, GroupClusterBox>;
  readonly bounds: { readonly width: number; readonly height: number };
  readonly groupTree: ThreadGroupTree<T>;
  readonly hierarchy: ThreadHierarchyIndex<T>;
  readonly structuredComponentCount: number;
  readonly singletonCount: number;
}

function roundCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

function buildCubicBezierPath(
  source: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  target: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  direction: TopologyGraphDirection,
): string {
  if (direction === "TB") {
    const x1 = roundCoord(source.x + source.width / 2);
    const y1 = roundCoord(source.y + source.height);
    const x2 = roundCoord(target.x + target.width / 2);
    const y2 = roundCoord(target.y);
    const dy = roundCoord(Math.max(24, Math.abs(y2 - y1) * 0.5));
    return `M ${x1} ${y1} C ${x1} ${roundCoord(y1 + dy)}, ${x2} ${roundCoord(y2 - dy)}, ${x2} ${y2}`;
  }
  const x1 = roundCoord(source.x + source.width);
  const y1 = roundCoord(source.y + source.height / 2);
  const x2 = roundCoord(target.x);
  const y2 = roundCoord(target.y + target.height / 2);
  const dx = roundCoord(Math.max(24, Math.abs(x2 - x1) * 0.5));
  return `M ${x1} ${y1} C ${roundCoord(x1 + dx)} ${y1}, ${roundCoord(x2 - dx)} ${y2}, ${x2} ${y2}`;
}

/**
 * Deterministic 5-stage layered DAG layout (DAG normalization, group-merged WCCs, Kahn ranking,
 * 2-pass barycenter ordering, and bottom-up nested cluster boxes + singleton grid + Bezier edges).
 */
export function layoutThreadTopologyGraph<T extends HierarchyThreadLike>(
  threads: readonly T[],
  options?: TopologyGraphLayoutOptions,
): ThreadTopologyGraphLayout<T> {
  const direction: TopologyGraphDirection = options?.direction ?? "LR";
  const nodeWidth = options?.nodeWidth ?? 240;
  const nodeHeight = options?.nodeHeight ?? 74;
  const rankGap = options?.rankGap ?? 72;
  const nodeGap = options?.nodeGap ?? 18;
  const componentGap = options?.componentGap ?? 44;
  const groupPadding = options?.groupPadding ?? 20;
  const includeSubagents = options?.includeSubagents !== false;
  const collapsedGroupIds = options?.collapsedGroupIds;

  const filteredThreads = (
    includeSubagents
      ? [...threads]
      : threads.filter((thread) => thread.lineage?.relationshipToParent !== "subagent")
  ).sort((a, b) =>
    compareThreadTieBreak(
      { createdAt: a.createdAt, key: threadKeyOf(a) },
      { createdAt: b.createdAt, key: threadKeyOf(b) },
    ),
  );

  const groupTree = buildThreadGroupTree(filteredThreads);
  const hierarchy = resolveThreadHierarchy(filteredThreads, { includeSubagents });

  if (hierarchy.nodesByKey.size === 0) {
    return {
      direction,
      nodes: [],
      nodesByKey: new Map(),
      edges: [],
      groupBoxes: [],
      groupBoxesById: new Map(),
      bounds: { width: 0, height: 0 },
      groupTree,
      hierarchy,
      structuredComponentCount: 0,
      singletonCount: 0,
    };
  }

  // Determine which groups are effectively collapsed (topmost collapsed ancestor hides descendants).
  const collapsedTopGroups = new Set<string>();
  const hiddenByCollapsedGroup = new Map<string, string>(); // threadKey -> collapsedGroupId
  if (collapsedGroupIds && collapsedGroupIds.size > 0) {
    const walkCollapse = (groupId: string) => {
      const node = groupTree.nodesById.get(groupId);
      if (!node) return;
      if (collapsedGroupIds.has(groupId)) {
        collapsedTopGroups.add(groupId);
        for (const member of node.allMembers) {
          hiddenByCollapsedGroup.set(threadKeyOf(member), groupId);
        }
        return;
      }
      for (const childId of node.childGroupIds) {
        walkCollapse(childId);
      }
    };
    for (const rootId of groupTree.rootGroupIds) {
      walkCollapse(rootId);
    }
  }

  // Pre-order index of groups for deterministic group-respecting ordering.
  const groupPreOrder = new Map<string, number>();
  let preOrderCounter = 0;
  const assignPreOrder = (groupId: string) => {
    groupPreOrder.set(groupId, preOrderCounter++);
    const node = groupTree.nodesById.get(groupId);
    if (!node) return;
    for (const childId of node.childGroupIds) {
      assignPreOrder(childId);
    }
  };
  for (const rootId of groupTree.rootGroupIds) {
    assignPreOrder(rootId);
  }

  // Layout units: visible threads plus synthetic collapsed-group units.
  type LayoutUnit =
    | {
        readonly kind: "thread";
        readonly id: string;
        readonly hierarchyNode: ThreadHierarchyNode<T>;
        readonly groupId: string | null;
        readonly rootGroupId: string | null;
        readonly createdAt: string;
      }
    | {
        readonly kind: "collapsed-group";
        readonly id: string;
        readonly groupId: string;
        readonly rootGroupId: string;
        readonly createdAt: string;
      };

  const unitsById = new Map<string, LayoutUnit>();
  const unitIdForThreadKey = new Map<string, string>();

  for (const [threadKey, hNode] of hierarchy.nodesByKey) {
    const collapsedGroupId = hiddenByCollapsedGroup.get(threadKey);
    if (collapsedGroupId !== undefined) {
      const unitId = `collapsed-group:${collapsedGroupId}`;
      unitIdForThreadKey.set(threadKey, unitId);
      if (!unitsById.has(unitId)) {
        const gNode = groupTree.nodesById.get(collapsedGroupId)!;
        const earliest = gNode.allMembers.reduce(
          (min, m) => ((m.createdAt ?? "") < min ? (m.createdAt ?? "") : min),
          gNode.allMembers[0]?.createdAt ?? "",
        );
        unitsById.set(unitId, {
          kind: "collapsed-group",
          id: unitId,
          groupId: collapsedGroupId,
          rootGroupId: rootGroupIdOf(groupTree, collapsedGroupId),
          createdAt: earliest,
        });
      }
      continue;
    }
    const rawGroupId = hNode.thread.group?.id ?? null;
    const groupId = rawGroupId !== null && groupTree.nodesById.has(rawGroupId) ? rawGroupId : null;
    unitIdForThreadKey.set(threadKey, threadKey);
    unitsById.set(threadKey, {
      kind: "thread",
      id: threadKey,
      hierarchyNode: hNode,
      groupId,
      rootGroupId: groupId !== null ? rootGroupIdOf(groupTree, groupId) : null,
      createdAt: hNode.thread.createdAt ?? "",
    });
  }

  const compareUnits = (a: LayoutUnit, b: LayoutUnit): number => {
    const preA =
      a.groupId !== null
        ? (groupPreOrder.get(a.groupId) ?? Number.MAX_SAFE_INTEGER)
        : Number.MAX_SAFE_INTEGER;
    const preB =
      b.groupId !== null
        ? (groupPreOrder.get(b.groupId) ?? Number.MAX_SAFE_INTEGER)
        : Number.MAX_SAFE_INTEGER;
    if (preA !== preB) return preA - preB;
    return compareThreadTieBreak(
      { createdAt: a.createdAt, key: a.id },
      { createdAt: b.createdAt, key: b.id },
    );
  };

  const allUnitIds = [...unitsById.keys()].sort((a, b) =>
    compareUnits(unitsById.get(a)!, unitsById.get(b)!),
  );

  // Stage 1: DAG normalization (cycle-safe DFS back-edge break over unit edges).
  const rawAdj = new Map<
    string,
    Array<{ readonly target: string; readonly edge: ThreadHierarchyEdge }>
  >();
  const seenUnitEdge = new Set<string>();
  for (const edge of hierarchy.edges) {
    const u = unitIdForThreadKey.get(edge.sourceKey);
    const v = unitIdForThreadKey.get(edge.targetKey);
    if (!u || !v || u === v) continue;
    const pairKey = `${u}\0${v}`;
    if (seenUnitEdge.has(pairKey)) continue;
    seenUnitEdge.add(pairKey);
    const list = rawAdj.get(u);
    if (list) list.push({ target: v, edge });
    else rawAdj.set(u, [{ target: v, edge }]);
  }

  const dagOut = new Map<string, string[]>();
  const dagIn = new Map<string, string[]>();
  const validEdgeIds = new Set<string>();
  const dfsColor = new Map<string, 1 | 2>();

  const dfsNormalize = (u: string) => {
    dfsColor.set(u, 1);
    const outgoing = rawAdj.get(u);
    if (outgoing) {
      for (const { target: v, edge } of outgoing) {
        if (dfsColor.get(v) === 1) {
          // Back-edge: skip to guarantee strict DAG.
          continue;
        }
        validEdgeIds.add(edge.id);
        const outList = dagOut.get(u);
        if (outList) outList.push(v);
        else dagOut.set(u, [v]);
        const inList = dagIn.get(v);
        if (inList) inList.push(u);
        else dagIn.set(v, [u]);
        if (dfsColor.get(v) === undefined) {
          dfsNormalize(v);
        }
      }
    }
    dfsColor.set(u, 2);
  };

  for (const id of allUnitIds) {
    if (dfsColor.get(id) === undefined) {
      dfsNormalize(id);
    }
  }

  // Stage 2: Weakly connected components merged by shared root ThreadGroup.
  const dsuParent = new Map<string, string>();
  const find = (x: string): string => {
    let root = x;
    while (dsuParent.get(root) !== root) {
      root = dsuParent.get(root)!;
    }
    let cur = x;
    while (cur !== root) {
      const next = dsuParent.get(cur)!;
      dsuParent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) dsuParent.set(rb, ra);
  };

  for (const id of allUnitIds) {
    dsuParent.set(id, id);
  }
  for (const [u, targets] of dagOut) {
    for (const v of targets) {
      union(u, v);
    }
  }
  const firstUnitByRootGroup = new Map<string, string>();
  for (const id of allUnitIds) {
    const rootGroupId = unitsById.get(id)!.rootGroupId;
    if (rootGroupId === null) continue;
    const existing = firstUnitByRootGroup.get(rootGroupId);
    if (existing === undefined) {
      firstUnitByRootGroup.set(rootGroupId, id);
    } else {
      union(existing, id);
    }
  }

  const componentMembers = new Map<string, string[]>();
  for (const id of allUnitIds) {
    const root = find(id);
    const list = componentMembers.get(root);
    if (list) list.push(id);
    else componentMembers.set(root, [id]);
  }

  const structuredComponents: string[][] = [];
  const isolatedSingletons: LayoutUnit[] = [];

  for (const members of componentMembers.values()) {
    const hasEdges = members.some((id) => (dagOut.get(id)?.length ?? 0) > 0);
    const hasGroup = members.some((id) => unitsById.get(id)!.groupId !== null);
    if (!hasEdges && !hasGroup && members.length === 1) {
      isolatedSingletons.push(unitsById.get(members[0]!)!);
    } else {
      structuredComponents.push(members);
    }
  }

  structuredComponents.sort((a, b) => compareUnits(unitsById.get(a[0]!)!, unitsById.get(b[0]!)!));
  isolatedSingletons.sort(compareUnits);

  const primarySize = direction === "LR" ? nodeWidth : nodeHeight;
  const crossSize = direction === "LR" ? nodeHeight : nodeWidth;
  const primaryStep = primarySize + rankGap;
  const crossStep = crossSize + nodeGap;

  const finalNodeRects = new Map<
    string,
    { x: number; y: number; rank: number; componentIndex: number; isSingleton: boolean }
  >();
  const finalGroupBoxes: GroupClusterBox[] = [];
  const collapsedUnitRects = new Map<
    string,
    { x: number; y: number; width: number; height: number }
  >();

  let cursorCross = 0;
  let maxBoundsX = 0;
  let maxBoundsY = 0;

  // Layout each structured component via Stages 3, 4, and 5.
  for (let compIndex = 0; compIndex < structuredComponents.length; compIndex += 1) {
    const compIds = structuredComponents[compIndex]!;
    const compSet = new Set(compIds);

    // Stage 3: Kahn topological sort longest-path ranking (O(V+E)).
    const inDegree = new Map<string, number>();
    const rankOf = new Map<string, number>();
    for (const id of compIds) {
      const deg = (dagIn.get(id) ?? []).filter((p) => compSet.has(p)).length;
      inDegree.set(id, deg);
      rankOf.set(id, 0);
    }

    const queue = compIds
      .filter((id) => inDegree.get(id) === 0)
      .sort((a, b) => compareUnits(unitsById.get(a)!, unitsById.get(b)!));
    let qHead = 0;
    let maxRank = 0;
    while (qHead < queue.length) {
      const u = queue[qHead++]!;
      const uRank = rankOf.get(u)!;
      for (const v of dagOut.get(u) ?? []) {
        if (!compSet.has(v)) continue;
        const nextRank = uRank + 1;
        if (nextRank > rankOf.get(v)!) {
          rankOf.set(v, nextRank);
          if (nextRank > maxRank) maxRank = nextRank;
        }
        const remaining = inDegree.get(v)! - 1;
        inDegree.set(v, remaining);
        if (remaining === 0) {
          queue.push(v);
        }
      }
    }

    // Stage 4: 2-pass barycenter crossing minimization keyed by group tree pre-order.
    const layers: string[][] = Array.from({ length: maxRank + 1 }, () => []);
    for (const id of compIds) {
      layers[rankOf.get(id)!]!.push(id);
    }
    for (const layer of layers) {
      layer.sort((a, b) => compareUnits(unitsById.get(a)!, unitsById.get(b)!));
    }

    const orderPos = new Map<string, number>();
    const refreshLayerPositions = () => {
      for (const layer of layers) {
        for (let i = 0; i < layer.length; i += 1) {
          orderPos.set(layer[i]!, i);
        }
      }
    };
    refreshLayerPositions();

    const barycenterOf = (id: string, neighbors: readonly string[] | undefined): number => {
      if (!neighbors || neighbors.length === 0) return orderPos.get(id) ?? 0;
      let sum = 0;
      let count = 0;
      for (const n of neighbors) {
        const pos = orderPos.get(n);
        if (pos !== undefined) {
          sum += pos;
          count += 1;
        }
      }
      return count > 0 ? sum / count : (orderPos.get(id) ?? 0);
    };

    const sortLayerByBarycenter = (layer: string[], neighborMap: ReadonlyMap<string, string[]>) => {
      const scores = new Map<string, number>();
      for (const id of layer) {
        scores.set(id, barycenterOf(id, neighborMap.get(id)));
      }
      layer.sort((a, b) => {
        const unitA = unitsById.get(a)!;
        const unitB = unitsById.get(b)!;
        // Keep group tree pre-order primary so group members stay contiguous within ranks.
        const rootPreA =
          unitA.rootGroupId !== null
            ? (groupPreOrder.get(unitA.rootGroupId) ?? Number.MAX_SAFE_INTEGER)
            : Number.MAX_SAFE_INTEGER;
        const rootPreB =
          unitB.rootGroupId !== null
            ? (groupPreOrder.get(unitB.rootGroupId) ?? Number.MAX_SAFE_INTEGER)
            : Number.MAX_SAFE_INTEGER;
        if (rootPreA !== rootPreB) return rootPreA - rootPreB;
        const scoreDiff = scores.get(a)! - scores.get(b)!;
        if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
        return compareUnits(unitA, unitB);
      });
    };

    for (let pass = 0; pass < 2; pass += 1) {
      for (let r = 1; r <= maxRank; r += 1) {
        sortLayerByBarycenter(layers[r]!, dagIn);
        for (let i = 0; i < layers[r]!.length; i += 1) {
          orderPos.set(layers[r]![i]!, i);
        }
      }
      for (let r = maxRank - 1; r >= 0; r -= 1) {
        sortLayerByBarycenter(layers[r]!, dagOut);
        for (let i = 0; i < layers[r]!.length; i += 1) {
          orderPos.set(layers[r]![i]!, i);
        }
      }
    }

    // Stage 5: Hierarchical band coordinate assignment + bottom-up nested GroupClusterBox rects.
    // Partition component units into disjoint cross-axis bands by group tree hierarchy so nested
    // group cluster boxes strictly contain their descendants and never overlap sibling groups or
    // ungrouped nodes.
    const localPositions = new Map<string, { primary: number; cross: number }>();
    const localGroupRects = new Map<
      string,
      {
        minPrimary: number;
        maxPrimary: number;
        minCross: number;
        maxCross: number;
        collapsed: boolean;
      }
    >();

    const placeUnitSetInBand = (
      unitIds: readonly string[],
      crossStart: number,
    ): { minPrimary: number; maxPrimary: number; minCross: number; maxCross: number } | null => {
      if (unitIds.length === 0) return null;
      const byRank = new Map<number, string[]>();
      let minPrimary = Number.POSITIVE_INFINITY;
      let maxPrimary = Number.NEGATIVE_INFINITY;
      let maxSlotsInRank = 0;
      for (const id of unitIds) {
        const r = rankOf.get(id)!;
        const bucket = byRank.get(r);
        if (bucket) bucket.push(id);
        else byRank.set(r, [id]);
      }
      for (const [r, bucket] of byRank) {
        bucket.sort((a, b) => {
          const posDiff = (orderPos.get(a) ?? 0) - (orderPos.get(b) ?? 0);
          return posDiff !== 0 ? posDiff : compareUnits(unitsById.get(a)!, unitsById.get(b)!);
        });
        const primary = r * primaryStep;
        if (primary < minPrimary) minPrimary = primary;
        if (primary + primarySize > maxPrimary) maxPrimary = primary + primarySize;
        if (bucket.length > maxSlotsInRank) maxSlotsInRank = bucket.length;
        for (let slot = 0; slot < bucket.length; slot += 1) {
          localPositions.set(bucket[slot]!, {
            primary,
            cross: crossStart + slot * crossStep,
          });
        }
      }
      const heightSpan = maxSlotsInRank * crossSize + Math.max(0, maxSlotsInRank - 1) * nodeGap;
      return {
        minPrimary,
        maxPrimary,
        minCross: crossStart,
        maxCross: crossStart + heightSpan,
      };
    };

    const directUnitsByGroup = new Map<string, string[]>();
    const ungroupedUnits: string[] = [];
    const rootGroupsInComp = new Set<string>();

    for (const id of compIds) {
      const unit = unitsById.get(id)!;
      if (unit.groupId === null) {
        ungroupedUnits.push(id);
      } else {
        const list = directUnitsByGroup.get(unit.groupId);
        if (list) list.push(id);
        else directUnitsByGroup.set(unit.groupId, [id]);
        if (unit.rootGroupId !== null) rootGroupsInComp.add(unit.rootGroupId);
      }
    }

    const layoutGroupBand = (
      groupId: string,
      crossStart: number,
    ): { minPrimary: number; maxPrimary: number; minCross: number; maxCross: number } | null => {
      const node = groupTree.nodesById.get(groupId);
      if (!node) return null;

      if (collapsedTopGroups.has(groupId)) {
        const unitId = `collapsed-group:${groupId}`;
        const rect = placeUnitSetInBand([unitId], crossStart);
        if (!rect) return null;
        localGroupRects.set(groupId, { ...rect, collapsed: true });
        return rect;
      }

      let innerCross = crossStart + groupPadding;
      let minPrimary = Number.POSITIVE_INFINITY;
      let maxPrimary = Number.NEGATIVE_INFINITY;
      let contentMaxCross = innerCross;
      let hasContent = false;

      const directUnits = directUnitsByGroup.get(groupId) ?? [];
      const directRect = placeUnitSetInBand(directUnits, innerCross);
      if (directRect) {
        minPrimary = Math.min(minPrimary, directRect.minPrimary);
        maxPrimary = Math.max(maxPrimary, directRect.maxPrimary);
        contentMaxCross = Math.max(contentMaxCross, directRect.maxCross);
        innerCross = directRect.maxCross + nodeGap;
        hasContent = true;
      }

      for (const childId of node.childGroupIds) {
        const childRect = layoutGroupBand(childId, innerCross);
        if (!childRect) continue;
        minPrimary = Math.min(minPrimary, childRect.minPrimary);
        maxPrimary = Math.max(maxPrimary, childRect.maxPrimary);
        contentMaxCross = Math.max(contentMaxCross, childRect.maxCross);
        innerCross = childRect.maxCross + nodeGap;
        hasContent = true;
      }

      if (!hasContent) return null;

      const boxRect = {
        minPrimary: minPrimary - groupPadding,
        maxPrimary: maxPrimary + groupPadding,
        minCross: crossStart,
        maxCross: contentMaxCross + groupPadding,
      };
      localGroupRects.set(groupId, { ...boxRect, collapsed: false });
      return boxRect;
    };

    let bandCross = 0;
    const sortedRootGroups = [...rootGroupsInComp].sort(
      (a, b) => (groupPreOrder.get(a) ?? 0) - (groupPreOrder.get(b) ?? 0),
    );
    for (const rootId of sortedRootGroups) {
      const rect = layoutGroupBand(rootId, bandCross);
      if (rect) {
        bandCross = rect.maxCross + nodeGap;
      }
    }
    if (ungroupedUnits.length > 0) {
      const rect = placeUnitSetInBand(ungroupedUnits, bandCross);
      if (rect) {
        bandCross = rect.maxCross + nodeGap;
      }
    }

    // Normalize component origin to (0, 0) along primary and cross axes, then shift by cursorCross.
    let compMinPrimary = Number.POSITIVE_INFINITY;
    let compMaxPrimary = Number.NEGATIVE_INFINITY;
    let compMinCross = Number.POSITIVE_INFINITY;
    let compMaxCross = Number.NEGATIVE_INFINITY;

    for (const pos of localPositions.values()) {
      compMinPrimary = Math.min(compMinPrimary, pos.primary);
      compMaxPrimary = Math.max(compMaxPrimary, pos.primary + primarySize);
      compMinCross = Math.min(compMinCross, pos.cross);
      compMaxCross = Math.max(compMaxCross, pos.cross + crossSize);
    }
    for (const box of localGroupRects.values()) {
      compMinPrimary = Math.min(compMinPrimary, box.minPrimary);
      compMaxPrimary = Math.max(compMaxPrimary, box.maxPrimary);
      compMinCross = Math.min(compMinCross, box.minCross);
      compMaxCross = Math.max(compMaxCross, box.maxCross);
    }
    if (!Number.isFinite(compMinPrimary)) continue;

    const shiftPrimary = -compMinPrimary;
    const shiftCross = cursorCross - compMinCross;

    for (const id of compIds) {
      const unit = unitsById.get(id)!;
      const pos = localPositions.get(id)!;
      const p = roundCoord(pos.primary + shiftPrimary);
      const c = roundCoord(pos.cross + shiftCross);
      const x = direction === "LR" ? p : c;
      const y = direction === "LR" ? c : p;
      if (unit.kind === "thread") {
        finalNodeRects.set(unit.id, {
          x,
          y,
          rank: rankOf.get(id)!,
          componentIndex: compIndex,
          isSingleton: false,
        });
      } else {
        collapsedUnitRects.set(unit.id, { x, y, width: nodeWidth, height: nodeHeight });
      }
      maxBoundsX = Math.max(maxBoundsX, x + nodeWidth);
      maxBoundsY = Math.max(maxBoundsY, y + nodeHeight);
    }

    for (const [groupId, box] of localGroupRects) {
      const gNode = groupTree.nodesById.get(groupId)!;
      const p1 = roundCoord(box.minPrimary + shiftPrimary);
      const p2 = roundCoord(box.maxPrimary + shiftPrimary);
      const c1 = roundCoord(box.minCross + shiftCross);
      const c2 = roundCoord(box.maxCross + shiftCross);
      const x = direction === "LR" ? p1 : c1;
      const y = direction === "LR" ? c1 : p1;
      const width = roundCoord(direction === "LR" ? p2 - p1 : c2 - c1);
      const height = roundCoord(direction === "LR" ? c2 - c1 : p2 - p1);
      finalGroupBoxes.push({
        groupId,
        group: gNode.group,
        parentGroupId: gNode.parentId,
        depth: gNode.depth,
        x,
        y,
        width,
        height,
        collapsed: box.collapsed,
        memberKeys: gNode.allMembers.map(threadKeyOf),
        totalMemberCount: gNode.totalMemberCount,
      });
      maxBoundsX = Math.max(maxBoundsX, x + width);
      maxBoundsY = Math.max(maxBoundsY, y + height);
    }

    cursorCross = roundCoord(compMaxCross - compMinCross + cursorCross + componentGap);
  }

  // Multi-column singleton grid (~1.6:1 aspect ratio) for disconnected ungrouped threads.
  if (isolatedSingletons.length > 0) {
    const singletonCount = isolatedSingletons.length;
    const cellW = nodeWidth + nodeGap;
    const cellH = nodeHeight + nodeGap;
    const cols = Math.max(
      1,
      Math.min(singletonCount, Math.round(Math.sqrt((singletonCount * 1.6 * cellH) / cellW))),
    );
    const gridOriginX = direction === "LR" ? 0 : roundCoord(cursorCross);
    const gridOriginY = direction === "LR" ? roundCoord(cursorCross) : 0;

    for (let i = 0; i < singletonCount; i += 1) {
      const unit = isolatedSingletons[i]!;
      if (unit.kind !== "thread") continue;
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = roundCoord(gridOriginX + col * cellW);
      const y = roundCoord(gridOriginY + row * cellH);
      finalNodeRects.set(unit.id, {
        x,
        y,
        rank: 0,
        componentIndex: structuredComponents.length + i,
        isSingleton: true,
      });
      maxBoundsX = Math.max(maxBoundsX, x + nodeWidth);
      maxBoundsY = Math.max(maxBoundsY, y + nodeHeight);
    }
  }

  // Assemble final nodes, groupBoxes (sorted outermost -> innermost), and SVG Bezier edges.
  const nodes: TopologyGraphNode<T>[] = [];
  const nodesByKey = new Map<string, TopologyGraphNode<T>>();

  for (const [threadKey, rect] of finalNodeRects) {
    const hNode = hierarchy.nodesByKey.get(threadKey)!;
    const rawGroupId = hNode.thread.group?.id ?? null;
    const groupNode = rawGroupId !== null ? groupTree.nodesById.get(rawGroupId) : undefined;
    const node: TopologyGraphNode<T> = {
      id: threadKey,
      threadKey,
      thread: hNode.thread,
      x: rect.x,
      y: rect.y,
      width: nodeWidth,
      height: nodeHeight,
      rank: rect.rank,
      componentIndex: rect.componentIndex,
      isSingleton: rect.isSingleton,
      groupId: groupNode?.group.id ?? null,
      groupDepth: groupNode?.depth ?? 0,
      parentKey: hNode.parentKey,
      childKeys: hNode.childKeys,
      descendantCount: hNode.descendantCount,
      hierarchyDepth: hNode.depth,
      edgeKind: hNode.edgeKind,
      hierarchyRole: hNode.hierarchyRole,
    };
    nodes.push(node);
    nodesByKey.set(threadKey, node);
  }

  finalGroupBoxes.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    return (groupPreOrder.get(a.groupId) ?? 0) - (groupPreOrder.get(b.groupId) ?? 0);
  });
  const groupBoxesById = new Map<string, GroupClusterBox>(
    finalGroupBoxes.map((box) => [box.groupId, box]),
  );

  const edges: TopologyGraphEdge[] = [];
  const seenRenderedEdge = new Set<string>();
  for (const edge of hierarchy.edges) {
    if (!validEdgeIds.has(edge.id)) continue;
    const u = unitIdForThreadKey.get(edge.sourceKey);
    const v = unitIdForThreadKey.get(edge.targetKey);
    if (!u || !v || u === v) continue;
    const sourceRect = nodesByKey.get(u) ?? collapsedUnitRects.get(u);
    const targetRect = nodesByKey.get(v) ?? collapsedUnitRects.get(v);
    if (!sourceRect || !targetRect) continue;
    const renderKey = `${u}->${v}`;
    if (seenRenderedEdge.has(renderKey)) continue;
    seenRenderedEdge.add(renderKey);
    edges.push({
      id: edge.id,
      sourceKey: u,
      targetKey: v,
      kind: edge.kind,
      path: buildCubicBezierPath(sourceRect, targetRect, direction),
    });
  }

  return {
    direction,
    nodes,
    nodesByKey,
    edges,
    groupBoxes: finalGroupBoxes,
    groupBoxesById,
    bounds: {
      width: roundCoord(maxBoundsX),
      height: roundCoord(maxBoundsY),
    },
    groupTree,
    hierarchy,
    structuredComponentCount: structuredComponents.length,
    singletonCount: isolatedSingletons.length,
  };
}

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
  readonly hasPendingApprovals?: boolean | undefined;
  readonly hasPendingUserInput?: boolean | undefined;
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
  readonly now?: string | undefined;
  readonly lastVisitedAtByKey?: Readonly<Record<string, string>> | undefined;
}

const COORDINATION_CHILD_STATUS_RANK: Record<ThreadCoordinationChildSummary["status"], number> = {
  needs_attention: 0,
  working: 1,
  waiting: 2,
};

function resolveCoordinationRowStatus(
  thread: CoordinationThreadLike,
  threadKey: string,
  lastVisitedAtByKey: Readonly<Record<string, string>> | undefined,
) {
  const lastVisitedAt =
    thread.lastVisitedAt === undefined
      ? lastVisitedAtByKey?.[threadKey]
      : (thread.lastVisitedAt ?? undefined);
  return resolveThreadListRowStatus({
    hasPendingApprovals: thread.hasPendingApprovals ?? false,
    hasPendingUserInput: thread.hasPendingUserInput ?? false,
    pendingSubagentRequest: thread.pendingSubagentRequest ?? null,
    runtime: thread.runtime ?? null,
    latestRun: thread.latestRun ?? null,
    ...(thread.blockedOnThreadWait !== undefined
      ? { blockedOnThreadWait: thread.blockedOnThreadWait }
      : {}),
    ...(thread.connectionPhase !== undefined ? { connectionPhase: thread.connectionPhase } : {}),
    ...(thread.remoteWorking !== undefined ? { remoteWorking: thread.remoteWorking } : {}),
    ...(thread.pendingBackgroundTasks !== undefined
      ? { pendingBackgroundTasks: thread.pendingBackgroundTasks }
      : {}),
    ...(lastVisitedAt !== undefined ? { lastVisitedAt } : {}),
    ...(thread.source !== undefined ? { source: thread.source } : {}),
  });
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
    if (
      watch != null &&
      (watch.passed !== true || watch.failedChecks.length > 0 || watch.conflicting === true)
    ) {
      count += 1;
    }
  }
  return count;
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
  const lastVisitedAtByKey = options?.lastVisitedAtByKey;
  const threadByKey = new Map<string, T>();
  const orderedKeys: string[] = [];

  for (const thread of threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    const key = threadKeyOf(thread);
    if (threadByKey.has(key)) continue;
    threadByKey.set(key, thread);
    orderedKeys.push(key);
  }

  if (orderedKeys.length === 0) {
    return new Map();
  }

  const childrenByParentKey = new Map<string, string[]>();
  const rowStatusByKey = new Map<string, ReturnType<typeof resolveThreadListRowStatus>>();

  for (const key of orderedKeys) {
    const thread = threadByKey.get(key)!;
    rowStatusByKey.set(key, resolveCoordinationRowStatus(thread, key, lastVisitedAtByKey));
    const parentKey = coordinatedParentKeyOf(thread);
    if (parentKey === null || parentKey === key || !threadByKey.has(parentKey)) continue;
    const list = childrenByParentKey.get(parentKey);
    if (list) list.push(key);
    else childrenByParentKey.set(parentKey, [key]);
  }

  const result = new Map<string, ThreadCoordinationState>();

  for (const rootKey of orderedKeys) {
    const rootThread = threadByKey.get(rootKey)!;
    const parentStatus = rowStatusByKey.get(rootKey)!;
    let attentionChildCount = 0;
    let runningChildCount = 0;
    const activeChildren: ThreadCoordinationChildSummary[] = [];

    const directChildren = childrenByParentKey.get(rootKey);
    if (directChildren && directChildren.length > 0) {
      const visited = new Set<string>([rootKey]);
      const queue: string[] = [];
      for (const childKey of directChildren) {
        if (visited.has(childKey)) continue;
        visited.add(childKey);
        queue.push(childKey);
      }

      let head = 0;
      while (head < queue.length) {
        const childKey = queue[head++]!;
        const child = threadByKey.get(childKey)!;
        if (child.settledOverride === "settled") continue;

        const childRowStatus = rowStatusByKey.get(childKey)!;
        const childTitle = child.title?.trim() || child.id;
        if (
          childRowStatus === "approval" ||
          childRowStatus === "input" ||
          childRowStatus === "action" ||
          childRowStatus === "failed" ||
          childRowStatus === "limited"
        ) {
          attentionChildCount += 1;
          activeChildren.push({
            threadKey: childKey,
            title: childTitle,
            status: "needs_attention",
            reason: childRowStatus,
          });
        } else if (childRowStatus === "preparing" || childRowStatus === "working") {
          runningChildCount += 1;
          activeChildren.push({
            threadKey: childKey,
            title: childTitle,
            status: "working",
            reason: "working",
          });
        } else if (childRowStatus === "waiting") {
          runningChildCount += 1;
          activeChildren.push({
            threadKey: childKey,
            title: childTitle,
            status: "waiting",
            reason: "waiting",
          });
        }

        const grandChildren = childrenByParentKey.get(childKey);
        if (grandChildren) {
          for (const grandChildKey of grandChildren) {
            if (visited.has(grandChildKey)) continue;
            visited.add(grandChildKey);
            queue.push(grandChildKey);
          }
        }
      }
    }

    if (rootThread.pendingSubagentRequest != null) {
      attentionChildCount = Math.max(attentionChildCount, 1);
    }
    const shellRunningSubagents = rootThread.runningSubagentCount ?? 0;
    if (shellRunningSubagents > runningChildCount) {
      runningChildCount = Math.max(runningChildCount, shellRunningSubagents);
    }
    const totalActiveChildCount = Math.max(
      attentionChildCount + runningChildCount,
      runningChildCount,
    );

    if (activeChildren.length > 1) {
      activeChildren.sort((a, b) => {
        const rankDiff =
          COORDINATION_CHILD_STATUS_RANK[a.status] - COORDINATION_CHILD_STATUS_RANK[b.status];
        if (rankDiff !== 0) return rankDiff;
        const titleDiff = a.title.localeCompare(b.title);
        if (titleDiff !== 0) return titleDiff;
        return a.threadKey.localeCompare(b.threadKey);
      });
    }

    const watchedPullRequestCount = countWatchedPullRequests(rootThread.pullRequests);

    let status: ThreadCoordinationStatus;
    if (attentionChildCount > 0) {
      status = "child_needs_attention";
    } else if (parentStatus === "working" || parentStatus === "preparing") {
      status = "working";
    } else if (runningChildCount > 0 || rootThread.blockedOnThreadWait === true) {
      status = "waiting_on_children";
    } else if (watchedPullRequestCount > 0 && rootThread.settledOverride !== "settled") {
      status = "waiting_on_pr";
    } else if (rootThread.settledOverride === "settled") {
      status = "settled";
    } else {
      status = "idle";
    }

    result.set(rootKey, {
      status,
      runningChildCount,
      attentionChildCount,
      totalActiveChildCount,
      watchedPullRequestCount,
      activeChildren,
    });
  }

  return result;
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
