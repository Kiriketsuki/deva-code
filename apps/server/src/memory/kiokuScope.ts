// oxlint-disable effecttsgo/node-builtin-import -- Scope resolution reads the account map and resolves paths.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as HostProcess from "@deva/shared/HostProcess";

import { normalizeKiokuPath, realpathNearest } from "./kiokuPaths.ts";
import { runGitCommand } from "./kiokuStorage.ts";

const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const GLOBAL_REPO = "*";

/**
 * Raw facts about a session that decide its account, in `scope.py:account` order.
 * The resolver never reads `process.env`: the caller passes the session's own values,
 * so a host variable cannot move a session into another account.
 */
export interface KiokuAccountSignals {
  /** An explicit account from the caller. */
  readonly account?: string | undefined;
  /** `KIOKU_ACCOUNT`, else `SIM_ACCOUNT`, of the session. See `kiokuEnvAccount`. */
  readonly envAccount?: string | null | undefined;
  /** The session's explicit config directory: `CLAUDE_CONFIG_DIR` or an instance `homePath`. */
  readonly configDir?: string | null | undefined;
  /** The session's working directory. */
  readonly cwd?: string | null | undefined;
}

/**
 * Port of the env read in `scope.py:account`. `KIOKU_ACCOUNT` wins when it is set,
 * and `SIM_ACCOUNT` is read only when it is not. An invalid winner is not replaced.
 */
export const kiokuEnvAccount = (
  env: Readonly<Record<string, string | undefined>>,
): string | null => {
  const value = env.KIOKU_ACCOUNT?.trim() || env.SIM_ACCOUNT?.trim() || "";
  return value.length > 0 ? value : null;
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

/**
 * Port of `scope.py:repo`. A checkout at the home directory is global (`*`),
 * even with an origin URL, because the home directory is not one project.
 * A path with no git checkout is global too.
 */
export const resolveKiokuRepo = Effect.fn("KiokuScope.resolveRepo")(function* (cwd: string) {
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const top = yield* gitOutput(cwd, ["rev-parse", "--show-toplevel"]);
  if (top.length === 0) return GLOBAL_REPO;
  if (
    normalizeKiokuPath(realpathNearest(top), platform) ===
    normalizeKiokuPath(realpathNearest(home), platform)
  ) {
    return GLOBAL_REPO;
  }
  return (yield* resolveKiokuRepoIdentity(cwd)) ?? NodePath.basename(top);
});

interface AccountRule {
  readonly name: string;
  readonly paths: ReadonlyArray<string>;
  readonly configDirs: ReadonlyArray<string>;
}

const stringList = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    : [];

/** Reads `config/accounts.json`: `{"<account>": {"paths": [...], "config_dirs": [...]}}`. */
const readAccountRules = (repoDir: string): ReadonlyArray<AccountRule> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      NodeFS.readFileSync(NodePath.join(repoDir, "config", "accounts.json"), "utf8"),
    );
  } catch {
    return [];
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  return Object.entries(parsed).flatMap(([name, rule]) => {
    if (
      !ACCOUNT_RE.test(name) ||
      typeof rule !== "object" ||
      rule === null ||
      Array.isArray(rule)
    ) {
      return [];
    }
    const record = rule as { readonly paths?: unknown; readonly config_dirs?: unknown };
    return [{ name, paths: stringList(record.paths), configDirs: stringList(record.config_dirs) }];
  });
};

/** Python `os.path.normcase` for a name: Windows names compare without case. */
const foldCase = (value: string, platform: NodeJS.Platform): string =>
  platform === "win32" ? value.toLowerCase() : value;

const expandHome = (value: string, home: string): string =>
  value === "~" || value.startsWith("~/") || value.startsWith("~\\")
    ? NodePath.join(home, value.slice(1))
    : value;

const isUnderOrEqual = (path: string, root: string): boolean => {
  const withSeparator = root.endsWith(NodePath.sep) ? root : root + NodePath.sep;
  return path === root || path.startsWith(withSeparator);
};

const resolvedForm = (value: string, home: string, platform: NodeJS.Platform): string =>
  normalizeKiokuPath(realpathNearest(expandHome(value, home)), platform);

/** Port of `scope.py:account_from_path`: the `config_dirs` rules against one directory. */
const accountFromConfigDir = (
  rules: ReadonlyArray<AccountRule>,
  configDir: string,
  home: string,
  platform: NodeJS.Platform,
): string | null => {
  const posix = foldCase(configDir, platform).replaceAll("\\", "/");
  const resolved = resolvedForm(configDir, home, platform);
  for (const rule of rules) {
    for (const entry of rule.configDirs) {
      const dirName = foldCase(NodePath.basename(entry), platform);
      if (
        dirName.length > 0 &&
        (posix.includes(`/${dirName}/`) || posix.replace(/\/+$/, "").endsWith(`/${dirName}`))
      ) {
        return rule.name;
      }
      if (entry.includes("/") || entry.includes(NodePath.sep) || entry.startsWith("~")) {
        if (isUnderOrEqual(resolved, resolvedForm(entry, home, platform))) return rule.name;
      }
    }
  }
  return null;
};

/** The working directory, and for a linked worktree the main checkout, as `_candidate_paths` does. */
const candidatePaths = Effect.fn("KiokuScope.candidatePaths")(function* (
  cwd: string,
  platform: NodeJS.Platform,
) {
  const candidates = [normalizeKiokuPath(realpathNearest(cwd), platform)];
  const common = yield* gitOutput(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common.length > 0) {
    const main = NodePath.basename(common) === ".git" ? NodePath.dirname(common) : common;
    candidates.push(normalizeKiokuPath(realpathNearest(main), platform));
  }
  return candidates;
});

/**
 * Port of `scope.py:account`, branch for branch. Python ends on `personal`. This port ends
 * on `null`, because a caller must not read or write another account's facts on a guess.
 */
export const resolveKiokuAccount = Effect.fn("KiokuScope.resolveAccount")(function* (
  repoDir: string,
  signals: KiokuAccountSignals,
) {
  const explicit = signals.account?.trim().toLowerCase() ?? "";
  if (ACCOUNT_RE.test(explicit)) return explicit;
  const fromEnv = signals.envAccount ?? "";
  if (ACCOUNT_RE.test(fromEnv)) return fromEnv;

  const rules = readAccountRules(repoDir);
  if (rules.length === 0) return null;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;

  const configDir = signals.configDir?.trim() ?? "";
  if (configDir.length > 0) {
    const matched = accountFromConfigDir(rules, configDir, home, platform);
    if (matched !== null) return matched;
  }

  const cwd = signals.cwd?.trim() ?? "";
  const candidates = cwd.length > 0 ? yield* candidatePaths(cwd, platform) : [];
  const configDirName =
    configDir.length > 0 ? foldCase(NodePath.basename(configDir), platform) : "";
  for (const rule of rules) {
    if (
      configDirName.length > 0 &&
      rule.configDirs.some(
        (entry) => foldCase(NodePath.basename(entry), platform) === configDirName,
      )
    ) {
      return rule.name;
    }
    for (const prefix of rule.paths) {
      const expanded = expandHome(prefix, home);
      const roots = [
        normalizeKiokuPath(expanded, platform),
        normalizeKiokuPath(realpathNearest(expanded), platform),
      ];
      if (roots.some((root) => candidates.some((path) => isUnderOrEqual(path, root)))) {
        return rule.name;
      }
    }
  }
  return null;
});
