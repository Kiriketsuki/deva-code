import type {
  CoordinatorVisualDiffArtifact,
  CoordinatorVisualImageArtifact,
} from "@deva/contracts";

/** The name of an image for a screen reader and a file, or null when the agent gave none. */
export function visualImageName(artifact: CoordinatorVisualImageArtifact): string | null {
  return artifact.alt ?? artifact.caption ?? null;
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

export interface VisualDiffLine {
  readonly text: string;
  readonly tone: VisualDiffLineTone;
}

/** Splits a diff into lines for a client that shows it as text. */
export function visualDiffLines(diff: string): ReadonlyArray<VisualDiffLine> {
  const lines = diff
    .replace(/\r\n/g, "\n")
    .replace(/^\n+|\n+$/g, "")
    .split("\n");
  // A changed line can itself start with "--- ", so only lines outside a hunk are file headers.
  let inHunk = false;
  return lines.map((text, index) => {
    if (text.startsWith("diff --git ")) inHunk = false;
    else if (text.startsWith("@@")) {
      inHunk = true;
      return { text, tone: "meta" };
    }
    if (!inHunk) {
      const header =
        /^(diff --git |index [0-9a-f]+\.\.|(new|deleted) file mode |(old|new) mode |similarity index |rename (from|to) )/.test(
          text,
        ) ||
        (text.startsWith("--- ") && lines[index + 1]?.startsWith("+++ ") === true) ||
        (text.startsWith("+++ ") && lines[index - 1]?.startsWith("--- ") === true);
      if (header) return { text, tone: "meta" };
    }
    if (text.startsWith("+")) return { text, tone: "add" };
    if (text.startsWith("-")) return { text, tone: "delete" };
    return { text, tone: text.startsWith("\\ ") ? "meta" : "context" };
  });
}
