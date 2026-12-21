// oxlint-disable effecttsgo/node-builtin-import -- Exercise real exclusive creation in an isolated directory.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { decide } from "../.github/scripts/ci-changes.cjs";
import { changedKnipArgs } from "./check-changed.ts";
import { knipMemory, knipHeapError, knipWorkspaces } from "./knip-check.ts";
import { acquireKnipLock, knipLockPath, tryKnipLock } from "./knip-lock.ts";
import { knipWorkerCount } from "./knip-schemas.ts";

it.effect("excludes another checkout and releases the lock on failure", () =>
  Effect.gen(function* () {
    using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "knip-"));
    const path = knipLockPath("win32", { LOCALAPPDATA: temp.path });
    const result = yield* Effect.scoped(
      Effect.gen(function* () {
        yield* acquireKnipLock(path, "first");
        assert.deepEqual(tryKnipLock(path, "second", 1), { owner: process.pid });
        return yield* Effect.fail("child failed");
      }),
    ).pipe(Effect.result);
    assert.strictEqual(result._tag, "Failure");
    assert.isFalse(NodeFS.existsSync(path));
    yield* Effect.scoped(acquireKnipLock(path, "second"));
    assert.isFalse(NodeFS.existsSync(path));
  }),
);

it.effect("lets a waiter proceed after the owner receives an interrupt", () =>
  Effect.gen(function* () {
    using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "knip-"));
    const path = knipLockPath("linux", { XDG_CACHE_HOME: temp.path });
    const hold = (cwd: string) =>
      acquireKnipLock(path, cwd).pipe(
        Effect.andThen(Effect.never),
        Effect.scoped,
        Effect.forkChild,
      );
    const owner = yield* hold("first");
    yield* TestClock.adjust("1 second");
    const waiter = yield* hold("second");
    yield* TestClock.adjust("1 second");
    assert.strictEqual(JSON.parse(NodeFS.readFileSync(path, "utf8")).cwd, "first");
    yield* Fiber.interrupt(owner);
    yield* TestClock.adjust("1 second");
    assert.strictEqual(JSON.parse(NodeFS.readFileSync(path, "utf8")).cwd, "second");
    yield* Fiber.interrupt(waiter);
    assert.isFalse(NodeFS.existsSync(path));
  }),
);

it("recovers a dead owner without stealing a lock during creation", () => {
  using temp = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "knip-"));
  const path = NodePath.join(temp.path, "knip-check.lock");
  NodeFS.writeFileSync(path, "");
  assert.deepEqual(tryKnipLock(path, "other", 1), {});
  assert.isTrue(NodeFS.existsSync(path));
  NodeFS.writeFileSync(path, JSON.stringify({ pid: 2147483647, cwd: "gone", startedAt: "old" }));
  tryKnipLock(path, "other", 1);
  const lock = tryKnipLock(path, "other", 1);
  assert.isTrue("release" in lock);
  assert.strictEqual(JSON.parse(NodeFS.readFileSync(path, "utf8")).cwd, "other");
  if ("release" in lock) lock.release();
  assert.deepEqual(NodeFS.readdirSync(temp.path), []);
});

it("uses one registry by default and caps explicit parallelism", () => {
  assert.strictEqual(knipWorkerCount(undefined, 12), 1);
  assert.strictEqual(knipWorkerCount("0", 12), 1);
  assert.strictEqual(knipWorkerCount("2", 12), 2);
  assert.strictEqual(knipWorkerCount("12", 4), 4);
});

it("keeps other Node flags and distinguishes heap failures from findings", () => {
  const heap = knipMemory(
    {
      NODE_OPTIONS:
        '--trace-warnings --max_old_space_size=8192 --max-old-space-size-percentage 75 --require "a b"',
    },
    "win32",
  );
  assert.strictEqual(heap.flag, "--max-old-space-size=3072");
  assert.strictEqual(heap.env.KNIP_DISABLE_RAW_TRANSFER, "1");
  assert.strictEqual(heap.env.NODE_OPTIONS, '--trace-warnings --require "a b"');
  assert.strictEqual(
    knipMemory({ DEVA_KNIP_MAX_OLD_SPACE_MB: "2048" }, "linux").flag,
    "--max-old-space-size=2048",
  );
  assert.include(
    knipHeapError("FATAL ERROR: JavaScript heap out of memory", undefined, heap.mb),
    "3072 MB",
  );
  assert.include(knipHeapError("", 134, heap.mb), "DEVA_KNIP_MAX_OLD_SPACE_MB");
  assert.isUndefined(knipHeapError("Unused exports", 1, heap.mb));
});

it("selects callers and dependencies, skips docs and checks global changes in full", () => {
  const packages = ["a", "b", "c", "other"].map((name, i) => ({
    dir: "packages/" + name,
    name,
    hasTest: false,
    deps: i === 1 ? ["a"] : i === 2 ? ["b"] : [],
  }));
  const files = ["packages/b/src/deleted.ts"];
  const { affected } = decide(files, packages, false);
  assert.deepEqual(changedKnipArgs(files, packages, affected), [
    "run",
    "knip:check",
    "--workspace",
    "packages/a",
    "--workspace",
    "packages/b",
    "--workspace",
    "packages/c",
  ]);
  assert.deepEqual(knipWorkspaces(["./packages/c/", "packages/a", "packages\\c"]), [
    "packages/a",
    "packages/c",
  ]);
  for (const file of [
    "vite.config.ts",
    "knip.jsonc",
    "packages/b/package.json",
    "scripts/knip-check.ts",
  ]) {
    assert.deepEqual(changedKnipArgs([file], packages, affected), ["run", "knip:check"]);
  }
  assert.isUndefined(changedKnipArgs(["docs/setup.md"], packages, []));
});
