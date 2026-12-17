import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewSessionSnapshot, ScopedThreadRef } from "@t3tools/contracts";

import {
  browserMiniPlayerSource,
  type PreviewMiniPlayerSource,
  previewMiniPlayerSourceKey,
  usePreviewMiniPlayerStore,
} from "../../previewMiniPlayerStore";
import { previewNavStatus, type ThreadPreviewState } from "../../previewStateStore";
import {
  type RightPanelSurface,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "../../rightPanelStore";

const isHiddenFromPanel = (session: PreviewSessionSnapshot, closingTabIds: ReadonlySet<string>) =>
  closingTabIds.has(session.tabId);

/** The tab the browser shortcut opens: never one that is closing. */
export function panelBrowserTabId(
  state: ThreadPreviewState,
  panelTabId: string | null,
): string | null {
  const shown = (session: PreviewSessionSnapshot | undefined) =>
    session && !isHiddenFromPanel(session, state.closingTabIds) ? session : undefined;
  return (
    shown(state.activeTabId ? state.sessions[state.activeTabId] : undefined)?.tabId ??
    shown(panelTabId ? state.sessions[panelTabId] : undefined)?.tabId ??
    Object.values(state.sessions).findLast((session) => shown(session))?.tabId ??
    null
  );
}

/** Floats a browser panel tab over chat, unless it never navigated. */
function floatBrowserSurface(
  threadRef: ScopedThreadRef,
  tabId: string,
  state: ThreadPreviewState,
): void {
  const snapshot = state.sessions[tabId] ?? null;
  if (previewNavStatus(snapshot, state.desktopByTabId[tabId] ?? null)._tag === "Idle") return;
  usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(tabId));
}

/** The floating source a panel tab would become: its browser, if it has one. */
export function panelSurfaceMiniPlayerSource(
  surface: RightPanelSurface | null,
): PreviewMiniPlayerSource | null {
  if (surface?.kind === "preview" && surface.resourceId) {
    return browserMiniPlayerSource(surface.resourceId);
  }
  return null;
}

/** Ends the float of a browser once the open panel shows it again. */
export function dockFloatingPreviewInPanel(threadRef: ScopedThreadRef): void {
  const miniPlayer = usePreviewMiniPlayerStore.getState();
  const floating = miniPlayer.byThreadKey[scopedThreadKey(threadRef)]?.source;
  if (!floating) return;
  const docked = panelSurfaceMiniPlayerSource(
    selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, threadRef),
  );
  if (docked && previewMiniPlayerSourceKey(docked) === previewMiniPlayerSourceKey(floating)) {
    miniPlayer.close(threadRef);
  }
}

/** Floats a panel's browser as the panel closes, when Auto-show floating preview is on. */
export function floatPanelSurfaceOnClose(
  threadRef: ScopedThreadRef,
  source: PreviewMiniPlayerSource,
  options: {
    readonly autoShowFloatingPreview: boolean;
    readonly previewState: ThreadPreviewState;
  },
): void {
  if (!options.autoShowFloatingPreview) return;
  floatBrowserSurface(threadRef, source.tabId, options.previewState);
}
