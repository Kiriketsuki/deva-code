// oxlint-disable effecttsgo/node-builtin-import -- The parity test copies logs between temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as HostProcess from "@deva/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as KiokuMemoryService from "./KiokuMemoryService.ts";
import * as SirkeEngineService from "./SirkeEngineService.ts";
import { makeKiokuEvent, type ProblemCloseEvent } from "./kiokuEvents.ts";
import { KIOKU_DB_NAME } from "./kiokuIndexDb.ts";
import { pythonKioku, runPythonKioku } from "./pythonKiokuFixture.ts";

const python = pythonKioku();

const layerFor = (kiokuRepoDir: string) =>
  SirkeEngineService.layer.pipe(
    Layer.provideMerge(KiokuMemoryService.layer),
    Layer.provide(ServerSettings.layerTest({ kiokuMemoryEnabled: true, kiokuRepoDir })),
  );

const EVIDENCE = ["vp test run passed"] as const;

/** Write every one of the 16 Kioku operations through the Deva services. */
const writeAllOperations = Effect.gen(function* () {
  const memory = yield* KiokuMemoryService.KiokuMemoryService;
  const sirke = yield* SirkeEngineService.SirkeEngineService;
  const scope = { account: "personal", repo: "deva-code", actor: "builder@test" } as const;

  const decision = yield* memory.upsertFact({
    ...scope,
    type: "decision",
    name: "Use one lock",
    body: "Both writers lock byte zero.",
  });
  const project = yield* memory.upsertFact({
    ...scope,
    type: "project",
    name: "Résumé of 記憶",
    description: "Unicode check",
    body: "Body text",
  });
  const userFact = yield* memory.upsertFact({
    ...scope,
    type: "user",
    name: "User fact",
    body: "u",
  });
  yield* memory.upsertFact({ ...scope, type: "reference", name: "Reference fact", body: "r" });
  yield* memory.upsertFact({
    ...scope,
    id: project.id,
    type: "project",
    name: "Résumé of 記憶 v2",
    body: "Body text v2",
  });
  yield* memory.linkFacts({
    ...scope,
    fromId: decision.id,
    toId: project.id,
    edgeType: "relates_to",
    note: "link",
    weight: 0.5,
  });
  yield* memory.linkFacts({
    ...scope,
    fromId: project.id,
    toId: decision.id,
    edgeType: "relates_to",
  });
  yield* memory.unlinkFacts({
    ...scope,
    fromId: project.id,
    toId: decision.id,
    edgeType: "relates_to",
    reason: "cleanup",
  });
  // This link keeps the default weight and survives, so `1` versus `1.0` is checked.
  yield* memory.linkFacts({
    ...scope,
    fromId: project.id,
    toId: userFact.id,
    edgeType: "relates_to",
  });
  yield* memory.retireFact({ ...scope, id: decision.id, reason: "superseded" });

  const first = yield* memory.predictAttempt({
    ...scope,
    problem: "alpha-problem",
    newProblemName: "Alpha problem",
    author: "claude@workstation",
    what: "Try the first fix",
    files: ["a.ts", "b.ts"],
    predicted: ["It passes"],
  });
  const second = yield* memory.predictAttempt({
    ...scope,
    problem: "beta-problem",
    newProblemName: "Beta problem",
    author: "codex@workstation",
    what: "Try the second fix",
  });
  const third = yield* memory.predictAttempt({
    ...scope,
    problem: "gamma-problem",
    newProblemName: "Gamma problem",
    author: "codex@workstation",
    what: "Try the third fix",
  });
  yield* memory.citeProblem({ ...scope, problem: first.problem, note: "seen again" });
  yield* memory.observeAttempt({
    ...scope,
    attempt: first.id,
    judge: "reviewer@workstation",
    evidence: "tests green",
    fixed: ["race"],
    missed: [],
    passed: 3,
    total: 3,
  });
  yield* memory.mergeProblems({ ...scope, from: second.problem, into: first.problem });
  yield* memory.transact("test.problemClose", ({ append }) =>
    append([
      makeKiokuEvent<ProblemCloseEvent>(
        "problem.close",
        { actor: "builder@test", account: "personal", repo: "deva-code" },
        { problem: third.problem, reason: "fixed elsewhere" },
      ),
    ]),
  );

  const loop = yield* sirke.open({
    ...scope,
    title: "Pick a lock design",
    author: "orchestrator@workstation",
    summary: "Compare designs",
    maxDepth: 3,
    budget: 6,
    threadId: "thread-1",
  });
  const spokeA = yield* sirke.spoke({
    ...scope,
    sirkeId: loop.sirkeId,
    depth: 1,
    axis: "A",
    status: "running",
    author: "worker@workstation",
    summary: "Spoke A",
    branch: "spoke/a",
    threadId: "thread-a",
  });
  const spokeB = yield* sirke.spoke({
    ...scope,
    sirkeId: loop.sirkeId,
    depth: 1,
    axis: "B",
    status: "passed",
    author: "worker@workstation",
    summary: "Spoke B",
    findings: ["finding"],
    evidence: ["evidence"],
  });
  yield* sirke.verdict({
    ...scope,
    sirkeId: loop.sirkeId,
    status: "go",
    depth: 1,
    author: "judge@workstation",
    summary: "Spoke A is fine",
    findings: ["ok"],
    evidence: [...EVIDENCE],
  });
  yield* sirke.compare({
    ...scope,
    sirkeId: loop.sirkeId,
    depth: 1,
    author: "judge@workstation",
    summary: "Compared",
    evidence: [...EVIDENCE],
    scores: { [spokeA.id]: 2, [spokeB.id]: 0.5 },
  });
  yield* sirke.decide({
    ...scope,
    sirkeId: loop.sirkeId,
    depth: 1,
    status: "winner",
    author: "judge@workstation",
    summary: "A wins",
    evidence: [...EVIDENCE],
    winnerRecordId: spokeA.id,
  });
  // A no-go at the depth cap makes Deva append an escalation, and Python validates it too.
  const capLoop = yield* sirke.open({
    ...scope,
    title: "Hit the depth cap",
    author: "orchestrator@workstation",
    summary: "Cap check",
    maxDepth: 1,
    budget: 2,
  });
  yield* sirke.verdict({
    ...scope,
    sirkeId: capLoop.sirkeId,
    status: "no-go",
    depth: 1,
    author: "judge@workstation",
    summary: "No go at the cap",
    findings: ["still broken"],
    evidence: [...EVIDENCE],
  });
  yield* sirke.escalate({
    ...scope,
    sirkeId: loop.sirkeId,
    depth: 1,
    author: "judge@workstation",
    summary: "Needs a human",
    evidence: [...EVIDENCE],
    bestRecordId: spokeA.id,
  });
});

