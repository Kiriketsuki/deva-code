// oxlint-disable effecttsgo/node-builtin-import -- Lock tests use temp directories and a Python peer process.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { KIOKU_DB_LOCK_NAME, KIOKU_LOG_LOCK_NAME, withKiokuLock } from "./kiokuLock.ts";
import { holdPythonLock, pythonKioku, runPythonKioku } from "./pythonKiokuFixture.ts";

const python = pythonKioku();
const LOCK_NAMES = [KIOKU_LOG_LOCK_NAME, KIOKU_DB_LOCK_NAME] as const;

const lockBusyCode = (exit: Exit.Exit<unknown, { readonly code: string }>): string | null => {
  if (!Exit.isFailure(exit)) return null;
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? reason.error.code : null;
};

for (const lockName of LOCK_NAMES) {
  it.effect.skipIf(python === null)(
    `${lockName}: a Python holder blocks Deva with lock_busy, then releases`,
    () =>
      Effect.gen(function* () {
        const repoDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-lock-py-"));
        try {
          const holder = holdPythonLock(python!, NodePath.join(repoDir, lockName));
          yield* Effect.promise(() => holder.ready);

          const busy = yield* Effect.exit(
            withKiokuLock(repoDir, lockName, "test-contender", Effect.succeed("ok"), {
              retries: 0,
            }),
          );
          expect(lockBusyCode(busy)).toBe("lock_busy");

          yield* Effect.promise(() => holder.release());
          const after = yield* withKiokuLock(
            repoDir,
            lockName,
            "test-after",
            Effect.succeed("acquired"),
            { retries: 0 },
          );
          expect(after).toBe("acquired");
        } finally {
          NodeFS.rmSync(repoDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect.skipIf(python === null)(
    `${lockName}: a Deva holder blocks a Python non-blocking lock`,
    () =>
      Effect.gen(function* () {
        const repoDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-lock-dv-"));
        try {
          const probe = [
            "import os",
            "from kioku.lock import lock_fd",
            "fd = os.open(sys.argv[2], os.O_RDWR | os.O_CREAT, 0o644)",
            "try:",
            "    lock_fd(fd, exclusive=True, blocking=False)",
            "    print('acquired')",
            "except BlockingIOError:",
            "    print('busy')",
          ].join("\n");
          const lockPath = NodePath.join(repoDir, lockName);

          const whileHeld = yield* withKiokuLock(
            repoDir,
            lockName,
            "test-holder",
            Effect.sync(() => runPythonKioku(python!, probe, [lockPath]).stdout.trim()),
          );
          expect(whileHeld).toBe("busy");
          expect(runPythonKioku(python!, probe, [lockPath]).stdout.trim()).toBe("acquired");
        } finally {
          NodeFS.rmSync(repoDir, { recursive: true, force: true });
        }
      }),
  );
}
