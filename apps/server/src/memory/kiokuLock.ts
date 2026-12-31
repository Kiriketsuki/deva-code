// oxlint-disable effecttsgo/node-builtin-import -- Kioku locks need raw file descriptors and OS byte-range locks.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as Duration from "effect/Duration";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Effect from "effect/Effect";

import { KiokuMemoryError } from "./KiokuMemoryError.ts";

export const KIOKU_LOG_LOCK_NAME = ".kioku.lock";
export const KIOKU_DB_LOCK_NAME = "kioku.db-lock";

export type KiokuLockKind = typeof KIOKU_LOG_LOCK_NAME | typeof KIOKU_DB_LOCK_NAME;

export interface KiokuLockOptions {
  readonly existingOnly?: boolean;
  readonly retries?: number;
  readonly minTimeoutMs?: number;
  readonly maxTimeoutMs?: number;
}

const DEFAULT_RETRIES = 50;
const DEFAULT_MIN_TIMEOUT_MS = 25;
const DEFAULT_MAX_TIMEOUT_MS = 100;
const BACKOFF_FACTOR = 1.2;

// Win32 constants. The Python kioku lock.py locks byte 0 with length 1, so this must match.
const GENERIC_READ_WRITE = 0xc0000000;
const FILE_SHARE_ALL = 0x7;
const OPEN_EXISTING = 3;
const OPEN_ALWAYS = 4;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const LOCKFILE_FAIL_IMMEDIATELY = 1;
const LOCKFILE_EXCLUSIVE_LOCK = 2;
const ERROR_LOCK_VIOLATION = 33;
const INVALID_HANDLE_VALUE = 0xffff_ffff_ffff_ffffn;

// POSIX flock operations are the same on Linux and macOS.
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

/** One open lock file. `tryLock` never blocks. `release` unlocks and closes. */
interface NativeLockHandle {
  readonly tryLock: () => boolean;
  readonly release: () => void;
}

type OpenNativeLock = (filePath: string, existingOnly: boolean) => NativeLockHandle;

// A single-executable server resolves packages on disk only through `require`.
const requireForKoffi = NodeModule.createRequire(import.meta.url);

let nativeOpener: Promise<OpenNativeLock> | undefined;

async function loadWindowsOpener(): Promise<OpenNativeLock> {
  const koffi = requireForKoffi("koffi") as typeof import("koffi");
  const kernel32 = koffi.load("kernel32.dll");
  const overlapped = koffi.struct("KiokuOverlapped", {
    Internal: "uintptr_t",
    InternalHigh: "uintptr_t",
    Offset: "uint32",
    OffsetHigh: "uint32",
    hEvent: "void *",
  });
  const createFile = kernel32.func("__stdcall", "CreateFileW", "void *", [
    "str16",
    "uint32",
    "uint32",
    "void *",
    "uint32",
    "uint32",
    "void *",
  ]);
  const lockFileEx = kernel32.func("__stdcall", "LockFileEx", "int", [
    "void *",
    "uint32",
    "uint32",
    "uint32",
    "uint32",
    koffi.inout(koffi.pointer(overlapped)),
  ]);
  const unlockFileEx = kernel32.func("__stdcall", "UnlockFileEx", "int", [
    "void *",
    "uint32",
    "uint32",
    "uint32",
    koffi.inout(koffi.pointer(overlapped)),
  ]);
  // koffi.errno() stays 0 on Windows, so read the Win32 last error directly.
  const getLastError = kernel32.func("__stdcall", "GetLastError", "uint32", []);
  const closeHandle = kernel32.func("__stdcall", "CloseHandle", "int", ["void *"]);
  const freshOverlapped = () => ({
    Internal: 0,
    InternalHigh: 0,
    Offset: 0,
    OffsetHigh: 0,
    hEvent: null,
  });

  return (filePath, existingOnly) => {
    // Share read, write and delete so a Python writer can open the same file.
    const handle = createFile(
      filePath,
      GENERIC_READ_WRITE >>> 0,
      FILE_SHARE_ALL,
      null,
      existingOnly ? OPEN_EXISTING : OPEN_ALWAYS,
      FILE_ATTRIBUTE_NORMAL,
      null,
    );
    if (handle === null || BigInt.asUintN(64, koffi.address(handle)) === INVALID_HANDLE_VALUE) {
      throw new Error(`CreateFileW failed for ${filePath} (Win32 error ${getLastError()}).`);
    }
    let locked = false;
    return {
      tryLock: () => {
        const ok = lockFileEx(
          handle,
          LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY,
          0,
          1,
          0,
          freshOverlapped(),
        );
        if (ok !== 0) {
          locked = true;
          return true;
        }
        const code = getLastError();
        if (code === ERROR_LOCK_VIOLATION) return false;
        throw new Error(`LockFileEx failed for ${filePath} (Win32 error ${code}).`);
      },
      release: () => {
        try {
          if (locked) {
            unlockFileEx(handle, 0, 1, 0, freshOverlapped());
            locked = false;
          }
        } finally {
          closeHandle(handle);
        }
      },
    };
  };
}

