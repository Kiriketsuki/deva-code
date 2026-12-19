import type { FoldedKiokuState } from "./kiokuState.ts";

export const GLOBAL_REPO = "*";

export interface KiokuScopeFilter {
  readonly account?: string | undefined;
  readonly repo?: string | undefined;
  readonly allScopes?: boolean | undefined;
}

export function matchesScope(
  item: { readonly account: string; readonly repo: string },
  scope: KiokuScopeFilter,
): boolean {
  if (scope.allScopes || (scope.account === undefined && scope.repo === undefined)) {
    return true;
  }
  if (scope.account !== undefined && item.account !== scope.account) {
    return false;
  }
  if (scope.repo !== undefined && item.repo !== scope.repo && item.repo !== GLOBAL_REPO) {
    return false;
  }
  return true;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

export function formatCompactContextIndex(
  state: FoldedKiokuState,
  input: KiokuScopeFilter & { readonly maxBytes: number },
): string {
  const scopeLabel =
    input.allScopes || (input.account === undefined && input.repo === undefined)
      ? "scope=all"
      : `account=${input.account ?? "*"} repo=${input.repo ?? "*"}`;

  const activeFacts = [...state.facts.values()]
    .filter((fact) => fact.status === "active" && matchesScope(fact, input))
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const openProblems = [...state.problems.values()]
    .filter((problem) => problem.status === "open" && matchesScope(problem, input))
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const pendingAttempts = [...state.attempts.values()].filter(
    (attempt) => attempt.status === "pending" && matchesScope(attempt, input),
  );
  const activeSirkeLoops = [...state.sirkeLoops.values()]
    .filter(
      (loop) =>
        loop.status !== "closed" &&
        loop.status !== "go" &&
        loop.status !== "pruned" &&
        matchesScope(loop, input),
    )
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.sirkeId.localeCompare(b.sirkeId));

  const lines: Array<string> = [
    `[Kioku Memory Index] ${scopeLabel}`,
    `counts: facts=${activeFacts.length} open_problems=${openProblems.length} pending_attempts=${pendingAttempts.length} active_sirke=${activeSirkeLoops.length}`,
  ];

  const candidateLines: Array<string> = [];
  for (const loop of activeSirkeLoops) {
    candidateLines.push(`- ${loop.statusLine}`);
  }
  for (const problem of openProblems) {
    const name = problem.name.replace(/\s+/g, " ").trim().slice(0, 80);
    candidateLines.push(`- P ${problem.id} [${problem.repo}] ${name}`);
  }
  for (const fact of activeFacts) {
    const name = fact.name.replace(/\s+/g, " ").trim().slice(0, 80);
    candidateLines.push(`- F ${fact.id} (${fact.type}) ${name}`);
  }

  let current = lines.join("\n");
  if (Buffer.byteLength(current, "utf8") > input.maxBytes) {
    return truncateUtf8(current, input.maxBytes);
  }

  for (let i = 0; i < candidateLines.length; i += 1) {
    const nextLine = candidateLines[i]!;
    const remaining = candidateLines.length - i;
    const suffix = `\n... +${remaining} more`;
    const candidate = `${current}\n${nextLine}`;
    const remainingAfter = candidateLines.length - i - 1;
    const reserve =
      remainingAfter > 0 ? Buffer.byteLength(`\n... +${remainingAfter} more`, "utf8") : 0;
    if (Buffer.byteLength(candidate, "utf8") + reserve > input.maxBytes) {
      if (Buffer.byteLength(`${current}${suffix}`, "utf8") <= input.maxBytes) {
        current = `${current}${suffix}`;
      }
      break;
    }
    current = candidate;
  }

  return truncateUtf8(current, input.maxBytes);
}
