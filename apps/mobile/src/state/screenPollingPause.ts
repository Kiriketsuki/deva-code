import { screenPollingPausedAtom } from "@deva/client-runtime/state/runtime";
import type { AtomRegistry } from "effect/reactivity";

/** Stops the timers of the shared queries while `isEnabled` is false. */
export function installScreenPollingPause(
  registry: AtomRegistry.AtomRegistry,
  polling: {
    readonly isEnabled: () => boolean;
    readonly subscribe: (onChange: () => void) => () => void;
  },
): () => void {
  const sync = () => registry.set(screenPollingPausedAtom, !polling.isEnabled());
  sync();
  return polling.subscribe(sync);
}
