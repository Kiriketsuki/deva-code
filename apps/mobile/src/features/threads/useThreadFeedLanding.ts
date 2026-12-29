import { useState } from "react";

/**
 * Hides a thread's loaded rows until the list has reached its opening position. A sent message
 * shows before the server confirms it, so a thread that is empty on the server has no position to
 * wait for. An empty copy on this device is no proof: its rows can still arrive.
 */
export function useThreadFeedLanding(input: {
  readonly feedKey: string;
  readonly contentLive: boolean;
  readonly loadedRowCount: number;
  readonly shownRowCount: number;
}): { readonly settling: boolean; readonly land: () => void } {
  const { feedKey, contentLive, loadedRowCount, shownRowCount } = input;
  const [landedKey, setLandedKey] = useState<string | null>(null);
  const landed = landedKey === feedKey;
  if (!landed && contentLive && loadedRowCount === 0 && shownRowCount > 0) setLandedKey(feedKey);
  return { settling: loadedRowCount > 0 && !landed, land: () => setLandedKey(feedKey) };
}
