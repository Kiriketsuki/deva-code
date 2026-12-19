import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  KiokuAttempt,
  KiokuAttemptVerdict,
  KiokuFact,
  KiokuFactLink,
  KiokuFactLinkEdgeType,
  KiokuFactType,
  KiokuGitSyncState,
  KiokuMemoryGraphSnapshot,
  KiokuProblem,
  KiokuProblemStatus,
  KiokuSirkeAxisLabel,
  KiokuSirkeLoop,
  KiokuSirkeRecord,
  KiokuSirkeRecordStatus,
} from "@deva/contracts";
import { msg, type Msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

export const MEMORY_FACT_TYPES: readonly KiokuFactType[] = [
  "decision",
  "project",
  "reference",
  "user",
];

export const MEMORY_LINK_EDGE_TYPES: readonly KiokuFactLinkEdgeType[] = [
  "relates_to",
  "supersedes",
  "contradicts",
  "belongs_to",
];

export const MEMORY_ATTEMPT_VERDICTS: readonly KiokuAttemptVerdict[] = [
  "pass",
  "fail",
  "partial",
  "inconclusive",
];

export const FACT_TYPE_LABELS: Readonly<Record<KiokuFactType, string | Msg>> = {
  decision: msg({ context: "memory fact type" })`Decision`,
  project: msg({ context: "memory fact type" })`Project`,
  reference: msg({ context: "memory fact type" })`Reference`,
  user: msg({ context: "memory fact type" })`User`,
};

export const LINK_EDGE_TYPE_LABELS: Readonly<Record<KiokuFactLinkEdgeType, string | Msg>> = {
  relates_to: msg({ context: "memory graph link relation" })`Relates to`,
  supersedes: msg({ context: "memory graph link relation" })`Supersedes`,
  contradicts: msg({ context: "memory graph link relation" })`Contradicts`,
  belongs_to: msg({ context: "memory graph link relation" })`Belongs to`,
};

export const VERDICT_LABELS: Readonly<Record<KiokuAttemptVerdict, string | Msg>> = {
  pass: msg({ context: "SIM attempt verdict" })`Pass`,
  fail: msg({ context: "SIM attempt verdict" })`Fail`,
  partial: msg({ context: "SIM attempt verdict" })`Partial`,
  inconclusive: msg({ context: "SIM attempt verdict" })`Inconclusive`,
};

export const PROBLEM_STATUS_LABELS: Readonly<Record<KiokuProblemStatus, string | Msg>> = {
  open: msg({ context: "SIM problem status" })`Open`,
  resolved: msg({ context: "SIM problem status" })`Resolved`,
  closed: msg({ context: "SIM problem status" })`Closed`,
};

export const GIT_SYNC_STATE_LABELS: Readonly<Record<KiokuGitSyncState, string | Msg>> = {
  clean: msg({ context: "git sync status" })`Clean`,
  uncommitted: msg({ context: "git sync status" })`Uncommitted`,
  behind: msg({ context: "git sync status" })`Behind`,
  diverged: msg({ context: "git sync status" })`Diverged`,
  unavailable: msg({ context: "git sync status" })`Unavailable`,
};

export const SIRKE_STATUS_LABELS: Readonly<Record<KiokuSirkeRecordStatus, string | Msg>> = {
  open: msg({ context: "Sirke spoke status" })`Open`,
  go: msg({ context: "Sirke spoke status" })`Go`,
  "no-go": msg({ context: "Sirke spoke status" })`No-Go`,
  running: msg({ context: "Sirke spoke status" })`Running`,
  passed: msg({ context: "Sirke spoke status" })`Passed`,
  failed: msg({ context: "Sirke spoke status" })`Failed`,
  winner: msg({ context: "Sirke spoke status" })`Winner`,
  pruned: msg({ context: "Sirke spoke status" })`Pruned`,
  "merged-in": msg({ context: "Sirke spoke status" })`Merged in`,
  parked: msg({ context: "Sirke spoke status" })`Parked`,
  closed: msg({ context: "Sirke spoke status" })`Closed`,
  escalated: msg({ context: "Sirke spoke status" })`Escalated`,
};

export const SIRKE_AXIS_LABELS: Readonly<Record<Exclude<KiokuSirkeAxisLabel, "">, string | Msg>> = {
  premise: msg({ context: "Sirke probe axis label" })`Premise`,
  approach: msg({ context: "Sirke probe axis label" })`Approach`,
  scope: msg({ context: "Sirke probe axis label" })`Scope`,
  tool: msg({ context: "Sirke probe axis label" })`Tool`,
  order: msg({ context: "Sirke probe axis label" })`Order`,
  source_of_truth: msg({ context: "Sirke probe axis label" })`Source of truth`,
};

export interface MemoryFactFilter {
  readonly query: string;
  readonly repo: string | null;
  readonly type: KiokuFactType | null;
  readonly showRetired: boolean;
}

export interface PendingAttemptItem {
  readonly attempt: KiokuAttempt;
  readonly problem: KiokuProblem | undefined;
}

export interface ProblemWithAttempts {
  readonly problem: KiokuProblem;
  readonly attempts: readonly KiokuAttempt[];
}

export interface SirkeLoopWithRecords {
  readonly loop: KiokuSirkeLoop;
  readonly records: readonly KiokuSirkeRecord[];
}

export interface MemoryLinkTargetOption {
  readonly id: string;
  readonly title: string;
  readonly kind: "fact" | "problem";
}

function normalizeQuery(query: string): string {
  return query.trim().toLowerCase();
}

function matchesSearchText(
  normalizedQuery: string,
  parts: readonly (string | undefined | null)[],
): boolean {
  if (normalizedQuery.length === 0) return true;
  for (const part of parts) {
    if (part && part.toLowerCase().includes(normalizedQuery)) return true;
  }
  return false;
}

function compareIsoDesc(left: string, right: string): number {
  return right.localeCompare(left);
}

export function collectMemoryRepos(snapshot: KiokuMemoryGraphSnapshot): readonly string[] {
  const repos = new Set<string>();
  for (const fact of snapshot.facts) {
    const repo = fact.repo.trim();
    if (repo.length > 0) repos.add(repo);
  }
  for (const problem of snapshot.problems) {
    const repo = problem.repo.trim();
    if (repo.length > 0) repos.add(repo);
  }
  for (const loop of snapshot.sirkeLoops) {
    const repo = loop.repo.trim();
    if (repo.length > 0) repos.add(repo);
  }
  return [...repos].sort((left, right) => left.localeCompare(right));
}

export function filterMemoryFacts(
  facts: readonly KiokuFact[],
  filter: MemoryFactFilter,
): readonly KiokuFact[] {
  const normalizedQuery = normalizeQuery(filter.query);
  return facts
    .filter((fact) => {
      if (!filter.showRetired && fact.retired) return false;
      if (filter.repo !== null && fact.repo !== filter.repo) return false;
      if (filter.type !== null && fact.type !== filter.type) return false;
      return matchesSearchText(normalizedQuery, [
        fact.id,
        fact.title,
        fact.body,
        fact.type,
        fact.account,
        fact.repo,
        fact.author,
        fact.source,
        ...fact.tags,
      ]);
    })
    .sort((left, right) => {
      if (left.retired !== right.retired) return left.retired ? 1 : -1;
      const updatedDelta = compareIsoDesc(left.updated, right.updated);
      return updatedDelta !== 0 ? updatedDelta : left.id.localeCompare(right.id);
    });
}

export function linksForMemoryNode(
  links: readonly KiokuFactLink[],
  nodeId: string,
): readonly KiokuFactLink[] {
  return links.filter((link) => link.from_id === nodeId || link.to_id === nodeId);
}

export function countLinksByNodeId(links: readonly KiokuFactLink[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const link of links) {
    counts.set(link.from_id, (counts.get(link.from_id) ?? 0) + 1);
    counts.set(link.to_id, (counts.get(link.to_id) ?? 0) + 1);
  }
  return counts;
}

export function collectLinkTargetOptions(
  snapshot: KiokuMemoryGraphSnapshot,
  excludeId?: string,
): readonly MemoryLinkTargetOption[] {
  const options: MemoryLinkTargetOption[] = [];
  for (const fact of snapshot.facts) {
    if (fact.id !== excludeId) {
      options.push({ id: fact.id, title: fact.title, kind: "fact" });
    }
  }
  for (const problem of snapshot.problems) {
    if (problem.id !== excludeId) {
      options.push({ id: problem.id, title: problem.title, kind: "problem" });
    }
  }
  return options.sort((left, right) => left.id.localeCompare(right.id));
}

export function collectPendingAttempts(
  attempts: readonly KiokuAttempt[],
  problems: readonly KiokuProblem[],
  query: string,
  repo: string | null,
): readonly PendingAttemptItem[] {
  const normalizedQuery = normalizeQuery(query);
  const problemById = new Map(problems.map((problem) => [problem.id, problem]));
  return attempts
    .filter((attempt) => attempt.status === "pending")
    .map((attempt) => ({ attempt, problem: problemById.get(attempt.problem_id) }))
    .filter(({ attempt, problem }) => {
      if (repo !== null && problem?.repo !== repo) return false;
      return matchesSearchText(normalizedQuery, [
        attempt.id,
        attempt.problem_id,
        attempt.author,
        attempt.prediction,
        ...(attempt.files ?? []),
        problem?.title,
        problem?.slug,
        problem?.repo,
        problem?.account,
      ]);
    })
    .sort((left, right) => compareIsoDesc(left.attempt.created, right.attempt.created));
}

export function filterMemoryProblems(
  problems: readonly KiokuProblem[],
  attempts: readonly KiokuAttempt[],
  query: string,
  repo: string | null,
): readonly ProblemWithAttempts[] {
  const normalizedQuery = normalizeQuery(query);
  const attemptsByProblem = new Map<string, KiokuAttempt[]>();
  for (const attempt of attempts) {
    const existing = attemptsByProblem.get(attempt.problem_id);
    if (existing) existing.push(attempt);
    else attemptsByProblem.set(attempt.problem_id, [attempt]);
  }
  return problems
    .filter((problem) => {
      if (repo !== null && problem.repo !== repo) return false;
      const problemAttempts = attemptsByProblem.get(problem.id) ?? [];
      return matchesSearchText(normalizedQuery, [
        problem.id,
        problem.slug,
        problem.title,
        problem.root_cause,
        problem.status,
        problem.account,
        problem.repo,
        ...problem.aliases,
        ...problem.tags,
        ...problemAttempts.flatMap((attempt) => [
          attempt.id,
          attempt.author,
          attempt.prediction,
          attempt.judge,
          attempt.evidence,
        ]),
      ]);
    })
    .map((problem) => {
      const problemAttempts = [...(attemptsByProblem.get(problem.id) ?? [])].sort((left, right) => {
        if (left.status === "pending" && right.status !== "pending") return -1;
        if (left.status !== "pending" && right.status === "pending") return 1;
        return compareIsoDesc(left.created, right.created);
      });
      return { problem, attempts: problemAttempts };
    })
    .sort((left, right) => {
      if (left.problem.status === "open" && right.problem.status !== "open") return -1;
      if (left.problem.status !== "open" && right.problem.status === "open") return 1;
      return compareIsoDesc(left.problem.updated, right.problem.updated);
    });
}

export function filterSirkeLoopsWithRecords(
  loops: readonly KiokuSirkeLoop[],
  records: readonly KiokuSirkeRecord[],
  query: string,
  repo: string | null,
): readonly SirkeLoopWithRecords[] {
  const normalizedQuery = normalizeQuery(query);
  const recordsByLoop = new Map<string, KiokuSirkeRecord[]>();
  for (const record of records) {
    const existing = recordsByLoop.get(record.sirke_id);
    if (existing) existing.push(record);
    else recordsByLoop.set(record.sirke_id, [record]);
  }
  return loops
    .filter((loop) => {
      if (repo !== null && loop.repo !== repo) return false;
      const loopRecords = recordsByLoop.get(loop.id) ?? [];
      return matchesSearchText(normalizedQuery, [
        loop.id,
        loop.slug,
        loop.title,
        loop.status,
        loop.summary,
        loop.author,
        loop.account,
        loop.repo,
        loop.problem_id,
        loop.attempt_id,
        ...loopRecords.flatMap((record) => [
          record.id,
          record.axis,
          record.axis_label,
          record.status,
          record.summary,
          record.author,
          ...record.findings,
          ...record.evidence,
        ]),
      ]);
    })
    .map((loop) => {
      const loopRecords = [...(recordsByLoop.get(loop.id) ?? [])].sort((left, right) => {
        if (left.depth !== right.depth) return left.depth - right.depth;
        const createdDelta = left.created.localeCompare(right.created);
        return createdDelta !== 0 ? createdDelta : left.id.localeCompare(right.id);
      });
      return { loop, records: loopRecords };
    })
    .sort((left, right) => compareIsoDesc(left.loop.updated, right.loop.updated));
}

export function formatSirkeScores(scores: Readonly<Record<string, number>> | undefined): string {
  if (!scores) return "";
  return Object.entries(scores)
    .sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
    .map(([key, value]) => `${key}: ${Number.isInteger(value) ? value : value.toFixed(2)}`)
    .join(" · ");
}

export type JudgeValidationIssue =
  | "empty_judge"
  | "self_judge"
  | "empty_evidence"
  | "invalid_passed"
  | "invalid_total"
  | "passed_exceeds_total";

export type JudgeValidationResult =
  | {
      readonly ok: true;
      readonly judge: string;
      readonly evidence: string;
      readonly passed?: number;
      readonly total?: number;
    }
  | {
      readonly ok: false;
      readonly issue: JudgeValidationIssue;
    };

function parseOptionalCount(
  raw: string,
): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, value: undefined };
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 0) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

