#!/usr/bin/env node
// Runs CI's unused-code check as one cached Knip pass: files and dependencies
// everywhere, unused exports in the workspaces that are kept clean of them.

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Console from "effect/Console";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { acquireKnipLock, knipLockPath } from "./knip-lock.ts";

export function knipMemory(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const value = Number(env.DEVA_KNIP_MAX_OLD_SPACE_MB);
  const mb = Number.isSafeInteger(value) && value > 0 ? value : 3072;
  // Node gives a percentage limit precedence even over a CLI limit in MB.
  const options = env.NODE_OPTIONS?.replace(
    /(?:^|\s)"?--max[-_]old[-_]space[-_]size(?:[-_]percentage)?"?(?:=|\s+)"?[\d.]+"?(?=\s|$)/g,
    "",
  ).trim();
  return {
    mb,
    flag: `--max-old-space-size=${mb}`,
    env: {
      NODE_OPTIONS: options,
      // Windows charges Oxc's 6 GiB raw transfer buffer against commit outside the V8 heap.
      ...(platform === "win32" ? { KNIP_DISABLE_RAW_TRANSFER: "1" } : {}),
    },
  };
}

export function knipHeapError(stderr: string, code: number | undefined, mb: number) {
  if (
    !/heap out of memory|reached heap limit|ERR_WORKER_OUT_OF_MEMORY/i.test(stderr) &&
    code !== 134 &&
    code !== 0xc0000017
  )
    return;
  return `Knip hit the ${mb} MB heap limit. Try --workspace <dir> or raise DEVA_KNIP_MAX_OLD_SPACE_MB if memory permits.`;
}

export const knipWorkspaces = (dirs: ReadonlyArray<string>) =>
  [
    ...new Set(
      dirs.map((dir) => dir.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "")),
    ),
  ].sort();

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const EXPORT_WORKSPACES = [
  "apps/server",
  "apps/desktop",
  "apps/web",
  "packages/client-runtime",
  "packages/contracts",
  "packages/effect-acp",
  "packages/effect-codex-app-server",
  "packages/shared",
  "packages/ssh",
  "packages/tailscale",
  "packages/provider-core",
  "packages/provider-acp",
  "packages/provider-acp-registry",
  "packages/provider-testing",
  "packages/provider-deepseek-harness",
  "packages/provider-pi",
  "packages/provider-opencode",
  "packages/secret-provider-core",
  "packages/secret-provider-definitions",
  "packages/source-control-core",
  "packages/source-control-definitions",
  "packages/source-control-github",
  "packages/source-control-testing",
];

// Files that decide how an import resolves or what Knip reports, beyond the
// source file that holds the import.
const RESOLUTION_FILE =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|knip\.jsonc?|\.gitignore|pnpm-lock\.yaml|pnpm-workspace\.yaml)$|^patches\//;

// Knip's cache and the schema verdicts each trust the contents of the files
// they read, so neither notices an unchanged import resolving elsewhere. Both
// are kept only while this is unchanged: the file list, manifests, tsconfigs,
// installed packages and these scripts. None (git failed) runs uncached.
const fingerprint = Effect.fn("knipCheck.fingerprint")(function* (
  cwd: string,
  scripts: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // Untracked files count and ignored ones do not, as for Knip. A tracked file
  // deleted from disk is listed a second time by --deleted.
  const [files, exitCode] = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          "git",
          ["ls-files", "--cached", "--others", "--deleted", "--exclude-standard", "-z"],
          { cwd },
        ),
      );
      return yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
        {
          concurrency: 2,
        },
      );
    }),
  ).pipe(Effect.orElseSucceed(() => ["", 1] as const));
  if (exitCode !== 0) return Option.none<string>();

  const contents = yield* Effect.forEach(
    [
      ...files
        .split("\0")
        .filter((file) => RESOLUTION_FILE.test(file))
        .map((file) => path.join(cwd, file)),
      path.join(cwd, "node_modules/.pnpm/lock.yaml"),
      ...scripts,
    ],
    (file) =>
      fs.readFile(file).pipe(
        Effect.flatMap((bytes) => digest.digestHex(Digest.sha256, bytes)),
        Effect.orElseSucceed(() => "missing"),
        Effect.map((hash) => `${file}\0${hash}`),
      ),
    { concurrency: 32 },
  );
  return Option.some(
    yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(`${files}\n${contents.join("\n")}`),
    ),
  );
});

