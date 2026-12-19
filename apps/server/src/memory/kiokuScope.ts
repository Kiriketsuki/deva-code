// oxlint-disable effecttsgo/node-builtin-import -- Scope resolution reads the account map and resolves paths.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as HostProcess from "@deva/shared/HostProcess";

import { runGitCommand } from "./kiokuStorage.ts";

const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DEFAULT_ACCOUNT = "personal";

const normalizePath = (value: string, platform: NodeJS.Platform): string => {
  const resolved = NodePath.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
};

const gitOutput = (cwd: string, args: ReadonlyArray<string>) =>
  runGitCommand(cwd, args, { readOnly: true }).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
    Effect.orElseSucceed(() => ""),
  );

/**
 * Port of `scope.py:identity`. The origin URL basename names the repo,
 * so a linked worktree and a clone on another machine share one name.
 * Without an origin, the main checkout directory name is the repo name.
 */
export const resolveKiokuRepoIdentity = Effect.fn("KiokuScope.resolveRepoIdentity")(function* (
  cwd: string,
) {
  const url = yield* gitOutput(cwd, ["config", "--get", "remote.origin.url"]);
  if (url.length > 0) {
    const tail = url.replace(/\/+$/, "").split("/").pop() ?? "";
    const name = (tail.split(":").pop() ?? "").replace(/\.git$/, "");
    if (name.length > 0) return name;
  }
  const top = yield* gitOutput(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.length === 0) return null;
  const common = yield* gitOutput(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.length > 0 && NodePath.basename(common) === ".git") {
    return NodePath.basename(NodePath.dirname(common));
  }
  return NodePath.basename(top);
});

const readAccountRules = (repoDir: string): Record<string, unknown> => {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(repoDir, "config", "accounts.json"), "utf8");
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const expandHome = (value: string, home: string): string =>
  value === "~" || value.startsWith("~/") || value.startsWith("~\\")
    ? NodePath.join(home, value.slice(1))
    : value;

/**
 * Port of the `paths` rules in `scope.py:account`.
 * Returns null when the store has no rules, so the caller never guesses an account.
 * With rules and no match, the Python default `personal` applies.
 */
export const resolveKiokuAccount = Effect.fn("KiokuScope.resolveAccount")(function* (
  repoDir: string,
  cwd: string | null,
) {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const rules = readAccountRules(repoDir);
  const entries = Object.entries(rules).filter(([name]) => ACCOUNT_RE.test(name));
  if (entries.length === 0) return null;
  if (cwd === null || cwd.length === 0) return DEFAULT_ACCOUNT;

  const candidates = [normalizePath(cwd, platform)];
  const common = yield* gitOutput(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.length > 0) {
    const main = NodePath.basename(common) === ".git" ? NodePath.dirname(common) : common;
    candidates.push(normalizePath(main, platform));
  }

  for (const [name, rule] of entries) {
    const paths = (rule as { readonly paths?: unknown } | null)?.paths;
    if (!Array.isArray(paths)) continue;
    for (const prefix of paths) {
      if (typeof prefix !== "string" || prefix.length === 0) continue;
      const root = normalizePath(expandHome(prefix, home), platform);
      const rootWithSep = root.endsWith(NodePath.sep) ? root : root + NodePath.sep;
      if (candidates.some((path) => path === root || path.startsWith(rootWithSep))) return name;
    }
  }
  return DEFAULT_ACCOUNT;
});
