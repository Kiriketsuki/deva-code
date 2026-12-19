/**
 * Maps the Python kioku raw state (snake_case, as stored in `st_*`) plus the Deva overlay to the
 * contract objects that the services return. Both the full fold and the `kioku.db` fast read
 * feed this one mapper, so they cannot drift.
 */
import {
  SIRKE_AXIS_LABELS,
  type KiokuAttempt,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactType,
  type KiokuProblem,
  type SirkeAxis,
  type SirkeAxisOrEmpty,
  type SirkeDepth,
  type SirkeLoop,
  type SirkeRecord,
  type SirkeRecordKind,
  type SirkeSpokeSummary,
  type SirkeStatus,
} from "@deva/contracts";

import {
  compareKeys,
  factLinkKey,
  resolveAlias,
  type RawAttempt,
  type RawFact,
  type RawFactLink,
  type RawProblem,
  type RawSirkeLoop,
  type RawSirkeRecord,
} from "./kiokuFold.ts";
import type { KiokuMetaOverlay } from "./kiokuMeta.ts";

export { factLinkKey, resolveAlias as resolveProblemAlias };

/** The raw tables. `RawKiokuState` and a `kioku.db` read both fit this shape. */
export interface RawKiokuView {
  readonly facts: ReadonlyMap<string, RawFact>;
  readonly problems: ReadonlyMap<string, RawProblem>;
  readonly attempts: ReadonlyMap<string, RawAttempt>;
  readonly factLinks: ReadonlyMap<string, RawFactLink>;
  readonly sirkeLoops: ReadonlyMap<string, RawSirkeLoop>;
  readonly sirkeRecords: ReadonlyMap<string, RawSirkeRecord>;
  readonly aliases: ReadonlyMap<string, string>;
  /** The lines of the `anomalies` table. */
  readonly anomalies: ReadonlyArray<string>;
  readonly broken: ReadonlyArray<string>;
}

export interface FoldedKiokuState {
  readonly facts: Map<string, KiokuFact>;
  readonly factLinks: Map<string, KiokuFactLink>;
  readonly problems: Map<string, KiokuProblem>;
  readonly attempts: Map<string, KiokuAttempt>;
  readonly sirkeLoops: Map<string, SirkeLoop>;
  readonly sirkeRecords: Map<string, SirkeRecord>;
  readonly aliases: Map<string, string>;
  /** Stored anomalies plus the Deva-only Sirke checks. */
  readonly anomalies: ReadonlyArray<string>;
  readonly broken: ReadonlyArray<string>;
}

const byCreatedThenId = (a: RawSirkeRecord, b: RawSirkeRecord): number =>
  compareKeys(a.created, b.created) || compareKeys(a.id, b.id);

function mapFact(fact: RawFact, overlay: KiokuMetaOverlay): KiokuFact {
  const decisionTs = overlay.decisionFacts.get(fact.id);
  // An active fact is a decision only while its latest put is the one Deva marked.
  // A later put from Python resets it. A retire moves `updated` past the put, so use >=.
  const isDecision =
    fact.type === "project" &&
    decisionTs !== undefined &&
    (fact.retired ? fact.updated >= decisionTs : fact.updated === decisionTs);
  const type: KiokuFactType = isDecision ? "decision" : (fact.type as KiokuFactType);
  return {
    id: fact.id,
    type,
    name: fact.name,
    description: fact.description,
    body: fact.body,
    account: fact.account,
    repo: fact.repo,
    status: fact.retired ? "retired" : "active",
    retired: fact.retired,
    actor: fact.actor,
    created: fact.created,
    updated: fact.updated,
    ...(fact.source !== null ? { source: fact.source } : {}),
  };
}

function mapProblem(problem: RawProblem): KiokuProblem {
  return {
    id: problem.id,
    name: problem.name,
    slug: problem.slug,
    notes: problem.notes,
    domain: problem.domain,
    openedRound: problem.opened_round,
    account: problem.account,
    repo: problem.repo,
    status: problem.status,
    statusReason: problem.status_reason,
    cites: problem.cites,
    actor: problem.actor,
    created: problem.created,
    updated: problem.updated,
    ...(problem.source !== null ? { source: problem.source } : {}),
  };
}

