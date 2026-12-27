import { assert, it } from "@effect/vitest";

import { findOldName } from "./old-name-check.ts";

const lines = (path: string, source: string) => findOldName(path, source).map((hit) => hit.line);

it("finds each form of the old name in a text", () => {
  const source = [
    'const a = "T3 Code could not start.";',
    'const b = "Could not reach T3 Connect.";',
    "const c = `Restart ${name} on this T3 server.`;",
    'const d = "Open app.t3.codes";',
    "<span>T3</span>",
  ].join("\n");
  assert.deepEqual(lines("apps/server/src/sample.ts", source), [1, 2, 3, 4, 5]);
});

it("finds no old name in comments, tests and machine names", () => {
  const source = [
    "// T3 Code did this.",
    "/** The T3 server. */",
    "/*",
    "  T3 home",
    "*/",
    'const id = "t3_code"; // T3 Code reads this',
    "const pattern = /[\"']/; // T3 Code",
    'const home = "~/.t3";',
    'const header = "T3-Mode-Limit";',
    'const other = "Link a T3 Chat account.";',
  ].join("\n");
  assert.deepEqual(lines("apps/server/src/sample.ts", source), []);
  assert.deepEqual(lines("apps/server/src/sample.test.ts", 'const a = "T3 Code";'), []);
  assert.deepEqual(lines("scripts/sample.sh", "# T3 Code\necho ready # T3 Code\n"), []);
});

it("keeps reading a text after a comment mark inside a text", () => {
  const source = 'const a = "see /* here"; const b = "T3 Code";';
  assert.deepEqual(lines("apps/server/src/sample.ts", source), [1]);
});

it("permits an allowed use only in its own file", () => {
  const source = "Deva Code is derived from the T3 Code source code.";
  assert.deepEqual(lines("README.md", source), []);
  assert.deepEqual(lines("docs/development.md", source), [1]);
});

it("reads eval runners and benchmark reports, but not eval cases", () => {
  const source = 'const a = "You write files for T3 Code.";';
  assert.deepEqual(lines("evals/workflow-authoring/run.ts", source), [1]);
  assert.deepEqual(lines("apps/server/benchmarks/Report.integration.ts", source), [1]);
  assert.deepEqual(lines("evals/thread-titles/cases.ts", source), []);
  assert.deepEqual(lines("evals/mcp-tool-use/README.md", source), []);
  assert.deepEqual(lines("apps/server/src/sample.integration.test.ts", source), []);
});

it("finds a new use in a file that names the other product only in comments", () => {
  const source = '// A T3 Code launcher.\nconst a = "T3 Code could not be removed.";';
  assert.deepEqual(lines("apps/server/src/cli/uninstall.ts", source), [2]);
  assert.deepEqual(lines("apps/web/deps/README.md", "Start T3 Code."), [1]);
});

it("skips a templates or migrations folder only at its known path", () => {
  const source = 'const a = "Welcome to T3 Code.";';
  assert.deepEqual(lines("apps/server/src/templates/welcome.ts", source), [1]);
  assert.deepEqual(lines("apps/server/src/migrations/notice.ts", source), [1]);
  assert.deepEqual(lines("evals/mcp-tool-use/templates/claude.json", source), []);
  assert.deepEqual(lines("infra/relay/migrations/postgres/seed.sql", source), []);
});
