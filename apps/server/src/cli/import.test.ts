import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@deva/contracts";
import * as NetService from "@deva/shared/Net";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { Command } from "effect/cli";
import { TestConsole } from "effect/testing";

import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import { importCommand, migrateCommand } from "./import.ts";
import { ThreadToolSessionConnector } from "./thread.ts";

const provideToolSession = (
  call: (tool: string, args: unknown) => Effect.Effect<{ readonly structuredContent: unknown }>,
) => Effect.provideService(ThreadToolSessionConnector, () => Effect.succeed({ call }));

const runMigrate = Command.runWith(migrateCommand, { version: "test" });
const runImport = Command.runWith(importCommand, { version: "test" });

const setupBaseDir = Effect.fn("cli.import.test.setupBaseDir")(function* (prefix: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix });
  yield* persistServerRuntimeState({
    path: path.join(baseDir, "userdata", "server-runtime.json"),
    state: yield* makePersistedServerRuntimeState({
      config: { host: "127.0.0.1", devUrl: undefined },
      port: 3_773,
    }),
  });
  return baseDir;
});

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NetService.layer,
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { DEVA_PORT: "3773" } })),
);

const makeLocalThreadSummary = (index: number) => ({
  threadId: ThreadId.make(`t3-src-${index}`),
  projectId: ProjectId.make("proj-src"),
  projectTitle: "Source Repo",
  workspaceRoot: "/tmp/source-repo",
  title: `Thread ${index}`,
  providerInstanceId: "claudeAgent",
  model: "claude-opus-5-5",
  branch: null,
  archived: false,
  settled: false,
  pinned: false,
  createdAt: "2026-12-10T01:00:00.000Z",
  updatedAt: "2026-12-10T02:00:00.000Z",
  alreadyImported: false,
  importedThreadId: null,
});

const makePeerThreadSummary = (index: number) => ({
  threadId: ThreadId.make(`peer-src-${index}`),
  projectId: ProjectId.make("remote-proj-1"),
  title: `Peer Thread ${index}`,
  providerInstanceId: "codex",
  model: "gpt-6.3-astra",
  status: "idle" as const,
  settled: false,
  pinned: false,
  itemCount: 2,
  createdAt: "2026-12-10T01:00:00.000Z",
  updatedAt: "2026-12-10T02:00:00.000Z",
  alreadyImported: false,
  importedThreadId: null,
});

