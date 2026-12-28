// Virtualization remounts old rows; only newly created content should replay an entrance.
const FRESH_ENTRY_WINDOW_MS = 3_000;

/** Names the entry animation of a feed message, or null if the message appears at once. */
export function freshMessageEntrance(
  platform: string,
  role: "user" | "assistant",
  createdAt: string,
): "fade-in" | "fade-in-down" | null {
  // Reanimated hides a new view until its entry animation starts. A slowed Android screen can
  // lose that start, and the message then stays invisible.
  if (platform === "android") return null;
  const createdMs = Date.parse(createdAt);
  if (!Number.isFinite(createdMs) || Date.now() - createdMs >= FRESH_ENTRY_WINDOW_MS) return null;
  return role === "user" ? "fade-in-down" : "fade-in";
}
