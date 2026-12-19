// oxlint-disable effecttsgo/node-builtin-import -- Segment staging needs basename resolution for git add.
import * as NodePath from "node:path";

import type { KiokuGitSyncResult } from "@deva/contracts";
import * as Effect from "effect/Effect";

import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import {
  inspectGitSyncStatus,
  listSegmentPaths,
  runGitCommand,
  syncIndexAndLoadState,
} from "./kiokuStorage.ts";

const OPERATION = "syncGit";

const gitError = (reason: string) =>
  new KiokuMemoryError({ code: "git", operation: OPERATION, reason });

/**
 * Two machines append to events.jsonl in parallel. Only a union merge keeps both sets of lines,
 * so a sync without `merge=union` could drop or conflict events.
 */
const requireUnionMerge = Effect.fn("KiokuGitSync.requireUnionMerge")(function* (repoDir: string) {
  const attrs = yield* runGitCommand(
    repoDir,
    ["check-attr", "merge", "--", "events.jsonl", "events-0001.jsonl"],
    { readOnly: true },
  );
  const lines = attrs.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (
    attrs.exitCode !== 0 ||
    lines.length === 0 ||
    !lines.every((line) => line.endsWith(": union"))
  ) {
    return yield* gitError(
      "The Kioku repository needs `events*.jsonl merge=union` in .gitattributes before it can sync.",
    );
  }
});

/**
 * Stage, commit, pull and push the event segments. The caller holds `.kioku.lock`,
 * so no writer appends between the add and the commit.
 * `deva-meta.jsonl` stays local and is never staged.
 */
export const runKiokuGitSync = Effect.fn("KiokuGitSync.run")(function* (
  repoDir: string,
  input: { readonly commitMessage?: string | undefined; readonly push?: boolean | undefined },
) {
  const initialStatus = yield* inspectGitSyncStatus(repoDir);
  if (!initialStatus.isGitRepo) {
    return yield* gitError("Configured Kioku directory is not a git repository.");
  }
  yield* requireUnionMerge(repoDir);

  let committed = false;
  let pulled = false;
  let pushed = false;
  let commitSha: string | null = null;

  const segmentNames = listSegmentPaths(repoDir).map((filePath) => NodePath.basename(filePath));
  if (segmentNames.length > 0) {
    const addRes = yield* runGitCommand(repoDir, ["add", "--", ...segmentNames]);
    if (addRes.exitCode !== 0) {
      return yield* gitError("Failed to stage Kioku event segments.");
    }
  }

  const diffCached = yield* runGitCommand(repoDir, ["diff", "--cached", "--quiet"]);
  if (diffCached.exitCode === 1) {
    const message = input.commitMessage?.trim() || "kioku: sync memory log";
    const commitRes = yield* runGitCommand(repoDir, ["commit", "-m", message]);
    if (commitRes.exitCode !== 0) {
      return yield* gitError("Failed to commit Kioku event log changes.");
    }
    committed = true;
    const shaRes = yield* runGitCommand(repoDir, ["rev-parse", "HEAD"], { readOnly: true });
    if (shaRes.exitCode === 0) {
      commitSha = shaRes.stdout.trim() || null;
    }
  }

  if (initialStatus.hasRemote) {
    const branch = initialStatus.branch;
    const namedBranch = branch !== null && branch !== "HEAD" ? branch : null;
    const upstreamRes = yield* runGitCommand(
      repoDir,
      ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
      { readOnly: true },
    );
    const hasUpstream = upstreamRes.exitCode === 0 && upstreamRes.stdout.trim().length > 0;
    const remote = yield* resolveRemote(repoDir, namedBranch);

    // A failed pull can leave a half merge. Abort it so the next sync starts clean.
    const pull = Effect.fn("KiokuGitSync.pull")(function* (args: ReadonlyArray<string>) {
      const res = yield* runGitCommand(repoDir, ["pull", "--no-edit", "--no-rebase", ...args]);
      if (res.exitCode === 0) return;
      yield* runGitCommand(repoDir, ["merge", "--abort"]).pipe(Effect.ignore);
      return yield* gitError("Failed to pull Kioku updates. The merge was aborted.");
    });

    if (hasUpstream) {
      yield* pull([]);
      pulled = true;
    } else if (namedBranch !== null && remote !== null) {
      const remoteBranch = yield* runGitCommand(
        repoDir,
        ["ls-remote", "--heads", remote, namedBranch],
        { readOnly: true },
      );
      if (remoteBranch.exitCode === 0 && remoteBranch.stdout.trim().length > 0) {
        yield* pull([remote, namedBranch]);
        pulled = true;
      }
    }

    if (pulled) {
      yield* syncIndexAndLoadState(repoDir, { forceRebuild: true });
    }

    if (input.push !== false) {
      const pushArgs =
        hasUpstream || namedBranch === null || remote === null
          ? ["push"]
          : ["push", "-u", remote, namedBranch];
      const pushRes = yield* runGitCommand(repoDir, pushArgs);
      if (pushRes.exitCode !== 0) {
        return yield* gitError("Failed to push Kioku event log to remote.");
      }
      pushed = true;
    }
  }

  const finalStatus = yield* inspectGitSyncStatus(repoDir);
  return {
    committed,
    pulled,
    pushed,
    commitSha,
    status: finalStatus,
  } satisfies KiokuGitSyncResult;
});

/** The branch's configured remote, else the first remote. The code never assumes `origin`. */
const resolveRemote = Effect.fn("KiokuGitSync.resolveRemote")(function* (
  repoDir: string,
  branch: string | null,
) {
  if (branch !== null) {
    const configured = yield* runGitCommand(
      repoDir,
      ["config", "--get", `branch.${branch}.remote`],
      {
        readOnly: true,
      },
    );
    const name = configured.stdout.trim();
    if (configured.exitCode === 0 && name.length > 0) return name;
  }
  const remotes = yield* runGitCommand(repoDir, ["remote"], { readOnly: true });
  const first = remotes.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return first ?? null;
});
