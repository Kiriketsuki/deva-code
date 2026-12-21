// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests inspect temp directories, git repos, and SQLite v5 tables directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { decodeKiokuGraphPayload } from "../../../../packages/client-runtime/src/rpc/memoryWireCodec.ts";
import { createMemoryLayoutState } from "../../../../packages/client-runtime/src/state/memoryGraphLayout.ts";
import { buildMemoryGraphViewModel } from "../../../../packages/client-runtime/src/state/memoryGraphViewModel.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as KiokuMemoryService from "./KiokuMemoryService.ts";
import { makeKiokuEvent, type SirkeOpenEvent, type SirkeVerdictEvent } from "./kiokuEvents.ts";
import { KIOKU_DB_NAME, KIOKU_STATE_VERSION } from "./kiokuIndexDb.ts";
import { KIOKU_LOG_LOCK_NAME, withKiokuLock } from "./kiokuLock.ts";

function makeTempDir(prefix: string): string {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
}

function setRotateBytesEnv(value: string | undefined): string | undefined {
  const prev = process.env.KIOKU_ROTATE_BYTES;
  if (value === undefined) {
    delete process.env.KIOKU_ROTATE_BYTES;
  } else {
    process.env.KIOKU_ROTATE_BYTES = value;
  }
  return prev;
}

function makeMemoryLayer(kiokuRepoDir: string | null) {
  return KiokuMemoryService.layer.pipe(
    Layer.provide(
      ServerSettings.layerTest({
        kiokuMemoryEnabled: kiokuRepoDir !== null,
        kiokuRepoDir,
      }),
    ),
  );
}

function execGitSync(cwd: string, args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_AUTHOR_NAME: "Kioku Test",
      GIT_AUTHOR_EMAIL: "kioku-test@example.com",
      GIT_COMMITTER_NAME: "Kioku Test",
      GIT_COMMITTER_EMAIL: "kioku-test@example.com",
    },
    windowsHide: true,
  });
}