function mapAttempt(attempt: RawAttempt, aliases: ReadonlyMap<string, string>): KiokuAttempt {
  const observation = attempt.observation;
  return {
    id: attempt.id,
    problem: resolveAlias(aliases, attempt.problem),
    author: attempt.author,
    round: attempt.round,
    sample: attempt.sample,
    accepted: Boolean(attempt.accepted),
    backfilled: Boolean(attempt.backfilled),
    what: attempt.what,
    files: [...attempt.files],
    predicted: [...attempt.predicted],
    domain: attempt.domain,
    axis: attempt.axis as SirkeAxisOrEmpty,
    assumption: attempt.assumption,
    account: attempt.account,
    repo: attempt.repo,
    status: attempt.backfilled ? "backfilled" : observation !== null ? "observed" : "pending",
    created: attempt.created,
    observation:
      observation === null
        ? null
        : {
            judge: observation.judge,
            evidence: observation.evidence,
            fixed: [...observation.fixed],
            missed: [...observation.missed],
            passed: observation.passed,
            total: observation.total,
            ts: observation.ts,
            eid: observation.eid,
          },
  };
}

function mapFactLink(link: RawFactLink): KiokuFactLink {
  return {
    fromId: link.from_id,
    toId: link.to_id,
    edgeType: link.edge_type as KiokuFactLink["edgeType"],
    note: link.note,
    weight: link.weight,
    account: link.account,
    repo: link.repo,
    actor: link.actor,
    created: link.created,
    updated: link.updated,
  };
}

function mapRecord(
  record: RawSirkeRecord,
  loop: RawSirkeLoop | undefined,
  overlay: KiokuMetaOverlay,
): SirkeRecord {
  const meta = overlay.recordMeta.get(record.id);
  return {
    id: record.id,
    sirkeId: record.sirke_id,
    parentRecordId: record.parent_record_id,
    kind: record.kind as SirkeRecordKind,
    depth: record.depth as SirkeDepth,
    axis: record.axis as SirkeAxisOrEmpty,
    status: record.status as SirkeStatus,
    author: record.author,
    summary: record.summary,
    findings: [...record.findings],
    evidence: [...record.evidence],
    assumption: record.assumption === "" ? null : record.assumption,
    scores: record.scores === null ? null : { ...record.scores },
    problemId: record.problem_id,
    attemptId: record.attempt_id,
    legacyId: record.legacy_id === "" ? null : record.legacy_id,
    account: record.account,
    repo: record.repo,
    at: record.created,
    // Python records carry no event ID, so the record ID is the stable tie-breaker.
    eid: "",
    branch: meta?.branch ?? null,
    threadId: meta?.threadId ?? (loop ? (overlay.loopThreads.get(loop.id) ?? null) : null),
  };
}

function axesByDepth(loop: RawSirkeLoop): Record<string, Array<SirkeAxis>> {
  const merged: Record<string, Set<SirkeAxis>> = {};
  for (const [bucket, axes] of Object.entries(loop.used_axes)) {
    const depth = bucket.split("|")[1] ?? "0";
    const set = (merged[depth] ??= new Set());
    for (const axis of axes) set.add(axis as SirkeAxis);
  }
  const result: Record<string, Array<SirkeAxis>> = {};
  for (const [depth, set] of Object.entries(merged)) result[depth] = [...set].toSorted();
  return result;
}

function formatStatusLine(loop: SirkeLoop): string {
  const axes = loop.axesUsedByDepth[String(loop.depth)] ?? [];
  const axisSummary =
    axes.length > 0
      ? ` axes=${axes.map((axis) => `${axis}:${SIRKE_AXIS_LABELS[axis]}`).join(",")}`
      : "";
  const winner = loop.winnerRecordId ? ` winner=${loop.winnerRecordId}` : "";
  const escalated = loop.escalated ? " escalated" : "";
  return `Sirke ${loop.sirkeId} [${loop.status}] d=${loop.depth}/${loop.maxDepth} spokes=${loop.spokes.length}/${loop.budget}${axisSummary}${winner}${escalated}`;
}

