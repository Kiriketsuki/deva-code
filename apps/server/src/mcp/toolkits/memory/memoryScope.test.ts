// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories and git repos.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { McpSchema } from "effect/ai";

import { newKiokuId } from "../../../memory/kiokuIds.ts";
import type * as McpInvocationContext from "../../McpInvocationContext.ts";
import {
  callTool,
  declaredFailure,
  makeMemoryMcpLayer,
  makeScope,
  makeTempDir,
} from "./memory.testkit.ts";

interface Scoped {
  readonly account: string;
  readonly repo: string;
  readonly name?: string;
}

const body = <T>(result: McpSchema.CallToolResult): T => {
  expect(result.isError, JSON.stringify(result.content)).toBe(false);
  return result.structuredContent as T;
};

const git = (cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, { cwd, stdio: "ignore", windowsHide: true });

const accounts = (items: ReadonlyArray<Scoped>) => [...new Set(items.map((item) => item.account))];

/** Two accounts hold records under one repo name, plus one personal record with repo `*`. */
const seed = Effect.fn("memoryScopeTest.seed")(function* (
  scope: McpInvocationContext.McpInvocationScope,
) {
  const fact = (account: string, repo: string, name: string) =>
    callTool("deva_fact_add", { type: "project", name, body: "body", account, repo }, scope);
  yield* fact("personal", "RepoQ", "Shared topic personal");
  yield* fact("personal", "*", "Shared topic personal global");
  yield* fact("aurrigo", "RepoQ", "Shared topic aurrigo");
  const loops: Record<string, string> = {};
  for (const account of ["personal", "aurrigo"]) {
    const predicted = yield* callTool(
      "deva_sim_predict",
      {
        problem: `${account} flaky problem`,
        newProblemName: `${account} flaky problem`,
        author: "a@host",
        what: "Guess the cause",
        account,
        repo: "RepoQ",
      },
      scope,
    );
    expect(predicted.isError).toBe(false);
    const opened = yield* callTool(
      "deva_sirke_open",
      { title: `${account} loop`, author: "a@host", summary: "s", account, repo: "RepoQ" },
      scope,
    );
    loops[account] = body<{ loop: { sirkeId: string } }>(opened).loop.sirkeId;
  }
  return loops;
});

