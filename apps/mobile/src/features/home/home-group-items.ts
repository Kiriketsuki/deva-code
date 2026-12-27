import {
  threadGroupCardPart,
  threadGroupLeadRank,
  type ThreadGroupCardPart,
  type ThreadGroupContent,
  type ThreadGroupSection,
  type ThreadGroupSectionStateCounts,
  type ThreadGroupThreadState,
  type ThreadGroupTile,
} from "@deva/client-runtime/state/thread-group-rollup";
import {
  threadGroupHeadingsEqual,
  type ThreadListGroupHeading,
} from "@deva/client-runtime/state/thread-list";
import { sameThreadGroup, type EnvironmentId } from "@deva/contracts";

import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  threadListRowsAreEqual,
  type ThreadListDelegatedTaskRow,
  type ThreadListRowItem,
  type ThreadListThreadRow,
} from "../threads/threadList";

export interface HomeTilesItem {
  readonly type: "home-tiles";
  readonly key: string;
  readonly tiles: ReadonlyArray<ThreadGroupTile>;
  readonly columns: number;
}

const NARROW_SCREEN_WIDTH = 340;
export const GROUP_CARD_MAX_INDENT_DEPTH = 3;
export const GROUP_CARD_INDENT_STEP = 22;
export const GROUP_CARD_COMPACT_INDENT_STEP = 12;
export const GROUP_CARD_OUTER_INSET = 20;
export const GROUP_CARD_BORDER_WIDTH = 1;

/** Available width inside an indented group card (between its left and right borders). */
export function groupCardInnerWidth(listWidth: number, depth: number, indentStep: number): number {
  return Math.max(
    0,
    listWidth - 2 * GROUP_CARD_OUTER_INSET - depth * indentStep - 2 * GROUP_CARD_BORDER_WIDTH,
  );
}

/** Large text and a narrow screen leave no room for a name and a state in half the width. */
export function homeTileColumns(window: { readonly width: number; readonly fontScale: number }) {
  return window.fontScale >= 1.5 || window.width < NARROW_SCREEN_WIDTH ? 1 : 2;
}

/** Step per sub-group level: smaller at large text or on narrow screens so titles keep room. */
export function groupCardIndentStep(window: {
  readonly width: number;
  readonly fontScale: number;
}): number {
  return window.fontScale >= 1.5 || window.width < NARROW_SCREEN_WIDTH
    ? GROUP_CARD_COMPACT_INDENT_STEP
    : GROUP_CARD_INDENT_STEP;
}

/** Visual indent depth of a card. Levels deeper than three stay aligned while keeping their rail. */
export function groupCardVisualDepth(depth: number): number {
  return Math.max(0, Math.min(depth, GROUP_CARD_MAX_INDENT_DEPTH));
}

/**
 * Vertical overlap (in dp) painted across adjacent slices of one card so LegendList's sub-pixel
 * item offsets and Android's 0.8 px rounded-border background inset never expose a seam.
 */
export function groupCardSliceOverlap(pixelRatio: number): number {
  const safeRatio =
    typeof pixelRatio === "number" && Number.isFinite(pixelRatio) && pixelRatio > 0
      ? pixelRatio
      : 1;
  return Math.min(2, Math.max(0.5, Math.ceil((2 / safeRatio) * 8) / 8));
}

export interface GroupCardRail {
  /** Visual nesting depth: 0 for the open group's card, 1..3 for sub-group cards. */
  readonly depth: number;
  /** For each ancestor column `0 .. depth - 2`, whether its vertical rail continues past this card. */
  readonly ancestorContinues: ReadonlyArray<boolean>;
  /** For this card's own column (`depth - 1`), whether its vertical rail continues past this card. */
  readonly ownContinues: boolean;
}

export type GroupCardVisiblePart = Exclude<ThreadGroupCardPart, "quiet">;

export interface GroupCardHeaderItem {
  readonly type: "group-card-header";
  readonly key: string;
  readonly heading: ThreadListGroupHeading;
  readonly stateCounts: ThreadGroupSectionStateCounts;
  readonly collapsed: boolean;
  /** True when the card ends on its header (folded, or a sub-group with no direct threads). */
  readonly closesCard: boolean;
  readonly rail: GroupCardRail;
  /** Visual column (0..2) where a direct child rail starts in the gap below, or null. */
  readonly childRailColumn: number | null;
}

