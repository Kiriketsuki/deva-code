// oxlint-disable effecttsgo/node-builtin-import -- builds temp git repositories synchronously and runs the script with spawnSync
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";

import {
  MANIFEST_FILE,
  MIGRATIONS_DIR,
  checkMigrationIds,
  parseManifest,
  releaseBuiltCommits,
} from "./check-migration-ids.mjs";

const manifestOf = (entries: ReadonlyArray<readonly [number, string]>) =>
  [
    'import * as Effect from "effect/Effect";',
    "",
    "const migrationEntries = [",
    ...entries.map(([id, name]) =>
      id % 2 === 0
        ? `  [${id}, "${name}", () => import("./Migrations/${String(id).padStart(3, "0")}_${name}.ts")],`
        : `  [\n    ${id},\n    "${name}",\n    () => import("./Migrations/${String(id).padStart(3, "0")}_${name}.ts"),\n  ],`,
    ),
    "] as const;",
    "",
  ].join("\n");

const filesOf = (entries: ReadonlyArray<readonly [number, string]>) =>
  entries.map(([id, name]) => `${String(id).padStart(3, "0")}_${name}.ts`);

const snapshot = (
  entries: ReadonlyArray<readonly [number, string]>,
  extraFiles: string[] = [],
) => ({
  files: [...filesOf(entries), ...extraFiles],
  manifest: manifestOf(entries),
});

// Comments out the whole entry of name, which can span several lines.
const commentOut = (manifest: string, name: string, style: "line" | "block") =>
  manifest.replace(new RegExp(`\\[\\s*\\d+\\s*,\\s*"${name}"[^\\]]*\\],`), (entry) =>
    style === "block" ? `/* ${entry} */` : entry.replace(/^/gm, "// "),
  );

const base = snapshot([
  [1, "One"],
  [2, "Two"],
  [4, "Four"],
]);