// musl systems ship no libc.so.6, so the loader tries each known name for flock.
const POSIX_LIBC_NAMES: Record<string, ReadonlyArray<string>> = {
  darwin: ["libSystem.B.dylib"],
  linux: ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1", "libc.so"],
};

async function loadPosixOpener(platform: NodeJS.Platform): Promise<OpenNativeLock> {
  const koffi = requireForKoffi("koffi") as typeof import("koffi");
  let flockFn: ((fd: number, operation: number) => number) | null = null;
  for (const name of POSIX_LIBC_NAMES[platform] ?? POSIX_LIBC_NAMES.linux!) {
    try {
      flockFn = koffi.load(name).func("int flock(int fd, int operation)");
      break;
    } catch {
      // Try the next library name.
    }
  }
  if (flockFn === null) throw new Error(`No C library with flock was found on ${platform}.`);
  const flock = flockFn;
  const wouldBlock = [koffi.os.errno.EWOULDBLOCK, koffi.os.errno.EAGAIN];

  return (filePath, existingOnly) => {
    const fd = NodeFS.openSync(
      filePath,
      NodeFS.constants.O_RDWR |
        (existingOnly ? NodeFS.constants.O_NOFOLLOW : NodeFS.constants.O_CREAT),
      0o644,
    );
    let locked = false;
    return {
      tryLock: () => {
        if (flock(fd, LOCK_EX | LOCK_NB) === 0) {
          locked = true;
          return true;
        }
        const code = koffi.errno();
        if (wouldBlock.includes(code)) return false;
        throw new Error(`flock failed for ${filePath} (errno ${code}).`);
      },
      release: () => {
        try {
          if (locked) {
            flock(fd, LOCK_UN);
            locked = false;
          }
        } finally {
          NodeFS.closeSync(fd);
        }
      },
    };
  };
}

function openerFor(platform: NodeJS.Platform): Promise<OpenNativeLock> {
  nativeOpener ??= platform === "win32" ? loadWindowsOpener() : loadPosixOpener(platform);
  return nativeOpener;
}

const storageError = (operation: string, kind: KiokuLockKind, cause: unknown) =>
  new KiokuMemoryError({
    code: "storage",
    operation,
    reason: `Failed to acquire lock ${kind}.`,
    cause,
  });

/**
 * Hold an exclusive OS byte-range lock on `<repoDir>/<kind>` for the scope.
 * It conflicts with the Python kioku writers because both lock byte 0 of the same file.
 * Polling with backoff replaces blocking, so a fiber stays interruptible.
 */
const acquireKiokuOsLock = Effect.fn("KiokuLock.acquire")(function* (
  repoDir: string,
  kind: KiokuLockKind,
  operation: string,
  options: KiokuLockOptions = {},
) {
  const filePath = NodePath.join(repoDir, kind);
  const platform = yield* HostProcess.Platform;
  const handle = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        if (!options.existingOnly) NodeFS.mkdirSync(repoDir, { recursive: true });
        const open = await openerFor(platform);
        return open(filePath, options.existingOnly === true);
      },
      catch: (cause) => storageError(operation, kind, cause),
    }),
    (opened) => Effect.sync(() => opened.release()).pipe(Effect.ignore),
  );

  const retries = options.retries ?? DEFAULT_RETRIES;
  const maxTimeout = options.maxTimeoutMs ?? DEFAULT_MAX_TIMEOUT_MS;
  let delay = options.minTimeoutMs ?? DEFAULT_MIN_TIMEOUT_MS;
  for (let attempt = 0; ; attempt += 1) {
    const acquired = yield* Effect.try({
      try: () => handle.tryLock(),
      catch: (cause) => storageError(operation, kind, cause),
    });
    if (acquired) return;
    if (attempt >= retries) {
      return yield* new KiokuMemoryError({
        code: "lock_busy",
        operation,
        reason: `Lock ${kind} is held by another writer.`,
      });
    }
    yield* Effect.sleep(Duration.millis(Math.round(delay)));
    delay = Math.min(maxTimeout, delay * BACKOFF_FACTOR);
  }
});

/** Run `task` while holding the OS lock `kind` in `repoDir`. */
export const withKiokuLock = <A, E, R>(
  repoDir: string,
  kind: KiokuLockKind,
  operation: string,
  task: Effect.Effect<A, E, R>,
  options: KiokuLockOptions = {},
): Effect.Effect<A, E | KiokuMemoryError, R> =>
  Effect.scoped(
    Effect.gen(function* () {
      yield* acquireKiokuOsLock(repoDir, kind, operation, options);
      return yield* task;
    }),
  );
