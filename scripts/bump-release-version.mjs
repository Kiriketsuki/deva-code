#!/usr/bin/env node

import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

// Keep synchronized with releasePackageFiles in scripts/lib/tagged-source-version.ts.
export const RELEASE_PACKAGE_FILES = [
  "apps/server/package.json",
  "apps/desktop/package.json",
  "apps/web/package.json",
  "packages/contracts/package.json",
];

const VALID_BUMP_LEVELS = new Set(["none", "patch", "minor", "major"]);
const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const LABEL_PRECEDENCE = [
  ["bump:none", "none"],
  ["bump:major", "major"],
  ["bump:minor", "minor"],
  ["bump:patch", "patch"],
];
const MINOR_BRANCH_PREFIXES = ["feature/", "feat/"];
const PATCH_BRANCH_PREFIXES = [
  "bug/",
  "hotfix/",
  "fix/",
  "task/",
  "chore/",
  "refactor/",
  "docs/",
  "test/",
  "ci/",
];
const BREAKING_TITLE_PATTERN = /^[a-z]+(?:\([^)]+\))?!:/;
const BREAKING_BODY_PATTERN = /\bBREAKING CHANGE\b/;
const FEAT_TITLE_PATTERN = /^feat(?:\([^)]+\))?:/;

export function resolveBumpLevel({ labels = [], headRef = "", title = "", body = "" } = {}) {
  const normalizedLabels = new Set(
    labels
      .filter((label) => typeof label === "string")
      .map((label) => label.trim().toLowerCase())
      .filter(Boolean),
  );

  for (const [label, level] of LABEL_PRECEDENCE) {
    if (normalizedLabels.has(label)) {
      return { level, reason: `label ${label}` };
    }
  }

  const normalizedRef = headRef.trim().toLowerCase();
  for (const prefix of MINOR_BRANCH_PREFIXES) {
    if (normalizedRef.startsWith(prefix)) {
      return { level: "minor", reason: `branch prefix ${prefix}` };
    }
  }
  for (const prefix of PATCH_BRANCH_PREFIXES) {
    if (normalizedRef.startsWith(prefix)) {
      return { level: "patch", reason: `branch prefix ${prefix}` };
    }
  }

  const trimmedTitle = title.trim();
  if (BREAKING_TITLE_PATTERN.test(trimmedTitle)) {
    return { level: "major", reason: "conventional commit breaking title" };
  }
  if (BREAKING_BODY_PATTERN.test(body)) {
    return { level: "major", reason: "BREAKING CHANGE in PR body" };
  }
  if (FEAT_TITLE_PATTERN.test(trimmedTitle)) {
    return { level: "minor", reason: "conventional commit feat title" };
  }

  return { level: "patch", reason: "default patch bump" };
}

export function computeNextSemver(currentVersion, bumpLevel) {
  if (!VALID_BUMP_LEVELS.has(bumpLevel)) {
    throw new Error(`Unsupported bump level: '${String(bumpLevel)}'.`);
  }
  if (typeof currentVersion !== "string") {
    throw new Error(`Invalid semver version: '${String(currentVersion)}'.`);
  }

  const trimmed = currentVersion.trim();
  const match = SEMVER_PATTERN.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid semver version: '${currentVersion}'.`);
  }

  if (bumpLevel === "none") {
    return trimmed;
  }

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);

  if (bumpLevel === "major") {
    return `${major + 1}.0.0`;
  }
  if (bumpLevel === "minor") {
    return `${major}.${minor + 1}.0`;
  }
  return `${major}.${minor}.${patch + 1}`;
}

export function bumpReleasePackageVersions({
  rootDir = process.cwd(),
  level,
  dryRun = false,
} = {}) {
  const resolvedRoot = NodePath.resolve(rootDir);
  const versionSourcePath = NodePath.join(resolvedRoot, RELEASE_PACKAGE_FILES[0]);
  const sourceManifest = JSON.parse(NodeFS.readFileSync(versionSourcePath, "utf8"));
  const oldVersion = sourceManifest.version;
  const newVersion = computeNextSemver(oldVersion, level);

  if (level === "none") {
    return {
      oldVersion,
      newVersion: oldVersion,
      changed: false,
      updatedFiles: [],
    };
  }

  const updatedFiles = [];
  for (const relativePath of RELEASE_PACKAGE_FILES) {
    const filePath = NodePath.join(resolvedRoot, relativePath);
    const manifest = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    if (manifest.version === newVersion) {
      continue;
    }

    if (!dryRun) {
      NodeFS.writeFileSync(
        filePath,
        `${JSON.stringify({ ...manifest, version: newVersion }, null, 2)}\n`,
      );
    }
    updatedFiles.push(relativePath);
  }

  return {
    oldVersion,
    newVersion,
    changed: updatedFiles.length > 0,
    updatedFiles,
  };
}

export function writeGitHubOutputs(outputPath, outputs) {
  const lines = Object.entries(outputs).map(([key, value]) => {
    const sanitized = String(value)
      .replace(/[\r\n]+/g, " ")
      .trim();
    return `${key}=${sanitized}`;
  });
  NodeFS.appendFileSync(outputPath, `${lines.join("\n")}\n`);
}

function parseArgs(argv) {
  let rootDir = process.cwd();
  let dryRun = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--root") {
      const value = argv[index + 1];
      if (!value) {
        throw new Error("Missing directory value after --root.");
      }
      rootDir = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("--root=")) {
      const value = arg.slice("--root=".length);
      if (!value) {
        throw new Error("Missing directory value for --root.");
      }
      rootDir = value;
      continue;
    }
    throw new Error(`Unknown argument: '${arg}'.`);
  }

  return { rootDir, dryRun };
}

function parseLabelsJson(raw) {
  if (!raw || !raw.trim()) {
    return [];
  }
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("PR_LABELS_JSON must be a JSON array of label names.");
  }
  return parsed;
}

function runCli() {
  const { rootDir, dryRun } = parseArgs(process.argv.slice(2));
  const labels = parseLabelsJson(process.env.PR_LABELS_JSON);
  const headRef = process.env.PR_HEAD_REF ?? "";
  const title = process.env.PR_TITLE ?? "";
  const body = process.env.PR_BODY ?? "";

  const { level, reason } = resolveBumpLevel({ labels, headRef, title, body });
  const result = bumpReleasePackageVersions({ rootDir, level, dryRun });
  const outputs = {
    old_version: result.oldVersion,
    new_version: result.newVersion,
    bump_level: level,
    reason,
    changed: result.changed,
  };

  if (process.env.GITHUB_OUTPUT) {
    writeGitHubOutputs(process.env.GITHUB_OUTPUT, outputs);
  }

  const mode = dryRun ? " (dry run)" : "";
  console.log(
    `version-bump${mode}: ${result.oldVersion} -> ${result.newVersion} (${level}: ${reason}, changed=${result.changed})`,
  );
}

const invokedPath = process.argv[1];
if (invokedPath && NodePath.resolve(invokedPath) === NodeURL.fileURLToPath(import.meta.url)) {
  try {
    runCli();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`version-bump error: ${message}`);
    process.exitCode = 1;
  }
}
