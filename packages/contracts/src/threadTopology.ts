import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProjectIconOverride } from "./project.ts";

/** 1-based maximum depth of nested thread groups (root = 1, max nested sub-sub-group = 3). */
export const THREAD_GROUP_MAX_DEPTH = 3;

/** 1-based maximum depth of thread organizational hierarchy (root = 1, max = 16). */
export const THREAD_HIERARCHY_MAX_DEPTH = 16;

export const ThreadGroupId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9_-]+$/),
);
export type ThreadGroupId = typeof ThreadGroupId.Type;

export const ThreadGroupName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(80),
  Schema.isPattern(/^[^\p{Cc}]+$/u),
);
export type ThreadGroupName = typeof ThreadGroupName.Type;

// A group is joined across environments by id. A name alone can collide on unrelated machines.
export const ThreadGroup = Schema.Struct({
  id: ThreadGroupId,
  name: ThreadGroupName,
  icon: Schema.optional(ProjectIconOverride),
  parentGroupId: Schema.optional(Schema.NullOr(ThreadGroupId)),
  pinned: Schema.optional(Schema.Boolean),
});
export type ThreadGroup = typeof ThreadGroup.Type;

declare module "effect/Schema" {
  namespace Annotations {
    interface Annotations {
      /** On an optional tool parameter: `null` means something other than omitting it, so advertise it. */
      readonly advertiseNull?: boolean | undefined;
      /** Advertise an object without repeating its full schema. Decoding still validates every field. */
      readonly advertiseAsObject?: boolean | undefined;
    }
  }
}

export const ThreadGroupInput = Schema.Struct({
  ...ThreadGroup.fields,
  id: Schema.optional(ThreadGroupId),
  parentGroupId: ThreadGroup.fields.parentGroupId.annotateKey({ advertiseNull: true }),
  nestUnderCurrentGroup: Schema.optional(Schema.Boolean),
});
export type ThreadGroupInput = typeof ThreadGroupInput.Type;

export const THREAD_HIERARCHY_ROLES = [
  "answerer",
  "owner",
  "orch",
  "build",
  "fix",
  "test",
  "review",
  "diagnose",
  "plan",
  "research",
  "ops",
  "scratch",
  "worker",
  "custom",
] as const;
export const ThreadHierarchyRole = Schema.Literals(THREAD_HIERARCHY_ROLES);
export type ThreadHierarchyRole = typeof ThreadHierarchyRole.Type;

/**
 * How a thread settles. `immune` never auto-settles and refuses agent settles. `explicit` never
 * auto-settles. `auto` follows the auto-settle settings. `inherit` takes the role default.
 */
export const THREAD_SETTLE_POLICIES = ["inherit", "immune", "explicit", "auto"] as const;
export const ThreadSettlePolicy = Schema.Literals(THREAD_SETTLE_POLICIES);
export type ThreadSettlePolicy = typeof ThreadSettlePolicy.Type;

/** A stored override. A thread with no override inherits its role default. */
export const ThreadSettlePolicyOverride = Schema.Literals(["immune", "explicit", "auto"]);
export type ThreadSettlePolicyOverride = typeof ThreadSettlePolicyOverride.Type;

export function roleDefaultSettlePolicy(
  role: ThreadHierarchyRole | null | undefined,
): ThreadSettlePolicyOverride {
  if (role === "owner") return "immune";
  if (role === "orch") return "explicit";
  return "auto";
}

/** The policy in force. The legacy auto-settle opt-out reads as `explicit` when no override is set. */
export function effectiveThreadSettlePolicy(thread: {
  readonly settlePolicy?: ThreadSettlePolicyOverride | null | undefined;
  readonly hierarchyRole?: ThreadHierarchyRole | null | undefined;
  readonly autoSettleDisabledAt?: unknown;
}): ThreadSettlePolicyOverride {
  if (thread.settlePolicy != null) return thread.settlePolicy;
  if (thread.autoSettleDisabledAt != null) return "explicit";
  return roleDefaultSettlePolicy(thread.hierarchyRole);
}

const iconKey = (icon: ProjectIconOverride | undefined) =>
  icon === undefined
    ? ""
    : icon.kind === "emoji"
      ? `emoji:${icon.emoji}`
      : `${icon.kind}:${icon.kind === "lucide" ? icon.name : icon.text}:${icon.color}`;

export const sameThreadGroup = (
  a: ThreadGroup | null | undefined,
  b: ThreadGroup | null | undefined,
) =>
  a?.id === b?.id &&
  a?.name === b?.name &&
  iconKey(a?.icon) === iconKey(b?.icon) &&
  (a?.parentGroupId ?? null) === (b?.parentGroupId ?? null) &&
  Boolean(a?.pinned) === Boolean(b?.pinned);

