import * as Schema from "effect/Schema";
import { useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SidebarListItem } from "../Sidebar.logic";
import {
  filterSidebarItemsForFocus,
  listSidebarRootGroupIds,
  resolveEffectiveFocus,
  resolveFocusAnchorKey,
  sidebarItemRootGroupId,
} from "./sidebarGroupFocus";

const GROUP_FOCUS_KEY = "deva:sidebar:group-focus";
const GroupFocusState = Schema.Struct({
  mode: Schema.Literals(["all", "focus"]),
  groupId: Schema.NullOr(Schema.String),
});
export type GroupFocusState = typeof GroupFocusState.Type;
const INITIAL_FOCUS: GroupFocusState = { mode: "all", groupId: null };
const ALL_SCROLL_KEY = "\0all";

export type SidebarGroupFocusMode = "all" | "focus";

/** The stored Focus choice. Read before the list is built, so the focused group opens expanded. */
export function useSidebarGroupFocusStore() {
  return useLocalStorage(GROUP_FOCUS_KEY, INITIAL_FOCUS, GroupFocusState);
}

/** The group Focus may show. A stale id matches no group and changes nothing. */
export function storedFocusGroupId(stored: GroupFocusState): string | null {
  return stored.mode === "focus" ? stored.groupId : null;
}

/** Where keyboard focus goes after a view change removes the focused control. */
type FocusTarget = "index" | "heading" | null;

