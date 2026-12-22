import { ProjectId, type ProjectCloneSnapshot } from "@deva/contracts";
import { Cause, Effect, Queue, Stream } from "effect";
import { Atom } from "effect/reactivity";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "./atom-registry";
import { waitForCloneSnapshot } from "./waitForCloneSnapshot";

const projectId = ProjectId.make("new-project");
const snapshot = (phase: ProjectCloneSnapshot["phase"]): ProjectCloneSnapshot => ({
  projectId,
  phase,
  remoteUrl: "https://example.com/repo",
  destinationPath: "/repo",
  repository: null,
  stage: "checkout",
  percent: null,
  detail: null,
  error: phase === "failed" ? "Clone failed" : null,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  sequence: 1,
});

function start() {
  vi.useFakeTimers();
  type Clones = ReadonlyArray<ProjectCloneSnapshot>;
  let queue: Queue.Queue<Clones, Error | Cause.Done>;
  const clones = Atom.make(
    Stream.callback<Clones, Error>((mailbox) => {
      queue = mailbox;
      return Effect.void;
    }),
  );
  const settled = vi.fn();
  const wait = () => void waitForCloneSnapshot(clones, projectId).then(settled);
  const emit = async (...list: ProjectCloneSnapshot[]) => {
    Queue.offerUnsafe(queue, list);
    await vi.advanceTimersByTimeAsync(0);
  };
  const close = (mode: "ends" | "fails") =>
    mode === "ends"
      ? Queue.endUnsafe(queue)
      : Queue.failCauseUnsafe(queue, Cause.fail(new Error("offline")));
  return { clones, close, wait, emit, settled };
}

afterEach(() => {
  appAtomRegistry.reset();
  vi.useRealTimers();
});

it.each(["done", "failed", "cancelled"] as const)(
  "returns a %s clone on an open stream",
  async (phase) => {
    const { wait, emit, settled } = start();
    wait();
    await emit(snapshot(phase));
    expect(settled).toHaveBeenCalledWith(snapshot(phase));
  },
);

it("waits for a running clone to finish", async () => {
  const { wait, emit, settled } = start();
  wait();
  await emit(snapshot("running"));
  expect(settled).not.toHaveBeenCalled();
  await emit(snapshot("done"));
  expect(settled).toHaveBeenCalledWith(snapshot("done"));
});

it("ignores a cached list from before registration", async () => {
  const { clones, wait, emit, settled } = start();
  const release = appAtomRegistry.mount(clones);
  await emit();
  expect(appAtomRegistry.get(clones)).toMatchObject({ _tag: "Success", waiting: true, value: [] });
  wait();
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  await emit(snapshot("done"));
  expect(settled).toHaveBeenCalledWith(snapshot("done"));
  release();
});

it.each(["ends", "fails"] as const)(
  "reports an unknown outcome when the stream %s",
  async (mode) => {
    const { close, wait, emit, settled } = start();
    wait();
    await emit(snapshot("running"));
    close(mode);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith("unknown");
  },
);

it("stops waiting if the server never replies", async () => {
  const { wait, settled } = start();
  wait();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(settled).toHaveBeenCalledWith("unknown");
});

it("stops waiting when a fresh list omits the clone", async () => {
  const { wait, emit, settled } = start();
  wait();
  await emit();
  expect(settled).toHaveBeenCalledWith("unknown");
});

it("reports an unknown outcome when a running clone disappears after reconnect", async () => {
  const { wait, emit, settled } = start();
  wait();
  await emit(snapshot("running"));
  await emit();
  expect(settled).toHaveBeenCalledWith("unknown");
});

it("bounds the wait if a running clone goes silent", async () => {
  const { wait, emit, settled } = start();
  wait();
  await emit(snapshot("running"));
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(settled).toHaveBeenCalledWith("unknown");
});
