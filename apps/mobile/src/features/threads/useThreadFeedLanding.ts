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
  readonly creationMessageId?: string | undefined;
}) {
  const { feedKey, contentLive, loadedRowCount, shownRowCount } = input;
  const [landedKey, setLandedKey] = useState<string | null>(null);
  // The server can confirm creation before the list is ready. Keep the row by id through
  // that handoff, so the first frame and the measured list never share the screen.
  const [opening] = useState(() => ({ feedKey, id: input.creationMessageId }));
  const landed = landedKey === feedKey;
  const openingMessageId = !landed && opening.feedKey === feedKey ? opening.id : undefined;
  if (!landed && contentLive && loadedRowCount === 0 && shownRowCount > 0) setLandedKey(feedKey);
  return {
    openingMessageId,
    settling: loadedRowCount > 0 && !landed,
    land: () => setLandedKey(feedKey),
  };
}
