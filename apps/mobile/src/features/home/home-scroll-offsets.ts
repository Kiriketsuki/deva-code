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
