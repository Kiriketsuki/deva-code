import { expect, it } from "vite-plus/test";

import {
  normalizeVisualDiffPatch,
  trimVisualDiff,
  VISUAL_DIFF_START,
  visualDiffPage,
  visualImageName,
  type VisualDiffPage,
} from "./visualArtifacts.ts";

const LIMITS = { rows: 150, chars: 6_000 };
const image = { kind: "image", attachmentId: "a", mimeType: "image/png" } as const;

function pages(diff: string) {
  const { text } = trimVisualDiff(diff);
  const all: VisualDiffPage[] = [];
  let next: VisualDiffPage["next"] = VISUAL_DIFF_START;
  while (next) {
    const page = visualDiffPage(text, next, LIMITS);
    all.push(page);
    next = page.next;
  }
  return all;
}

it("skips a blank alternative text and keeps the caption", () => {
  expect(visualImageName({ ...image, alt: " ", caption: "The new layout" })).toBe("The new layout");
  expect(visualImageName({ ...image, alt: "" })).toBeNull();
});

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
  expect(pages(diff).flatMap((page) => page.rows.map((row) => row.tone))).toEqual(tones);
});

it("moves a character pair to the next page when only one place is left", () => {
  const limits = { rows: 10, chars: 4 };
  const first = visualDiffPage("abc\n😀x", VISUAL_DIFF_START, limits);
  expect(first.rows.map((row) => row.text)).toEqual(["abc"]);
  const second = visualDiffPage("abc\n😀x", first.next!, limits);
  expect(second.rows.map((row) => row.text)).toEqual(["😀x"]);
  expect(second.next).toBeNull();
  expect(visualDiffPage("😀", VISUAL_DIFF_START, { rows: 1, chars: 1 }).rows[0]?.text).toBe("😀");
});

it.each([
  ["a run of 65,000 newlines", `+a${"\n".repeat(65_000)}-b`, 65_001],
  ["one line of 65,536 characters", `+${"😀".repeat(32_767)}x`, 1],
  ["lines of one character", "+\n".repeat(32_768), 32_768],
])("splits %s into bounded pages without losing text", (_name, diff, lines) => {
  const trimmed = trimVisualDiff(diff);
  expect(trimmed.lines).toBe(lines);
  const all = pages(diff);
  for (const page of all) {
    expect(page.rows.length).toBeLessThanOrEqual(LIMITS.rows);
    expect(page.rows.reduce((sum, row) => sum + row.text.length, 0)).toBeLessThanOrEqual(
      LIMITS.chars,
    );
  }
  const rows = all.flatMap((page) => page.rows);
  const text = rows.map((row, index) =>
    index > 0 && rows[index - 1]!.line !== row.line ? `\n${row.text}` : row.text,
  );
  expect(text.join("")).toBe(trimmed.text);
  expect(new Set(rows.map((row) => row.tone)).size).toBeLessThanOrEqual(3);
  // A cut inside a character would leave half of it at the end of a page.
  expect(rows.every((row) => row.text.isWellFormed())).toBe(true);
});