export function validateJudgeSubmission(input: {
  readonly attemptAuthor: string;
  readonly judge: string;
  readonly evidence: string;
  readonly passedRaw: string;
  readonly totalRaw: string;
}): JudgeValidationResult {
  const judge = input.judge.trim();
  if (judge.length === 0) return { ok: false, issue: "empty_judge" };
  if (judge.toLowerCase() === input.attemptAuthor.trim().toLowerCase()) {
    return { ok: false, issue: "self_judge" };
  }
  const evidence = input.evidence.trim();
  if (evidence.length === 0) return { ok: false, issue: "empty_evidence" };
  const passed = parseOptionalCount(input.passedRaw);
  if (!passed.ok) return { ok: false, issue: "invalid_passed" };
  const total = parseOptionalCount(input.totalRaw);
  if (!total.ok) return { ok: false, issue: "invalid_total" };
  if (passed.value !== undefined && total.value !== undefined && passed.value > total.value) {
    return { ok: false, issue: "passed_exceeds_total" };
  }
  return {
    ok: true,
    judge,
    evidence,
    ...(passed.value === undefined ? {} : { passed: passed.value }),
    ...(total.value === undefined ? {} : { total: total.value }),
  };
}

export function extractMemoryCommandError(
  result: AtomCommandResult<unknown, unknown>,
  resolve: MessageResolver,
  fallback: string,
): string | null {
  if (result._tag === "Success") return null;
  if (isAtomCommandInterrupted(result)) {
    return resolve(msg("The connection dropped before this finished."));
  }
  const squashed = squashAtomCommandFailure(result);
  return errorDisplayMessage(squashed, resolve) ?? fallback;
}