/** Every public table and every `st_*` table, with SQLite types kept through `quote()`. */
const dumpDatabase = (dbPath: string) => {
  const db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  try {
    const schema = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name",
      )
      .all();
    const names = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{
        readonly name: string;
      }>
    )
      .map((row) => row.name)
      .filter((name) => !/_fts_(data|idx|content|docsize|config)$/.test(name));
    const tables = new Map<string, ReadonlyArray<ReadonlyArray<unknown>>>();
    for (const name of names) {
      const columns = (
        db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ readonly name: string }>
      ).map((column) => column.name);
      const select = columns.map((column) => `quote("${column}")`).join(", ");
      const order = columns.map((column) => `"${column}"`).join(", ");
      tables.set(
        name,
        db
          .prepare(`SELECT ${select} FROM "${name}" ORDER BY ${order}`)
          .all()
          .map((row) => Object.values(row)),
      );
    }
    return { schema, tables };
  } finally {
    db.close();
  }
};

const REBUILD = [
  "from kioku import index",
  "result = index.rebuild(Path(sys.argv[2]))",
  "print(json.dumps(result, sort_keys=True))",
].join("\n");

const HASH_OF_DB = [
  "import sqlite3",
  "from kioku import index",
  "con = sqlite3.connect(sys.argv[2])",
  "print(index.content_hash(con))",
].join("\n");

const VALIDATE_LOG = [
  "from kioku import schema, store",
  "count = 0",
  "for segment in store.segments(Path(sys.argv[2])):",
  "    for line in segment.read_text(encoding='utf-8').splitlines():",
  "        schema.validate(json.loads(line))",
  "        count += 1",
  "print(count)",
].join("\n");

