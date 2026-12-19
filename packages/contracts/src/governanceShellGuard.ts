/**
 * Detects a raw GitHub merge in one shell command line. A raw merge skips the main merge gate, so
 * agents must use `deva_governance_merge_execute` instead. The check is pure, so any provider hook
 * can call it.
 */

/** Separators that start a new command inside one shell line. */
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]|\$\(|`/;

/** `gh` flags that take a value, so the value is not read as a subcommand. */
const GH_FLAGS_WITH_VALUE = new Set(["-R", "--repo", "--hostname"]);

const REST_MERGE_PATH = /(?:^|\/)pulls\/(?:\d+|\{[^}]*\}|:[\w-]+)\/merge\b/;
const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/;

const unquote = (token: string) => token.replace(/^['"]+|['"]+$/g, "");

const isGhToken = (token: string) => {
  const name = unquote(token).split(/[\\/]/).at(-1)?.toLowerCase() ?? "";
  return name === "gh" || name === "gh.exe";
};

/** The `gh` arguments that are not flags or flag values, in order. */
function ghPositionals(tokens: ReadonlyArray<string>): ReadonlyArray<string> {
  const positionals: Array<string> = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = unquote(tokens[index]!);
    if (GH_FLAGS_WITH_VALUE.has(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    positionals.push(token);
  }
  return positionals;
}

function segmentMerges(segment: string): boolean {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  const ghIndex = tokens.findIndex(isGhToken);
  if (ghIndex === -1) return false;
  const args = tokens.slice(ghIndex + 1);
  const [first, second] = ghPositionals(args);
  if (first === "pr" && second === "merge") return true;
  if (first !== "api") return false;
  const rest = args.map(unquote).join(" ");
  return REST_MERGE_PATH.test(rest) || GRAPHQL_MERGE.test(rest);
}

/** True when any command in the line runs `gh pr merge` or a `gh api` merge. */
export function detectRawGitHubMerge(command: string): boolean {
  return command.split(COMMAND_SEPARATOR).some(segmentMerges);
}

export interface LocalShellMergeGuardInput {
  readonly command: string;
  readonly enabled: boolean;
  /** The base branch of the merge, when the caller knows it. Unknown counts as protected. */
  readonly baseRef?: string | undefined;
  readonly defaultBranch?: string | undefined;
  readonly protectedBranches?: ReadonlyArray<string> | undefined;
}

export interface LocalShellMergeGuardResult {
  readonly blocked: boolean;
  readonly reason: string | null;
}

/**
 * Blocks a raw merge into the default branch, a protected branch, or an unknown base under every
 * grant preset. A grant applies only through the gate tool, which checks the five invariants.
 */
export function evaluateLocalShellMergeGuard(
  input: LocalShellMergeGuardInput,
): LocalShellMergeGuardResult {
  if (!input.enabled || !detectRawGitHubMerge(input.command)) {
    return { blocked: false, reason: null };
  }
  const base = input.baseRef;
  const protectedBase =
    base === undefined ||
    input.defaultBranch === undefined ||
    base === input.defaultBranch ||
    (input.protectedBranches ?? []).includes(base);
  if (!protectedBase) return { blocked: false, reason: null };
  return {
    blocked: true,
    reason:
      "Deva Code blocks a raw GitHub merge into the default or a protected branch, because it skips the main merge gate. Call deva_governance_merge_execute instead.",
  };
}
