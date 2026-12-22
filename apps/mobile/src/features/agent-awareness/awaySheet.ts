import { CoordinatorNeedsYouId, EnvironmentId, ThreadId } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";

import { pendingDigestsAtom, selectedDigestAtom } from "../../state/awayNotifications";

export const AwayCardTarget = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  needsYouId: CoordinatorNeedsYouId,
});

export const awayCardAtom = Atom.make<typeof AwayCardTarget.Type | null>(null).pipe(Atom.keepAlive);

/** The away sheets sit above the navigator, so a screen under one still counts as focused. */
export const awaySheetOpenAtom = Atom.make((get) => {
  if (get(awayCardAtom) !== null) return true;
  const selected = get(selectedDigestAtom);
  return get(pendingDigestsAtom).some((entry) => entry.key === selected);
}).pipe(Atom.withLabel("mobile-away-sheet-open"));
