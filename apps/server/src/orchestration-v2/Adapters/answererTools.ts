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

// Accept plain words only. A shell must see the same arguments that we checked here.
export function isAnswererCommand(command: string): boolean {
  if (/[^a-zA-Z0-9_./:@,=+~^ -]/.test(command)) return false;
  const [program, verb, ...args] = command.trim().split(/ +/);
  if (!verb) return false;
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
  return args.every((arg) => !arg.startsWith("-") || arg === "--" || options.test(arg));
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
