// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories and git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as KiokuMemoryService from "./KiokuMemoryService.ts";
import * as SirkeEngineService from "./SirkeEngineService.ts";
import { KIOKU_DB_NAME } from "./kiokuIndexDb.ts";
import { KIOKU_LOG_LOCK_NAME, withKiokuLock } from "./kiokuLock.ts";
import { resolveKiokuRepoIdentity } from "./kiokuScope.ts";

const makeTempDir = (prefix: string): string =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

const memoryLayer = (settings: { readonly enabled: boolean; readonly repoDir: string | null }) =>
  SirkeEngineService.layer.pipe(
    Layer.provideMerge(KiokuMemoryService.layer),
    Layer.provide(
      ServerSettings.layerTest({
        kiokuMemoryEnabled: settings.enabled,
        kiokuRepoDir: settings.repoDir,
      }),
    ),
  );

const git = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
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

const failure = (exit: Exit.Exit<unknown, { readonly code: string; readonly message: string }>) => {
  if (!Exit.isFailure(exit)) return null;
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? reason.error : null;
};

const SCOPE = { account: "personal", repo: "deva-code" } as const;

it.effect("F5: a disabled Kioku memory refuses writes and reads empty without touching disk", () =>
  Effect.gen(function* () {
    const parent = makeTempDir("deva-kioku-off-");
    const repoDir = NodePath.join(parent, "never-created");
    try {
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const sirke = yield* SirkeEngineService.SirkeEngineService;

        const write = yield* Effect.exit(
          memory.upsertFact({ type: "project", name: "Off", body: "No write" }),
        );
        expect(failure(write)?.code).toBe("not_configured");
        const open = yield* Effect.exit(
          sirke.open({ title: "Off loop", author: "a@h", summary: "s" }),
        );
        expect(failure(open)?.code).toBe("not_configured");

        const graph = yield* memory.getGraph();
        expect(graph.configured).toBe(false);
        expect(graph.facts).toEqual([]);
        expect(yield* memory.searchFacts({ query: "anything" })).toEqual([]);
        expect(yield* memory.listFacts()).toEqual([]);
        expect(yield* memory.buildContextIndex({ cwd: parent, allScopes: true })).toBe("");
        expect((yield* sirke.list()).loops).toEqual([]);
        expect((yield* memory.getGitSyncStatus()).configured).toBe(false);
      }).pipe(Effect.provide(memoryLayer({ enabled: false, repoDir })));
      expect(NodeFS.existsSync(repoDir)).toBe(false);
    } finally {
      NodeFS.rmSync(parent, { recursive: true, force: true });
    }
  }),
);

it.effect("N3: a relative directory or a Deva runtime directory is refused before any write", () =>
  Effect.gen(function* () {
    const home = NodeOS.homedir();
    const refused = [
      "relative/kioku",
      NodePath.join(home, ".deva-code", "kioku-test-never-created"),
      NodePath.join(home, ".t3", "userdata", "kioku-test-never-created"),
    ];
    for (const repoDir of refused) {
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const write = yield* Effect.exit(
          memory.upsertFact({ type: "project", name: "Refused", body: "No write" }),
        );
        expect(failure(write)?.code).toBe("validation");
        const read = yield* Effect.exit(memory.getGraph());
        expect(failure(read)?.code).toBe("validation");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));
      if (NodePath.isAbsolute(repoDir)) expect(NodeFS.existsSync(repoDir)).toBe(false);
    }
  }),
);