export interface SidebarGroupFocus {
  /** The list to render: the full list, or the focused group's tree. */
  readonly items: readonly SidebarListItem[];
  readonly available: boolean;
  readonly mode: SidebarGroupFocusMode;
  readonly rootGroupIds: readonly string[];
  readonly focusedRootGroupId: string | null;
  /**
   * The focused group's one tree heading, shown as the checked index entry instead of in the
   * tree. Null when the group has headings in more than one section, which keep their places.
   */
  readonly anchorKey: string | null;
  /**
   * The focused group's first rows sit right below the index, in Pinned or Active, so the rail
   * can run from the index into them. A group that starts in a shelf keeps its own heading.
   */
  readonly railToTree: boolean;
  /** The open thread's group when Focus hides its row. Null for an ungrouped thread. */
  readonly returnTarget: { readonly rootGroupId: string | null } | null;
  readonly showAll: () => void;
  readonly focusGroup: (rootGroupId: string, options?: { readonly moveFocus?: boolean }) => void;
  readonly setMode: (mode: SidebarGroupFocusMode) => void;
  readonly returnToOpenThread: () => void;
  /**
   * Escape outside text fields and menus leaves Focus for All. The list uses it in the capture
   * phase, because a row's hover card trigger claims Escape in the bubble phase.
   */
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

/** Scrolls only the sidebar list, and only as far as needed to show the element. */
function revealInViewport(viewport: HTMLElement, element: Element) {
  const port = viewport.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  if (box.top < port.top) viewport.scrollTop += box.top - port.top;
  else if (box.bottom > port.bottom) viewport.scrollTop += box.bottom - port.bottom;
}

function scrollViewportOf(element: HTMLElement | null): HTMLElement | null {
  return element?.closest<HTMLElement>("[data-slot=scroll-area-viewport]") ?? null;
}

/**
 * Local UI state for Rails + Focus. The state stays in this browser: it never reaches the
 * server, so a focused group does not change what other clients see.
 */
export function useSidebarGroupFocus(input: {
  readonly store: ReturnType<typeof useSidebarGroupFocusStore>;
  readonly allItems: readonly SidebarListItem[];
  readonly enabled: boolean;
  readonly routeThreadKey: string | null;
  readonly contentRef: { readonly current: HTMLElement | null };
  /** Runs before every view change, so a selection cannot keep rows the next view hides. */
  readonly onViewChange: () => void;
}): SidebarGroupFocus {
  const [stored, setStored] = input.store;
  const rootGroupIds = input.enabled ? listSidebarRootGroupIds(input.allItems) : [];
  const available = rootGroupIds.length > 0;
  const focusedRootGroupId =
    available && stored.mode === "focus"
      ? resolveEffectiveFocus(stored.groupId, rootGroupIds)
      : null;
  const mode: SidebarGroupFocusMode = focusedRootGroupId === null ? "all" : "focus";
  const anchorKey =
    focusedRootGroupId === null ? null : resolveFocusAnchorKey(input.allItems, focusedRootGroupId);
  const items = filterSidebarItemsForFocus(input.allItems, focusedRootGroupId, anchorKey);
  const firstRow = items.find((item) => item.kind !== "marker") as
    | Exclude<SidebarListItem, { readonly kind: "marker" }>
    | undefined;
  const railToTree =
    anchorKey !== null && (firstRow?.section === "pinned" || firstRow?.section === "active");

  // Each view keeps its own scroll position, so a switch back lands where the user left.
  const scrollTopByView = useRef(new Map<string, number>());
  const revealRouteRow = useRef(false);
  const pendingFocus = useRef<FocusTarget>(null);
  const lastFocusedRoot = useRef<string | null>(null);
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
    const target = pendingFocus.current;
    pendingFocus.current = null;
    const viewport = scrollViewportOf(input.contentRef.current);
    if (!viewport) return;
    const active = document.activeElement;
    // The control that changed the view can leave with it. Keyboard focus then moves to the
    // checked index entry, or in All to the group's heading, so Escape and Tab keep working.
    const moveFocus =
      target === "index" || (target !== null && (active === null || active === document.body));
    const next = !moveFocus
      ? null
      : target === "index"
        ? document.querySelector<HTMLElement>('[data-sidebar-focus-index] [aria-current="true"]')
        : lastFocusedRoot.current === null
          ? null
          : viewport.querySelector<HTMLElement>(
              `[data-group-item="${CSS.escape(lastFocusedRoot.current)}"] [data-sidebar-row]`,
            );
    if (revealRouteRow.current && input.routeThreadKey !== null) {
      revealRouteRow.current = false;
      const row = viewport.querySelector<HTMLElement>(
        `[data-sidebar-row="${CSS.escape(input.routeThreadKey)}"]`,
      );
      if (row) {
        revealInViewport(viewport, row);
        row.focus({ preventScroll: true });
        return;
      }
    }
    viewport.scrollTop = scrollTopByView.current.get(viewKey) ?? 0;
    // The view keeps its own scroll position, so the row or heading that holds keyboard focus
    // may now sit out of view. Reveal it within the list, so keyboard focus is never offscreen.
    if (next === null) {
      if (active instanceof HTMLElement && viewport.contains(active))
        revealInViewport(viewport, active);
      return;
    }
    if (target === "heading") revealInViewport(viewport, next);
    next.focus({ preventScroll: true });
  }, [input.contentRef, input.routeThreadKey, viewKey]);

  const write = (next: GroupFocusState, target: FocusTarget) => {
    input.onViewChange();
    rememberScroll();
    pendingFocus.current = target;
    lastFocusedRoot.current = focusedRootGroupId;
    setStored(next);
  };
  const showAll = () => {
    if (mode === "all") return;
    write({ mode: "all", groupId: focusedRootGroupId }, "heading");
  };
  const focusGroup = (rootGroupId: string, options?: { readonly moveFocus?: boolean }) => {
    if (focusedRootGroupId === rootGroupId) return;
    // An index click replaces the clicked entry when the checked entry becomes a heading.
    write({ mode: "focus", groupId: rootGroupId }, options?.moveFocus ? "index" : "heading");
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
    pendingFocus.current = null;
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
    anchorKey,
    railToTree,
    returnTarget,
    showAll,
    focusGroup,
    setMode,
    returnToOpenThread,
    handleKeyDown,
  };
}