it.effect(
  "returns clean unconfigured snapshot and fails read/write ops when kiokuRepoDir is null",
  () =>
    Effect.gen(function* () {
      const memory = yield* KiokuMemoryService.KiokuMemoryService;

      const graph = yield* memory.getGraph();
      expect(graph.configured).toBe(false);
      expect(graph.repoDir).toBeNull();
      expect(graph.facts).toEqual([]);
      expect(graph.problems).toEqual([]);
      expect(graph.sirkeLoops).toEqual([]);
      expect(graph.gitSync.configured).toBe(false);

      const gitStatus = yield* memory.getGitSyncStatus();
      expect(gitStatus.configured).toBe(false);
      expect(gitStatus.repoDir).toBeNull();

      const exit = yield* Effect.exit(
        memory.upsertFact({
          type: "project",
          name: "Unconfigured fact",
          body: "Should fail",
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = exit.cause.reasons[0];
        expect(err?._tag).toBe("Fail");
        if (err?._tag === "Fail") {
          expect(err.error.code).toBe("not_configured");
          const rpcErr = err.error.toRpcError();
          expect(rpcErr.code).toBe("not_configured");
          expect(rpcErr.message).toContain("not_configured");
        }
      }
    }).pipe(Effect.provide(makeMemoryLayer(null))),
);

it.effect("folds a Sirke root and verdict into two connected memory graph nodes", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-sirke-");
    try {
      const scope = { host: "kiraext", actor: "orch", account: "personal", repo: "deva-code" };
      const rootId = "kiraext.S-01MAA0RCV9CA4524";
      const verdictId = "kiraext.R-01MAA0RCV9CA4525";
      const open = makeKiokuEvent<SirkeOpenEvent>("sirke.open", scope, {
        sirke_id: rootId,
        title: "Layout convergence",
        author: "orch",
        summary: "Check the layout",
      });
      const verdict = makeKiokuEvent<SirkeVerdictEvent>("sirke.verdict", scope, {
        id: verdictId,
        sirke_id: rootId,
        parent_record_id: rootId,
        depth: 0,
        status: "go",
        author: "judge",
        summary: "Layout converged",
        findings: [],
        evidence: ["Layout test passed"],
      });
      NodeFS.writeFileSync(
        NodePath.join(repoDir, "events.jsonl"),
        `${JSON.stringify(open)}\n${JSON.stringify(verdict)}\n`,
      );

      const graph = yield* KiokuMemoryService.KiokuMemoryService.use((memory) =>
        memory.getGraph(),
      ).pipe(Effect.provide(makeMemoryLayer(repoDir)));
      const snapshot = yield* decodeKiokuGraphPayload(graph, "memory.graph.get");
      expect(snapshot.sirkeRecords).toMatchObject([
        { id: rootId, kind: "circle", parentRecordId: null },
        { id: verdictId, kind: "verdict", parentRecordId: rootId },
      ]);
      const view = buildMemoryGraphViewModel(snapshot, { layer: "attempts" });
      const layout = createMemoryLayoutState(view);
      expect(layout.nodes).toMatchObject([
        { id: rootId, kind: "sirke_loop" },
        { id: verdictId, kind: "sirke_record" },
      ]);
      expect(layout.edges).toMatchObject([
        { source: rootId, target: verdictId, kind: "sirke_record_parent" },
      ]);
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect(
  "persists sorted-key JSONL, builds SQLite v5 with all 22 tables, and supports FTS5 search",
  () =>
    Effect.gen(function* () {
      const repoDir = makeTempDir("deva-kioku-v5-");
      try {
        yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;

          const factA = yield* memory.upsertFact({
            type: "decision",
            name: "SQLite atomic replace on Windows",
            description: "Close handle before renameSync",
            body: "Always close DatabaseSync handles prior to renaming kioku.db-tmp into kioku.db.",
            account: "personal",
            repo: "deva-code",
            actor: "builder@test",
          });

          const factB = yield* memory.upsertFact({
            type: "project",
            name: "Unified JSONL segments",
            body: "All sixteen Kioku operations append to events.jsonl segments.",
            account: "personal",
            repo: "deva-code",
            actor: "builder@test",
          });

          expect(factA.id).toMatch(/^[a-z0-9][a-z0-9-]*\.F-[0-9A-HJKMNP-TV-Z]{16}$/);
          expect(factA.status).toBe("active");
          expect(factA.type).toBe("decision");

          // Verify sorted-key JSONL format on disk.
          const rawLog = NodeFS.readFileSync(NodePath.join(repoDir, "events.jsonl"), "utf8");
          const lines = rawLog.trim().split("\n");
          expect(lines.length).toBe(2);
          const firstEvent = JSON.parse(lines[0]!) as Record<string, unknown>;
          expect(Object.keys(firstEvent)).toEqual(Object.keys(firstEvent).toSorted());
          expect(firstEvent.v).toBe(1);
          expect(firstEvent.op).toBe("fact.put");
          // The Python schema has no decision type, so the log holds a project fact.
          expect(firstEvent.type).toBe("project");

          // Verify SQLite v5 metadata and all 22 required tables.
          const db = new NodeSqlite.DatabaseSync(NodePath.join(repoDir, KIOKU_DB_NAME), {
            open: true,
            readOnly: true,
          });
          try {
            const versionRow = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as
              | { readonly value: string }
              | undefined;
            expect(versionRow?.value).toBe(KIOKU_STATE_VERSION);

            const tables = (
              db
                .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
                .all() as Array<{ readonly name: string }>
            ).map((row) => row.name);

            for (const requiredTable of [
              "meta",
              "records",
              "attempts",
              "attempt_files",
              "aliases",
              "anomalies",
              "records_fts",
              "attempts_fts",
              "fact_links",
              "sirke_loops",
              "sirke_records",
              "st_facts",
              "st_problems",
              "st_attempts",
              "st_fact_links",
              "st_sirke_loops",
              "st_sirke_records",
              "st_seen",
              "st_orphans",
              "st_anomalies",
              "st_broken",
              "st_segments",
            ]) {
              expect(tables).toContain(requiredTable);
            }
          } finally {
            db.close();
          }

          // Verify FTS5 Porter stemming search ("rename" matches "renaming").
          const searchHits = yield* memory.searchFacts({
            query: "rename handles",
            account: "personal",
            repo: "deva-code",
          });
          expect(searchHits.map((f) => f.id)).toEqual([factA.id]);

          // Link and unlink facts.
          const link = yield* memory.linkFacts({
            fromId: factA.id,
            toId: factB.id,
            edgeType: "relates_to",
            note: "Index depends on JSONL log",
            weight: 0.75,
          });
          expect(link.weight).toBe(0.75);

          const graphLinked = yield* memory.getGraph({ account: "personal", repo: "deva-code" });
          expect(graphLinked.configured).toBe(true);
          expect(graphLinked.facts.length).toBe(2);
          expect(graphLinked.factLinks.length).toBe(1);
          expect(graphLinked.factLinks[0]?.edgeType).toBe("relates_to");

          const unlinkFirst = yield* memory.unlinkFacts({
            fromId: factA.id,
            toId: factB.id,
            edgeType: "relates_to",
            reason: "No longer needed",
          });
          expect(unlinkFirst.removed).toBe(true);

          const unlinkSecond = yield* memory.unlinkFacts({
            fromId: factA.id,
            toId: factB.id,
            edgeType: "relates_to",
          });
          expect(unlinkSecond.removed).toBe(false);

          const retired = yield* memory.retireFact({
            id: factB.id,
            reason: "Superseded",
          });
          expect(retired.status).toBe("retired");
          expect(retired.retired).toBe("Superseded");

          const activeOnly = yield* memory.listFacts({ account: "personal", repo: "deva-code" });
          expect(activeOnly.map((f) => f.id)).toEqual([factA.id]);

          const withRetired = yield* memory.listFacts({
            account: "personal",
            repo: "deva-code",
            includeRetired: true,
          });
          expect(withRetired.length).toBe(2);
        }).pipe(Effect.provide(makeMemoryLayer(repoDir)));
      } finally {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
      }
    }),
);

it.effect("guards against torn trailing newlines and rotates segments on KIOKU_ROTATE_BYTES", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-rotate-");
    const prevRotate = setRotateBytesEnv("100");
    try {
      // Simulate a torn last line without trailing newline.
      NodeFS.writeFileSync(NodePath.join(repoDir, "events.jsonl"), '{"broken": true', "utf8");

      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const first = yield* memory.upsertFact({
          type: "reference",
          name: "First after torn line",
          body: "Recovered cleanly across torn line boundary.",
        });
        const second = yield* memory.upsertFact({
          type: "reference",
          name: "Second triggers rotation",
          body: "Written into events-0002.jsonl once threshold is crossed.",
        });

        expect(NodeFS.existsSync(NodePath.join(repoDir, "events-0002.jsonl"))).toBe(true);
        const graph = yield* memory.getGraph();
        expect(graph.facts.map((f) => f.id).toSorted()).toEqual([first.id, second.id].toSorted());
        expect(graph.brokenLines.length).toBe(1);
        expect(graph.brokenLines[0]).toContain("events.jsonl:1:");
      }).pipe(Effect.provide(makeMemoryLayer(repoDir)));
    } finally {
      setRotateBytesEnv(prevRotate);
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("enforces .kioku.lock contention and cleanly releases for subsequent writers", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-lock-");
    try {
      const acquired = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const holderFiber = yield* withKiokuLock(
        repoDir,
        KIOKU_LOG_LOCK_NAME,
        "test-holder",
        Effect.gen(function* () {
          yield* Deferred.succeed(acquired, undefined);
          yield* Deferred.await(release);
        }),
        { retries: 0 },
      ).pipe(Effect.forkChild);

      yield* Deferred.await(acquired);

      // Competing acquirer with zero retries must fail with lock_busy.
      const contenderExit = yield* Effect.exit(
        withKiokuLock(repoDir, KIOKU_LOG_LOCK_NAME, "test-contender", Effect.succeed("ok"), {
          retries: 0,
        }),
      );
      expect(Exit.isFailure(contenderExit)).toBe(true);
      if (Exit.isFailure(contenderExit)) {
        const reason = contenderExit.cause.reasons[0];
        expect(reason?._tag).toBe("Fail");
        if (reason?._tag === "Fail") {
          expect(reason.error.code).toBe("lock_busy");
        }
      }

      // Release lock and verify next acquirer succeeds immediately.
      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(holderFiber);

      const afterRelease = yield* withKiokuLock(
        repoDir,
        KIOKU_LOG_LOCK_NAME,
        "test-after-release",
        Effect.succeed("acquired"),
        { retries: 0 },
      );
      expect(afterRelease).toBe("acquired");
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect(
  "enforces observation gate, problem merging with alias resolution, and context index 1600-byte cap",
  () =>
    Effect.gen(function* () {
      const repoDir = makeTempDir("deva-kioku-sim-");
      try {
        yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;

          const attempt1 = yield* memory.predictAttempt({
            problem: "flaky-lock-retry",
            newProblemName: "Flaky lock retry on Windows",
            author: "claude@workstation",
            what: "Add bounded exponential backoff on lock acquisition",
            files: ["apps/server/src/memory/kiokuStorage.ts"],
            predicted: ["Contention resolves under 200ms"],
            account: "personal",
            repo: "deva-code",
          });

          const attempt2 = yield* memory.predictAttempt({
            problem: "duplicate-lock-bug",
            newProblemName: "Duplicate lock timeout bug",
            author: "codex@workstation",
            what: "Normalize stale lock threshold",
            files: ["apps/server/src/memory/kiokuStorage.ts"],
            account: "personal",
            repo: "deva-code",
          });

          const pendingBefore = yield* memory.listPendingAttempts({
            account: "personal",
            repo: "deva-code",
          });
          expect(pendingBefore.map((a) => a.id)).toEqual([attempt1.id, attempt2.id]);

          // Self-judging disguised with case, different host, and invisible Cf characters must be refused.
          const selfJudgeExit = yield* Effect.exit(
            memory.observeAttempt({
              attempt: attempt1.id,
              judge: "CLAUDE\u200b@other-host",
              evidence: "all tests green",
              passed: 1,
              total: 1,
            }),
          );
          expect(Exit.isFailure(selfJudgeExit)).toBe(true);
          if (Exit.isFailure(selfJudgeExit)) {
            const reason = selfJudgeExit.cause.reasons[0];
            expect(reason?._tag).toBe("Fail");
            if (reason?._tag === "Fail") {
              expect(reason.error.code).toBe("gate_refused");
            }
          }

          // Invisible-only evidence must be refused.
          const blankEvidenceExit = yield* Effect.exit(
            memory.observeAttempt({
              attempt: attempt1.id,
              judge: "reviewer@workstation",
              evidence: "\uffa0\u200b   ",
              passed: 1,
              total: 1,
            }),
          );
          expect(Exit.isFailure(blankEvidenceExit)).toBe(true);
          if (Exit.isFailure(blankEvidenceExit)) {
            const reason = blankEvidenceExit.cause.reasons[0];
            expect(reason?._tag).toBe("Fail");
            if (reason?._tag === "Fail") {
              expect(reason.error.code).toBe("gate_refused");
            }
          }

          // Independent judge with real evidence passes.
          const observed = yield* memory.observeAttempt({
            attempt: attempt1.id,
            judge: "reviewer@workstation",
            evidence: "vp test run apps/server/src/memory/ passed 10/10",
            fixed: ["lock retry race"],
            missed: [],
            passed: 10,
            total: 10,
          });
          expect(observed.status).toBe("observed");
          expect(observed.observation?.judge).toBe("reviewer@workstation");

          const pendingAfter = yield* memory.listPendingAttempts({
            account: "personal",
            repo: "deva-code",
          });
          expect(pendingAfter.map((a) => a.id)).toEqual([attempt2.id]);

          // Merge second problem into first and verify alias resolution on cite and search.
          const mergedTarget = yield* memory.mergeProblems({
            from: attempt2.problem,
            into: attempt1.problem,
          });
          expect(mergedTarget.id).toBe(attempt1.problem);

          const citedViaAlias = yield* memory.citeProblem({
            problem: attempt2.problem,
            note: "Hit again through old alias",
          });
          expect(citedViaAlias.id).toBe(attempt1.problem);
          expect(citedViaAlias.cites).toBe(1);

          const foundProblems = yield* memory.searchProblems({
            query: "backoff",
            account: "personal",
            repo: "deva-code",
          });
          expect(foundProblems.map((p) => p.id)).toEqual([attempt1.problem]);

          // Stress-test context index UTF-8 byte cap with multi-byte Unicode names.
          for (let i = 0; i < 40; i += 1) {
            yield* memory.upsertFact({
              type: "project",
              name: `記憶インデックス制約テスト-${i}-これは十分に長いマルチバイト文字列です`,
              body: "Long body content",
              account: "personal",
              repo: "deva-code",
            });
          }
          const indexText = yield* memory.buildContextIndex({
            account: "personal",
            repo: "deva-code",
          });
          expect(indexText.startsWith("[Kioku Memory Index]")).toBe(true);
          expect(Buffer.byteLength(indexText, "utf8")).toBeLessThanOrEqual(1600);
        }).pipe(Effect.provide(makeMemoryLayer(repoDir)));
      } finally {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
      }
    }),
);

it.effect(
  "reports git sync status and commits, pulls, and pushes against a temp bare repository",
  () =>
    Effect.gen(function* () {
      const rootDir = makeTempDir("deva-kioku-git-");
      const bareDir = NodePath.join(rootDir, "origin.git");
      const cloneA = NodePath.join(rootDir, "clone-a");
      const cloneB = NodePath.join(rootDir, "clone-b");
      try {
        NodeFS.mkdirSync(bareDir, { recursive: true });
        execGitSync(bareDir, ["init", "--bare", "--initial-branch=main"]);
        execGitSync(rootDir, ["clone", bareDir, cloneA]);
        execGitSync(cloneA, ["config", "user.name", "Kioku Test"]);
        execGitSync(cloneA, ["config", "user.email", "kioku-test@example.com"]);
        NodeFS.writeFileSync(
          NodePath.join(cloneA, ".gitignore"),
          "kioku.db\nkioku.db-*\n.kioku.lock\ndeva-meta.jsonl\n",
          "utf8",
        );
        NodeFS.writeFileSync(
          NodePath.join(cloneA, ".gitattributes"),
          "events*.jsonl merge=union\n",
          "utf8",
        );
        execGitSync(cloneA, ["add", ".gitignore", ".gitattributes"]);
        execGitSync(cloneA, ["commit", "-m", "init kioku repo"]);
        execGitSync(cloneA, ["push", "-u", "origin", "main"]);

        // Clone B pulls initial commit before Clone A adds facts.
        execGitSync(rootDir, ["clone", bareDir, cloneB]);
        execGitSync(cloneB, ["config", "user.name", "Kioku Test"]);
        execGitSync(cloneB, ["config", "user.email", "kioku-test@example.com"]);

        const createdFactId = yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;
          const fact = yield* memory.upsertFact({
            type: "user",
            name: "Prefer deterministic tests",
            body: "Always isolate Kioku tests in temporary directories.",
          });

          const beforeSync = yield* memory.getGitSyncStatus();
          expect(beforeSync.configured).toBe(true);
          expect(beforeSync.isGitRepo).toBe(true);
          expect(beforeSync.branch).toBe("main");
          expect(beforeSync.hasRemote).toBe(true);
          expect(beforeSync.dirtyCount).toBeGreaterThan(0);

          const syncRes = yield* memory.syncGit({ commitMessage: "test: sync fact" });
          expect(syncRes.committed).toBe(true);
          expect(syncRes.pushed).toBe(true);
          expect(syncRes.commitSha).not.toBeNull();
          expect(syncRes.status.dirtyCount).toBe(0);
          expect(syncRes.status.aheadCount).toBe(0);
          return fact.id;
        }).pipe(Effect.provide(makeMemoryLayer(cloneA)));

        // Clone B syncs from bare origin and sees Clone A's fact.
        yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;
          const syncB = yield* memory.syncGit({ push: false });
          expect(syncB.pulled).toBe(true);
          const factsB = yield* memory.listFacts();
          expect(factsB.map((f) => f.id)).toContain(createdFactId);
        }).pipe(Effect.provide(makeMemoryLayer(cloneB)));
      } finally {
        NodeFS.rmSync(rootDir, { recursive: true, force: true });
      }
    }),
);