function mapLoop(
  loop: RawSirkeLoop,
  records: ReadonlyArray<RawSirkeRecord>,
  overlay: KiokuMetaOverlay,
): SirkeLoop {
  const spokes: Array<SirkeSpokeSummary> = records
    .filter((record) => record.kind === "spoke")
    .map((record) => {
      const meta = overlay.recordMeta.get(record.id);
      return {
        id: record.id,
        depth: record.depth as SirkeDepth,
        axis: record.axis as SirkeAxisOrEmpty,
        // Python never rewrites a spoke record. The loop names the winner.
        status: (loop.winner_record_id === record.id ? "winner" : record.status) as SirkeStatus,
        author: record.author,
        summary: record.summary,
        branch: meta?.branch ?? null,
        threadId: meta?.threadId ?? overlay.loopThreads.get(loop.id) ?? null,
      };
    });
  const lastReview = records.findLast(
    (record) => record.kind === "verdict" || record.kind === "circle",
  );
  const settled = loop.status === "go" || loop.status === "closed";
  const base = {
    sirkeId: loop.id,
    title: loop.title,
    slug: loop.slug,
    status: loop.status as SirkeStatus,
    depth: loop.max_depth_seen as SirkeDepth,
    maxDepth: loop.max_depth as SirkeDepth,
    budget: loop.budget,
    author: loop.author,
    summary: loop.summary,
    account: loop.account,
    repo: loop.repo,
    problemId: loop.problem_id,
    attemptId: loop.attempt_id,
    winnerRecordId: loop.winner_record_id,
    bestRecordId: loop.best_record_id,
    openFindings:
      settled || lastReview === undefined || lastReview.status === "go"
        ? []
        : [...lastReview.findings],
    axesUsedByDepth: axesByDepth(loop),
    spokes,
    escalated: records.some((record) => record.kind === "escalation"),
    created: loop.created,
    updated: loop.updated,
    threadId: overlay.loopThreads.get(loop.id) ?? null,
  };
  return { ...base, statusLine: formatStatusLine({ ...base, statusLine: "" }) };
}

/**
 * Deva checks that Python kioku does not make. They only produce anomaly lines. They never skip a
 * record, because skipping would make the stored rows differ from a Python rebuild.
 */
function sirkeAnomalies(
  loops: ReadonlyMap<string, RawSirkeLoop>,
  recordsByLoop: ReadonlyMap<string, ReadonlyArray<RawSirkeRecord>>,
): Array<string> {
  const found: Array<string> = [];
  for (const loop of loops.values()) {
    const seen = new Set<string>();
    for (const record of recordsByLoop.get(loop.id) ?? []) {
      if (record.axis === "" || (record.kind !== "spoke" && record.kind !== "idea")) continue;
      const key = `${record.depth}|${record.axis}`;
      if (seen.has(key)) {
        found.push(
          `${record.id}: sirke ${loop.id} reuses axis ${record.axis} at depth ${record.depth}`,
        );
      }
      seen.add(key);
    }
    if (loop.spoke_count > loop.budget) {
      found.push(`${loop.id}: sirke loop has ${loop.spoke_count} spokes, budget ${loop.budget}`);
    }
  }
  return found;
}

export function toFoldedState(raw: RawKiokuView, overlay: KiokuMetaOverlay): FoldedKiokuState {
  const recordsByLoop = new Map<string, Array<RawSirkeRecord>>();
  for (const record of [...raw.sirkeRecords.values()].toSorted(byCreatedThenId)) {
    const list = recordsByLoop.get(record.sirke_id);
    if (list) list.push(record);
    else recordsByLoop.set(record.sirke_id, [record]);
  }

  const facts = new Map<string, KiokuFact>();
  for (const fact of raw.facts.values()) facts.set(fact.id, mapFact(fact, overlay));
  const problems = new Map<string, KiokuProblem>();
  for (const problem of raw.problems.values()) problems.set(problem.id, mapProblem(problem));
  const attempts = new Map<string, KiokuAttempt>();
  for (const attempt of raw.attempts.values()) {
    attempts.set(attempt.id, mapAttempt(attempt, raw.aliases));
  }
  const factLinks = new Map<string, KiokuFactLink>();
  for (const link of raw.factLinks.values()) {
    factLinks.set(factLinkKey(link.from_id, link.to_id, link.edge_type), mapFactLink(link));
  }
  const sirkeLoops = new Map<string, SirkeLoop>();
  for (const loop of raw.sirkeLoops.values()) {
    sirkeLoops.set(loop.id, mapLoop(loop, recordsByLoop.get(loop.id) ?? [], overlay));
  }
  const sirkeRecords = new Map<string, SirkeRecord>();
  for (const record of raw.sirkeRecords.values()) {
    sirkeRecords.set(record.id, mapRecord(record, raw.sirkeLoops.get(record.sirke_id), overlay));
  }

  return {
    facts,
    factLinks,
    problems,
    attempts,
    sirkeLoops,
    sirkeRecords,
    aliases: new Map(raw.aliases),
    anomalies: [...raw.anomalies, ...sirkeAnomalies(raw.sirkeLoops, recordsByLoop)].toSorted(
      compareKeys,
    ),
    broken: [...raw.broken],
  };
}