export type ThreadGroupParentMap =
  | ReadonlyMap<ThreadGroupId, ThreadGroupId | null>
  | ReadonlyMap<ThreadGroupId, Pick<ThreadGroup, "parentGroupId">>;

export type ThreadHierarchyParentMap =
  | ReadonlyMap<ThreadId, ThreadId | null>
  | ReadonlyMap<ThreadId, { readonly hierarchyParentThreadId?: ThreadId | null | undefined }>;

export type ThreadGroupParentValidationError =
  | "self_cycle"
  | "parent_not_found"
  | "cycle"
  | "max_depth_exceeded";

export type ThreadGroupParentValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ThreadGroupParentValidationError };

export type ThreadHierarchyParentValidationError =
  | "self_cycle"
  | "parent_not_found"
  | "cycle"
  | "max_depth_exceeded";

export type ThreadHierarchyParentValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: ThreadHierarchyParentValidationError };

function lookupGroupParent(
  groups: ThreadGroupParentMap,
  groupId: ThreadGroupId,
): ThreadGroupId | null | undefined {
  if (!groups.has(groupId)) return undefined;
  const entry = groups.get(groupId);
  if (entry === undefined || entry === null) return null;
  return typeof entry === "string" ? entry : (entry.parentGroupId ?? null);
}

function lookupHierarchyParent(
  parents: ThreadHierarchyParentMap,
  threadId: ThreadId,
): ThreadId | null | undefined {
  if (!parents.has(threadId)) return undefined;
  const entry = parents.get(threadId);
  if (entry === undefined || entry === null) return null;
  return typeof entry === "string" ? entry : (entry.hierarchyParentThreadId ?? null);
}

function lookupGenericParent<Id extends string>(
  parents:
    | ReadonlyMap<Id, Id | null>
    | ReadonlyMap<Id, { readonly parentGroupId?: Id | null | undefined }>
    | ReadonlyMap<Id, { readonly hierarchyParentThreadId?: Id | null | undefined }>,
  id: Id,
): Id | null | undefined {
  if (!parents.has(id)) return undefined;
  const entry = parents.get(id);
  if (entry === undefined || entry === null) return null;
  if (typeof entry === "string") return entry;
  if ("parentGroupId" in entry) return entry.parentGroupId ?? null;
  if ("hierarchyParentThreadId" in entry) return entry.hierarchyParentThreadId ?? null;
  return null;
}

function collectAncestors<Id extends string>(
  id: Id,
  lookup: (nodeId: Id) => Id | null | undefined,
): ReadonlyArray<Id> {
  const ancestors: Array<Id> = [];
  const visited = new Set<Id>([id]);
  let current = lookup(id);
  while (current !== null && current !== undefined && !visited.has(current)) {
    visited.add(current);
    ancestors.push(current);
    current = lookup(current);
  }
  return ancestors;
}

function computeSubtreeHeight<Id extends string>(
  rootId: Id,
  entries: Iterable<readonly [Id, Id | null]>,
): number {
  const childrenByParent = new Map<Id, Array<Id>>();
  for (const [childId, parentId] of entries) {
    if (parentId === null || parentId === childId) continue;
    const list = childrenByParent.get(parentId);
    if (list === undefined) {
      childrenByParent.set(parentId, [childId]);
    } else {
      list.push(childId);
    }
  }
  const visited = new Set<Id>([rootId]);
  let maxDepth = 0;
  const stack: Array<readonly [Id, number]> = [[rootId, 0]];
  while (stack.length > 0) {
    const [current, depth] = stack.pop()!;
    if (depth > maxDepth) maxDepth = depth;
    const children = childrenByParent.get(current);
    if (children === undefined) continue;
    for (const child of children) {
      if (visited.has(child)) continue;
      visited.add(child);
      stack.push([child, depth + 1]);
    }
  }
  return maxDepth;
}

/** Collects unique thread groups keyed by group id from a collection of threads. */
export function collectThreadGroups<T extends { readonly group?: ThreadGroup | null | undefined }>(
  threads: Iterable<T>,
): Map<ThreadGroupId, ThreadGroup> {
  const groups = new Map<ThreadGroupId, ThreadGroup>();
  for (const thread of threads) {
    const group = thread.group;
    if (group == null || groups.has(group.id)) continue;
    groups.set(group.id, group);
  }
  return groups;
}

/** Nearest-first ancestor group ids above `groupId` (excluding `groupId`). */
export function threadGroupAncestors(
  groupId: ThreadGroupId,
  groups: ThreadGroupParentMap,
): ReadonlyArray<ThreadGroupId> {
  return collectAncestors(groupId, (id) => lookupGroupParent(groups, id));
}

/** 1-based depth of `groupId` (root group = 1). */
export function threadGroupDepth(groupId: ThreadGroupId, groups: ThreadGroupParentMap): number {
  return 1 + threadGroupAncestors(groupId, groups).length;
}

