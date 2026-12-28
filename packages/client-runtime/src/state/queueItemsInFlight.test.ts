import { AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { runExclusive } from "./queueItemsInFlight.ts";

it("runs one work per key and frees the key when the work throws", async () => {
  const registry = AtomRegistry.make();
  let fail = (_: Error) => {};
  const first = runExclusive(
    registry,
    "a",
    () => new Promise<string>((_, reject) => (fail = reject)),
  );
  const blocked = vi.fn(async () => "blocked");
  expect(await runExclusive(registry, "a", blocked)).toBeNull();
  expect(blocked).not.toHaveBeenCalled();
  expect(await runExclusive(registry, "b", async () => "other")).toBe("other");
  fail(new Error("Down"));
  await expect(first).rejects.toThrow("Down");
  expect(await runExclusive(registry, "a", async () => "free")).toBe("free");
  registry.dispose();
});
