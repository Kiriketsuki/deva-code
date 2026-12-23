#!/usr/bin/env node

// A database never runs a new id at or below its highest recorded id, so a new id must sit
// above every base id, and a new file must not reuse a base id. With --released-base, a
// dropped or renamed base id also fails. --release-tags prints the built commit of each release.
// Exit codes: 0 pass, 1 problems found, 2 usage or git error. USAGE lists the arguments.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const MIGRATIONS_DIR = "apps/server/src/persistence/Migrations";
export const MANIFEST_FILE = "apps/server/src/persistence/Migrations.ts";

// Tags up to v0.35.0 can point past their built commit. Each value is the head_sha of the
// Build Platforms run whose publish job made the release (GET actions runs and jobs, read on
// 2026-12-22). The other release tags name their built commit. No run built v0.2.7-b.
export const LEGACY_BUILT_COMMITS = Object.freeze({
  // Run 50881813034. The tag names d2a429e611, the commit of v0.35.1.
  "v0.35.0": "b88ab337cfaf28ebe04bf295b63a2202a0f2fc43",
  // Run 50829208975. The tag names 8a205b3a8d.
  "v0.31.0": "125ae72d005205f7e6daf6d13b985762bc66e873",
  // Run 50334106901. The tag names 995ccbe2e6.
  "v0.2.8": "69c132684f1aac4579d5c3562db11c19ee32d9cc",
});

const MIGRATION_FILE = /^(\d+)_[^/]+\.ts$/;
const MANIFEST_BLOCK = /const migrationEntries = \[([\s\S]*?)\n\] as const;/;
// Current builds import each migration lazily inside the entry.
const LAZY_ENTRY =
  /\[\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*\(\)\s*=>\s*import\(\s*"\.\/Migrations\/([^"]+)"\s*\)\s*,?\s*\]/g;
// Builds up to v0.2.8 name an identifier that a top-level import binds to the file.
const STATIC_ENTRY = /\[\s*(\d+)\s*,\s*"([^"]+)"\s*,\s*([A-Za-z_$][\w$]*)\s*,?\s*\]/g;
const STATIC_IMPORT = /import\s+([A-Za-z_$][\w$]*)\s+from\s+"\.\/Migrations\/([^"]+)"/g;

// Test files share the id of their migration, and helpers have no id prefix.
export function migrationFiles(names) {
  return names
    .filter((name) => MIGRATION_FILE.test(name) && !name.endsWith(".test.ts"))
    .map((file) => ({ id: Number(MIGRATION_FILE.exec(file)[1]), file }))
    .toSorted((left, right) => left.id - right.id || left.file.localeCompare(right.file));
}

// Replaces each comment with spaces and keeps its line breaks. A commented-out entry does
// not run, so the parser must not count it. Quotes inside a comment do not open a string.
export function stripComments(source) {
  let output = "";
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < source.length && source[end] !== char) {
        end += source[end] === "\\" ? 2 : 1;
      }
      output += source.slice(index, end + 1);
      index = end + 1;
    } else if (char === "/" && (next === "/" || next === "*")) {
      const closer = next === "/" ? "\n" : "*/";
      const found = source.indexOf(closer, index + 2);
      const end = found === -1 ? source.length : next === "/" ? found : found + 2;
      output += source.slice(index, end).replace(/[^\n]/g, " ");
      index = end;
    } else {
      output += char;
      index += 1;
    }
  }
  return output;
}

