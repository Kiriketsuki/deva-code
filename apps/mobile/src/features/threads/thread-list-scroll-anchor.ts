import { useRef } from "react";
import type { GroupCardItem } from "../home/home-group-items";
import type { ThreadListRowItem } from "./threadList";
import type { ThreadListShelfSpacerItem } from "./thread-list-shelf-anchor";

type ScrollAnchorItem =
  | ThreadListRowItem
  | ThreadListShelfSpacerItem
  | GroupCardItem
  | {
      readonly type: "list-show-more" | "home-tiles";
      readonly key: string;
    };

interface AnchorSnapshot<ItemT extends ScrollAnchorItem> {
  readonly items: ReadonlyArray<ItemT>;
  readonly enabled: boolean;
  readonly environmentId: string | null;
  readonly projectKey: string | null;
}

/** `next` only adds unpinned active rows to `prev`, above any shelf, and keeps the rest as is. */
export function isSimpleActiveInsertion<ItemT extends ScrollAnchorItem>(
  prev: ReadonlyArray<ItemT>,
  next: ReadonlyArray<ItemT>,
): boolean {
  if (prev.length === 0 || next.length <= prev.length) return false;
  let i = 0;
  let seenShelf = false;
  for (const item of next) {
    const old = prev[i];
    if (old?.key === item.key) {
      if (old.type !== item.type) return false;
      if (
        old.type === "list-thread" &&
        item.type === "list-thread" &&
        (old.item.pinned !== item.item.pinned ||
          old.item.variant !== item.item.variant ||
          old.item.snoozed !== item.item.snoozed)
      ) {
        return false;
      }
      if (
        old.type === "list-project-folder" &&
        item.type === "list-project-folder" &&
        old.collapsed !== item.collapsed
      ) {
        return false;
      }
      if (
        old.type === "list-project-folder-more" &&
        item.type === "list-project-folder-more" &&
        old.hiddenCount !== item.hiddenCount
      ) {
        return false;
      }
      if (
        old.type === "list-group" &&
        item.type === "list-group" &&
        old.heading.collapsed !== item.heading.collapsed
      ) {
        return false;
      }
      if ("expanded" in old && "expanded" in item && old.expanded !== item.expanded) return false;
      if (
        item.type !== "list-thread" &&
        item.type !== "list-delegated-task" &&
        item.type !== "list-group" &&
        item.type !== "list-pending" &&
        item.type !== "list-project-folder" &&
        item.type !== "list-project-folder-more"
      ) {
        seenShelf = true;
      }
      i++;
    } else if (
      seenShelf ||
      item.type !== "list-thread" ||
      (item.item.variant !== "card" && item.item.variant !== "folder") ||
      item.item.pinned ||
      item.item.snoozed
    ) {
      return false;
    }
  }
  return i === prev.length;
}

const NEVER_ANCHOR = () => false;
const ALWAYS_ANCHOR = () => true;

function isGroupCardAnchorItem(item: ScrollAnchorItem): item is GroupCardItem {
  return (
    item.type === "group-card-header" ||
    item.type === "group-card-part-header" ||
    item.type === "group-card-thread" ||
    item.type === "group-card-delegated-task" ||
    item.type === "group-card-quiet-toggle" ||
    item.type === "group-card-end"
  );
}

function isGroupCardList<ItemT extends ScrollAnchorItem>(items: ReadonlyArray<ItemT>): boolean {
  return items.length > 0 && items.every(isGroupCardAnchorItem);
}