/** Maximum edge distance from `groupId` to its deepest descendant group (0 for a leaf). */
export function threadGroupSubtreeHeight(
  groupId: ThreadGroupId,
  groups: ThreadGroupParentMap,
): number {
  const edges: Array<readonly [ThreadGroupId, ThreadGroupId | null]> = [];
  for (const id of groups.keys()) {
    edges.push([id, lookupGroupParent(groups, id) ?? null]);
  }
  return computeSubtreeHeight(groupId, edges);
}

export function validateThreadGroupParent(input: {
  readonly groupId: ThreadGroupId;
  readonly parentGroupId: ThreadGroupId | null | undefined;
  readonly groups: ThreadGroupParentMap;
  readonly maxDepth?: number;
}): ThreadGroupParentValidationResult {
  const { groupId, parentGroupId, groups } = input;
  if (parentGroupId == null) return { ok: true };
  if (parentGroupId === groupId) return { ok: false, reason: "self_cycle" };
  if (!groups.has(parentGroupId)) return { ok: false, reason: "parent_not_found" };
  if (threadGroupAncestors(parentGroupId, groups).includes(groupId)) {
    return { ok: false, reason: "cycle" };
  }
  const maxDepth = input.maxDepth ?? THREAD_GROUP_MAX_DEPTH;
  const parentDepth = threadGroupDepth(parentGroupId, groups);
  const subtreeHeight = threadGroupSubtreeHeight(groupId, groups);
  if (parentDepth + 1 + subtreeHeight > maxDepth) {
    return { ok: false, reason: "max_depth_exceeded" };
  }
  return { ok: true };
}

/** Walks upward from `startingParentId` past any ids in `removedIds` to the nearest surviving ancestor or null. */
export function resolvePromotedParent<Id extends string>(
  startingParentId: Id | null | undefined,
  parents:
    | ReadonlyMap<Id, Id | null>
    | ReadonlyMap<Id, { readonly parentGroupId?: Id | null | undefined }>
    | ReadonlyMap<Id, { readonly hierarchyParentThreadId?: Id | null | undefined }>,
  removedIds: ReadonlySet<Id>,
): Id | null {
  let current: Id | null | undefined = startingParentId;
  const visited = new Set<Id>();
  while (current != null) {
    if (visited.has(current)) return null;
    visited.add(current);
    if (!removedIds.has(current)) return current;
    current = lookupGenericParent(parents, current);
  }
  return null;
}

/** Nearest-first ancestor thread ids above `threadId` in the organizational hierarchy. */
export function threadHierarchyAncestors(
  threadId: ThreadId,
  parents: ThreadHierarchyParentMap,
): ReadonlyArray<ThreadId> {
  return collectAncestors(threadId, (id) => lookupHierarchyParent(parents, id));
}

/** 1-based organizational hierarchy depth of `threadId` (root thread = 1). */
export function threadHierarchyDepth(
  threadId: ThreadId,
  parents: ThreadHierarchyParentMap,
): number {
  return 1 + threadHierarchyAncestors(threadId, parents).length;
}

/** Maximum edge distance from `threadId` to its deepest hierarchy descendant (0 for a leaf). */
export function threadHierarchySubtreeHeight(
  threadId: ThreadId,
  parents: ThreadHierarchyParentMap,
): number {
  const edges: Array<readonly [ThreadId, ThreadId | null]> = [];
  for (const id of parents.keys()) {
    edges.push([id, lookupHierarchyParent(parents, id) ?? null]);
  }
  return computeSubtreeHeight(threadId, edges);
}

export function validateThreadHierarchyParent(input: {
  readonly threadId: ThreadId;
  readonly parentThreadId: ThreadId | null | undefined;
  readonly parents: ThreadHierarchyParentMap;
  readonly maxDepth?: number;
}): ThreadHierarchyParentValidationResult {
  const { threadId, parentThreadId, parents } = input;
  if (parentThreadId == null) return { ok: true };
  if (parentThreadId === threadId) return { ok: false, reason: "self_cycle" };
  if (!parents.has(parentThreadId)) return { ok: false, reason: "parent_not_found" };
  if (threadHierarchyAncestors(parentThreadId, parents).includes(threadId)) {
    return { ok: false, reason: "cycle" };
  }
  const maxDepth = input.maxDepth ?? THREAD_HIERARCHY_MAX_DEPTH;
  const parentDepth = threadHierarchyDepth(parentThreadId, parents);
  const subtreeHeight = threadHierarchySubtreeHeight(threadId, parents);
  if (parentDepth + 1 + subtreeHeight > maxDepth) {
    return { ok: false, reason: "max_depth_exceeded" };
  }
  return { ok: true };
}
