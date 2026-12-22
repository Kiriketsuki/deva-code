import { expect, it } from "vite-plus/test";

import { normalizeVisualDiffPatch, visualDiffLines } from "./visualArtifacts.ts";

it("adds file headers with the labels only to a diff that has none", () => {
  expect(
    normalizeVisualDiffPatch({
      kind: "diff",
      filePath: "a.ts",
      beforeLabel: "Now",
      diff: "@@ -1 +1 @@\n-x\n+y",
    }),
  ).toBe("diff --git a/a.ts b/a.ts\n--- Now\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y");
  const full = "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-x\n+y\n";
  expect(normalizeVisualDiffPatch({ kind: "diff", diff: full })).toBe(full);
});

it.each([
  [
    "a changed line that looks like a file header",
    "--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- old\n+++ new\n same\n",
    ["meta", "meta", "meta", "delete", "add", "context"],
  ],
  ["bare changed lines", "\r\n-old\r\n+new\r\n", ["delete", "add"]],
  [
    "a second file after a hunk",
    "@@ -1 +1 @@\n-x\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n",
    ["meta", "delete", "meta", "meta", "meta"],
  ],
])("reads the tone of %s", (_name, diff, tones) => {
  expect(visualDiffLines(diff).map((line) => line.tone)).toEqual(tones);
});
