import type * as Path from "effect/Path";
import { isWithinRoot } from "../../workspace/KnownWorkspaces.ts";
import { field } from "../unknownField.ts";

const gitOptions: ReadonlyMap<string, RegExp> = new Map([
  ["status", /^(?:-s|-b|-sb|--short|--branch|--porcelain(?:=v[12])?)$/],
  [
    "log",
    /^(?:-\d+|-n\d*|--max-count=\d+|--oneline|--graph|--decorate|--all|--stat|--name-only|--name-status|-p)$/,
  ],
  [
    "diff",
    /^(?:--cached|--staged|--stat|--shortstat|--name-only|--name-status|--check|--numstat|-U\d+|-p)$/,
  ],
  ["show", /^(?:--stat|--oneline|--name-only|--name-status|--no-patch|-s|-p)$/],
  ["blame", /^(?:-L[0-9,]*|-w|-s)$/],
  ["branch", /^(?:-a|-r|--all|--remotes)$/],
  [
    "rev-parse",
    /^(?:--short|--verify|--abbrev-ref|--show-toplevel|--git-dir|--is-inside-work-tree)$/,
  ],
  ["ls-files", /^(?:--cached|--modified|--deleted|--others|--exclude-standard|--stage|-s)$/],
]);

const ghReads = new Set(["pr view", "pr diff", "pr list", "pr checks", "issue view", "issue list"]);
const ghOption =
  /^(?:--json|--repo|-R|--comments|--name-only|--patch|--limit|-L|--state|--author|--label|--base|--head|--required)$/;

function isWorktreeRelative(value: string): boolean {
  // Git also accepts a path after the colon in a revision such as HEAD:src/file.ts.
  return !/(?:^|:)(?:[~/\\]|[a-z]:)/i.test(value) && !value.split(/[/\\:]/).includes("..");
}

// Accept plain words only. A shell must see the same arguments that we checked here.
export function isAnswererCommand(command: string): boolean {
  if (/[^a-zA-Z0-9_./:@,=+~^ -]/.test(command)) return false;
  const [program, verb, ...args] = command.trim().split(/ +/);
  if (!verb || args.some((arg) => /^\^+-/.test(arg))) return false;
  if (program === "gh") {
    const subcommand = args.shift();
    return (
      ghReads.has(`${verb} ${subcommand}`) &&
      args.every((arg) => !arg.startsWith("-") || ghOption.test(arg))
    );
  }
  if (program !== "git") return false;
  const options = gitOptions.get(verb);
  if (!options || (verb === "branch" && args.shift() !== "--list")) return false;
  let pathsOnly = false;
  for (const arg of args) {
    if (!pathsOnly && arg === "--") pathsOnly = true;
    else if (!pathsOnly && arg.startsWith("-")) {
      if (!options.test(arg)) return false;
    } else if (!isWorktreeRelative(arg)) return false;
  }
  return true;
}

export function isAnswererLookup(toolName: string, input: unknown): boolean {
  if (toolName === "WebSearch" || toolName === "WebFetch") return true;
  return (
    toolName === "Bash" &&
    typeof input === "object" &&
    input !== null &&
    "command" in input &&
    typeof input.command === "string" &&
    isAnswererCommand(input.command)
  );
}

export function answererReadPath(
  path: Path.Path,
  cwd: string,
  toolName: string,
  input: unknown,
): string | undefined {
  if (!path.isAbsolute(cwd)) return undefined;
  const target = field(input, toolName === "Read" ? "file_path" : "path");
  const pattern = field(input, toolName === "Glob" ? "pattern" : "glob");
  if (
    pattern !== undefined &&
    (typeof pattern !== "string" || /[{}]/.test(pattern) || !isWorktreeRelative(pattern))
  )
    return undefined;
  if (target === undefined) return cwd;
  if (
    typeof target !== "string" ||
    target.startsWith("~") ||
    target.includes("\0") ||
    (/^[a-z]:/i.test(target) && !path.isAbsolute(target)) ||
    (path.sep === "/" && target.includes("\\"))
  )
    return undefined;
  const resolved = path.resolve(cwd, target);
  if (!isWithinRoot(path, resolved, cwd)) return undefined;
  // Preserve POSIX link/.. traversal for the native realpath check.
  if (path.sep === "\\") return resolved;
  return path.isAbsolute(target) ? target : cwd + "/" + target;
}
