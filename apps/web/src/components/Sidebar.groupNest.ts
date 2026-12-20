import { canNestThreadGroup } from "@deva/client-runtime/state/thread-topology";
import type { ThreadGroup } from "@deva/contracts";
import type { SidebarListItem } from "./Sidebar.logic";

type GroupRow = Extract<SidebarListItem, { kind: "group" }>;

/** Root-to-innermost group ids that hold `item`. A heading lists its own group last. */
function sidebarGroupChain(item: SidebarListItem | undefined): readonly string[] {
  if (!item || item.kind === "marker") return [];
  if (item.kind === "group") return [...(item.ancestorGroups ?? []), item.group];
  return item.ancestorGroups ?? (item.group === undefined ? [] : [item.group]);
}

export const sidebarGroupParentOf = (item: GroupRow) =>
  item.parentGroupId ?? item.ancestorGroups?.at(-1) ?? null;

const within = (item: SidebarListItem | undefined, group: string) =>
  sidebarGroupChain(item).includes(group);

const threadKeys = (items: readonly SidebarListItem[]) =>
  items.flatMap((item) => (item.kind === "thread" ? [item.key] : []));

/**
 * Where the dragged group's threads take their order keys. `root` uses the top-level bounds.
 * `before` and `after` place the group's first key next to the first key of `unit`.
 */
export type SidebarGroupNestAnchor =
  | { readonly kind: "root" }
  | { readonly kind: "before" | "after"; readonly unit: readonly string[] };

export interface SidebarGroupNest {
  readonly anchor: SidebarGroupNestAnchor;
  /** The threads of the dragged group's old root tree, so that tree can keep its leading key. */
  readonly oldRoot: readonly string[];
}

interface SidebarGroupSlot {
  readonly at: number;
  readonly block: readonly SidebarListItem[];
  readonly parentGroup: string | null;
  readonly nest: SidebarGroupNest;
}

/** Gives the dragged rows the ancestors they have under `prefix`, the new parent's chain. */
function relabelBlock(
  block: readonly SidebarListItem[],
  oldPrefixLength: number,
  prefix: readonly string[],
): SidebarListItem[] {
  return block.map((item): SidebarListItem => {
    if (item.kind === "marker") return item;
    const chain = sidebarGroupChain(item).slice(oldPrefixLength);
    if (item.kind === "thread") return { ...item, ancestorGroups: [...prefix, ...chain] };
    const ancestors = [...prefix, ...chain.slice(0, -1)];
    const { ancestorGroups: _ancestors, pinned, ...heading } = item;
    // A top-level group has no parent to pin to.
    return {
      ...heading,
      depth: ancestors.length,
      parentGroupId: ancestors.at(-1) ?? null,
      ...(ancestors.length > 0 ? { ancestorGroups: ancestors } : {}),
      ...(pinned && ancestors.length > 0 ? { pinned } : {}),
    };
  });
}

/**
 * The parent is the deepest group around slot `at`, or the group's own parent at that parent's
 * end. The slot then follows the tree: after the parent's threads, in the group's pin tier.
 * `legacy` hands a top-level move to the old rules. Null rejects a cycle or a too-deep nest.
 */
