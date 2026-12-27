#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- A one-shot CI check; synchronous Node APIs keep it small.
// Fails when a text outside tests and comments uses the old product name.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const OLD_NAME = /\bT3\b|(?<!@)\bt3\.codes\b/;

const SKIPPED =
  /^(?:\.repos|patches|scripts\/scenarios)\/|^evals\/(?:.*\.(?:ndjson|md)|.*\/cases\.ts)$|(?:^|\/)(?:testkit|tests?|__tests__|Tests|stories|fixtures|Vendor)\/|^evals\/mcp-tool-use\/templates\/|^infra\/relay\/migrations\/|\.(?:test|spec|story|fixture)\.[^/]+$|^apps\/server\/scripts\/acp-mock-agent\.ts$|^scripts\/(?:release-smoke|old-name-check)\.ts$/;

// Each entry removes one permitted use from a line before the old name is looked for.
const ALLOWED: ReadonlyArray<{ path?: RegExp; match: RegExp; reason: string }> = [
  { match: /\bT3 Chat\b/g, reason: "T3 Chat is another product." },
  { match: /\bT3 Tools\b/g, reason: "The company in the licence, the attribution and authorship." },
  { match: /^Copyright \(c\) .*$/g, reason: "Licence." },
  {
    match: /\b(?:Deva Code (?:or|\/) T3 Code)\b/g,
    reason: "The import and the migration read data of T3 Code.",
  },
  {
    path: /externalImport|externalThreadImport|ExternalThreadImport|t3McpToolPresentation/,
    match: /\b(?:local )?T3 Code (?=statev2|SQLite|database|threads)/g,
    reason: "The import reads data of T3 Code.",
  },
  { path: /^README\.md$/, match: /\bT3 Code source code\b/g, reason: "Attribution." },
  { path: /UPSTREAM\.md$/, match: /\bT3 Code\b/g, reason: "Note about upstream files." },
  {
    path: /^apps\/(?:web|mobile)\/deps\/README\.md$/,
    match: /\bT3 Screens fork\b|\bT3's llm-math\b/g,
    reason: "Note about upstream forks.",
  },
  {
    path: /^apps\/desktop\/src\/app\/DesktopLegacyLocalStorage\.ts$/,
    match: /"T3 Code \(Alpha\)"/g,
    reason: "Old profile name that finds old data.",
  },
  {
    path: /claudePreparedCompaction\.ts$/,
    match: /"T3 Code \(background compaction\)"/g,
    reason: "Old session title that finds old compaction copies.",
  },
  {
    path: /^packages\/(?:source-control-github\/src\/shared\/definition|shared\/src\/FeatureFlags)\.ts$/,
    match: /\bT3 Code for GitHub\b/g,
    reason: "The registered name of the upstream GitHub App.",
  },
  {
    match: /\bT3-(?:Mode-Limit|Head-Moved-At|INSIGHT)\b/g,
    reason: "Header, trailer and marker names that code reads.",
  },
  {
    match: /\(\?:(?:T3\|Deva(?: Code)?|Deva\|T3)\)/g,
    reason: "A pattern that accepts the text of an older server.",
  },
  {
    path: /DesktopCliCommand\.ts$|KeepAwake\.ts$/,
    match: /-Namespace T3\b|\[T3\.[A-Za-z]+\]/g,
    reason: "Type namespace in a PowerShell script.",
  },
  {
    path: /workflow|Workflow/,
    match: /\bT3\.[a-zA-Z]+|= T3;|`T3`|\bT3: \{/g,
    reason: "`T3` is the global of the workflow API.",
  },
  {
    path: /^scripts\/mobile-showcase\.config\.ts$/,
    match: /\bT3 Showcase\b/g,
    reason: "Simulator names that the script finds again.",
  },
  {
    path: /^(?:apps\/web\/vercel\.ts|packages\/shared\/src\/connectAuth\.ts|infra\/relay\/src\/monitoring\.ts|apps\/mobile\/modules\/t3-composer-editor\/.*)$/,
    match: /(?:https:\/\/)?(?:app|relay)\.t3\.codes/g,
    reason: "A host that code calls or matches.",
  },
  {
    path: /^(?:deva\.json|packages\/contracts\/src\/t3ProjectFile\.ts)$/,
    match: /https:\/\/t3\.codes\/schema\/t3\.json/g,
    reason: "Schema id of the project file.",
  },
  {
    path: /^infra\/relay\/src\/persistence\/schema\.ts$/,
    match: /"T3 Environment"/g,
    reason: "Column default in the deployed database.",
  },
  {
    path: /mcpExtensionSource\.ts$/,
    match: /^\s*\/\/.*$/g,
    reason: "Comments in the source text of the extension.",
  },
];

type Syntax = "c" | "hash" | "sql" | "html" | "plain";

function syntaxOf(path: string): Syntax {
  if (/\.(?:[cm]?[jt]sx?|swift|kts?|java|mm?|h|c|cpp|rs|css|gradle)$/.test(path)) return "c";
  if (/\.(?:sh|bash|py|ya?ml|toml|ps1|rb|podspec|properties)$/.test(path)) return "hash";
  if (path.endsWith(".sql")) return "sql";
  if (/\.(?:md|mdx|mdc|html|svg)$/.test(path)) return "html";
  return "plain";
}

// Returns the source with each comment blanked, so that line numbers stay.
function withoutComments(source: string, syntax: Syntax): string {
  if (syntax === "plain") return source;
  if (syntax === "html") {
    return source.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
  }
  if (syntax === "hash")
    return source.replace(/(^|[ \t])#[^\n"'`]*$/gm, "$1").replace(/^[ \t]*#.*$/gm, "");
  if (syntax === "sql") return source.replace(/^[ \t]*--.*$/gm, "");

  let out = "";
  let quote: string | undefined;
  // One brace depth for each open `${` of a template literal.
  const templates: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    const next = source[i + 1];
    if (quote !== undefined) {
      if (char === "\\") {
        out += char + (next ?? "");
        i++;
        continue;
      }
      if (quote === "`" && char === "$" && next === "{") {
        templates.push(0);
        quote = undefined;
        out += "${";
        i++;
        continue;
      }
      if (char === quote || (char === "\n" && quote !== "`")) quote = undefined;
      out += char;
      continue;
    }
    if (char === "/" && (next === "*" || (next === "/" && source[i - 1] !== ":"))) {
      const end = source.indexOf(next === "*" ? "*/" : "\n", i + 2);
      const stop = end === -1 ? source.length : next === "*" ? end + 2 : end;
      out += source.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
      continue;
    }
    // A regular expression can hold quotes, so it is copied as one piece.
    if (char === "/" && /(?:[(,=:[!&|?{};]|\breturn)\s*$/.test(out.slice(-12))) {
      const regex = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//.exec(
        source.slice(i, source.indexOf("\n", i) + 1 || source.length),
      );
      if (regex) {
        out += regex[0];
        i += regex[0].length - 1;
        continue;
      }
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    const depth = templates.at(-1);
    if (depth !== undefined && char === "{") templates[templates.length - 1] = depth + 1;
    if (depth !== undefined && char === "}") {
      if (depth === 0) {
        templates.pop();
        quote = "`";
      } else {
        templates[templates.length - 1] = depth - 1;
      }
    }
    out += char;
  }
  return out;
}

export function findOldName(path: string, source: string): { line: number; text: string }[] {
  if (SKIPPED.test(path) || !OLD_NAME.test(source)) return [];
  const rules = ALLOWED.filter((rule) => rule.path?.test(path) ?? true);
  const original = source.split("\n");
  return withoutComments(source, syntaxOf(path))
    .split("\n")
    .flatMap((line, index) => {
      const rest = rules.reduce((text, rule) => text.replace(rule.match, ""), line);
      return OLD_NAME.test(rest) ? [{ line: index + 1, text: original[index]!.trim() }] : [];
    });
}

if (import.meta.main) {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const files = NodeChildProcess.execFileSync("git", ["ls-files", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter((path) => path !== "" && !SKIPPED.test(path));
  const hits = files.flatMap((path) => {
    const file = NodePath.join(root, path);
    // A sparse checkout lists files that it does not hold.
    const stat = NodeFS.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    const source = NodeFS.readFileSync(file, "utf8");
    if (source.includes("\0")) return [];
    return findOldName(path, source).map((hit) => `${path}:${hit.line}: ${hit.text.slice(0, 160)}`);
  });
  if (hits.length > 0) {
    console.error(hits.join("\n"));
    console.error(
      `\n${hits.length} lines use the old product name. Write "Deva Code", or add an entry with a reason to scripts/old-name-check.ts.`,
    );
    process.exitCode = 1;
  } else {
    console.log("No text uses the old product name.");
  }
}
