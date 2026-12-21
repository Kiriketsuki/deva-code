import type { SidebarListItem } from "../Sidebar.logic";

/** The Focus index shows this many top-level groups. The Groups menu lists the rest. */
export const SIDEBAR_GROUP_INDEX_SIZE = 3;

/** The top-level group that owns a list item, or null for markers and ungrouped rows. */
export function sidebarItemRootGroupId(item: SidebarListItem): string | null {
  if (item.kind === "marker") return null;
  return item.ancestorGroups?.[0] ?? item.group ?? null;
}

/** Each top-level group with a heading in the list, once, in list order. */
export function listSidebarRootGroupIds(items: readonly SidebarListItem[]): readonly string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.kind !== "group") continue;
    const root = sidebarItemRootGroupId(item);
    if (root === null || seen.has(root)) continue;
    seen.add(root);
    ids.push(root);
  }
  return ids;
}

/**
 * Keeps the section markers and the focused group's tree. Markers stay so the shelves and
 * drag boundaries keep their places. With no focused group the list is returned as is.
 */
export function filterSidebarItemsForFocus(
  items: readonly SidebarListItem[],
  focusedRootGroupId: string | null,
  anchorKey: string | null = null,
): readonly SidebarListItem[] {
  if (focusedRootGroupId === null) return items;
  return items.filter(
    (item) =>
      item.kind === "marker" ||
      (sidebarItemRootGroupId(item) === focusedRootGroupId && item.key !== anchorKey),
  );
}

/**
 * The thread keys the list draws, in order. A collapsed group still shows the open thread's row,
 * so that key stays even when its item is hidden.
 */
export function listVisibleThreadKeys(
  items: readonly SidebarListItem[],
  routeThreadKey: string | null,
): readonly string[] {
  const keys: string[] = [];
  for (const item of items) {
    if (item.kind !== "thread") continue;
    if (item.hidden && item.key !== routeThreadKey) continue;
    keys.push(item.key);
  }
  return keys;
}

/**
 * The focused group's heading when exactly one section lists the group. The Focus index then
 * shows that heading as its checked entry, so the group appears once. A group in several
 * sections keeps each heading, because each one marks its section.
 */
export function resolveFocusAnchorKey(
  items: readonly SidebarListItem[],
  focusedRootGroupId: string,
): string | null {
  let key: string | null = null;
  for (const item of items) {
    if (item.kind !== "group" || item.group !== focusedRootGroupId) continue;
    if ((item.depth ?? 0) !== 0) continue;
    if (key !== null) return null;
    key = item.key;
  }
  return key;
}

/** Follows parent links to the top-level group. A parent cycle stops at the first repeat. */
export function rootGroupIdOf(
  groupId: string,
  parents: ReadonlyMap<string, string | null>,
): string {
  let current = groupId;
  const seen = new Set([current]);
  for (let parent = parents.get(current); parent != null; parent = parents.get(current)) {
    if (seen.has(parent)) break;
    seen.add(parent);
    current = parent;
  }
  return current;
}

/**
 * The number of threads under each top-level group, nested groups included. A thread that two
 * lists both hold counts once.
 */
export function countRootGroupThreads<
  T extends { readonly group?: { readonly id: string } | null | undefined },
>(
  threads: Iterable<T>,
  parents: ReadonlyMap<string, string | null>,
  keyOf: (thread: T) => string,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  for (const thread of threads) {
    if (thread.group == null) continue;
    const key = keyOf(thread);
    if (seen.has(key)) continue;
    seen.add(key);
    const root = rootGroupIdOf(thread.group.id, parents);
    counts.set(root, (counts.get(root) ?? 0) + 1);
  }
  return counts;
}

/** A run of `size` groups that keeps the focused group in view between its neighbours. */
export function resolveGroupIndexWindow(
  rootGroupIds: readonly string[],
  focusedRootGroupId: string | null,
  size: number,
): readonly string[] {
  if (rootGroupIds.length <= size) return rootGroupIds;
  const index = focusedRootGroupId === null ? -1 : rootGroupIds.indexOf(focusedRootGroupId);
  const start = Math.min(Math.max(index - 1, 0), rootGroupIds.length - size);
  return rootGroupIds.slice(start, start + size);
}

/** A stored focus only applies while its group still shows. A removed group falls back to All. */
export function resolveEffectiveFocus(
  storedRootGroupId: string | null,
  rootGroupIds: readonly string[],
): string | null {
  return storedRootGroupId !== null && rootGroupIds.includes(storedRootGroupId)
    ? storedRootGroupId
    : null;
}
