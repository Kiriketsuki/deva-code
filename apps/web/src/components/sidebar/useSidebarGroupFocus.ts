import * as Schema from "effect/Schema";
import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarListItem } from "../Sidebar.logic";
import {
  filterSidebarItemsForFocus,
  listSidebarRootGroupIds,
  resolveEffectiveFocus,
  sidebarItemRootGroupId,
} from "./sidebarGroupFocus";

const GROUP_FOCUS_KEY = "deva:sidebar:group-focus";
const GroupFocusState = Schema.Struct({
  mode: Schema.Literals(["all", "focus"]),
  groupId: Schema.NullOr(Schema.String),
});
type GroupFocusState = typeof GroupFocusState.Type;
const INITIAL_FOCUS: GroupFocusState = { mode: "all", groupId: null };
const ALL_SCROLL_KEY = "\0all";

export type SidebarGroupFocusMode = "all" | "focus";

export interface SidebarGroupFocus {
  /** The list to render: the full list, or the focused group's tree. */
  readonly items: readonly SidebarListItem[];
  readonly available: boolean;
  readonly mode: SidebarGroupFocusMode;
  readonly rootGroupIds: readonly string[];
  readonly focusedRootGroupId: string | null;
  /** The open thread's group when Focus hides its row. Null for an ungrouped thread. */
  readonly returnTarget: { readonly rootGroupId: string | null } | null;
  readonly showAll: () => void;
  readonly focusGroup: (rootGroupId: string) => void;
  readonly setMode: (mode: SidebarGroupFocusMode) => void;
  readonly returnToOpenThread: () => void;
  /** Escape outside text fields and menus leaves Focus for All. */
  readonly handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function scrollViewportOf(element: HTMLElement | null): HTMLElement | null {
  return element?.closest<HTMLElement>("[data-slot=scroll-area-viewport]") ?? null;
}

/**
 * Local UI state for Rails + Focus. The state stays in this browser: it never reaches the
 * server, so a focused group does not change what other clients see.
 */
export function useSidebarGroupFocus(input: {
  readonly allItems: readonly SidebarListItem[];
  readonly enabled: boolean;
  readonly routeThreadKey: string | null;
  readonly contentRef: { readonly current: HTMLElement | null };
}): SidebarGroupFocus {
  const [stored, setStored] = useLocalStorage(GROUP_FOCUS_KEY, INITIAL_FOCUS, GroupFocusState);
  const rootGroupIds = input.enabled ? listSidebarRootGroupIds(input.allItems) : [];
  const available = rootGroupIds.length > 0;
  const focusedRootGroupId =
    available && stored.mode === "focus"
      ? resolveEffectiveFocus(stored.groupId, rootGroupIds)
      : null;
  const mode: SidebarGroupFocusMode = focusedRootGroupId === null ? "all" : "focus";
  const items = filterSidebarItemsForFocus(input.allItems, focusedRootGroupId);

  // Each view keeps its own scroll position, so a switch back lands where the user left.
  const scrollTopByView = useRef(new Map<string, number>());
  const revealRouteRow = useRef(false);
  const viewKey = focusedRootGroupId ?? ALL_SCROLL_KEY;
  const rememberScroll = () => {
    const viewport = scrollViewportOf(input.contentRef.current);
    if (viewport) scrollTopByView.current.set(viewKey, viewport.scrollTop);
  };
  const lastViewKey = useRef(viewKey);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- restores the scroll viewport, a DOM position, after the list commits a different group view
  useLayoutEffect(() => {
    if (lastViewKey.current === viewKey) return;
    lastViewKey.current = viewKey;
    const viewport = scrollViewportOf(input.contentRef.current);
    if (!viewport) return;
    if (revealRouteRow.current && input.routeThreadKey !== null) {
      revealRouteRow.current = false;
      const row = viewport.querySelector<HTMLElement>(
        `[data-sidebar-row="${CSS.escape(input.routeThreadKey)}"]`,
      );
      if (row) {
        row.scrollIntoView({ block: "nearest" });
        row.focus({ preventScroll: true });
        return;
      }
    }
    viewport.scrollTop = scrollTopByView.current.get(viewKey) ?? 0;
  }, [input.contentRef, input.routeThreadKey, viewKey]);

  const write = (next: GroupFocusState) => {
    rememberScroll();
    setStored(next);
  };
  const showAll = () => {
    if (mode === "all") return;
    write({ mode: "all", groupId: focusedRootGroupId });
  };
  const focusGroup = (rootGroupId: string) => {
    if (focusedRootGroupId === rootGroupId) return;
    write({ mode: "focus", groupId: rootGroupId });
  };

  const routeItem =
    input.routeThreadKey === null
      ? undefined
      : input.allItems.find((item) => item.kind === "thread" && item.key === input.routeThreadKey);
  const routeRootGroupId = routeItem === undefined ? null : sidebarItemRootGroupId(routeItem);
  const returnTarget =
    focusedRootGroupId !== null &&
    routeItem !== undefined &&
    routeRootGroupId !== focusedRootGroupId
      ? { rootGroupId: routeRootGroupId }
      : null;

  const setMode = (next: SidebarGroupFocusMode) => {
    if (next === "all") {
      showAll();
      return;
    }
    if (mode === "focus") return;
    const remembered = resolveEffectiveFocus(stored.groupId, rootGroupIds);
    const target = remembered ?? routeRootGroupId ?? rootGroupIds[0];
    if (target !== undefined) focusGroup(target);
  };
  const returnToOpenThread = () => {
    if (returnTarget === null) return;
    revealRouteRow.current = true;
    if (returnTarget.rootGroupId === null) showAll();
    else focusGroup(returnTarget.rootGroupId);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || mode !== "focus") return;
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    // React bubbles portaled menu events through the tree. Only the sidebar's own DOM counts.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    if (isTextEntry(event.target)) return;
    event.preventDefault();
    showAll();
  };

  return {
    items,
    available,
    mode,
    rootGroupIds,
    focusedRootGroupId,
    returnTarget,
    showAll,
    focusGroup,
    setMode,
    returnToOpenThread,
    handleKeyDown,
  };
}
