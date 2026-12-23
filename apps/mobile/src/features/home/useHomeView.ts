import { useAtom, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import type { HomeView } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { ThreadListLayout } from "../threads/threadList";
import { homeShelfRequestAtom, resolveHomeView } from "./home-view";

/** The view that Home shows on this device, and how the switch changes it. */
export function useHomeView(input: {
  readonly offersGroups: boolean;
  /** A search lists no sections, so the view waits for the end of it. */
  readonly searching: boolean;
  readonly layout: Pick<ThreadListLayout, "workspaceSections">;
}) {
  const { mobileLook } = useAppearancePreferences();
  const loaded = useAtomValue(mobilePreferencesAtom, AsyncResult.isSuccess);
  const stored = useAtomValue(mobilePreferencesAtom, (preferences) =>
    AsyncResult.isSuccess(preferences) ? preferences.value.homeView : undefined,
  );
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const [shelfRequest, setShelfRequest] = useAtom(homeShelfRequestAtom);
  const showsGroups =
    input.offersGroups &&
    input.layout.workspaceSections.some((section) => section.some((thread) => thread.group));
  const current = resolveHomeView({
    loaded,
    stored,
    look: mobileLook,
    hasGroups: showsGroups,
    shelfRequested: shelfRequest !== null,
  });
  const [held, setHeld] = useState(current);
  if (!input.searching && held !== current) setHeld(current);
  return {
    view: input.searching ? held : current,
    showsGroups,
    shelfRequest,
    select: (view: HomeView) => {
      setShelfRequest(null);
      void savePreferences({ homeView: view });
    },
  };
}