it.effect("scans local T3 SQLite and supports --all --dry-run without mutating", () =>
  Effect.gen(function* () {
    const baseDir = yield* setupBaseDir("deva-import-t3-dry-");
    const calls: Array<string> = [];

    yield* runImport([
      "t3",
      "scan",
      "--db",
      "/tmp/t3.sqlite",
      "--json",
      "--base-dir",
      baseDir,
    ]).pipe(
      provideToolSession((tool, args) => {
        calls.push(tool);
        if (tool === "deva_import_local_t3_scan") {
          assert.deepStrictEqual(args, { databasePath: "/tmp/t3.sqlite" });
          return Effect.succeed({
            structuredContent: {
              databasePath: "/tmp/t3.sqlite",
              available: true,
              migrationHead: 160,
              projects: [],
            },
          });
        }
        return Effect.die(`unexpected ${tool}`);
      }),
    );

    const scanOut = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
      available: boolean;
      migrationHead: number | null;
    };
    assert.strictEqual(scanOut.available, true);
    assert.strictEqual(scanOut.migrationHead, 160);

    const summaries = [makeLocalThreadSummary(1), makeLocalThreadSummary(2)];
    yield* runImport([
      "t3",
      "run",
      "--db",
      "/tmp/t3.sqlite",
      "--all",
      "--dry-run",
      "--json",
      "--base-dir",
      baseDir,
    ]).pipe(
      provideToolSession((tool) => {
        calls.push(tool);
        if (tool === "deva_import_local_t3_list") {
          return Effect.succeed({
            structuredContent: {
              threads: summaries,
              nextCursor: null,
              total: 2,
            },
          });
        }
        return Effect.die(`unexpected ${tool}`);
      }),
    );

    const dryOut = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
      dryRun: boolean;
      count: number;
      threadIds: ReadonlyArray<string>;
      threads: ReadonlyArray<unknown>;
    };
    assert.strictEqual(dryOut.dryRun, true);
    assert.strictEqual(dryOut.count, 2);
    assert.deepStrictEqual(dryOut.threadIds, ["t3-src-1", "t3-src-2"]);
    assert.strictEqual(dryOut.threads.length, 2);
    assert.isFalse(calls.includes("deva_import_local_t3_run"));
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("paginates and chunks t3 run --all into batches of 100", () =>
  Effect.gen(function* () {
    const baseDir = yield* setupBaseDir("deva-import-t3-batch-");
    const allThreads = Array.from({ length: 120 }, (_, i) => makeLocalThreadSummary(i));
    const batchSizes: Array<number> = [];

    yield* runImport(["t3", "run", "--all", "--json", "--base-dir", baseDir]).pipe(
      provideToolSession((tool, args) => {
        if (tool === "deva_import_local_t3_list") {
          const cursor = (args as { readonly cursor?: number }).cursor ?? 0;
          const slice = allThreads.slice(cursor, cursor + 100);
          return Effect.succeed({
            structuredContent: {
              threads: slice,
              nextCursor: cursor + slice.length < allThreads.length ? cursor + slice.length : null,
              total: allThreads.length,
            },
          });
        }
        if (tool === "deva_import_local_t3_run") {
          const ids = (args as { readonly threadIds: ReadonlyArray<string> }).threadIds;
          batchSizes.push(ids.length);
          return Effect.succeed({
            structuredContent: {
              imported: ids.map((id) => ({
                sourceThreadId: id,
                threadId: `imported:${id}`,
                projectId: "proj-local",
                title: `Title ${id}`,
                created: true,
              })),
              skipped: [],
            },
          });
        }
        return Effect.die(`unexpected ${tool}`);
      }),
    );

    assert.deepStrictEqual(batchSizes, [100, 20]);
    const out = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
      imported: ReadonlyArray<unknown>;
      skipped: ReadonlyArray<unknown>;
    };
    assert.strictEqual(out.imported.length, 120);
    assert.strictEqual(out.skipped.length, 0);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "resolves peer label via deva_environment_links and chunks peer pull into batches of 50",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* setupBaseDir("deva-import-peer-pull-");
      const peerEnvId = EnvironmentId.make("env-laptop");
      const peerThreads = Array.from({ length: 65 }, (_, i) => makePeerThreadSummary(i));
      const pullCalls: Array<{ readonly peerEnvironmentId: string; readonly count: number }> = [];

      yield* runImport(["peer", "pull", "Laptop", "--all", "--json", "--base-dir", baseDir]).pipe(
        provideToolSession((tool, args) => {
          if (tool === "deva_environment_links") {
            return Effect.succeed({
              structuredContent: {
                environmentId: "env-local",
                links: [
                  {
                    environmentId: peerEnvId,
                    label: "Laptop",
                    status: "reachable",
                    access: "full-access",
                    expiresAt: "2027-01-01T00:00:00.000Z",
                    lastError: null,
                  },
                ],
                notListed: "Link the peer first.",
              },
            });
          }
          if (tool === "deva_import_peer_list") {
            const cursor = (args as { readonly cursor?: number }).cursor ?? 0;
            const slice = peerThreads.slice(cursor, cursor + 50);
            return Effect.succeed({
              structuredContent: {
                threads: slice,
                nextCursor:
                  cursor + slice.length < peerThreads.length ? cursor + slice.length : null,
                total: peerThreads.length,
              },
            });
          }
          if (tool === "deva_import_peer_pull") {
            const typed = args as {
              readonly peerEnvironmentId: string;
              readonly threadIds: ReadonlyArray<string>;
            };
            pullCalls.push({
              peerEnvironmentId: typed.peerEnvironmentId,
              count: typed.threadIds.length,
            });
            return Effect.succeed({
              structuredContent: {
                imported: typed.threadIds.map((id) => ({
                  sourceThreadId: id,
                  threadId: `imported:${id}`,
                  projectId: "proj-local",
                  title: id,
                  created: true,
                })),
                skipped: [],
              },
            });
          }
          return Effect.die(`unexpected ${tool}`);
        }),
      );

      assert.deepStrictEqual(pullCalls, [
        { peerEnvironmentId: peerEnvId, count: 50 },
        { peerEnvironmentId: peerEnvId, count: 15 },
      ]);
      const out = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
        imported: ReadonlyArray<unknown>;
        skipped: ReadonlyArray<unknown>;
      };
      assert.strictEqual(out.imported.length, 65);
      assert.strictEqual(out.skipped.length, 0);
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("runs cli scan and cli run for a resolved project", () =>
  Effect.gen(function* () {
    const baseDir = yield* setupBaseDir("deva-import-cli-");
    const projectId = ProjectId.make("project-target");

    yield* runImport(["cli", "scan", "--json", "--base-dir", baseDir]).pipe(
      provideToolSession((tool) => {
        if (tool === "deva_import_cli_scan") {
          return Effect.succeed({
            structuredContent: {
              candidates: [],
              scannedAt: "2026-12-10T01:00:00.000Z",
            },
          });
        }
        return Effect.die(`unexpected ${tool}`);
      }),
    );
    const scanOut = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
      candidates: ReadonlyArray<unknown>;
    };
    assert.deepStrictEqual(scanOut.candidates, []);

    let capturedImportArgs: unknown;
    yield* runImport([
      "cli",
      "run",
      projectId,
      "--expected-workspace-root",
      "/workspace/target",
      "--json",
      "--base-dir",
      baseDir,
    ]).pipe(
      provideToolSession((tool, args) => {
        if (tool === "deva_project_list") {
          return Effect.succeed({
            structuredContent: {
              projects: [
                {
                  id: projectId,
                  title: "Target",
                  workspaceRoot: "/workspace/target",
                },
              ],
              nextCursor: null,
            },
          });
        }
        if (tool === "deva_import_cli_run") {
          capturedImportArgs = args;
          return Effect.succeed({
            structuredContent: {
              importedCount: 3,
              skippedCount: 1,
            },
          });
        }
        return Effect.die(`unexpected ${tool}`);
      }),
    );

    assert.deepStrictEqual(capturedImportArgs, {
      projectId,
      expectedWorkspaceRoot: "/workspace/target",
    });
    const runOut = JSON.parse(String((yield* TestConsole.logLines).at(-1))) as {
      importedCount: number;
      skippedCount: number;
    };
    assert.deepStrictEqual(runOut, { importedCount: 3, skippedCount: 1 });
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("rejects local/t3 run and peer pull without --all or --thread", () =>
  Effect.gen(function* () {
    const baseDir = yield* setupBaseDir("deva-import-usage-");
    const localError = yield* Effect.flip(runMigrate(["local", "run", "--base-dir", baseDir]));
    assert.strictEqual((localError as { readonly _tag?: string })._tag, "ThreadUsageError");

    const t3Error = yield* Effect.flip(runImport(["t3", "run", "--base-dir", baseDir]));
    assert.strictEqual((t3Error as { readonly _tag?: string })._tag, "ThreadUsageError");

    const peerError = yield* Effect.flip(
      runImport(["peer", "pull", "Laptop", "--base-dir", baseDir]),
    );
    assert.strictEqual((peerError as { readonly _tag?: string })._tag, "ThreadUsageError");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("exposes migrate local for custom Deva Code databases and keeps t3 alias", () =>
  Effect.gen(function* () {
    const baseDir = yield* setupBaseDir("deva-migrate-local-");
    const customDb = "/tmp/other-deva/statev2.sqlite";
    const calls: Array<unknown> = [];

    for (const [runner, subcommand] of [
      [runMigrate, "local"],
      [runMigrate, "t3"],
      [runImport, "local"],
    ] as const) {
      yield* runner([subcommand, "scan", "--db", customDb, "--json", "--base-dir", baseDir]).pipe(
        provideToolSession((tool, args) => {
          assert.strictEqual(tool, "deva_import_local_t3_scan");
          calls.push(args);
          return Effect.succeed({
            structuredContent: {
              databasePath: customDb,
              available: true,
              migrationHead: 160,
              projects: [],
            },
          });
        }),
      );
    }

    assert.deepStrictEqual(calls, [
      { databasePath: customDb },
      { databasePath: customDb },
      { databasePath: customDb },
    ]);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
