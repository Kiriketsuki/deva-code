/**
 * Detects a raw GitHub merge in one shell command line. A raw merge skips the main merge gate, so
 * agents must use `deva_governance_merge_execute` instead. The check is pure, so any provider hook
 * can call it.
 */
import { shellWords } from "./governanceShellWords.ts";

/** Separators that start a new command inside one shell line, for the loose fallback scan. */
const COMMAND_SEPARATOR = /&&|\|\||[;|\n]|\$\(|`/;

/** `gh` flags that take a value, so the value is not read as a subcommand. */
const GH_FLAGS_WITH_VALUE = new Set(["-R", "--repo", "--hostname"]);

const REST_MERGE_PATH = /(?:^|\/)pulls\/(?:\d+|\{[^}]*\}|:[\w-]+)\/merge\b/;
const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge)\b/;

/** Words that may come before the command itself. */
const COMMAND_PREFIXES = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{"]);

/** Commands that run another command from their arguments. */
const WRAPPERS = new Set([
  "sudo",
  "doas",
  "env",
  "xargs",
  "timeout",
  "nice",
  "nohup",
  "stdbuf",
  "time",
  "exec",
  "command",
  "builtin",
  "npx",
  "pnpm",
  "yarn",
  "bunx",
  "start-process",
]);

/** Commands that run a script from their arguments. */
const SHELLS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "pwsh",
  "powershell",
  "cmd",
  "eval",
  "iex",
  "invoke-expression",
]);

/** Deep nesting fails closed, so a crafted line cannot exhaust the check. */
const MAX_DEPTH = 8;

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const unquote = (token: string) => token.replace(/^['"]+|['"]+$/g, "");

/** The lowercase program name of a command word, without its path, braces, or `.exe`. */
const programName = (word: string) =>
  (
    unquote(word)
      .replace(/^[{(]+/, "")
      .split(/[\\/]/)
      .at(-1) ?? ""
  )
    .toLowerCase()
    .replace(/\.exe$/, "");

const isGhToken = (token: string) => programName(token) === "gh";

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

/** True when the `gh` arguments merge a pull request. */
function ghArgsMerge(args: ReadonlyArray<string>): boolean {
  // `Start-Process gh -ArgumentList "pr merge 7"` passes the subcommand as one word.
  const split = args.flatMap((arg) => arg.split(/\s+/).filter(Boolean));
  const [first, second] = ghPositionals(split);
  if (first === "pr" && second === "merge") return true;
  if (first !== "api") return false;
  const rest = args.map(unquote).join(" ");
  return REST_MERGE_PATH.test(rest) || GRAPHQL_MERGE.test(rest);
}

/** True when one simple command, given as its words, runs a raw merge. */
function commandMerges(words: ReadonlyArray<string>, depth: number): boolean {
  let start = 0;
  while (
    start < words.length &&
    (COMMAND_PREFIXES.has(words[start]!) || ASSIGNMENT.test(words[start]!))
  ) {
    start += 1;
  }
  const head = words[start];
  if (head === undefined) return false;
  const program = programName(head);
  const args = words.slice(start + 1);
  if (program === "gh") return ghArgsMerge(args);
  if (WRAPPERS.has(program)) {
    // A wrapper's own flags and values come first, so any later word may start the command.
    return args.some((_, index) => commandMerges(args.slice(index), depth));
  }
  if (SHELLS.has(program)) {
    // `bash -c "..."`, `pwsh -Command ...`, and `cmd /c ...` run the rest as a script.
    return args.some((_, index) => scriptMerges(args.slice(index).join(" "), depth + 1));
  }
  return false;
}

/** The old scan: any `gh` token in a separator-split segment. It never misses a merge. */
function looseSegmentMerges(segment: string): boolean {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  const ghIndex = tokens.findIndex(isGhToken);
  return ghIndex !== -1 && ghArgsMerge(tokens.slice(ghIndex + 1));
}

function scriptMerges(script: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const parsed = shellWords(script);
  // An unterminated quote or substitution cannot be read safely, so the loose scan decides.
  if (parsed === undefined) return script.split(COMMAND_SEPARATOR).some(looseSegmentMerges);
  return (
    parsed.commands.some((words) => commandMerges(words, depth)) ||
    parsed.substitutions.some((inner) => scriptMerges(inner, depth + 1))
  );
}

/**
 * True when any command in the line runs `gh pr merge` or a `gh api` merge in command position.
 * A quoted mention, such as a commit message or a search pattern, does not count.
 */
export function detectRawGitHubMerge(command: string): boolean {
  return scriptMerges(command, 0);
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
