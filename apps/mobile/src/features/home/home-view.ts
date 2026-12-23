import { Atom } from "effect/reactivity";

import type { MobileLook } from "../../lib/mobileLook";
import type { HomeView } from "../../persistence/mobile-preferences";

export type ParkedShelf = "settled" | "snoozed";

/**
 * A group screen asks Home to show `Threads` at one shelf. It holds until the user picks a view, and
 * it does not change the stored view. A new `id` moves the list again.
 */
export const homeShelfRequestAtom = Atom.make<{
  readonly id: number;
  readonly shelf: ParkedShelf;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mobile-home-shelf-request"));

/**
 * The stored view stays as it is while there is no group to show. Home then shows the list. Null
 * until the device has read the stored view, so a cold start never shows another view first.
 */
export function resolveHomeView(input: {
  readonly loaded: boolean;
  readonly stored: HomeView | undefined;
  readonly look: MobileLook;
  readonly hasGroups: boolean;
  readonly shelfRequested: boolean;
}): HomeView | null {
  if (!input.loaded) return null;
  if (input.shelfRequested) return "threads";
  const view = input.stored ?? (input.look === "atlas" ? "nexus" : "groups");
  return view === "groups" && !input.hasGroups ? "threads" : view;
}
