import { scopedThreadKey } from "@deva/client-runtime/environment";
import { FILL_PREVIEW_VIEWPORT, type ScopedThreadRef } from "@deva/contracts";
import { create } from "zustand";

import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { previewRuntimeTabId } from "~/browser/previewRuntimeTabId";
import { useBrowserLayoutZoomFactor } from "~/browser/useBrowserLayoutZoomFactor";
import {
  type PreviewMiniPlayerSize,
  type PreviewMiniPlayerState,
  previewMiniPlayerSourceKey,
  previewMiniPlayerSourceThreadRef,
} from "~/previewMiniPlayerStore";
import { useThreadPreviewState } from "~/previewStateStore";
import type { ChatCanvasPreview } from "../chat/chatCanvasLayout";
import { resolvePreviewMiniPlayerSourceSize } from "./previewMiniPlayerLayout";

// The source size a resize in progress lays the frame out from, so a source that changes shape
// under a held handle cannot resize the player by itself.
export const useHeldSourceSize = create<{
  readonly key: string;
  readonly source: PreviewMiniPlayerSize;
} | null>(() => null);

export const streamedSourceKey = (threadRef: ScopedThreadRef, sourceKey: string) =>
  `${scopedThreadKey(threadRef)}\u0000${sourceKey}`;

export function useBrowserMiniPlayerSource(
  threadRef: ScopedThreadRef | null,
  tabId: string | null,
) {
  const previewState = useThreadPreviewState(threadRef);
  const snapshot = tabId === null ? null : (previewState.sessions[tabId] ?? null);
  const runtimeTabId =
    threadRef && tabId !== null
      ? previewRuntimeTabId(threadRef, previewState.serverEpoch, tabId)
      : null;
  const desktopOverlay = tabId === null ? null : (previewState.desktopByTabId[tabId] ?? null);
  const layoutZoomFactor = useBrowserLayoutZoomFactor(desktopOverlay?.zoomFactor ?? 1);
  const fittedSourceContent = useBrowserSurfaceStore((state) =>
    runtimeTabId === null ? null : (state.byTabId[runtimeTabId]?.fittedSourceContent ?? null),
  );
  const sourceSize: PreviewMiniPlayerSize = resolvePreviewMiniPlayerSourceSize(
    snapshot?.viewport ?? FILL_PREVIEW_VIEWPORT,
    fittedSourceContent,
    layoutZoomFactor,
  );
  return { serverEpoch: previewState.serverEpoch, snapshot, desktopOverlay, sourceSize };
}

/** The mini player as the chat canvas lays it out; null when no player renders. */
export function useThreadPreviewCanvasSource(
  threadRef: ScopedThreadRef | null,
  miniPlayer: PreviewMiniPlayerState | null,
): ChatCanvasPreview | null {
  const source = miniPlayer?.source ?? null;
  const browser = useBrowserMiniPlayerSource(
    threadRef && source?.kind === "browser"
      ? previewMiniPlayerSourceThreadRef(threadRef, source)
      : null,
    source?.kind === "browser" ? source.tabId : null,
  );
  const sourceKey = source ? previewMiniPlayerSourceKey(source) : null;
  const heldSource = useHeldSourceSize((state) =>
    threadRef && sourceKey !== null && state?.key === streamedSourceKey(threadRef, sourceKey)
      ? state.source
      : null,
  );
  if (!miniPlayer || !source || sourceKey === null) return null;
  if (!browser.snapshot) return null;
  return {
    key: sourceKey,
    width: miniPlayer.width,
    position: miniPlayer.position,
    source: heldSource ?? browser.sourceSize,
  };
}
