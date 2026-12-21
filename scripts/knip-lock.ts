// oxlint-disable effecttsgo/node-builtin-import -- Exclusive creation and PID probes need Node's OS error codes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";

export function knipLockPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  const cache =
    platform === "win32"
      ? env.LOCALAPPDATA || NodePath.join(NodeOS.homedir(), "AppData", "Local")
      : env.XDG_CACHE_HOME;
  return cache
    ? NodePath.join(cache, "deva-code", "knip-check.lock")
    : NodePath.join(NodeOS.tmpdir(), "deva-code-knip-check.lock");
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && "code" in error && error.code === code;
}

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !hasCode(error, "ESRCH");
  }
}

function readLock(path: string) {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

type Attempt = { release: () => void } | { owner?: number };

export function tryKnipLock(path: string, cwd: string, now: number): Attempt {
  let fd;
  try {
    fd = NodeFS.openSync(path, "wx", 0o600);
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
    const contents = readLock(path);
    if (contents === undefined) return {};
    let pid: unknown;
    try {
      pid = JSON.parse(contents)?.pid;
    } catch {
      // A writer may still be between exclusive creation and its first write.
    }
    if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff) {
      if (alive(pid)) return { owner: pid };
    } else {
      const stat = NodeFS.statSync(path, { throwIfNoEntry: false });
      if (!stat || now - stat.mtimeMs < 30_000) return {};
    }
    // Serialize stale removal. A second waiter must never unlink the winner's new lock.
    const guard = tryKnipLock(path + ".recover", cwd, now);
    if ("release" in guard) {
      try {
        if (readLock(path) === contents) NodeFS.unlinkSync(path);
      } finally {
        guard.release();
      }
    }
    return {};
  }
  const contents = JSON.stringify({ pid: process.pid, cwd, startedAt: now });
  try {
    NodeFS.writeFileSync(fd, contents);
  } catch (error) {
    NodeFS.unlinkSync(path);
    throw error;
  } finally {
    NodeFS.closeSync(fd);
  }
  return {
    release: () => {
      if (readLock(path) === contents) NodeFS.unlinkSync(path);
    },
  };
}

export const acquireKnipLock = Effect.fn("knipCheck.acquireLock")(function* (
  path: string,
  cwd: string,
) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  let announced = false;
  while (true) {
    const attempt = yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const lock = tryKnipLock(path, cwd, yield* Clock.currentTimeMillis);
        if ("release" in lock) yield* Effect.addFinalizer(() => Effect.sync(lock.release));
        return lock;
      }),
    );
    if ("release" in attempt) return;
    if (attempt.owner && !announced) {
      yield* Console.error(`Waiting for knip-check lock held by PID ${attempt.owner}...`);
      announced = true;
    }
    yield* Effect.sleep("500 millis");
  }
});
