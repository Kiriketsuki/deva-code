import { useAtomValue } from "@effect/atom-react";
import {
  resolveMobileRowLayout,
  withoutSidebarRowItem,
  type MobileRowSurface,
} from "@deva/client-runtime/thread-row-layout";
import { DEFAULT_THREAD_SWIPES } from "@deva/client-runtime/state/thread-list";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import { mobilePreferencesAtom } from "../../state/preferences";

const EMPTY_LAYOUT = {};

/** The thread list card layout saved on this device, resolved against the surface's default. */
export function useThreadRowLayout(surface: MobileRowSurface) {
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadRowLayout ?? EMPTY_LAYOUT)
      : EMPTY_LAYOUT,
  );
  // The thread list does not track terminals, so the item never takes a line here.
  return useMemo(
    () => withoutSidebarRowItem(resolveMobileRowLayout(stored, surface), "terminals"),
    [stored, surface],
  );
}

export function useThreadSwipes() {
  return useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences)
      ? (preferences.value.threadSwipes ?? DEFAULT_THREAD_SWIPES)
      : DEFAULT_THREAD_SWIPES,
  );
}