export type MemoryTab = "facts" | "pending_sirke";

export interface MemoryScreenPermissions {
  readonly canUpsertFact: boolean;
  readonly canObserveAttempt: boolean;
  readonly canMergeProblems: boolean;
  readonly canSyncGit: boolean;
}

export interface MemoryScreenFilterState {
  readonly activeTab: MemoryTab;
  readonly searchQuery: string;
  readonly selectedRepo: string | null;
  readonly selectedType: KiokuFactType | null;
  readonly showRetired: boolean;
}

export interface MemoryScreenModel {
  readonly activeTab: MemoryTab;
  readonly repos: readonly string[];
  readonly effectiveRepo: string | null;
  readonly filteredFacts: readonly KiokuFact[];
  readonly linkCounts: ReadonlyMap<string, number>;
  readonly pendingAttempts: readonly PendingAttemptItem[];
  readonly problems: readonly ProblemWithAttempts[];
  readonly sirkeLoops: readonly SirkeLoopWithRecords[];
  readonly isEmptyGraph: boolean;
  readonly isFallback: boolean;
  readonly showLoadSampleAction: boolean;
  readonly isReadOnly: boolean;
}

export function deriveMemoryScreenModel(input: {
  readonly snapshot: KiokuMemoryGraphSnapshot | null;
  readonly hasEnvironment: boolean;
  readonly filter: MemoryScreenFilterState;
  readonly permissions: MemoryScreenPermissions;
}): MemoryScreenModel {
  const { snapshot, hasEnvironment, filter, permissions } = input;
  const repos = snapshot ? collectMemoryRepos(snapshot) : [];
  const effectiveRepo =
    filter.selectedRepo !== null && repos.includes(filter.selectedRepo)
      ? filter.selectedRepo
      : null;

  const filteredFacts = snapshot
    ? filterMemoryFacts(snapshot.facts, {
        query: filter.searchQuery,
        repo: effectiveRepo,
        type: filter.selectedType,
        showRetired: filter.showRetired,
      })
    : [];
  const linkCounts = snapshot ? countLinksByNodeId(snapshot.factLinks) : new Map<string, number>();
  const pendingAttempts = snapshot
    ? collectPendingAttempts(
        snapshot.attempts,
        snapshot.problems,
        filter.searchQuery,
        effectiveRepo,
      )
    : [];
  const problems = snapshot
    ? filterMemoryProblems(snapshot.problems, snapshot.attempts, filter.searchQuery, effectiveRepo)
    : [];
  const sirkeLoops = snapshot
    ? filterSirkeLoopsWithRecords(
        snapshot.sirkeLoops,
        snapshot.sirkeRecords,
        filter.searchQuery,
        effectiveRepo,
      )
    : [];

  const isEmptyGraph =
    snapshot !== null &&
    snapshot.facts.length === 0 &&
    snapshot.problems.length === 0 &&
    snapshot.sirkeLoops.length === 0;
  const isFallback = snapshot?.source === "fallback";
  const isReadOnly =
    hasEnvironment &&
    !permissions.canUpsertFact &&
    !permissions.canObserveAttempt &&
    !permissions.canMergeProblems &&
    !permissions.canSyncGit;

  return {
    activeTab: filter.activeTab,
    repos,
    effectiveRepo,
    filteredFacts,
    linkCounts,
    pendingAttempts,
    problems,
    sirkeLoops,
    isEmptyGraph,
    isFallback,
    showLoadSampleAction: isFallback && isEmptyGraph,
    isReadOnly,
  };
}

export interface FactEditorPermissions {
  readonly isEditing: boolean;
  readonly canUpsert: boolean;
  readonly canRetire: boolean;
  readonly canLink: boolean;
  readonly canUnlink: boolean;
  readonly isBusy: boolean;
}

export function deriveFactEditorAccess(input: FactEditorPermissions) {
  return {
    isReadOnly:
      !input.canUpsert &&
      (!input.isEditing || (!input.canRetire && !input.canLink && !input.canUnlink)),
    canSave: input.canUpsert && !input.isBusy,
    canToggleRetire: input.isEditing && input.canRetire && !input.isBusy,
    canAddLink: input.isEditing && input.canLink && !input.isBusy,
    canRemoveLink: input.isEditing && input.canUnlink && !input.isBusy,
  };
}