it.effect("F6: the context index resolves identity and account like scope.py", () =>
  Effect.gen(function* () {
    const root = makeTempDir("deva-kioku-scope-");
    try {
      const storeDir = NodePath.join(root, "store");
      const workA = NodePath.join(root, "work-a");
      const workB = NodePath.join(root, "work-b");
      NodeFS.mkdirSync(NodePath.join(storeDir, "config"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(storeDir, "config", "accounts.json"),
        JSON.stringify({ aurrigo: { paths: [workA] }, personal: { paths: [workB] } }),
      );
      for (const work of [workA, workB]) {
        const checkout = NodePath.join(work, "checkout-dir");
        NodeFS.mkdirSync(checkout, { recursive: true });
        git(checkout, ["init", "-q", "-b", "main"]);
        git(checkout, ["remote", "add", "origin", "https://example.com/org/RepoX.git"]);
      }

      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const put = (account: string, repo: string, name: string) =>
          memory.upsertFact({ type: "project", name, body: "b", account, repo });
        yield* put("aurrigo", "RepoX", "Aurrigo fact");
        yield* put("personal", "RepoX", "Personal fact");
        yield* put("aurrigo", "OtherRepo", "Other repo fact");

        const aurrigo = yield* memory.buildContextIndex({
          cwd: NodePath.join(workA, "checkout-dir"),
        });
        expect(aurrigo).toContain("Aurrigo fact");
        expect(aurrigo).not.toContain("Personal fact");
        expect(aurrigo).not.toContain("Other repo fact");

        const personal = yield* memory.buildContextIndex({
          cwd: NodePath.join(workB, "checkout-dir"),
        });
        expect(personal).toContain("Personal fact");
        expect(personal).not.toContain("Aurrigo fact");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir: storeDir })));

      const bareStore = NodePath.join(root, "store-without-map");
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        for (const account of ["aurrigo", "personal"]) {
          yield* memory.upsertFact({
            type: "project",
            name: `${account} fact`,
            body: "b",
            account,
            repo: "RepoX",
          });
        }
        const cwd = NodePath.join(workA, "checkout-dir");
        // With no account map, the account is unknown. The index must not guess.
        expect(yield* memory.buildContextIndex({ cwd })).toBe("");
        const explicit = yield* memory.buildContextIndex({ cwd, account: "personal" });
        expect(explicit).toContain("personal fact");
        expect(explicit).not.toContain("aurrigo fact");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir: bareStore })));
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("F6: a linked worktree without an origin takes the main checkout name", () =>
  Effect.gen(function* () {
    const root = makeTempDir("deva-kioku-identity-");
    try {
      const main = NodePath.join(root, "main-checkout");
      NodeFS.mkdirSync(main);
      git(main, ["init", "-q", "-b", "main"]);
      git(main, ["commit", "-q", "--allow-empty", "-m", "init"]);
      const linked = NodePath.join(root, "linked-worktree");
      git(main, ["worktree", "add", "-q", linked, "-b", "side"]);
      expect(yield* resolveKiokuRepoIdentity(linked)).toBe("main-checkout");
      expect(yield* resolveKiokuRepoIdentity(main)).toBe("main-checkout");
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);

it.effect("F7: an update keeps account and repo, and a retired fact needs reactivate", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-update-");
    try {
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const created = yield* memory.upsertFact({
          ...SCOPE,
          type: "project",
          name: "Original",
          description: "keep me",
          body: "v1",
        });

        const updated = yield* memory.upsertFact({
          id: created.id,
          type: "project",
          name: "Renamed",
          body: "v2",
        });
        expect(updated.account).toBe("personal");
        expect(updated.repo).toBe("deva-code");
        expect(updated.description).toBe("keep me");
        expect(updated.name).toBe("Renamed");

        yield* memory.retireFact({ id: created.id, reason: "stale" });
        const blocked = yield* Effect.exit(
          memory.upsertFact({ id: created.id, type: "project", name: "Back", body: "v3" }),
        );
        expect(failure(blocked)?.code).toBe("validation");
        expect((yield* memory.listFacts({ includeRetired: true }))[0]?.status).toBe("retired");

        const revived = yield* memory.upsertFact({
          id: created.id,
          type: "project",
          name: "Back",
          body: "v3",
          reactivate: true,
        });
        expect(revived.status).toBe("active");
        expect(revived.repo).toBe("deva-code");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F12: a matching index loads from the kioku.db rows and equals the fold", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-fast-");
    try {
      let decision: { readonly id: string } | undefined;
      const folded = yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        decision = yield* memory.upsertFact({
          ...SCOPE,
          type: "decision",
          name: "Decision fact",
          body: "b",
        });
        const other = yield* memory.upsertFact({
          ...SCOPE,
          type: "user",
          name: "Other",
          body: "b",
        });
        yield* memory.linkFacts({ fromId: decision.id, toId: other.id, edgeType: "relates_to" });
        const attempt = yield* memory.predictAttempt({
          ...SCOPE,
          problem: "slow-sync",
          newProblemName: "Slow sync",
          author: "a@h",
          what: "Try it",
        });
        yield* memory.observeAttempt({
          attempt: attempt.id,
          judge: "j@h",
          evidence: "green",
          passed: 1,
          total: 1,
        });
        const loop = yield* sirke.open({
          ...SCOPE,
          title: "Loop",
          author: "a@h",
          summary: "s",
          threadId: "thread-9",
        });
        yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "A",
          status: "running",
          author: "w@h",
          summary: "spoke",
          branch: "spoke/a",
        });
        return yield* memory.getGraph();
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));

      expect(folded.facts.map((fact) => fact.type)).toContain("decision");
      expect(folded.sirkeLoops[0]?.threadId).toBe("thread-9");

      // A fresh load must read the rows. It must not fold the log again.
      // The proof edits the stored fact. A fold would bring back the log value.
      const db = new NodeSqlite.DatabaseSync(NodePath.join(repoDir, KIOKU_DB_NAME));
      try {
        const row = db
          .prepare("SELECT id, data FROM st_facts WHERE id = ?")
          .get(decision?.id ?? "") as { readonly id: string; readonly data: string } | undefined;
        expect(row).toBeDefined();
        const edited = {
          ...(JSON.parse(row!.data) as Record<string, unknown>),
          name: "From the db",
        };
        db.prepare("UPDATE st_facts SET data = ? WHERE id = ?").run(
          JSON.stringify(edited),
          row!.id,
        );
      } finally {
        db.close();
      }

      const fast = yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        return yield* memory.getGraph();
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));
      expect(fast.facts.find((fact) => fact.id === decision?.id)?.name).toBe("From the db");
      const unchanged = (fact: { readonly id: string }) => fact.id !== decision?.id;
      expect(fast.facts.filter(unchanged)).toEqual(folded.facts.filter(unchanged));
      expect(fast.problems).toEqual(folded.problems);
      expect(fast.attempts).toEqual(folded.attempts);
      expect(fast.factLinks).toEqual(folded.factLinks);
      expect(fast.sirkeLoops).toEqual(folded.sirkeLoops);
      expect(fast.sirkeRecords).toEqual(folded.sirkeRecords);

      // A line from another writer changes the signature, so the next load folds the log again.
      NodeFS.appendFileSync(NodePath.join(repoDir, "events.jsonl"), "not json\n");
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const stale = yield* memory.getGraph();
        expect(stale.brokenLines.length).toBe(1);
        expect(stale.facts.find((fact) => fact.id === decision?.id)?.name).toBe("Decision fact");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

