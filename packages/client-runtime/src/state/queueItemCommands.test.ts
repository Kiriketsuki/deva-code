import {
  CoordinatorNeedsYouId,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { queueItemCommandsAtom, runQueueItemCommand } from "./queueItemCommands.ts";

const id = CoordinatorNeedsYouId.make("a");
const answers = [{ questionId: "q", optionIds: ["red"] }];
const attempt = {
  action: "send" as const,
  items: [{ id, expectedRevision: 1, answers }],
};
const lost = async () => AsyncResult.failure<never, never>(Cause.interrupt());
const snapshot = (patch: Partial<CoordinatorNeedsYouItem>) =>
  ({
    needsYou: [{ id, status: "open", steerStatus: "none", ...patch }],
    decisions: [],
    waits: [],
  }) as unknown as CoordinatorQueueSnapshot;

/** A reader that ends when `until` is true or when the driver stops it. */
function reader() {
  let until: (snapshot: CoordinatorQueueSnapshot) => boolean = () => true;
  let end = () => {};
  const ended = vi.fn();
  return {
    ended,
    follow: (next: typeof until, signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        until = next;
        end = () => {
          ended();
          resolve();
        };
        signal.addEventListener("abort", end);
      }),
    read: (value: CoordinatorQueueSnapshot) => {
      if (until(value)) end();
    },
  };
}

afterEach(() => vi.useRealTimers());

it("takes over the form key of a command that lost all of its items", async () => {
  const registry = AtomRegistry.make();
  const first = reader();
  const lostRun = runQueueItemCommand(registry, {
    items: [{ id, key: "item" }],
    formKey: "form",
    attempt,
    execute: lost,
    follow: first.follow,
  });
  await vi.waitFor(() =>
    expect(registry.get(queueItemCommandsAtom).get("form")?.phase).toBe("checking"),
  );
  first.read(snapshot({}));
  expect(registry.get(queueItemCommandsAtom).get("form")?.phase).toBe("unconfirmed");

  const second = await runQueueItemCommand(registry, {
    items: [{ id, key: "item" }],
    attempt: { action: "dismiss", id },
    execute: async () => {
      const commands = registry.get(queueItemCommandsAtom);
      expect(commands.get("form")).toBe(commands.get("item"));
      return AsyncResult.success("done");
    },
    follow: reader().follow,
  });
  expect(second).toMatchObject({ kind: "reply" });
  expect(await lostRun).toBeNull();
  expect(registry.get(queueItemCommandsAtom).size).toBe(0);
  registry.dispose();
});

it("keeps checking a pending retry until a later tap takes over", async () => {
  vi.useFakeTimers();
  const registry = AtomRegistry.make();
  const check = reader();
  const execute = vi.fn(lost);
  const run = runQueueItemCommand(registry, {
    items: [{ id, key: "item" }],
    attempt: { action: "retry", target: { targetKind: "needs_you", id } },
    execute,
    follow: check.follow,
  });
  await vi.advanceTimersByTimeAsync(0);
  const pending = snapshot({ status: "resolved", answers, steerStatus: "pending" });
  check.read(pending);
  expect(registry.get(queueItemCommandsAtom).get("item")?.phase).toBe("delivering");
  await vi.advanceTimersByTimeAsync(60_000);
  check.read(pending);
  expect(check.ended).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(check.ended).not.toHaveBeenCalled();
  const next = await runQueueItemCommand(registry, {
    items: [{ id, key: "item" }],
    attempt: { action: "retry", target: { targetKind: "needs_you", id } },
    execute: async () => AsyncResult.success("done"),
    follow: reader().follow,
  });
  expect(next).toMatchObject({ kind: "reply" });
  expect(check.ended).toHaveBeenCalledOnce();
  expect(await run).toBeNull();
  expect(registry.get(queueItemCommandsAtom).size).toBe(0);
  expect(execute).toHaveBeenCalledOnce();
  registry.dispose();
});