export function resolveSidebarGroupSlot(input: {
  readonly items: readonly SidebarListItem[];
  readonly rest: readonly SidebarListItem[];
  readonly block: readonly SidebarListItem[];
  readonly active: GroupRow;
  readonly activeIndex: number;
  readonly at: number;
  readonly groups: ReadonlyMap<string, string | null>;
}): SidebarGroupSlot | "legacy" | null {
  const { rest, active, at } = input;
  const ownParent = active.parentGroupId ?? null;
  const oldRootId = active.ancestorGroups?.[0];
  const oldRoot =
    oldRootId === undefined
      ? []
      : threadKeys(input.items.filter((item) => sidebarGroupChain(item)[0] === oldRootId));
  if (at === input.activeIndex) {
    return ownParent === null
      ? "legacy"
      : {
          at,
          block: input.block,
          parentGroup: ownParent,
          nest: { anchor: { kind: "root" }, oldRoot },
        };
  }
  // A collapsed group is closed: the slot passes its hidden rows and never nests in it.
  const collapsed = new Set(
    input.items.flatMap((item) =>
      item.kind === "group" && item.collapsed && item.section === active.section
        ? [item.group]
        : [],
    ),
  );
  const openChain = (item: SidebarListItem | undefined) => {
    const chain = sidebarGroupChain(item);
    const closed = chain.findIndex((group) => collapsed.has(group));
    return closed < 0 ? chain : chain.slice(0, closed);
  };
  const before = openChain(rest[at - 1]);
  const after = openChain(rest[at]);
  let shared = 0;
  while (shared < before.length && before[shared] === after[shared]) shared += 1;
  let parent = before[shared - 1] ?? null;
  if (ownParent !== null && before.indexOf(ownParent) >= shared) parent = ownParent;
  if (parent === null && ownParent === null) return "legacy";
  if (
    parent !== null &&
    parent !== ownParent &&
    !canNestThreadGroup(active.group, parent, input.groups)
  )
    return null;
  const parentIndex =
    parent === null ? -1 : rest.findIndex((item) => item.kind === "group" && item.group === parent);
  if (parent !== null && parentIndex < 0) return null;
  const block = relabelBlock(
    input.block,
    active.ancestorGroups?.length ?? 0,
    parent === null ? [] : sidebarGroupChain(rest[parentIndex]),
  );
  const slot = (index: number, anchor: SidebarGroupNestAnchor): SidebarGroupSlot => ({
    at: index,
    block,
    parentGroup: parent,
    nest: { anchor, oldRoot },
  });
  if (parent === null) {
    // A slot inside a collapsed root moves past that root, up before it or down after it.
    let rootAt = at;
    const host = sidebarGroupChain(rest[rootAt - 1])[0];
    if (host !== undefined && within(rest[rootAt], host)) {
      if (at > input.activeIndex) while (within(rest[rootAt], host)) rootAt += 1;
      else while (within(rest[rootAt - 1], host)) rootAt -= 1;
    }
    // Active lists every group above the ungrouped threads.
    const firstLoose =
      active.section === "active"
        ? rest.findIndex(
            (item) =>
              item.kind === "thread" && item.section === "active" && item.group === undefined,
          )
        : -1;
    return slot(firstLoose >= 0 && rootAt > firstLoose ? firstLoose : rootAt, { kind: "root" });
  }
  const subtreeEnd = (index: number, group: string) => {
    let end = index + 1;
    while (end < rest.length && within(rest[end], group)) end += 1;
    return end;
  };
  const end = subtreeEnd(parentIndex, parent);
  const children = rest.flatMap((item, index) =>
    index > parentIndex &&
    index < end &&
    item.kind === "group" &&
    sidebarGroupParentOf(item) === parent
      ? [{ index, group: item.group, pinned: item.pinned === true }]
      : [],
  );
  const tier = children.filter((child) => child.pinned === (active.pinned === true));
  const firstChild = children[0]?.index ?? end;
  const unitOf = (from: number, to: number) => threadKeys(rest.slice(from, to));
  const next = tier.find((child) => child.index >= Math.max(at, firstChild));
  if (next) {
    return slot(next.index, {
      kind: "before",
      unit: unitOf(next.index, subtreeEnd(next.index, next.group)),
    });
  }
  const last = tier.at(-1);
  if (last) {
    const lastEnd = subtreeEnd(last.index, last.group);
    return slot(lastEnd, { kind: "after", unit: unitOf(last.index, lastEnd) });
  }
  // Pinned sub-groups list above the others.
  return slot(active.pinned === true ? firstChild : end, {
    kind: "after",
    unit: unitOf(parentIndex, end),
  });
}

/** `group` under `parentGroupId`. A top-level group drops its sub-group pin. */
export function threadGroupWithParent(
  group: ThreadGroup,
  parentGroupId: string | null,
): ThreadGroup {
  const { parentGroupId: _parent, pinned, ...rest } = group;
  return {
    ...rest,
    ...(parentGroupId === null ? {} : { parentGroupId }),
    ...(parentGroupId !== null && pinned === true ? { pinned: true } : {}),
  };
}

interface SidebarGroupMember {
  readonly key: string;
  readonly group?: ThreadGroup | null | undefined;
}

const parentOf = (member: SidebarGroupMember) => member.group?.parentGroupId ?? null;

/**
 * Each member of `groupId` that does not yet store parent `to`, keyed by thread with its parent
 * before the drop. Stored parents can differ per thread, so only these threads take a write.
 */
export function sidebarRegroupWrites(
  members: readonly SidebarGroupMember[],
  groupId: string,
  to: string | null,
): ReadonlyMap<string, string | null> {
  return new Map(
    members.flatMap((member) =>
      member.group?.id === groupId && parentOf(member) !== to
        ? [[member.key, parentOf(member)] as const]
        : [],
    ),
  );
}

/** True while a written member of `groupId` still stores the parent it had before the drop. */
export function sidebarRegroupPending(
  writes: ReadonlyMap<string, string | null>,
  groupId: string,
  members: readonly SidebarGroupMember[],
): boolean {
  return members.some(
    (member) =>
      member.group?.id === groupId &&
      writes.has(member.key) &&
      writes.get(member.key) === parentOf(member),
  );
}