// Fails when an entry does not parse, so that a format change cannot hide an id.
export function parseManifest(rawSource) {
  const source = stripComments(rawSource);
  const block = MANIFEST_BLOCK.exec(source);
  if (!block) {
    throw new Error(
      `Cannot find "const migrationEntries = [ ... ] as const;" in ${MANIFEST_FILE}.`,
    );
  }
  const imports = new Map([...source.matchAll(STATIC_IMPORT)].map((match) => [match[1], match[2]]));
  const lazy = [...block[1].matchAll(LAZY_ENTRY)].map((match) => ({
    id: Number(match[1]),
    name: match[2],
    file: match[3],
  }));
  const staticEntries = [...block[1].matchAll(STATIC_ENTRY)]
    .filter((match) => imports.has(match[3]))
    .map((match) => ({ id: Number(match[1]), name: match[2], file: imports.get(match[3]) }));
  const entries = [...lazy, ...staticEntries].toSorted((left, right) => left.id - right.id);
  // A spread or an expression can hold a tuple that runs only on some builds. So the
  // body must hold only the parsed entries, commas and whitespace.
  const rest = block[1]
    .replace(LAZY_ENTRY, "")
    .replace(STATIC_ENTRY, (entry, _id, _name, binding) => (imports.has(binding) ? "" : entry))
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .replace(/\s+/g, " ");
  if (entries.length === 0 || rest !== "") {
    throw new Error(
      `Read migrationEntries in ${MANIFEST_FILE}, but parsed ${entries.length} entries and cannot read "${rest.slice(0, 80)}". Update the parser in scripts/check-migration-ids.mjs.`,
    );
  }
  // Two commas in a row leave an empty slot, and the server cannot read it as an entry.
  // So the entries need exactly one comma between them and at most one after the last.
  const shape = block[1]
    .replace(LAZY_ENTRY, "@")
    .replace(STATIC_ENTRY, (entry, _id, _name, binding) => (imports.has(binding) ? "@" : entry))
    .replace(/\s+/g, "");
  if (!/^@(,@)*,?$/.test(shape)) {
    throw new Error(
      `migrationEntries in ${MANIFEST_FILE} has an empty slot, such as two commas in a row. Remove the extra comma.`,
    );
  }
  return entries;
}

const duplicates = (values) => [
  ...new Set(values.filter((value, index) => values.indexOf(value) !== index)),
];

function headProblems(files, manifest) {
  const problems = [];
  const fileNames = new Set(files.map(({ file }) => file));
  const manifestFiles = new Set(manifest.map(({ file }) => file));
  for (const id of duplicates(files.map(({ id }) => id))) {
    const names = files.filter((file) => file.id === id).map(({ file }) => file);
    problems.push(`Migration id ${id} has more than one file: ${names.join(", ")}.`);
  }
  for (const id of duplicates(manifest.map(({ id }) => id))) {
    problems.push(`migrationEntries lists id ${id} more than once.`);
  }
  for (const { id, file } of manifest) {
    if (!fileNames.has(file)) {
      problems.push(`migrationEntries entry ${id} imports ${file}, which does not exist.`);
      continue;
    }
    const fileId = Number(MIGRATION_FILE.exec(file)?.[1]);
    if (fileId !== id) {
      problems.push(`migrationEntries entry ${id} imports ${file}, which has id ${fileId}.`);
    }
  }
  for (const { file } of files) {
    if (!manifestFiles.has(file)) {
      problems.push(`${file} has no entry in migrationEntries.`);
    }
  }
  return problems;
}

// A database that ran a base id skips a new file with that id, on main and in a release.
function reusedIds(baseFiles, headFiles, baseIds) {
  const baseFileNames = new Set(baseFiles.map(({ file }) => file));
  return headFiles
    .filter(({ id, file }) => !baseFileNames.has(file) && baseIds.has(id))
    .map(({ id, file }) => `${file} reuses id ${id}, which the base already has.`);
}

// A published build can have run a base id, so a drop or rename strands its databases.
// An unreleased id on main can change, because no database outside development ran it.
function baseChanges(baseManifest, headManifest, baseIds, headIds) {
  const changes = [];
  for (const id of [...baseIds].toSorted((left, right) => left - right)) {
    if (!headIds.has(id)) changes.push(`The head drops migration ${id}, which the base has.`);
  }
  const headNames = new Map(headManifest.map(({ id, name }) => [id, name]));
  for (const { id, name } of baseManifest) {
    const headName = headNames.get(id);
    if (headName !== undefined && headName !== name) {
      changes.push(`Migration ${id} is "${name}" in the base and "${headName}" in the head.`);
    }
  }
  return changes;
}

// base and head are { files: basenames in the Migrations folder, manifest: source of Migrations.ts }.
// released is true when the base is a published build.
export function checkMigrationIds({ base, head, released = false }) {
  const baseFiles = migrationFiles(base.files);
  const headFiles = migrationFiles(head.files);
  const baseManifest = parseManifest(base.manifest);
  const headManifest = parseManifest(head.manifest);
  const problems = headProblems(headFiles, headManifest);

  // A database runs only the ids in migrationEntries. A file with no entry never runs.
  const baseIds = new Set(baseManifest.map(({ id }) => id));
  const headIds = new Set(headManifest.map(({ id }) => id));
  const baseHighest = Math.max(0, ...baseIds);

  for (const { id, file } of headManifest) {
    if (!baseIds.has(id) && id <= baseHighest) {
      problems.push(
        `${file} is new, but its id ${id} is not above ${baseHighest}, the highest base id. A database at ${baseHighest} never runs it. Renumber it above the highest id on main.`,
      );
    }
  }
  problems.push(...reusedIds(baseFiles, headFiles, baseIds));
  const changes = baseChanges(baseManifest, headManifest, baseIds, headIds);
  const warnings = released ? [] : changes;
  if (released) problems.push(...changes);

  const newIds = [...headIds]
    .filter((id) => !baseIds.has(id))
    .toSorted((left, right) => left - right);
  return { problems, warnings, newIds, baseHighest };
}

