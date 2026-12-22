import type {
  CoordinatorVisualDiffArtifact,
  CoordinatorVisualImageArtifact,
} from "@deva/contracts";

/** What an image shows, or null when the agent gave no text for it. */
export function visualImageName(artifact: CoordinatorVisualImageArtifact): string | null {
  return artifact.alt?.trim() || artifact.caption?.trim() || null;
}

export function visualDiffTitle(artifact: CoordinatorVisualDiffArtifact): string | null {
  return artifact.title ?? artifact.filePath ?? null;
}

/** Adds the file headers that a patch parser needs when the agent sent only the changed lines. */
export function normalizeVisualDiffPatch(artifact: CoordinatorVisualDiffArtifact): string {
  const trimmed = artifact.diff.trim();
  if (
    trimmed.startsWith("diff --git ") ||
    (trimmed.includes("\n--- ") && trimmed.includes("\n+++ ")) ||
    (trimmed.startsWith("--- ") && trimmed.includes("\n+++ "))
  ) {
    return artifact.diff;
  }
  const path = artifact.filePath ?? artifact.title ?? "changes.diff";
  const before = artifact.beforeLabel ?? `a/${path}`;
  const after = artifact.afterLabel ?? `b/${path}`;
  return `diff --git a/${path} b/${path}\n--- ${before}\n+++ ${after}\n${artifact.diff}`;
}

export type VisualDiffLineTone = "add" | "delete" | "context" | "meta";

export interface VisualDiffRow {
  /** Where the row starts in the diff. */
  readonly offset: number;
  /** The line, from 1. The parts of a cut line share it. */
  readonly line: number;
  readonly text: string;
  readonly tone: VisualDiffLineTone;
}

/** Where a page starts. A page can start inside a long line. */
export interface VisualDiffCursor {
  readonly offset: number;
  readonly line: number;
  readonly inHunk: boolean;
  readonly afterOldHeader: boolean;
  /** Set inside a line that the previous page cut. */
  readonly cutTone: VisualDiffLineTone | null;
}

export interface VisualDiffPage {
  readonly rows: ReadonlyArray<VisualDiffRow>;
  readonly next: VisualDiffCursor | null;
}

export const VISUAL_DIFF_START: VisualDiffCursor = {
  offset: 0,
  line: 1,
  inHunk: false,
  afterOldHeader: false,
  cutTone: null,
};

const FILE_HEADER =
  /^(diff --git |index [0-9a-f]+\.\.|(new|deleted) file mode |(old|new) mode |similarity index |rename (from|to) )/;
/** Enough of a line to recognize a file header. */
const HEADER_CHARS = 200;

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** Reads one page of a diff. It touches only the text of that page, so a large diff stays cheap. */
export function visualDiffPage(
  diff: string,
  start: VisualDiffCursor,
  limits: { readonly rows: number; readonly chars: number },
): VisualDiffPage {
  const rows: VisualDiffRow[] = [];
  let { offset, line, inHunk, afterOldHeader, cutTone } = start;
  let left = limits.chars;
  while (offset < diff.length && rows.length < limits.rows && left > 0) {
    const newline = diff.indexOf("\n", offset);
    const lineEnd = newline < 0 ? diff.length : newline;
    const textEnd = lineEnd > offset && diff[lineEnd - 1] === "\r" ? lineEnd - 1 : lineEnd;
    let tone = cutTone;
    if (tone === null) {
      const head = diff.slice(offset, Math.min(textEnd, offset + HEADER_CHARS));
      if (head.startsWith("diff --git ")) inHunk = false;
      const hunk = head.startsWith("@@");
      if (hunk) inHunk = true;
      // A changed line can itself start with "--- ", so only lines outside a hunk are headers.
      const oldHeader = !inHunk && head.startsWith("--- ") && diff.startsWith("+++ ", lineEnd + 1);
      const header =
        !inHunk &&
        (oldHeader || (afterOldHeader && head.startsWith("+++ ")) || FILE_HEADER.test(head));
      afterOldHeader = oldHeader;
      tone =
        hunk || header || head.startsWith("\\ ")
          ? "meta"
          : head.startsWith("+")
            ? "add"
            : head.startsWith("-")
              ? "delete"
              : "context";
    }
    let end = Math.min(textEnd, offset + left);
    if (end < textEnd && isHighSurrogate(diff.charCodeAt(end - 1))) {
      // Keep a pair whole. It moves to the next page, unless this page would then stay empty.
      end += end - 1 > offset || rows.length > 0 ? -1 : 1;
      if (end === offset) {
        cutTone = tone;
        break;
      }
    }
    rows.push({ offset, line, text: diff.slice(offset, end), tone });
    left -= Math.max(1, end - offset);
    if (end < textEnd) {
      offset = end;
      cutTone = tone;
      break;
    }
    offset = lineEnd + 1;
    line += 1;
    cutTone = null;
  }
  return {
    rows,
    next: offset < diff.length ? { offset, line, inHunk, afterOldHeader, cutTone } : null,
  };
}

const isLineBreak = (character: string | undefined) => character === "\n" || character === "\r";

/** Removes blank lines at both ends in one pass, and counts the lines that stay. */
export function trimVisualDiff(diff: string): { readonly text: string; readonly lines: number } {
  let start = 0;
  let end = diff.length;
  while (start < end && isLineBreak(diff[start])) start += 1;
  while (end > start && isLineBreak(diff[end - 1])) end -= 1;
  const text = diff.slice(start, end);
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines += 1;
  return { text, lines };
}
