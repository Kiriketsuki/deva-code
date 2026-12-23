import { screenPollingPausedAtom } from "@deva/client-runtime/state/runtime";
import { AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import { installScreenPollingPause } from "./screenPollingPause";

it("follows the app from its first state until it is removed", () => {
  const listeners = new Set<() => void>();
  let enabled = false;
  const change = (next: boolean) => {
    enabled = next;
    for (const listener of listeners) listener();
  };
  const registry = AtomRegistry.make();
  const remove = installScreenPollingPause(registry, {
    isEnabled: () => enabled,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  expect(registry.get(screenPollingPausedAtom)).toBe(true);
  change(true);
  expect(registry.get(screenPollingPausedAtom)).toBe(false);
  change(false);
  expect(registry.get(screenPollingPausedAtom)).toBe(true);
  change(true);
  remove();
  change(false);
  expect(registry.get(screenPollingPausedAtom)).toBe(false);
  registry.dispose();
});