describe("check-migration-ids", () => {
  it("passes when the new ids are above the highest base id", () => {
    const result = checkMigrationIds({
      base,
      head: snapshot([
        [1, "One"],
        [2, "Two"],
        [4, "Four"],
        [5, "Five"],
        [6, "Six"],
      ]),
    });
    assert.deepStrictEqual(result.problems, []);
    assert.deepStrictEqual(result.newIds, [5, 6]);
    assert.strictEqual(result.baseHighest, 4);
  });

  it("passes when the head adds no migration", () => {
    const result = checkMigrationIds({ base, head: base });
    assert.deepStrictEqual(result.problems, []);
    assert.deepStrictEqual(result.newIds, []);
  });

  it("fails when a new id is below the highest base id", () => {
    const result = checkMigrationIds({
      base,
      head: snapshot([
        [1, "One"],
        [2, "Two"],
        [3, "Three"],
        [4, "Four"],
      ]),
    });
    assert.strictEqual(result.problems.length, 1);
    assert.match(result.problems[0]!, /003_Three\.ts is new, but its id 3 is not above 4/);
  });

  it("fails when a new file reuses a base id", () => {
    const result = checkMigrationIds({
      base,
      head: {
        files: [...base.files, "002_Other.ts"],
        manifest: base.manifest,
      },
    });
    assert.isTrue(result.problems.some((problem) => /id 2 has more than one file/.test(problem)));
    assert.isTrue(result.problems.some((problem) => /002_Other\.ts reuses id 2/.test(problem)));
  });

  it("fails a main base when a new file replaces a base file under the same id", () => {
    const result = checkMigrationIds({
      base,
      head: snapshot([
        [1, "One"],
        [2, "Unrelated"],
        [4, "Four"],
      ]),
    });
    assert.isTrue(result.problems.some((problem) => /002_Unrelated\.ts reuses id 2/.test(problem)));
    assert.isTrue(result.warnings.some((warning) => /Migration 2 is "Two"/.test(warning)));
  });

  it("fails when a released migration changes its manifest name", () => {
    const result = checkMigrationIds({
      base,
      released: true,
      head: snapshot([
        [1, "One"],
        [2, "Renamed"],
        [4, "Four"],
      ]),
    });
    assert.isTrue(result.problems.some((problem) => /002_Renamed\.ts reuses id 2/.test(problem)));
    assert.isTrue(
      result.problems.some((problem) =>
        /Migration 2 is "Two" in the base and "Renamed"/.test(problem),
      ),
    );
  });

  it("fails when the head drops a released migration", () => {
    const result = checkMigrationIds({
      base,
      released: true,
      head: snapshot([
        [1, "One"],
        [4, "Four"],
      ]),
    });
    assert.isTrue(result.problems.some((problem) => /drops migration 2/.test(problem)));
    assert.deepStrictEqual(result.warnings, []);
  });

  it("warns and passes when the head renumbers or renames an unreleased id of a main base", () => {
    const main = snapshot([
      [1, "One"],
      [2, "Two"],
      [3, "Late"],
      [4, "Four"],
    ]);
    const renumbered = checkMigrationIds({
      base: main,
      head: snapshot([
        [1, "One"],
        [2, "Two"],
        [4, "Four"],
        [5, "Late"],
      ]),
    });
    assert.deepStrictEqual(renumbered.problems, []);
    assert.isTrue(renumbered.warnings.some((warning) => /drops migration 3/.test(warning)));
    assert.deepStrictEqual(renumbered.newIds, [5]);

    // The file stays 003_Late.ts. Only its manifest name changes.
    const renamed = checkMigrationIds({
      base: main,
      head: { files: main.files, manifest: main.manifest.replace('"Late"', '"Other"') },
    });
    assert.deepStrictEqual(renamed.problems, []);
    assert.isTrue(renamed.warnings.some((warning) => /Migration 3 is "Late"/.test(warning)));
  });

  it("fails the same renumber when a published build has the dropped id", () => {
    const result = checkMigrationIds({
      base: snapshot([
        [1, "One"],
        [2, "Two"],
        [3, "Late"],
        [4, "Four"],
      ]),
      released: true,
      head: snapshot([
        [1, "One"],
        [2, "Two"],
        [4, "Four"],
        [5, "Late"],
      ]),
    });
    assert.isTrue(result.problems.some((problem) => /drops migration 3/.test(problem)));
  });

  it("fails when a migration file has no manifest entry", () => {
    const head = snapshot([
      [1, "One"],
      [2, "Two"],
      [4, "Four"],
    ]);
    const result = checkMigrationIds({
      base,
      head: { ...head, files: [...head.files, "005_Five.ts"] },
    });
    assert.isTrue(
      result.problems.some((problem) =>
        /005_Five\.ts has no entry in migrationEntries/.test(problem),
      ),
    );
  });

  it("fails when a manifest entry has no migration file", () => {
    const head = snapshot([
      [1, "One"],
      [2, "Two"],
      [4, "Four"],
      [5, "Five"],
    ]);
    const result = checkMigrationIds({
      base,
      head: { ...head, files: head.files.filter((file) => file !== "005_Five.ts") },
    });
    assert.isTrue(
      result.problems.some((problem) => /005_Five\.ts, which does not exist/.test(problem)),
    );
  });

  it("fails when a manifest id does not match its file prefix", () => {
    const manifest = base.manifest.replace('[4, "Four"', '[5, "Four"');
    const result = checkMigrationIds({ base, head: { files: base.files, manifest } });
    assert.isTrue(result.problems.some((problem) => /entry 5 imports 004_Four\.ts/.test(problem)));
  });

  it("ignores test files, helpers and subfolders", () => {
    const result = checkMigrationIds({
      base,
      head: snapshot(
        [
          [1, "One"],
          [2, "Two"],
          [4, "Four"],
        ],
        ["002_Two.test.ts", "legacyHelper.ts", "OrchestrationV2"],
      ),
    });
    assert.deepStrictEqual(result.problems, []);
  });

  it("ignores a commented-out entry, so that its file has no entry", () => {
    const head = snapshot([
      [1, "One"],
      [2, "Two"],
      [4, "Four"],
      [5, "Five"],
    ]);
    for (const style of ["line", "block"] as const) {
      const manifest = commentOut(head.manifest, "Five", style);
      assert.notStrictEqual(manifest, head.manifest);
      assert.deepStrictEqual(
        parseManifest(manifest).map(({ id }) => id),
        [1, 2, 4],
      );
      const result = checkMigrationIds({ base, head: { files: head.files, manifest } });
      assert.isTrue(
        result.problems.some((problem) =>
          /005_Five\.ts has no entry in migrationEntries/.test(problem),
        ),
      );
    }
  });

  it("keeps comment markers inside a string and ignores quotes inside a comment", () => {
    const manifest = [
      "// It's a note with a quote.",
      "const migrationEntries = [",
      '  [1, "One", () => import("./Migrations/001_One.ts")], /* "[9, " */',
      "] as const;",
    ].join("\n");
    assert.deepStrictEqual(parseManifest(manifest), [{ id: 1, name: "One", file: "001_One.ts" }]);
  });

  it("fails when a head restores an id that a published build commented out", () => {
    const entries = [
      [1, "One"],
      [2, "Two"],
      [3, "Three"],
      [4, "Four"],
    ] as const;
    const restored = snapshot(entries);
    const released = {
      files: restored.files,
      manifest: commentOut(restored.manifest, "Three", "line"),
    };
    for (const mode of [true, false]) {
      const result = checkMigrationIds({ base: released, head: restored, released: mode });
      assert.isTrue(
        result.problems.some((problem) =>
          /003_Three\.ts is new, but its id 3 is not above 4/.test(problem),
        ),
      );
    }
  });

  it("reads the static manifest form of old published builds", () => {
    const manifest = [
      'import Migration0001 from "./Migrations/001_One.ts";',
      'import Migration0002 from "./Migrations/002_Two.ts";',
      "",
      "const migrationEntries = [",
      '  [1, "One", Migration0001],',
      '  [2, "Two", Migration0002],',
      "] as const;",
    ].join("\n");
    assert.deepStrictEqual(parseManifest(manifest), [
      { id: 1, name: "One", file: "001_One.ts" },
      { id: 2, name: "Two", file: "002_Two.ts" },
    ]);
    assert.throws(
      () => parseManifest(manifest.replace("Migration0002],", "Unknown],")),
      /parsed 1 entries and cannot read "\[2, "Two", Unknown\]"/,
    );
  });

  it("maps each published release to its built commit", () => {
    const refs = [
      "aaa\trefs/tags/v1.0.0",
      "bbb\trefs/tags/v1.1.0",
      "ccc\trefs/tags/v1.1.0^{}",
      "ddd\trefs/tags/v1.2.0",
      "eee\trefs/tags/v1.3.0",
    ].join("\n");
    const legacy = { "v1.2.0": "fff" };
    assert.deepStrictEqual(
      releaseBuiltCommits(["v1.3.0", "v1.2.0", "v1.1.0", "v1.0.0", "v1.0.0"], refs, legacy),
      ["eee", "fff", "ccc", "aaa"],
    );
    assert.throws(() => releaseBuiltCommits(["v2.0.0"], refs, legacy), /v2\.0\.0 has no tag/);
  });

  it("refuses a manifest it cannot read in full", () => {
    assert.throws(() => parseManifest("export const x = 1;"), /migrationEntries/);
    assert.throws(
      () =>
        parseManifest(
          'const migrationEntries = [\n  [1, "One", () => import("./Migrations/001_One.ts")],\n  [2, Two, () => import("./Migrations/002_Two.ts")],\n] as const;',
        ),
      /parsed 1 entries and cannot read "\[2, Two, \(\) => import/,
    );
  });

  it("refuses a double comma, because it leaves a hole that the server cannot read", () => {
    const between = base.manifest.replace('_Two.ts")],', '_Two.ts")],,');
    assert.throws(() => parseManifest(between), /empty slot/);
    const after = base.manifest.replace("\n] as const;", ",\n] as const;");
    assert.match(after, /,,\n\] as const;$/m);
    assert.throws(() => parseManifest(after), /empty slot/);
    const before = base.manifest.replace(
      "const migrationEntries = [",
      "const migrationEntries = [,",
    );
    assert.throws(() => parseManifest(before), /empty slot/);
    assert.strictEqual(parseManifest(base.manifest).length, 3);
  });

  it("refuses a tuple inside a conditional spread, so that a build-time flag cannot hide an id", () => {
    const manifest = base.manifest.replace(
      "] as const;",
      '  ...(flag ? [[5, "Five", () => import("./Migrations/005_Five.ts")]] : []),\n] as const;',
    );
    assert.throws(() => parseManifest(manifest), /cannot read "\.\.\.\(flag \? \[\] : \[\]\)"/);
    assert.throws(
      () =>
        checkMigrationIds({
          base,
          head: { files: [...base.files, "005_Five.ts"], manifest },
        }),
      /cannot read/,
    );
  });
});

