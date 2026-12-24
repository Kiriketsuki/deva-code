import type { ScopedThreadRef } from "@deva/contracts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { useEffect, useState } from "react";

import {
  pendingThreadConstitutionOpenAtom,
  type ThreadConstitutionFocusSection,
} from "../../state/threadConstitution";

/**
 * Adopts a one-shot cross-route open request from Merge rules and clears the atom
 * without using an effect cleanup that React StrictMode would cancel on mount.
 */
export function usePendingThreadConstitutionOpen(
  activeThreadRef: ScopedThreadRef | null,
  enabled: boolean,
  onAdopt?: () => void,
) {
  const pending = useAtomValue(pendingThreadConstitutionOpenAtom);
  const setPending = useAtomSet(pendingThreadConstitutionOpenAtom);
  const [open, setOpen] = useState(false);
  const [focusSection, setFocusSection] = useState<ThreadConstitutionFocusSection | undefined>(
    undefined,
  );
  const [consumedRequestId, setConsumedRequestId] = useState<number | null>(null);
  const matched =
    enabled &&
    activeThreadRef !== null &&
    pending !== null &&
    pending.requestId !== consumedRequestId &&
    pending.ref.environmentId === activeThreadRef.environmentId &&
    pending.ref.threadId === activeThreadRef.threadId
      ? pending
      : null;

  if (matched !== null) {
    setConsumedRequestId(matched.requestId);
    setOpen(true);
    setFocusSection(matched.focusSection);
  }

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- clears the consumed one-shot cross-route open atom without a cleanup race in StrictMode
  useEffect(() => {
    if (consumedRequestId === null) return;
    onAdopt?.();
    setPending((current) =>
      current !== null && current.requestId === consumedRequestId ? null : current,
    );
  }, [consumedRequestId, onAdopt, setPending]);

  const setDrawerOpen = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) setFocusSection(undefined);
  };

  const openManually = () => {
    setFocusSection(undefined);
    setOpen(true);
  };

  return { open, focusSection, setDrawerOpen, openManually };
}