export interface GroupCardPartHeaderItem {
  readonly type: "group-card-part-header";
  readonly key: string;
  readonly cardId: string;
  readonly part: GroupCardVisiblePart;
  readonly count: number;
  /** True when this heading starts the root group's card and draws the top rounded corners. */
  readonly isCardTop: boolean;
  readonly hasPreviousPart: boolean;
  readonly rail: GroupCardRail;
}

export interface GroupCardThreadItem {
  readonly type: "group-card-thread";
  readonly key: string;
  readonly cardId: string;
  readonly row: ThreadListThreadRow;
  readonly part: ThreadGroupCardPart | "lead";
  readonly isCardTop: boolean;
  readonly state: ThreadGroupThreadState;
  readonly hideMachine: boolean;
  readonly rail: GroupCardRail;
}

export interface GroupCardDelegatedTaskItem {
  readonly type: "group-card-delegated-task";
  readonly key: string;
  readonly cardId: string;
  readonly part: GroupCardThreadItem["part"];
  readonly row: ThreadListDelegatedTaskRow;
  readonly rail: GroupCardRail;
}

export interface GroupCardQuietToggleItem {
  readonly type: "group-card-quiet-toggle";
  readonly key: string;
  readonly cardId: string;
  readonly count: number;
  readonly expanded: boolean;
  /** True when the root group's card has only quiet threads, so this line draws the top corners. */
  readonly isCardTop: boolean;
  readonly rail: GroupCardRail;
}

export interface GroupCardEndItem {
  readonly type: "group-card-end";
  readonly key: string;
  readonly cardId: string;
  readonly rail: GroupCardRail;
  /** Visual column (0..2) where a direct child rail starts in the gap below, or null. */
  readonly childRailColumn: number | null;
}

export type GroupCardItem =
  | GroupCardHeaderItem
  | GroupCardPartHeaderItem
  | GroupCardThreadItem
  | GroupCardDelegatedTaskItem
  | GroupCardQuietToggleItem
  | GroupCardEndItem;

export function isGroupCardItem(value: { readonly type: string }): value is GroupCardItem {
  return (
    value.type === "group-card-header" ||
    value.type === "group-card-part-header" ||
    value.type === "group-card-thread" ||
    value.type === "group-card-delegated-task" ||
    value.type === "group-card-quiet-toggle" ||
    value.type === "group-card-end"
  );
}

export type GroupCardUrgentState = {
  readonly kind: Exclude<ThreadGroupThreadState, "quiet">;
  readonly count: number;
};

/** The single most urgent state of a folded sub-group card, or null when every thread is quiet. */
export function mostUrgentSectionState(
  counts: ThreadGroupSectionStateCounts,
): GroupCardUrgentState | null {
  if (counts.needsYou > 0) return { kind: "needs-you", count: counts.needsYou };
  if (counts.failed > 0) return { kind: "failed", count: counts.failed };
  if (counts.limited > 0) return { kind: "limited", count: counts.limited };
  if (counts.offline > 0) return { kind: "offline", count: counts.offline };
  if (counts.working > 0) return { kind: "working", count: counts.working };
  if (counts.done > 0) return { kind: "done", count: counts.done };
  return null;
}

/**
 * The machine holding strictly more open threads on this group screen than any other machine,
 * or null when the group is empty or two machines tie for the most.
 */
