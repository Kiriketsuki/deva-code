import type { KiokuAttempt, KiokuFactLinkEdgeType, KiokuFactType } from "@deva/contracts";
import { memoryAttemptState } from "@deva/client-runtime/state/memoryGraph";
import { msg, useMessages } from "gt-react";

import type { memoryGraphEnvironment } from "~/state/memoryGraph";

export type MemoryGraphState = typeof memoryGraphEnvironment;

export type MemoryBadgeVariant = "success" | "error" | "warning" | "info" | "secondary";

/** Fact types a user can write. Reads can return other strings, which show as sent. */
export const FACT_WRITE_TYPES: ReadonlyArray<KiokuFactType> = [
  "project",
  "reference",
  "user",
  "decision",
];

export const EDGE_TYPES: ReadonlyArray<KiokuFactLinkEdgeType> = [
  "relates_to",
  "supersedes",
  "contradicts",
  "belongs_to",
];

const FACT_TYPE_LABELS: Readonly<Record<string, string>> = {
  decision: msg("Decision"),
  project: msg("Project"),
  reference: msg("Reference"),
  user: msg("User"),
};

const EDGE_TYPE_LABELS: Readonly<Record<string, string>> = {
  relates_to: msg("Relates to"),
  supersedes: msg("Supersedes"),
  contradicts: msg("Contradicts"),
  belongs_to: msg("Belongs to"),
};

const PROBLEM_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: msg("Open"),
  closed: msg("Closed"),
  resolved: msg("Resolved"),
  merged: msg("Merged"),
};

const ATTEMPT_STATE_LABELS: Readonly<Record<string, string>> = {
  pending: msg("Pending"),
  observed: msg("Observed"),
  backfilled: msg("Backfilled"),
};

/** Sirke loop and record statuses are open strings on the wire, so unknown values fall through. */
const SIRKE_STATUS_LABELS: Readonly<Record<string, string>> = {
  open: msg("Open"),
  go: msg("Go"),
  "no-go": msg("No-go"),
  running: msg("Running"),
  passed: msg("Passed"),
  failed: msg("Failed"),
  winner: msg("Winner"),
  pruned: msg("Pruned"),
  "merged-in": msg("Merged in"),
  parked: msg("Parked"),
  closed: msg("Closed"),
  escalated: msg("Escalated"),
};

const AXIS_LABELS: Readonly<Record<string, string>> = {
  premise: msg("Premise"),
  approach: msg("Approach"),
  scope: msg("Scope"),
  tool: msg("Tool"),
  order: msg("Order"),
  source_of_truth: msg("Source of truth"),
};

/** Translates wire enum strings for badges. A value with no entry shows as the server sent it. */
export function useMemoryLabels() {
  const messages = useMessages();
  const label = (table: Readonly<Record<string, string>>) => (value: string | null | undefined) => {
    if (value === null || value === undefined || value === "") return "";
    const known = Object.hasOwn(table, value) ? table[value] : undefined;
    return known === undefined ? value : messages(known);
  };
  return {
    factType: label(FACT_TYPE_LABELS),
    edgeType: label(EDGE_TYPE_LABELS),
    problemStatus: label(PROBLEM_STATUS_LABELS),
    attemptState: label(ATTEMPT_STATE_LABELS),
    sirkeStatus: label(SIRKE_STATUS_LABELS),
    axisLabel: label(AXIS_LABELS),
  };
}

export type MemoryLabels = ReturnType<typeof useMemoryLabels>;

export function sirkeStatusBadgeVariant(status: string): MemoryBadgeVariant {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return "success";
    case "pruned":
    case "no-go":
    case "failed":
    case "closed":
      return "error";
    case "escalated":
    case "parked":
      return "warning";
    case "running":
    case "open":
      return "info";
    default:
      return "secondary";
  }
}

export function problemStatusBadgeVariant(status: string | null): MemoryBadgeVariant {
  if (status === "open") return "error";
  if (status === "resolved" || status === "closed") return "success";
  return "secondary";
}

/** An observed attempt is green when every check passed and red when none did. */
export function attemptBadgeVariant(attempt: KiokuAttempt): MemoryBadgeVariant {
  const state = memoryAttemptState(attempt);
  if (state === "pending") return "warning";
  const observation = attempt.observation;
  if (observation === null || observation.passed === null || observation.total === null) {
    return "secondary";
  }
  if (observation.total > 0 && observation.passed >= observation.total) return "success";
  return observation.passed === 0 ? "error" : "info";
}

export function attemptPassRatio(attempt: KiokuAttempt): string | null {
  const observation = attempt.observation;
  if (observation === null || observation.passed === null || observation.total === null) {
    return null;
  }
  return `${observation.passed}/${observation.total}`;
}

/** Score values are free-form JSON (`{"B":{"failing":0}}`), so show non-numbers as JSON. */
export function formatScores(scores: Readonly<Record<string, unknown>> | null): string {
  if (scores === null) return "-";
  const entries = Object.entries(scores);
  if (entries.length === 0) return "-";
  return entries
    .map(([key, value]) => `${key}: ${typeof value === "number" ? value : JSON.stringify(value)}`)
    .join(" · ");
}

export function keyedLines(
  prefix: string,
  items: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly text: string }> {
  const counts = new Map<string, number>();
  return items.map((text) => {
    const seen = (counts.get(text) ?? 0) + 1;
    counts.set(text, seen);
    return { key: `${prefix}:${text}:${seen}`, text };
  });
}

export function parseRequiredCount(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function splitCommaList(raw: string): ReadonlyArray<string> {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}