// tagRefs is the output of git ls-remote --tags. A peeled ref (tag^{}) names the commit
// of an annotated tag. Fails when a release has no tag, so that the check skips no release.
export function releaseBuiltCommits(tags, tagRefs, legacy = LEGACY_BUILT_COMMITS) {
  const commits = new Map();
  for (const line of tagRefs.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith("refs/tags/")) continue;
    const peeled = ref.endsWith("^{}");
    const tag = ref.slice("refs/tags/".length, peeled ? -3 : undefined);
    if (peeled || !commits.has(tag)) commits.set(tag, sha);
  }
  const built = tags.map((tag) => {
    const commit = Object.hasOwn(legacy, tag) ? legacy[tag] : commits.get(tag);
    if (!commit) throw new Error(`The published release ${tag} has no tag in the repository.`);
    return commit;
  });
  return [...new Set(built)];
}

function git(cwd, args) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function readSnapshot(rev, cwd = process.cwd()) {
  try {
    const files = git(cwd, ["ls-tree", "--name-only", `${rev}:${MIGRATIONS_DIR}`])
      .split("\n")
      .filter(Boolean);
    const manifest = git(cwd, ["show", `${rev}:${MANIFEST_FILE}`]);
    return { files, manifest };
  } catch (cause) {
    const detail = String(cause?.stderr ?? cause?.message ?? cause).trim();
    throw new Error(`Cannot read ${rev} with git. Fetch that commit first. ${detail}`, { cause });
  }
}

const USAGE =
  "Usage: check-migration-ids.mjs --base <rev> [--base <rev> ...] [--head <rev>] [--released-base], or --release-tags <file> --tag-refs <file>";

function parseArgs(argv) {
  const options = { bases: [], head: "HEAD", released: false, releaseTags: "", tagRefs: "" };
  const valueKeys = { "--head": "head", "--release-tags": "releaseTags", "--tag-refs": "tagRefs" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--released-base") {
      options.released = true;
      continue;
    }
    const value = argv[index + 1];
    if (!value || (arg !== "--base" && !valueKeys[arg])) throw new Error(USAGE);
    if (arg === "--base") options.bases.push(value);
    else options[valueKeys[arg]] = value;
    index += 1;
  }
  const resolve = Boolean(options.releaseTags || options.tagRefs);
  if (resolve ? !options.releaseTags || !options.tagRefs : options.bases.length === 0) {
    throw new Error(USAGE);
  }
  return options;
}

function printReleaseBases(options) {
  const tags = NodeFS.readFileSync(options.releaseTags, "utf8").split("\n").filter(Boolean);
  const refs = NodeFS.readFileSync(options.tagRefs, "utf8");
  for (const commit of releaseBuiltCommits(tags, refs)) console.log(commit);
  return 0;
}

function checkBases(options) {
  const head = readSnapshot(options.head);
  const problems = new Map();
  for (const rev of options.bases) {
    const result = checkMigrationIds({ base: readSnapshot(rev), head, released: options.released });
    console.log(
      `Base ${rev}: highest id ${result.baseHighest}. Head ${options.head}: new ids ${result.newIds.join(", ") || "none"}.`,
    );
    for (const warning of result.warnings) console.log(`WARNING: ${warning}`);
    for (const problem of result.problems) {
      problems.set(problem, [...(problems.get(problem) ?? []), rev]);
    }
  }
  if (problems.size === 0) {
    console.log("Migration ids are in order.");
    return 0;
  }
  for (const [problem, revs] of problems) {
    console.error(`ERROR: ${problem} Base: ${revs.join(", ")}.`);
  }
  return 1;
}

function runCli() {
  try {
    const options = parseArgs(process.argv.slice(2));
    return options.releaseTags ? printReleaseBases(options) : checkBases(options);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}

const invokedPath = process.argv[1];
if (invokedPath && NodePath.resolve(invokedPath) === NodeURL.fileURLToPath(import.meta.url)) {
  process.exitCode = runCli();
}
