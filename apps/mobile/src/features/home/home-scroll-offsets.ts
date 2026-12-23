import { useLayoutEffect } from "react";

import type { HomeView } from "../../persistence/mobile-preferences";

/**
 * How far each view of Home is scrolled. A list that mounts again, such as the sidebar after an
 * unfold, returns to its own place. It must not take the offset of the tiles.
 */
export function createHomeScrollOffsets() {
  const offsets = new Map<HomeView, number>();
  return {
    record: (view: HomeView, offset: number) => {
      offsets.set(view, offset);
    },
    get: (view: HomeView) => offsets.get(view) ?? 0,
  };
}

export const homeScrollOffsets = createHomeScrollOffsets();

/**
 * The workspace tab holds one offset, and a cancelled search returns to it. A list that mounts at
 * its own offset sends no scroll event, so the tab learns that offset here. `record` stays the same
 * function for one tab store, and is null for a list outside the tabs.
 */
export function useTabScrollOffset(
  view: HomeView,
  record: ((tab: "threads", offset: number) => void) | null,
) {
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- tells the tab store, outside React, where the list of this view starts
  useLayoutEffect(() => {
    record?.("threads", homeScrollOffsets.get(view));
  }, [view, record]);
}
