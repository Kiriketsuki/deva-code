import type {
  ThreadGroupContent,
  ThreadGroupSection,
  ThreadGroupTile,
} from "@deva/client-runtime/state/thread-group-rollup";
import { sameThreadGroup } from "@deva/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";
import type { ThreadListRowItem } from "../threads/threadList";

export interface HomeTilesItem {
  readonly type: "home-tiles";
  readonly key: string;
  readonly tiles: ReadonlyArray<ThreadGroupTile>;
  readonly columns: number;
}

const NARROW_SCREEN_WIDTH = 340;

/** Large text and a narrow screen leave no room for a name and a state in half the width. */
export function homeTileColumns(window: { readonly width: number; readonly fontScale: number }) {
  return window.fontScale >= 1.5 || window.width < NARROW_SCREEN_WIDTH ? 1 : 2;
}

/** The tasks that wait to start, then the grid, one item for each line of tiles. */
export function homeTileItems(
  rows: ReadonlyArray<ThreadListRowItem>,
  tiles: ReadonlyArray<ThreadGroupTile>,
  columns: number,
): ReadonlyArray<ThreadListRowItem | HomeTilesItem> {
  const waiting = rows.filter((row) => row.type === "list-pending");
  const lines = Array.from({ length: Math.ceil(tiles.length / columns) }, (_, line) => ({
    type: "home-tiles" as const,
    key: `home-tiles:${line}`,
    tiles: tiles.slice(line * columns, (line + 1) * columns),
    columns,
  }));
  return [
    ...waiting.map((row, index) => ({ ...row, showTrailingDivider: index < waiting.length - 1 })),
    ...lines,
  ];
}

/** Whether these rows end with the open Settled shelf, the only place for more settled threads. */
export function listsOpenSettledShelf(items: ReadonlyArray<{ readonly type: string }>) {
  return items.some(
    (item) => item.type === "list-settled-shelf" && "expanded" in item && item.expanded === true,
  );
}

const sameTile = (left: ThreadGroupTile, right: ThreadGroupTile | undefined) =>
  right !== undefined &&
  left.groupId === right.groupId &&
  left.count === right.count &&
  left.needsYou === right.needsYou &&
  left.failed === right.failed &&
  left.working === right.working &&
  left.done === right.done &&
  sameThreadGroup(left.group, right.group);

export function homeTilesItemsAreEqual(left: HomeTilesItem, right: HomeTilesItem) {
  return (
    left.columns === right.columns &&
    left.tiles.length === right.tiles.length &&
    left.tiles.every((tile, index) => sameTile(tile, right.tiles[index]))
  );
}

const threadKeyOf = (row: Extract<ThreadListRowItem, { type: "list-thread" }>) =>
  scopedThreadKey(row.item.thread.environmentId, row.item.thread.id);

/**
 * The rows of a group screen: those that the list built, in the order of the roll-up. `rows` must
 * hold every open thread, so the list builds them with each group and shelf open.
 */
export function groupScreenItems(input: {
  readonly rows: ReadonlyArray<ThreadListRowItem>;
  readonly content: ThreadGroupContent;
  readonly collapsedGroupIds: ReadonlySet<string>;
}): ReadonlyArray<ThreadListRowItem> {
  const { content, collapsedGroupIds } = input;
  // The delegated tasks of a thread list right after it.
  const rowsByThread = new Map<string, ThreadListRowItem[]>();
  let current: ThreadListRowItem[] | undefined;
  for (const row of input.rows) {
    if (row.type === "list-thread") rowsByThread.set(threadKeyOf(row), (current = [row]));
    else if (row.type === "list-delegated-task") current?.push(row);
    else current = undefined;
  }
  const rowsOf = (threads: ThreadGroupContent["threads"]) =>
    threads.flatMap(
      (thread) => rowsByThread.get(scopedThreadKey(thread.environmentId, thread.id)) ?? [],
    );
  const sectionItems = (section: ThreadGroupSection): ThreadListRowItem[] => {
    if (section.ancestorIds.some((id) => collapsedGroupIds.has(id))) return [];
    const { heading } = section;
    const collapsed = collapsedGroupIds.has(section.group.id);
    return [
      {
        type: "list-group",
        key: `list-${heading.key}`,
        heading: { ...heading, collapsed, dot: collapsed ? heading.dot : null },
        sharedWakeLabelText: undefined,
      },
      ...(collapsed ? [] : rowsOf(section.threads)),
    ];
  };
  const items = [
    // The screen itself is the heading of these rows, so they carry no line to one.
    ...rowsOf(content.threads).map((row) =>
      row.type === "list-thread" ? { ...row, item: { ...row.item, outline: undefined } } : row,
    ),
    ...content.sections.flatMap(sectionItems),
  ];
  return items.map((row, index) =>
    row.type === "list-thread" || row.type === "list-delegated-task"
      ? { ...row, showTrailingDivider: items[index + 1]?.type === "list-thread" }
      : row,
  );
}