function prepareGroupCardAnchorTransition<ItemT extends ScrollAnchorItem>(
  prev: ReadonlyArray<ItemT>,
  next: ReadonlyArray<ItemT>,
): (item: ItemT) => boolean {
  const prevByKey = new Map<string, ItemT>();
  for (const item of prev) prevByKey.set(item.key, item);
  // A user fold or unfold changes the tapped line's own state; refuse anchoring so it stays put.
  for (const item of next) {
    const old = prevByKey.get(item.key);
    if (!old || old.type !== item.type) continue;
    if (
      old.type === "group-card-header" &&
      item.type === "group-card-header" &&
      old.collapsed !== item.collapsed
    ) {
      return NEVER_ANCHOR;
    }
    if (
      old.type === "group-card-quiet-toggle" &&
      item.type === "group-card-quiet-toggle" &&
      old.expanded !== item.expanded
    ) {
      return NEVER_ANCHOR;
    }
    if (
      old.type === "group-card-thread" &&
      item.type === "group-card-thread" &&
      old.row.delegatedTasks !== undefined &&
      item.row.delegatedTasks !== undefined &&
      old.row.delegatedTasks.expanded !== item.row.delegatedTasks.expanded
    ) {
      return NEVER_ANCHOR;
    }
    if (
      old.type === "group-card-delegated-task" &&
      item.type === "group-card-delegated-task" &&
      old.row.subTasks !== undefined &&
      item.row.subTasks !== undefined &&
      old.row.subTasks.expanded !== item.row.subTasks.expanded
    ) {
      return NEVER_ANCHOR;
    }
  }
  return (item) => {
    const old = prevByKey.get(item.key);
    if (!old || old.type !== item.type) return false;
    switch (item.type) {
      case "group-card-thread":
        return (
          old.type === "group-card-thread" &&
          old.cardId === item.cardId &&
          old.part === item.part &&
          old.row.item.pinned === item.row.item.pinned &&
          old.row.item.snoozed === item.row.item.snoozed
        );
      case "group-card-delegated-task":
        return (
          old.type === "group-card-delegated-task" &&
          old.cardId === item.cardId &&
          old.part === item.part
        );
      case "group-card-header":
        return (
          old.type === "group-card-header" &&
          old.heading.parentGroupId === item.heading.parentGroupId
        );
      case "group-card-part-header":
      case "group-card-quiet-toggle":
      case "group-card-end":
        return true;
      default:
        return false;
    }
  };
}

function prepareScrollAnchorTransition<ItemT extends ScrollAnchorItem>(
  prev: ReadonlyArray<ItemT>,
  next: ReadonlyArray<ItemT>,
): (item: ItemT) => boolean {
  if (isGroupCardList(prev) && isGroupCardList(next)) {
    return prepareGroupCardAnchorTransition(prev, next);
  }
  return isSimpleActiveInsertion(prev, next) ? ALWAYS_ANCHOR : NEVER_ANCHOR;
}

/** Whether `item` in `next` may anchor a scrolled list across a `prev` -> `next` data update. */
export function shouldRestoreScrollAnchorItem<ItemT extends ScrollAnchorItem>(
  prev: ReadonlyArray<ItemT>,
  next: ReadonlyArray<ItemT>,
  item: ItemT,
): boolean {
  if (item.type === "list-shelf-spacer") return false;
  return prepareScrollAnchorTransition(prev, next)(item);
}

/**
 * Keeps a scrolled reader's rows in place when content changes above them. Put
 * `bindContainer` on the view that wraps the list.
 */
export function useThreadListScrollAnchor<ItemT extends ScrollAnchorItem>(
  items: ReadonlyArray<ItemT>,
  enabled: boolean,
  environmentId: string | null,
  projectKey: string | null,
  getListState: () => { readonly isAtStart: boolean; readonly scroll: number } | undefined,
) {
  const committedRef = useRef<AnchorSnapshot<ItemT> | null>(null);
  const cachedRef = useRef<{
    next: AnchorSnapshot<ItemT>;
    allows: (item: ItemT) => boolean;
  } | null>(null);
  const next: AnchorSnapshot<ItemT> = { items, enabled, environmentId, projectKey };
  // Runs on the list wrapper in commitLayoutEffects after LegendList reads committedRef.
  const bindContainer = (node: unknown) => {
    if (node !== null) committedRef.current = next;
  };
  const shouldRestorePosition = (item: ItemT, _index: number, data: ReadonlyArray<ItemT>) => {
    if (item.type === "list-shelf-spacer" || data !== items) return false;
    if (cachedRef.current?.next === next) return cachedRef.current.allows(item);
    const prev = committedRef.current;
    const state = getListState();
    const canAnchor =
      enabled &&
      prev !== null &&
      prev.enabled &&
      prev.environmentId === environmentId &&
      prev.projectKey === projectKey &&
      state !== undefined &&
      !state.isAtStart &&
      state.scroll > 0;
    const allows = canAnchor ? prepareScrollAnchorTransition(prev.items, items) : NEVER_ANCHOR;
    cachedRef.current = { next, allows };
    return allows(item);
  };
  return {
    bindContainer,
    maintainVisibleContentPosition: {
      data: true as const,
      size: true as const,
      shouldRestorePosition,
    },
  };
}