it.effect.skipIf(python === null)(
  "all 16 operations written by Deva give the same kioku.db as a Python rebuild",
  () =>
    Effect.gen(function* () {
      const repoDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-parity-"));
      const copyDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-kioku-parity-copy-"));
      try {
        yield* writeAllOperations.pipe(Effect.provide(layerFor(repoDir)));

        // Python validates every line against the strict JSON schemas, so any extra field fails.
        const validated = runPythonKioku(python!, VALIDATE_LOG, [repoDir]);
        expect(validated.stderr).toBe("");
        expect(Number(validated.stdout.trim())).toBeGreaterThanOrEqual(26);

        const ops = new Set(
          NodeFS.readdirSync(repoDir)
            .filter((name) => /^events(-\d{4})?\.jsonl$/.test(name))
            .flatMap((name) =>
              NodeFS.readFileSync(NodePath.join(repoDir, name), "utf8")
                .split("\n")
                .filter((line) => line.length > 0)
                .map((line) => (JSON.parse(line) as { readonly op: string }).op),
            ),
        );
        expect(ops.size).toBe(16);

        const before = yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;
          return yield* memory.getGraph();
        }).pipe(Effect.provide(layerFor(repoDir)));
        expect(
          before.sirkeLoops.some((item) => item.title === "Hit the depth cap" && item.escalated),
        ).toBe(true);

        // Keep Deva's own index, then let Python rebuild in place over the same segment files.
        // The files do not change, so the signature and the `st_segments` rows must match too.
        const devaDb = NodePath.join(copyDir, "deva.db");
        NodeFS.copyFileSync(NodePath.join(repoDir, KIOKU_DB_NAME), devaDb);
        const rebuilt = runPythonKioku(python!, REBUILD, [repoDir]);
        expect(rebuilt.stderr).toBe("");
        const summary = JSON.parse(rebuilt.stdout) as {
          readonly hash: string;
          readonly anomalies: ReadonlyArray<string>;
          readonly broken: ReadonlyArray<string>;
        };
        expect(summary.broken).toEqual([]);
        expect(summary.anomalies).toEqual([]);

        const hashOfDeva = runPythonKioku(python!, HASH_OF_DB, [devaDb]);
        expect(hashOfDeva.stderr).toBe("");
        expect(hashOfDeva.stdout.trim()).toBe(summary.hash);

        // The DDL, `meta` and every `st_*` table must be identical. One cell is normalized:
        // on Windows, Node reports the 32-bit volume serial as `dev` and Python reports the
        // 64-bit one. Only the `ino` half is comparable there. A mismatch makes Python fall back
        // to a full rebuild, which is safe.
        const platform = yield* HostProcess.Platform;
        const comparable = (name: string, rows: ReadonlyArray<ReadonlyArray<unknown>>) =>
          name === "st_segments" && platform === "win32"
            ? rows.map(([segment, inode, ...rest]) => [
                segment,
                String(inode).replace(/^'[^:]*:/, "'"),
                ...rest,
              ])
            : rows;
        const fromDeva = dumpDatabase(devaDb);
        const fromPython = dumpDatabase(NodePath.join(repoDir, KIOKU_DB_NAME));
        expect(fromDeva.schema).toEqual(fromPython.schema);
        expect([...fromDeva.tables.keys()]).toEqual([...fromPython.tables.keys()]);
        for (const [name, rows] of fromPython.tables) {
          expect(comparable(name, fromDeva.tables.get(name) ?? []), `table ${name}`).toEqual(
            comparable(name, rows),
          );
        }

        // The Python hook rewrites the shared index, so Deva must read that file as it is.
        const after = yield* Effect.gen(function* () {
          const memory = yield* KiokuMemoryService.KiokuMemoryService;
          return yield* memory.getGraph();
        }).pipe(Effect.provide(layerFor(repoDir)));
        expect(after.facts).toEqual(before.facts);
        expect(after.problems).toEqual(before.problems);
        expect(after.attempts).toEqual(before.attempts);
        expect(after.factLinks).toEqual(before.factLinks);
        expect(after.sirkeLoops).toEqual(before.sirkeLoops);
        expect(after.sirkeRecords).toEqual(before.sirkeRecords);
        expect(after.anomalies).toEqual(before.anomalies);
      } finally {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
        NodeFS.rmSync(copyDir, { recursive: true, force: true });
      }
    }),
);
