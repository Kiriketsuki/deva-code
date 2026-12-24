/**
 * Detects a raw GitHub merge in one shell command line. A raw merge skips the main merge gate, so
 * agents must use `deva_governance_merge_execute` instead. The check is pure, so any provider hook
 * can call it.
 */
import { type ShellWord, shellWords } from "./governanceShellWords.ts";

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
  "ssh",
]);

/**
 * Commands that only print or search their arguments, so a `gh` word after them is data. Any other
 * program may run a later unquoted `gh` word, as `find -exec` and `wsl` do.
 */
const INERT = new Set([
  "echo",
  "printf",
  "grep",
  "rg",
  "git",
  "write-output",
  "write-host",
  "select-string",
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

/** A word that runs `gh` or a shell when it starts a command. */
const startsCommand = (word: ShellWord) => {
  const program = programName(word.text);
  return program === "gh" || SHELLS.has(program);
};

/** The command word index after leading keywords and variable assignments. */
function commandStart(words: ReadonlyArray<ShellWord>): number {
  let start = 0;
  while (
    start < words.length &&
    (COMMAND_PREFIXES.has(words[start]!.text) || ASSIGNMENT.test(words[start]!.text))
  ) {
    start += 1;
  }
  return start;
}

/** True when one simple command, given as its words, runs a raw merge. */
function commandMerges(words: ReadonlyArray<ShellWord>, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const start = commandStart(words);
  const head = words[start];
  if (head === undefined) return false;
  const program = programName(head.text);
  const args = words.slice(start + 1);
  const texts = args.map((word) => word.text);
  if (program === "gh") return ghArgsMerge(texts);
  // The first word that is not a flag or an assignment is the likely command or script.
  const first = args.findIndex((word) => !word.text.startsWith("-") && !ASSIGNMENT.test(word.text));
  if (SHELLS.has(program)) {
    // `bash -c "..."` passes one script word. `pwsh -Command gh ...` and `cmd /c gh ...` pass the
    // script as the rest of the line.
    return (
      args.some((word) => scriptMerges(word.text, depth + 1)) ||
      (first !== -1 && scriptMerges(texts.slice(first).join(" "), depth + 1))
    );
  }
  if (WRAPPERS.has(program)) {
    // A wrapper's own flags come first. `env -S "..."` and `xargs sh -c` pass a quoted script.
    return (
      args.some(
        (word, index) =>
          (index === first || startsCommand(word)) && commandMerges(args.slice(index), depth + 1),
      ) || args.some((word) => word.quoted && scriptMerges(word.text, depth + 1))
    );
  }
  if (INERT.has(program)) return false;
  return args.some(
    (word, index) =>
      !word.quoted && startsCommand(word) && commandMerges(args.slice(index), depth + 1),
  );
}

/** The old scan: any `gh` token in a separator-split segment. It never misses a merge. */
function looseScriptMerges(script: string): boolean {
  return script.split(COMMAND_SEPARATOR).some((segment) => {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const ghIndex = tokens.findIndex(isGhToken);
    return ghIndex !== -1 && ghArgsMerge(tokens.slice(ghIndex + 1));
  });
}

/** A shell that reads a pipe, a redirect, or a substitution runs text the parser cannot see. */
function feedsShell(script: string, words: ReadonlyArray<ShellWord>, substituted: boolean) {
  const head = words[commandStart(words)];
  return (
    head !== undefined && SHELLS.has(programName(head.text)) && (substituted || /[|<]/.test(script))
  );
}

function scriptMerges(script: string, depth: number): boolean {
  if (depth > MAX_DEPTH) return true;
  const parsed = shellWords(script);
  // An unterminated quote or substitution cannot be read safely, so the loose scan decides.
  if (parsed === undefined) return looseScriptMerges(script);
  const substituted = parsed.substitutions.length > 0;
  return (
    parsed.commands.some((words) => commandMerges(words, depth)) ||
    parsed.substitutions.some((inner) => scriptMerges(inner, depth + 1)) ||
    (parsed.commands.some((words) => feedsShell(script, words, substituted)) &&
      looseScriptMerges(script))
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

export const LOCAL_MERGE_GUARD_MESSAGE =
  "Local merge guard blocked this raw GitHub merge command so it follows Merge rules.";
export const LOCAL_MERGE_GUARD_NEXT_STEP = "Call deva_governance_merge_execute instead.";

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
    reason: `${LOCAL_MERGE_GUARD_MESSAGE} ${LOCAL_MERGE_GUARD_NEXT_STEP}`,
  };
}