it.effect("R2: an aurrigo session reads only aurrigo records unless allScopes is set", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-scope-reads-");
    try {
      yield* Effect.gen(function* () {
        const bare = makeScope(true);
        const aurrigo = makeScope(true, { cwd: null, configDir: null, envAccount: "aurrigo" });
        const loops = yield* seed(bare);

        const listed = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", {}, aurrigo),
        );
        expect(listed.facts.map((fact) => fact.name)).toEqual(["Shared topic aurrigo"]);
        const found = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_search", { query: "Shared topic" }, aurrigo),
        );
        expect(accounts(found.facts)).toEqual(["aurrigo"]);
        expect(found.facts).toHaveLength(1);

        const problems = body<{ problems: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sim_search", { query: "flaky" }, aurrigo),
        );
        expect(accounts(problems.problems)).toEqual(["aurrigo"]);
        const pending = body<{ attempts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sim_pending", {}, aurrigo),
        );
        expect(accounts(pending.attempts)).toEqual(["aurrigo"]);
        const status = body<{ loops: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sirke_status", {}, aurrigo),
        );
        expect(accounts(status.loops)).toEqual(["aurrigo"]);

        // A loop id from another account does not read through the session.
        const crossed = yield* callTool("deva_sirke_status", { sirkeId: loops.personal }, aurrigo);
        expect(declaredFailure(crossed)).toBeDefined();
        const own = yield* callTool("deva_sirke_status", { sirkeId: loops.aurrigo }, aurrigo);
        expect(own.isError).toBe(false);

        // allScopes opts out, on every read tool.
        const everyFact = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", { allScopes: true }, aurrigo),
        );
        expect(everyFact.facts).toHaveLength(3);
        const everyFound = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_search", { query: "Shared topic", allScopes: true }, aurrigo),
        );
        expect(accounts(everyFound.facts).toSorted()).toEqual(["aurrigo", "personal"]);
        const everyProblem = body<{ problems: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sim_search", { query: "flaky", allScopes: true }, aurrigo),
        );
        expect(accounts(everyProblem.problems).toSorted()).toEqual(["aurrigo", "personal"]);
        const everyPending = body<{ attempts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sim_pending", { allScopes: true }, aurrigo),
        );
        expect(accounts(everyPending.attempts).toSorted()).toEqual(["aurrigo", "personal"]);
        const everyLoop = body<{ loops: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_sirke_status", { allScopes: true }, aurrigo),
        );
        expect(accounts(everyLoop.loops).toSorted()).toEqual(["aurrigo", "personal"]);
        const everyById = yield* callTool(
          "deva_sirke_status",
          { sirkeId: loops.personal, allScopes: true },
          aurrigo,
        );
        expect(everyById.isError).toBe(false);

        // An explicit account is the caller's choice.
        const explicit = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", { account: "personal" }, aurrigo),
        );
        expect(accounts(explicit.facts)).toEqual(["personal"]);
        expect(explicit.facts).toHaveLength(2);
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("R2: a session without an account reads nothing and refuses to create a record", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-scope-closed-");
    try {
      yield* Effect.gen(function* () {
        const bare = makeScope(true);
        const loops = yield* seed(bare);

        expect(
          body<{ facts: ReadonlyArray<Scoped> }>(yield* callTool("deva_fact_list", {}, bare)).facts,
        ).toEqual([]);
        expect(
          body<{ facts: ReadonlyArray<Scoped> }>(
            yield* callTool("deva_fact_search", { query: "Shared topic" }, bare),
          ).facts,
        ).toEqual([]);
        expect(
          body<{ problems: ReadonlyArray<Scoped> }>(
            yield* callTool("deva_sim_search", { query: "flaky" }, bare),
          ).problems,
        ).toEqual([]);
        expect(
          body<{ attempts: ReadonlyArray<Scoped> }>(yield* callTool("deva_sim_pending", {}, bare))
            .attempts,
        ).toEqual([]);
        expect(
          body<{ loops: ReadonlyArray<Scoped> }>(yield* callTool("deva_sirke_status", {}, bare))
            .loops,
        ).toEqual([]);
        expect(
          declaredFailure(yield* callTool("deva_sirke_status", { sirkeId: loops.personal }, bare)),
        ).toBeDefined();

        const refused = yield* callTool(
          "deva_fact_add",
          { type: "project", name: "Orphan", body: "b" },
          bare,
        );
        expect(JSON.stringify(declaredFailure(refused))).toContain("No Kioku account");
        for (const [tool, args] of [
          ["deva_sim_predict", { problem: "p", newProblemName: "p", author: "a@h", what: "w" }],
          ["deva_sirke_open", { title: "t", author: "a@h", summary: "s" }],
        ] as const) {
          expect(declaredFailure(yield* callTool(tool, args, bare)), tool).toBeDefined();
        }

        // Nothing leaked into the default account.
        const personal = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", { account: "personal" }, bare),
        );
        expect(personal.facts.map((fact) => fact.name)).not.toContain("Orphan");
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("R2: a write without an account lands in the session account, never `personal`", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-scope-writes-");
    try {
      yield* Effect.gen(function* () {
        const aurrigo = makeScope(true, { cwd: null, configDir: null, envAccount: "aurrigo" });
        const added = body<{ fact: Scoped & { id: string } }>(
          yield* callTool("deva_fact_add", { type: "project", name: "Added", body: "b" }, aurrigo),
        );
        expect(added.fact.account).toBe("aurrigo");

        // An update keeps the scope of the fact it finds. A new id takes the session scope.
        const kept = body<{ fact: Scoped }>(
          yield* callTool(
            "deva_fact_update",
            { id: added.fact.id, type: "project", name: "Added v2", body: "b2" },
            aurrigo,
          ),
        );
        expect(kept.fact.account).toBe("aurrigo");
        const created = body<{ fact: Scoped }>(
          yield* callTool(
            "deva_fact_update",
            { id: newKiokuId("F"), type: "project", name: "Fresh", body: "b" },
            aurrigo,
          ),
        );
        expect(created.fact.account).toBe("aurrigo");

        const predicted = body<{ attempt: Scoped }>(
          yield* callTool(
            "deva_sim_predict",
            { problem: "new problem", newProblemName: "new problem", author: "a@h", what: "w" },
            aurrigo,
          ),
        );
        expect(predicted.attempt.account).toBe("aurrigo");
        const opened = body<{ loop: Scoped }>(
          yield* callTool(
            "deva_sirke_open",
            { title: "Session loop", author: "a@h", summary: "s" },
            aurrigo,
          ),
        );
        expect(opened.loop.account).toBe("aurrigo");

        const everything = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", { allScopes: true }, aurrigo),
        );
        expect(accounts(everything.facts)).toEqual(["aurrigo"]);
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("R2: a write by id needs a session account and refuses a record of another account", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-scope-by-id-");
    try {
      yield* Effect.gen(function* () {
        const bare = makeScope(true);
        const aurrigo = makeScope(true, { cwd: null, configDir: null, envAccount: "aurrigo" });
        const personal = makeScope(true, { cwd: null, configDir: null, envAccount: "personal" });

        const addFact = (name: string) =>
          callTool(
            "deva_fact_add",
            { type: "project", name, body: "b", account: "personal", repo: "RepoQ" },
            bare,
          ).pipe(Effect.map((result) => body<{ fact: { id: string } }>(result).fact.id));
        const predict = (name: string) =>
          callTool(
            "deva_sim_predict",
            {
              problem: name,
              newProblemName: name,
              author: "a@host",
              what: "Guess the cause",
              account: "personal",
              repo: "RepoQ",
            },
            bare,
          ).pipe(
            Effect.map(
              (result) => body<{ attempt: { id: string; problem: string } }>(result).attempt,
            ),
          );
        const factA = yield* addFact("Fact A");
        const factB = yield* addFact("Fact B");
        yield* callTool(
          "deva_fact_link",
          { fromId: factA, toId: factB, edgeType: "relates_to" },
          personal,
        );
        const attempt = yield* predict("problem one");
        const other = yield* predict("problem two");
        const { sirkeId } = body<{ loop: { sirkeId: string } }>(
          yield* callTool(
            "deva_sirke_open",
            { title: "t", author: "a@host", summary: "s", account: "personal", repo: "RepoQ" },
            bare,
          ),
        ).loop;

        const sirkeBase = { sirkeId, depth: 1, author: "j@host", summary: "s", evidence: ["e"] };
        const byId = [
          ["deva_fact_update", { id: factA, type: "project", name: "Hijacked", body: "x" }],
          [
            "deva_fact_update",
            { id: ` ${factA} `, type: "project", name: "Hijacked padded", body: "x" },
          ],
          ["deva_fact_retire", { id: factA, reason: "r" }],
          ["deva_fact_link", { fromId: factA, toId: factB, edgeType: "relates_to" }],
          ["deva_fact_unlink", { fromId: factA, toId: factB, edgeType: "relates_to" }],
          ["deva_sim_cite", { problem: attempt.problem }],
          ["deva_sim_cite", { problem: ` ${attempt.problem} ` }],
          [
            "deva_sim_predict",
            { problem: attempt.problem, author: "a@host", what: "Hijack attempt" },
          ],
          [
            "deva_sim_observe",
            { attempt: attempt.id, judge: "j@host", evidence: "e", passed: 1, total: 1 },
          ],
          [
            "deva_sim_observe",
            { attempt: ` ${attempt.id} `, judge: "j@host", evidence: "e", passed: 1, total: 1 },
          ],
          ["deva_sim_merge", { from: other.problem, into: attempt.problem }],
          ["deva_sirke_verdict", { ...sirkeBase, depth: 0, status: "no-go", findings: ["f"] }],
          ["deva_sirke_spoke", { ...sirkeBase, axis: "A", status: "passed" }],
          [
            "deva_sirke_spoke",
            { ...sirkeBase, sirkeId: ` ${sirkeId} `, axis: "A", status: "passed" },
          ],
          ["deva_sirke_compare", { ...sirkeBase, scores: { A: 1 } }],
          ["deva_sirke_decide", { ...sirkeBase, status: "winner", winnerRecordId: "x" }],
          ["deva_sirke_escalate", { ...sirkeBase, bestRecordId: "x" }],
        ] as const;

        for (const [tool, args] of byId) {
          const noSession = declaredFailure(yield* callTool(tool, args, bare));
          expect(JSON.stringify(noSession), `${tool} bare`).toContain("No Kioku account");
          const foreign = declaredFailure(yield* callTool(tool, args, aurrigo));
          expect(JSON.stringify(foreign), `${tool} foreign`).toContain("another Kioku account");
        }

        // The refusals changed nothing.
        const facts = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", {}, personal),
        );
        expect(facts.facts.map((fact) => fact.name).toSorted()).toEqual(["Fact A", "Fact B"]);
        const problems = body<{ problems: ReadonlyArray<{ id: string; cites: number }> }>(
          yield* callTool("deva_sim_search", { query: "problem" }, personal),
        );
        expect(problems.problems.find((p) => p.id === attempt.problem)?.cites).toBe(0);
        const pending = body<{ attempts: ReadonlyArray<unknown> }>(
          yield* callTool("deva_sim_pending", {}, personal),
        );
        expect(pending.attempts).toHaveLength(2);
        const status = body<{ records: ReadonlyArray<unknown> }>(
          yield* callTool("deva_sirke_status", { sirkeId }, personal),
        );
        expect(status.records).toHaveLength(1);

        // The owning account still writes by id, and the record keeps its own scope.
        const updated = body<{ fact: Scoped }>(
          yield* callTool(
            "deva_fact_update",
            { id: factA, type: "project", name: "Fact A v2", body: "b2" },
            personal,
          ),
        );
        expect(updated.fact).toMatchObject({ account: "personal", name: "Fact A v2" });
        const unlinked = body<{ removed: boolean }>(
          yield* callTool(
            "deva_fact_unlink",
            { fromId: factA, toId: factB, edgeType: "relates_to" },
            personal,
          ),
        );
        expect(unlinked.removed).toBe(true);
        const cited = body<{ problem: Scoped & { cites: number } }>(
          yield* callTool("deva_sim_cite", { problem: attempt.problem }, personal),
        );
        expect(cited.problem).toMatchObject({ account: "personal", cites: 1 });
        const predicted = body<{ attempt: Scoped }>(
          yield* callTool(
            "deva_sim_predict",
            { problem: attempt.problem, author: "a@host", what: "Second attempt" },
            personal,
          ),
        );
        expect(predicted.attempt).toMatchObject({ account: "personal" });
        const retired = body<{ fact: Scoped & { status: string } }>(
          yield* callTool("deva_fact_retire", { id: factA, reason: "r" }, personal),
        );
        expect(retired.fact).toMatchObject({ account: "personal", status: "retired" });
        const spoke = yield* callTool(
          "deva_sirke_spoke",
          { ...sirkeBase, axis: "A", status: "passed" },
          personal,
        );
        expect(spoke.isError).toBe(false);
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("R1: a CLAUDE_CONFIG_DIR session in a personal checkout gets only aurrigo facts", () =>
  Effect.gen(function* () {
    const root = makeTempDir("deva-mcp-scope-r1-");
    try {
      const repoDir = NodePath.join(root, "store");
      const personalWork = NodePath.join(root, "dev", "Personal");
      const checkout = NodePath.join(personalWork, "app");
      NodeFS.mkdirSync(NodePath.join(repoDir, "config"), { recursive: true });
      NodeFS.mkdirSync(checkout, { recursive: true });
      git(checkout, ["init", "-q", "-b", "main"]);
      git(checkout, ["remote", "add", "origin", "https://example.com/org/RepoQ.git"]);
      NodeFS.writeFileSync(
        NodePath.join(repoDir, "config", "accounts.json"),
        JSON.stringify({
          personal: { paths: [personalWork] },
          aurrigo: { config_dirs: [".claude-aurrigo"] },
        }),
      );

      yield* Effect.gen(function* () {
        yield* seed(makeScope(true));
        const session = (configDir: string | null) =>
          makeScope(true, { cwd: checkout, configDir, envAccount: null });
        const viaConfigDir = session(NodePath.join(root, ".claude-aurrigo"));

        const listed = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", {}, viaConfigDir),
        );
        expect(listed.facts.map((fact) => fact.name)).toEqual(["Shared topic aurrigo"]);
        const added = body<{ fact: Scoped }>(
          yield* callTool(
            "deva_fact_add",
            { type: "project", name: "From aurrigo", body: "b" },
            viaConfigDir,
          ),
        );
        expect(added.fact).toMatchObject({ account: "aurrigo", repo: "RepoQ" });

        // Account and repo default independently: an explicit account keeps the checkout repo.
        const explicit = body<{ fact: Scoped }>(
          yield* callTool(
            "deva_fact_add",
            { type: "project", name: "Explicit account", body: "b", account: "personal" },
            viaConfigDir,
          ),
        );
        expect(explicit.fact).toMatchObject({ account: "personal", repo: "RepoQ" });

        // Control: the same checkout with no config directory is the personal account.
        const personal = body<{ facts: ReadonlyArray<Scoped> }>(
          yield* callTool("deva_fact_list", {}, session(null)),
        );
        expect(accounts(personal.facts)).toEqual(["personal"]);
        expect(personal.facts.map((fact) => fact.name).toSorted()).toEqual([
          "Explicit account",
          "Shared topic personal",
          "Shared topic personal global",
        ]);
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  }),
);