export const knipCheck = Effect.fn("knipCheck")(function* (input: {
  readonly cwd: Option.Option<string>;
  readonly workspace: ReadonlyArray<string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cwd = Option.isSome(input.cwd)
    ? path.resolve(input.cwd.value)
    : yield* path.fromFileUrl(new URL("..", import.meta.url));
  const preprocessor = yield* path.fromFileUrl(new URL("knip-schemas.ts", import.meta.url));
  const cli = path.join(
    path.dirname(yield* path.fromFileUrl(new URL(import.meta.resolve("knip")))),
    "cli.js",
  );

  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const heap = knipMemory(env, platform);
  const workspaces = knipWorkspaces(input.workspace);
  const digest = yield* Digest.Digest;
  const key =
    workspaces.length === 0
      ? "all"
      : yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(workspaces.join("\0")));
  const cacheDir = path.join(cwd, "node_modules/.cache/knip-check", key);
  // NodeRuntime interrupts the scope on SIGINT and SIGTERM. Reap the child before unlocking.
  yield* acquireKnipLock(knipLockPath(platform, env), cwd);
  const current = yield* fingerprint(cwd, [
    preprocessor,
    yield* path.fromFileUrl(new URL(import.meta.url)),
  ]);
  if (Option.isSome(current)) {
    const stamp = path.join(cacheDir, "fingerprint");
    const previous = yield* fs.readFileString(stamp).pipe(Effect.orElseSucceed(() => ""));
    if (previous !== current.value) {
      yield* fs.remove(cacheDir, { recursive: true, force: true });
      yield* fs.makeDirectory(cacheDir, { recursive: true });
      yield* fs.writeFileString(stamp, current.value);
    }
  }

  const preprocessorOptions = yield* encodeJson({
    exportWorkspaces: EXPORT_WORKSPACES,
    ...(Option.isSome(current) ? { verdicts: path.join(cacheDir, "schemas.json") } : {}),
  });
  const exitCode = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(
          process.execPath,
          [
            heap.flag,
            cli,
            ...workspaces.flatMap((dir) => ["--workspace", dir]),
            "--include",
            "files,dependencies",
            "--exports",
            "--no-config-hints",
            "--preprocessor",
            preprocessor,
            "--preprocessor-options",
            preprocessorOptions,
            ...(Option.isSome(current) ? ["--cache", "--cache-location", cacheDir] : []),
          ],
          {
            cwd,
            stdin: "inherit",
            stdout: "inherit",
            stderr: "pipe",
            extendEnv: true,
            env: heap.env,
          },
        ),
      );
      const [stderr, result] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stderr)), Effect.result(handle.exitCode)],
        { concurrency: 2 },
      );
      if (stderr) yield* Console.error(stderr.trimEnd());
      const code = Result.isSuccess(result) ? result.success : undefined;
      if (code !== 0) {
        const message = knipHeapError(stderr, code, heap.mb);
        if (message) {
          yield* Console.error(message);
          return 1;
        }
      }
      if (Result.isFailure(result)) return yield* result.failure;
      return result.success;
    }),
  );
  yield* Effect.sync(() => (process.exitCode = exitCode));
}, Effect.scoped);

const command = Command.make(
  "knip-check",
  {
    workspace: Flag.String("workspace").pipe(
      Flag.withDescription("Check this workspace directory. Repeat for multiple workspaces."),
      Flag.atLeast(0),
    ),
    cwd: Flag.String("cwd").pipe(
      Flag.withDescription("Project to check instead of this repository."),
      Flag.optional,
    ),
  },
  knipCheck,
).pipe(Command.withDescription("Report unused files, dependencies and exports."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide([NodeServices.layer, NodeCrypto.layer]),
    NodeRuntime.runMain,
  );
}
