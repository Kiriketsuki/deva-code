// oxlint-disable effecttsgo/node-builtin-import -- reads the tracked sources and starts no Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { expect, it } from "vite-plus/test";

const root = NodePath.join(import.meta.dirname, "..");

// Deva Code has no npm package. On npm, `deva` and `t3` belong to other projects, so a command or
// a request with one of these names runs or reads the code of somebody else.
const FOREIGN_PACKAGE = [
  /\b(?:npx|bunx|pnpm dlx)(?: --?[\w-]+)* (?:deva|t3)(?:@|\b(?![-/]))/,
  /\bnpm (?:i|install|view)\b[^"'`\n]*\b(?:deva|t3)@/,
  /registry\.npmjs\.org\/(?:deva|t3)\b/,
  /\bt3@\$\{/,
];

it("names no npm package of another project in a message or a request", () => {
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "apps", "packages"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\n")
    .filter((file) => /\/src\/.*\.tsx?$/.test(file) && !/\.(?:test|testkit)\.tsx?$/.test(file));
  expect(files.length).toBeGreaterThan(1_000);

  const found = files.flatMap((file) =>
    NodeFS.readFileSync(NodePath.join(root, file), "utf8")
      .split("\n")
      .flatMap((line, index) => {
        const code = line.trim();
        const comment = code.startsWith("//") || code.startsWith("*") || code.startsWith("/*");
        return !comment && FOREIGN_PACKAGE.some((pattern) => pattern.test(code))
          ? [`${file}:${index + 1}: ${code}`]
          : [];
      }),
  );
  expect(found).toEqual([]);
});