describe("check-migration-ids CLI", () => {
  const roots: string[] = [];
  afterAll(() => {
    for (const root of roots) NodeFS.rmSync(root, { recursive: true, force: true });
  });

  const git = (cwd: string, ...args: string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

  const commit = (cwd: string, entries: ReadonlyArray<readonly [number, string]>) => {
    const dir = NodePath.join(cwd, MIGRATIONS_DIR);
    NodeFS.rmSync(dir, { recursive: true, force: true });
    NodeFS.mkdirSync(dir, { recursive: true });
    for (const file of filesOf(entries)) NodeFS.writeFileSync(NodePath.join(dir, file), "");
    NodeFS.writeFileSync(NodePath.join(cwd, MANIFEST_FILE), manifestOf(entries));
    git(cwd, "add", "-A");
    git(cwd, "commit", "-q", "-m", `migrations ${entries.map(([id]) => id).join(",")}`);
    return git(cwd, "rev-parse", "HEAD");
  };

  const run = (cwd: string, ...args: string[]) =>
    NodeChildProcess.spawnSync(
      process.execPath,
      [NodePath.join(import.meta.dirname, "check-migration-ids.mjs"), ...args],
      { cwd, encoding: "utf8" },
    );

  it("reads both commits from git and sets the exit code", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "migration-ids-"));
    roots.push(root);
    git(root, "init", "-q");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test");
    git(root, "config", "commit.gpgsign", "false");
    const first = commit(root, [
      [1, "One"],
      [2, "Two"],
      [4, "Four"],
    ]);
    const lower = commit(root, [
      [1, "One"],
      [2, "Two"],
      [3, "Three"],
      [4, "Four"],
    ]);
    const higher = commit(root, [
      [1, "One"],
      [2, "Two"],
      [3, "Three"],
      [4, "Four"],
      [5, "Five"],
    ]);

    const failing = run(root, "--base", first, "--head", lower);
    assert.strictEqual(failing.status, 1, failing.stderr);
    assert.match(failing.stderr, /003_Three\.ts is new, but its id 3 is not above 4/);

    const passing = run(root, "--base", lower, "--head", higher);
    assert.strictEqual(passing.status, 0, passing.stderr);
    assert.match(passing.stdout, /new ids 5\./);

    const dropped = commit(root, [
      [1, "One"],
      [2, "Two"],
      [4, "Four"],
      [6, "Five"],
    ]);
    const main = run(root, "--base", higher, "--head", dropped);
    assert.strictEqual(main.status, 0, main.stderr);
    assert.match(main.stdout, /WARNING: The head drops migration 3/);
    const released = run(
      root,
      "--released-base",
      "--base",
      first,
      "--base",
      higher,
      "--head",
      dropped,
    );
    assert.strictEqual(released.status, 1, released.stderr);
    assert.match(released.stderr, /drops migration 3, which the base has\. Base: [0-9a-f]{40}\./);
    assert.notMatch(released.stderr, /drops migration 1/);

    NodeFS.writeFileSync(NodePath.join(root, "tags.txt"), "v2\nv1\n");
    NodeFS.writeFileSync(
      NodePath.join(root, "refs.txt"),
      `${higher}\trefs/tags/v2\n${first}\trefs/tags/v1\n`,
    );
    const bases = run(root, "--release-tags", "tags.txt", "--tag-refs", "refs.txt");
    assert.strictEqual(bases.status, 0, bases.stderr);
    assert.deepStrictEqual(bases.stdout.trim().split("\n"), [higher, first]);
    NodeFS.writeFileSync(NodePath.join(root, "tags.txt"), "v3\n");
    const unknown = run(root, "--release-tags", "tags.txt", "--tag-refs", "refs.txt");
    assert.strictEqual(unknown.status, 2);
    assert.match(unknown.stderr, /v3 has no tag/);

    const missing = run(root, "--base", "0".repeat(40), "--head", higher);
    assert.strictEqual(missing.status, 2);
    assert.match(missing.stderr, /Cannot read/);

    const manifest = NodePath.join(root, MANIFEST_FILE);
    NodeFS.writeFileSync(
      manifest,
      NodeFS.readFileSync(manifest, "utf8").replace(
        "] as const;",
        '  ...(flag ? [[7, "Seven", () => import("./Migrations/007_Seven.ts")]] : []),\n] as const;',
      ),
    );
    git(root, "commit", "-q", "-am", "conditional spread");
    const spread = run(root, "--base", higher, "--head", "HEAD");
    assert.strictEqual(spread.status, 2, spread.stdout);
    assert.match(spread.stderr, /cannot read "\.\.\.\(flag/);
  });
});
