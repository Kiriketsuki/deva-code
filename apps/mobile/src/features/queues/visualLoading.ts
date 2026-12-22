import { createContext, use, useState } from "react";

/**
 * When a card may load its visual. A list keeps cards mounted beyond the screen, so it says
 * "hidden" for those. A sheet that mounts many cards at once says "onTap".
 */
export type VisualLoading = "visible" | "hidden" | "onTap";

export const VisualLoadingContext = createContext<VisualLoading>("visible");

export function useVisualLoading() {
  const loading = use(VisualLoadingContext);
  const [tapped, setTapped] = useState(false);
  const visible = loading === "visible" || (loading === "onTap" && tapped);
  const [seen, setSeen] = useState(visible);
  if (visible && !seen) setSeen(true);
  return {
    visible,
    /** Stays true after the first time, for content that is cheap to keep. */
    seen,
    load: loading === "onTap" && !tapped ? () => setTapped(true) : null,
  };
}