const prepareSyncClones = (rootDir: string) => {
  const bare = NodePath.join(rootDir, "origin.git");
  NodeFS.mkdirSync(bare);
  git(bare, ["init", "-q", "--bare", "--initial-branch=main"]);
  const clone = (name: string) => {
    const dir = NodePath.join(rootDir, name);
    git(rootDir, ["clone", "-q", bare, dir]);
    git(dir, ["config", "user.name", "Kioku Test"]);
    git(dir, ["config", "user.email", "kioku-test@example.com"]);
    return dir;
  };
  const cloneA = clone("clone-a");
  NodeFS.writeFileSync(
    NodePath.join(cloneA, ".gitignore"),
    "kioku.db\nkioku.db-*\n.kioku.lock\ndeva-meta.jsonl\n",
  );
  NodeFS.writeFileSync(NodePath.join(cloneA, ".gitattributes"), "events*.jsonl merge=union\n");
  NodeFS.writeFileSync(NodePath.join(cloneA, "notes.txt"), "base\n");
  git(cloneA, ["add", "."]);
  git(cloneA, ["commit", "-q", "-m", "init"]);
  git(cloneA, ["push", "-q", "-u", "origin", "main"]);
  return { bare, cloneA, clone };
};

it.effect("F11: syncGit refuses a repo without merge=union for events*.jsonl", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-kioku-attrs-");
    try {
      git(repoDir, ["init", "-q", "-b", "main"]);
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        yield* memory.upsertFact({ type: "user", name: "Fact", body: "b" });
        const exit = yield* Effect.exit(memory.syncGit());
        expect(failure(exit)?.code).toBe("git");
        expect(failure(exit)?.message).toContain("merge=union");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir })));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F11: syncGit uses the configured remote, not a hardcoded origin", () =>
  Effect.gen(function* () {
    const rootDir = makeTempDir("deva-kioku-remote-");
    try {
      const { bare, cloneA } = prepareSyncClones(rootDir);
      git(cloneA, ["remote", "rename", "origin", "upstream"]);
      git(cloneA, ["branch", "--unset-upstream"]);
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        yield* memory.upsertFact({ type: "user", name: "Fact", body: "b" });
        const result = yield* memory.syncGit({ commitMessage: "test: sync" });
        expect(result.committed).toBe(true);
        expect(result.pushed).toBe(true);
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir: cloneA })));
      expect(git(cloneA, ["rev-parse", "HEAD"]).trim()).toBe(
        git(bare, ["rev-parse", "main"]).trim(),
      );
      expect(git(cloneA, ["config", "--get", "branch.main.remote"]).trim()).toBe("upstream");
    } finally {
      NodeFS.rmSync(rootDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F11: a failed pull aborts the merge and leaves no half merge", () =>
  Effect.gen(function* () {
    const rootDir = makeTempDir("deva-kioku-conflict-");
    try {
      const { cloneA, clone } = prepareSyncClones(rootDir);
      const cloneB = clone("clone-b");
      NodeFS.writeFileSync(NodePath.join(cloneA, "notes.txt"), "from a\n");
      git(cloneA, ["commit", "-q", "-am", "a edits notes"]);
      git(cloneA, ["push", "-q"]);
      NodeFS.writeFileSync(NodePath.join(cloneB, "notes.txt"), "from b\n");
      git(cloneB, ["commit", "-q", "-am", "b edits notes"]);

      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const exit = yield* Effect.exit(memory.syncGit({ push: false }));
        expect(failure(exit)?.code).toBe("git");
        expect(failure(exit)?.message).toContain("aborted");
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir: cloneB })));

      expect(() => git(cloneB, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])).toThrow();
      expect(git(cloneB, ["status", "--porcelain"]).includes("UU")).toBe(false);
      expect(NodeFS.readFileSync(NodePath.join(cloneB, "notes.txt"), "utf8")).toBe("from b\n");
    } finally {
      NodeFS.rmSync(rootDir, { recursive: true, force: true });
    }
  }),
);

// The lock polls with real sleeps, so this test runs on the live clock.
it.live("F11: syncGit waits on .kioku.lock, so another writer blocks it", () =>
  Effect.gen(function* () {
    const rootDir = makeTempDir("deva-kioku-synclock-");
    try {
      const { cloneA } = prepareSyncClones(rootDir);
      yield* Effect.gen(function* () {
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        yield* memory.upsertFact({ type: "user", name: "Fact", body: "b" });
        const blocked = yield* withKiokuLock(
          cloneA,
          KIOKU_LOG_LOCK_NAME,
          "test-holder",
          Effect.exit(memory.syncGit({ push: false })),
        );
        expect(failure(blocked)?.code).toBe("lock_busy");
        expect(git(cloneA, ["log", "--oneline"]).trim().split("\n").length).toBe(1);
      }).pipe(Effect.provide(memoryLayer({ enabled: true, repoDir: cloneA })));
    } finally {
      NodeFS.rmSync(rootDir, { recursive: true, force: true });
    }
  }),
);