export function usualGroupEnvironmentId(content: ThreadGroupContent): EnvironmentId | null {
  const counts = new Map<EnvironmentId, number>();
  const add = (threads: ReadonlyArray<{ readonly environmentId: EnvironmentId }>) => {
    for (const thread of threads) {
      counts.set(thread.environmentId, (counts.get(thread.environmentId) ?? 0) + 1);
    }
  };
  add(content.threads);
  for (const section of content.sections) add(section.threads);
  let winner: EnvironmentId | null = null;
  let max = 0;
  let tied = false;
  for (const [id, count] of counts) {
    if (count > max) {
      winner = id;
      max = count;
      tied = false;
    } else if (count === max) {
      tied = true;
    }
  }
  return tied ? null : winner;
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

function sameSectionStateCounts(
  left: ThreadGroupSectionStateCounts,
  right: ThreadGroupSectionStateCounts,
) {
  return (
    left.needsYou === right.needsYou &&
    left.failed === right.failed &&
    left.limited === right.limited &&
    left.offline === right.offline &&
    left.working === right.working &&
    left.done === right.done
  );
}

function sameRail(left: GroupCardRail, right: GroupCardRail) {
  return (
    left.depth === right.depth &&
    left.ownContinues === right.ownContinues &&
    left.ancestorContinues.length === right.ancestorContinues.length &&
    left.ancestorContinues.every((value, index) => value === right.ancestorContinues[index])
  );
}

export function groupCardItemsAreEqual(left: GroupCardItem, right: GroupCardItem): boolean {
  if (left === right) return true;
  if (left.type !== right.type || left.key !== right.key) return false;
  switch (left.type) {
    case "group-card-header": {
      const next = right as GroupCardHeaderItem;
      return (
        left.collapsed === next.collapsed &&
        left.closesCard === next.closesCard &&
        left.childRailColumn === next.childRailColumn &&
        sameRail(left.rail, next.rail) &&
        sameSectionStateCounts(left.stateCounts, next.stateCounts) &&
        threadGroupHeadingsEqual(left.heading, next.heading)
      );
    }
    case "group-card-part-header": {
      const next = right as GroupCardPartHeaderItem;
      return (
        left.cardId === next.cardId &&
        left.part === next.part &&
        left.count === next.count &&
        left.isCardTop === next.isCardTop &&
        left.hasPreviousPart === next.hasPreviousPart &&
        sameRail(left.rail, next.rail)
      );
    }
    case "group-card-thread": {
      const next = right as GroupCardThreadItem;
      return (
        left.cardId === next.cardId &&
        left.part === next.part &&
        left.isCardTop === next.isCardTop &&
        left.state === next.state &&
        left.hideMachine === next.hideMachine &&
        sameRail(left.rail, next.rail) &&
        threadListRowsAreEqual(left.row, next.row)
      );
    }
    case "group-card-delegated-task": {
      const next = right as GroupCardDelegatedTaskItem;
      return (
        left.cardId === next.cardId &&
        left.part === next.part &&
        sameRail(left.rail, next.rail) &&
        threadListRowsAreEqual(left.row, next.row)
      );
    }
    case "group-card-quiet-toggle": {
      const next = right as GroupCardQuietToggleItem;
      return (
        left.cardId === next.cardId &&
        left.count === next.count &&
        left.expanded === next.expanded &&
        left.isCardTop === next.isCardTop &&
        sameRail(left.rail, next.rail)
      );
    }
    case "group-card-end": {
      const next = right as GroupCardEndItem;
      return (
        left.cardId === next.cardId &&
        left.childRailColumn === next.childRailColumn &&
        sameRail(left.rail, next.rail)
      );
    }
  }
}

/** Keeps previous item objects (and the array itself) whenever content stays equal. */
export function reuseEqualGroupItems(
  previous: ReadonlyArray<GroupCardItem>,
  next: ReadonlyArray<GroupCardItem>,
): ReadonlyArray<GroupCardItem> {
  if (previous.length === 0 || next.length === 0) {
    return previous.length === 0 && next.length === 0 ? previous : next;
  }
  const previousByKey = new Map(previous.map((item) => [item.key, item] as const));
  let sameOrderAndIdentity = previous.length === next.length;
  const merged = next.map((item, index) => {
    const existing = previousByKey.get(item.key);
    const kept = existing && groupCardItemsAreEqual(existing, item) ? existing : item;
    if (sameOrderAndIdentity && kept !== previous[index]) sameOrderAndIdentity = false;
    return kept;
  });
  return sameOrderAndIdentity ? previous : merged;
}

/** Caches group screen items so equal items and unchanged lists keep their object identity. */
export function createGroupScreenItemsCache() {
  let previous: ReadonlyArray<GroupCardItem> = [];
  return (input: Parameters<typeof groupScreenItems>[0]): ReadonlyArray<GroupCardItem> => {
    previous = reuseEqualGroupItems(previous, groupScreenItems(input));
    return previous;
  };
}

const ROOT_RAIL: GroupCardRail = Object.freeze({
  depth: 0,
  ancestorContinues: [],
  ownContinues: false,
});

const VISIBLE_PARTS: ReadonlyArray<GroupCardVisiblePart> = ["needs-a-look", "working", "done"];

interface ThreadWithTasks {
  readonly row: ThreadListThreadRow;
  readonly tasks: ReadonlyArray<ThreadListDelegatedTaskRow>;
}

const threadKeyOf = (row: ThreadListThreadRow) =>
  scopedThreadKey(row.item.thread.environmentId, row.item.thread.id);

function hasFollowingAtRealDepth(
  sections: ReadonlyArray<ThreadGroupSection>,
  startIndex: number,
  targetDepth: number,
): boolean {
  for (let index = startIndex + 1; index < sections.length; index += 1) {
    const depth = sections[index]!.depth;
    if (depth < targetDepth) return false;
    if (depth === targetDepth) return true;
  }
  return false;
}

function hasFollowingAtOrAboveMaxDepth(
  sections: ReadonlyArray<ThreadGroupSection>,
  startIndex: number,
): boolean {
  for (let index = startIndex + 1; index < sections.length; index += 1) {
    const depth = sections[index]!.depth;
    if (depth < GROUP_CARD_MAX_INDENT_DEPTH) return false;
    return true;
  }
  return false;
}

function railForSection(sections: ReadonlyArray<ThreadGroupSection>, index: number): GroupCardRail {
  const realDepth = sections[index]!.depth;
  const visualDepth = groupCardVisualDepth(realDepth);
  if (visualDepth === 0) return ROOT_RAIL;
  const ancestorContinues: boolean[] = [];
  for (let col = 0; col < visualDepth - 1; col += 1) {
    ancestorContinues.push(hasFollowingAtRealDepth(sections, index, col + 1));
  }
  const ownContinues =
    realDepth < GROUP_CARD_MAX_INDENT_DEPTH
      ? hasFollowingAtRealDepth(sections, index, realDepth)
      : hasFollowingAtOrAboveMaxDepth(sections, index);
  return { depth: visualDepth, ancestorContinues, ownContinues };
}

function childRailColumnAfter(
  sections: ReadonlyArray<ThreadGroupSection>,
  index: number,
  currentVisualDepth: number,
): number | null {
  const next = sections[index + 1];
  if (!next) return null;
  if (index >= 0 && next.depth <= sections[index]!.depth) return null;
  const nextCol = groupCardVisualDepth(next.depth) - 1;
  return nextCol >= currentVisualDepth ? nextCol : null;
}

/**
 * The virtual list items of a group screen: one card for the open group and one indented card for
 * each sub-group, each split into per-item headings, rows, quiet fold line and card end.
 */
export function groupScreenItems(input: {
  readonly rows: ReadonlyArray<ThreadListRowItem>;
  readonly content: ThreadGroupContent;
  readonly stateByThreadKey: ReadonlyMap<string, ThreadGroupThreadState>;
  readonly collapsedGroupIds: ReadonlySet<string>;
  readonly expandedQuietCardIds: ReadonlySet<string>;
}): ReadonlyArray<GroupCardItem> {
  const { content, stateByThreadKey, collapsedGroupIds, expandedQuietCardIds } = input;
  const entriesByThread = new Map<
    string,
    { readonly row: ThreadListThreadRow; readonly tasks: ThreadListDelegatedTaskRow[] }
  >();
  let current:
    | { readonly row: ThreadListThreadRow; readonly tasks: ThreadListDelegatedTaskRow[] }
    | undefined;
  for (const row of input.rows) {
    if (row.type === "list-thread") {
      // Cards replace the flat list's rail and dividers.
      const cardRow: ThreadListThreadRow = {
        ...row,
        item: row.item.outline === undefined ? row.item : { ...row.item, outline: undefined },
        showTrailingDivider: false,
      };
      current = { row: cardRow, tasks: [] };
      entriesByThread.set(threadKeyOf(row), current);
    } else if (row.type === "list-delegated-task") {
      current?.tasks.push(row.showTrailingDivider ? { ...row, showTrailingDivider: false } : row);
    } else {
      current = undefined;
    }
  }

  const usualEnv = usualGroupEnvironmentId(content);
  const visibleSections = content.sections.filter(
    (section) => !section.ancestorIds.some((id) => collapsedGroupIds.has(id)),
  );

  const emitCardBody = (
    out: GroupCardItem[],
    cardId: string,
    threads: ThreadGroupContent["threads"],
    hasHeader: boolean,
    rail: GroupCardRail,
    childRailColumn: number | null,
  ) => {
    const leads: Array<{
      readonly entry: ThreadWithTasks;
      readonly state: ThreadGroupThreadState;
      readonly rank: number;
    }> = [];
    const byPart: Record<
      ThreadGroupCardPart,
      Array<{ readonly entry: ThreadWithTasks; readonly state: ThreadGroupThreadState }>
    > = {
      "needs-a-look": [],
      working: [],
      done: [],
      quiet: [],
    };
    for (const thread of threads) {
      const key = scopedThreadKey(thread.environmentId, thread.id);
      const entry = entriesByThread.get(key);
      if (!entry) continue;
      const state = stateByThreadKey.get(key) ?? "quiet";
      const rank = threadGroupLeadRank(thread);
      if (rank !== null) leads.push({ entry, state, rank });
      else byPart[threadGroupCardPart(state)].push({ entry, state });
    }
    const total =
      leads.length +
      byPart["needs-a-look"].length +
      byPart.working.length +
      byPart.done.length +
      byPart.quiet.length;
    if (total === 0) return false;

    let emittedAnyPart = leads.length > 0;
    const emitThreadEntry = (
      entry: ThreadWithTasks,
      part: GroupCardThreadItem["part"],
      state: ThreadGroupThreadState,
    ) => {
      out.push({
        type: "group-card-thread",
        key: entry.row.key,
        cardId,
        row: entry.row,
        part,
        isCardTop: !hasHeader && out.length === 0,
        state,
        hideMachine: usualEnv !== null && entry.row.item.thread.environmentId === usualEnv,
        rail,
      });
      for (const task of entry.tasks) {
        out.push({
          type: "group-card-delegated-task",
          key: task.key,
          cardId,
          part,
          row: task,
          rail,
        });
      }
    };

    leads.sort((left, right) => {
      const a = left.entry.row.item.thread;
      const b = right.entry.row.item.thread;
      return (
        left.rank - right.rank ||
        Number(b.groupPinnedAt != null) - Number(a.groupPinnedAt != null) ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
        a.id.localeCompare(b.id) ||
        a.environmentId.localeCompare(b.environmentId)
      );
    });
    for (const { entry, state } of leads) emitThreadEntry(entry, "lead", state);

    for (const part of VISIBLE_PARTS) {
      const entries = byPart[part];
      if (entries.length === 0) continue;
      out.push({
        type: "group-card-part-header",
        key: `group-card-part:${cardId}:${part}`,
        cardId,
        part,
        count: entries.length,
        isCardTop: !hasHeader && !emittedAnyPart,
        hasPreviousPart: emittedAnyPart,
        rail,
      });
      emittedAnyPart = true;
      for (const { entry, state } of entries) {
        emitThreadEntry(entry, part, state);
      }
    }

    const quietEntries = byPart.quiet;
    if (quietEntries.length > 0) {
      const expanded = expandedQuietCardIds.has(cardId);
      out.push({
        type: "group-card-quiet-toggle",
        key: `group-card-quiet:${cardId}`,
        cardId,
        count: quietEntries.length,
        expanded,
        isCardTop: !hasHeader && !emittedAnyPart,
        rail,
      });
      if (expanded) {
        for (const { entry, state } of quietEntries) {
          emitThreadEntry(entry, "quiet", state);
        }
      }
    }

    out.push({
      type: "group-card-end",
      key: `group-card-end:${cardId}`,
      cardId,
      rail,
      childRailColumn,
    });
    return true;
  };

  const out: GroupCardItem[] = [];
  if (content.threads.length > 0) {
    emitCardBody(
      out,
      "",
      content.threads,
      false,
      ROOT_RAIL,
      childRailColumnAfter(visibleSections, -1, 0),
    );
  }

  for (let index = 0; index < visibleSections.length; index += 1) {
    const section = visibleSections[index]!;
    const collapsed = collapsedGroupIds.has(section.group.id);
    const rail = railForSection(visibleSections, index);
    const hasDirectThreads =
      !collapsed &&
      section.threads.some((thread) =>
        entriesByThread.has(scopedThreadKey(thread.environmentId, thread.id)),
      );
    const childRailColumn = collapsed
      ? null
      : childRailColumnAfter(visibleSections, index, rail.depth);
    out.push({
      type: "group-card-header",
      key: `group-card-header:${section.group.id}`,
      heading: {
        ...section.heading,
        collapsed,
        dot: collapsed ? section.heading.dot : null,
      },
      stateCounts: section.stateCounts,
      collapsed,
      closesCard: !hasDirectThreads,
      rail,
      childRailColumn: hasDirectThreads ? null : childRailColumn,
    });
    if (hasDirectThreads) {
      emitCardBody(out, section.group.id, section.threads, true, rail, childRailColumn);
    }
  }

  return out;
}
