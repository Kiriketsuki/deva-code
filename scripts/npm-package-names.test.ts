// oxlint-disable effecttsgo/node-builtin-import -- reads the tracked sources and starts no Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

const root = NodePath.join(import.meta.dirname, "..");

// Deva Code has no npm package. On npm, `deva` and `t3` belong to other projects, so a command or
// a request with one of these names runs or reads the code of somebody else.
const NAME = String.raw`(?:deva|t3)(?![\w/-])`;
const FOREIGN_PACKAGE = [
  new RegExp(String.raw`\b(?:npx|bunx|pnpx|(?:pnpm|yarn) dlx|npm exec)(?:\s+-[\w-]+)*\s+${NAME}`),
  new RegExp(
    String.raw`\b(?:npm (?:i|install|view)|pnpm add|yarn (?:global )?add|bun add)\b[^"'\n]*\s${NAME}`,
  ),
  // A command whose runner is a variable, and a package spec that is a whole string.
  /\$\{[^}]*\} (?:deva|t3)@/,
  /["'`](?:deva|t3)@(?:\$\{[^}]*\}|[\w.-]+)["'`]/,
  /registry\.npmjs\.org\/(?:deva|t3)\b/,
  /\bt3@(?:\$|\d)/,
];

// These parts belong to the npm launcher, which no workflow publishes.
const NPM_LAUNCHER = [
  "apps/server/src/cli/invocation.ts",
  "scripts/build-npm-launcher.ts",
  "scripts/npm-launcher/",
];

const isSource = (file: string) =>
  (/^(?:apps|packages)\/.*\/src\/.*\.tsx?$/.test(file) ||
    /^scripts\/.*\.(?:ts|mjs|sh|ps1)$/.test(file)) &&
  !/\.(?:test|testkit)\.tsx?$/.test(file) &&
  !NPM_LAUNCHER.some((path) => file.startsWith(path));

/** The line without its comments. A comment in a shell script can hold a command to copy. */
const codeOf = (file: string, line: string) =>
  /\.(?:sh|ps1)$/.test(file)
    ? line
    : /^\s*(?:\/\/|\/?\*)/.test(line)
      ? ""
      : line.replace(/\/\*.*?\*\//g, "").replace(/\s\/\/ .*$/, "");

const isForeign = (file: string, line: string) => {
  const code = codeOf(file, line);
  return FOREIGN_PACKAGE.some((pattern) => pattern.test(code));
};

it.each([
  "npx deva",
  "Keep using npx deva.",
  "npx --yes deva@latest serve",
  "bunx t3",
  "pnpx deva",
  "yarn dlx deva@1.0.0",
  "npm exec deva",
  "npm install -g deva",
  "only be installed with \\`npm install -g deva@${version}\\`",
  "pnpm add -g deva@1.0.0",
  "return `${runner} deva@${targetVersion}`;",
  '["view", `t3@${spec}`, "--json"]',
  "const spec = `deva@${version}`;",
  "https://registry.npmjs.org/deva/latest",
  "`Refusing to replace t3@${version}`",
])("finds the foreign package in: %s", (line) => {
  expect(isForeign("scripts/example.ts", line)).toBe(true);
});

it.each([
  "Could not prepare deva@${version} while ${step}.",
  "`deva update ${version}`",
  "npm install --global @deva/tools",
  "npx deva-tools",
  "{/* npx deva belongs to another project */}",
  "run(); // never npx deva",
  "// npx deva",
])("accepts: %s", (line) => {
  expect(isForeign("scripts/example.ts", line)).toBe(false);
});

it("names no npm package of another project in a message or a request", () => {
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "apps", "packages", "scripts"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter(isSource);
  expect(files.length).toBeGreaterThan(1_000);
  expect(files).toContain("scripts/install.sh");

  const found = files.flatMap((file) =>
    NodeFS.readFileSync(NodePath.join(root, file), "utf8")
      .split("\n")
      .flatMap((line, index) =>
        isForeign(file, line) ? [`${file}:${index + 1}: ${line.trim()}`] : [],
      ),
  );
  expect(found).toEqual([]);
});
