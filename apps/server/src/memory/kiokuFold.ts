/**
 * Port of the Python kioku `fold.py`. This is the only fold. It keeps the state shape that Python
 * writes to the `st_*` tables, so both writers produce the same rows. Events apply in (ts, eid)
 * order. An event that names a record that does not exist yet waits in `orphans`.
 */
import type { KiokuSourceRef } from "@deva/contracts";

import type {
  AttemptAddEvent,
  AttemptObserveEvent,
  FactLinkEvent,
  FactPutEvent,
  FactRetireEvent,
  FactUnlinkEvent,
  KiokuEvent,
  ProblemCiteEvent,
  ProblemCloseEvent,
  ProblemMergeEvent,
  ProblemOpenEvent,
  SirkeCompareEvent,
  SirkeDecideEvent,
  SirkeEscalateEvent,
  SirkeOpenEvent,
  SirkeSpokeEvent,
  SirkeVerdictEvent,
} from "./kiokuEvents.ts";
import {
  factLinkRefusal,
  observationRefusal,
  sirkeAxisRefusal,
  sirkeEvidenceRefusal,
  sirkeScoresRefusal,
  sirkeVerdictRefusal,
} from "./kiokuGate.ts";

export interface RawFact {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly description: string;
  readonly body: string;
  readonly source: KiokuSourceRef | null;
  readonly account: string;
  readonly repo: string;
  readonly created: string;
  readonly updated: string;
  readonly retired: string | null;
  readonly actor: string;
}

export interface RawProblem {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly notes: string;
  readonly domain: string;
  readonly opened_round: string;
  readonly source: KiokuSourceRef | null;
  readonly account: string;
  readonly repo: string;
  readonly status: "open" | "closed" | "merged";
  readonly status_reason: string;
  readonly created: string;
  readonly updated: string;
  readonly cites: number;
  readonly actor: string;
}

export interface RawObservation {
  readonly judge: string;
  readonly evidence: string;
  readonly fixed: ReadonlyArray<string>;
  readonly missed: ReadonlyArray<string>;
  readonly passed: number;
  readonly total: number;
  readonly ts: string;
  readonly eid: string;
}

export interface RawAttempt {
  readonly id: string;
  readonly problem: string;
  readonly author: string;
  readonly round: string;
  readonly sample: string;
  readonly accepted: boolean;
  readonly backfilled: boolean;
  readonly what: string;
  readonly files: ReadonlyArray<string>;
  readonly predicted: ReadonlyArray<string>;
  readonly domain: string;
  readonly axis: string;
  readonly assumption: string;
  readonly account: string;
  readonly repo: string;
  readonly created: string;
  readonly observation: RawObservation | null;
}

export interface RawFactLink {
  readonly from_id: string;
  readonly to_id: string;
  readonly edge_type: string;
  readonly note: string;
  readonly weight: number;
  readonly account: string;
  readonly repo: string;
  readonly actor: string;
  readonly created: string;
  readonly updated: string;
}

export interface RawSirkeLoop {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: string;
  readonly account: string;
  readonly repo: string;
  readonly author: string;
  readonly summary: string;
  readonly problem_id: string | null;
  readonly attempt_id: string | null;
  readonly max_depth: number;
  readonly max_depth_seen: number;
  readonly budget: number;
  readonly spoke_count: number;
  readonly record_count: number;
  readonly winner_record_id: string | null;
  readonly best_record_id: string | null;
  readonly legacy_id: string;
  readonly used_axes: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly created: string;
  readonly updated: string;
}

export interface RawSirkeRecord {
  readonly id: string;
  readonly sirke_id: string;
  readonly parent_record_id: string | null;
  readonly op: string;
  readonly kind: string;
  readonly depth: number;
  readonly axis: string;
  readonly status: string;
  readonly author: string;
  readonly summary: string;
  readonly findings: ReadonlyArray<string>;
  readonly evidence: ReadonlyArray<string>;
  readonly assumption: string;
  readonly scores: Readonly<Record<string, unknown>> | null;
  readonly problem_id: string | null;
  readonly attempt_id: string | null;
  readonly winner_record_id: string | null;
  readonly best_record_id: string | null;
  readonly legacy_id: string;
  readonly account: string;
  readonly repo: string;
  readonly created: string;
}

export interface RawKiokuState {
  readonly facts: Map<string, RawFact>;
  readonly problems: Map<string, RawProblem>;
  readonly attempts: Map<string, RawAttempt>;
  readonly factLinks: Map<string, RawFactLink>;
  readonly sirkeLoops: Map<string, RawSirkeLoop>;
  readonly sirkeRecords: Map<string, RawSirkeRecord>;
  readonly aliases: Map<string, string>;
  readonly anomalies: Array<string>;
  readonly orphans: Map<string, Array<KiokuEvent>>;
  readonly seen: Set<string>;
  readonly broken: Array<string>;
  lastKey: string;
}

/** Statuses that a later verdict must not overwrite. Same set as Python. */
const SIRKE_TERMINAL_STATUSES = new Set(["winner", "merged-in", "closed", "escalated", "parked"]);

function createRawState(broken: ReadonlyArray<string> = []): RawKiokuState {
  return {
    facts: new Map(),
    problems: new Map(),
    attempts: new Map(),
    factLinks: new Map(),
    sirkeLoops: new Map(),
    sirkeRecords: new Map(),
    aliases: new Map(),
    anomalies: [],
    orphans: new Map(),
    seen: new Set(),
    broken: [...broken],
    lastKey: "",
  };
}

function eventKey(event: { readonly ts: string; readonly eid: string }): string {
  return `${event.ts} ${event.eid}`;
}

/** Compare by code point, as Python does. `localeCompare` depends on the host locale. */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function factLinkKey(fromId: string, toId: string, edgeType: string): string {
  return `${fromId}|${toId}|${edgeType}`;
}

export function resolveAlias(aliases: ReadonlyMap<string, string>, problemId: string): string {
  const visited = new Set<string>();
  let current = problemId;
  while (aliases.has(current) && !visited.has(current)) {
    visited.add(current);
    current = aliases.get(current)!;
  }
  return current;
}

function findProblem(state: RawKiokuState, ident: string): RawProblem | undefined {
  return state.problems.get(resolveAlias(state.aliases, ident));
}

function nodeExists(state: RawKiokuState, ident: string): string | null {
  if (state.facts.has(ident)) return ident;
  if (findProblem(state, ident) !== undefined) return resolveAlias(state.aliases, ident);
  return null;
}

function updateProblem(
  state: RawKiokuState,
  problemId: string,
  changes: Partial<RawProblem>,
): void {
  state.problems.set(problemId, { ...state.problems.get(problemId)!, ...changes });
}

type Missing = string | null;

function factPut(state: RawKiokuState, e: FactPutEvent): Missing {
  const old = state.facts.get(e.id);
  state.facts.set(e.id, {
    id: e.id,
    type: e.type,
    name: e.name,
    description: e.description ?? "",
    body: e.body,
    source: e.source ?? null,
    account: e.account,
    repo: e.repo,
    created: old ? old.created : e.ts,
    updated: e.ts,
    retired: null,
    actor: e.actor,
  });
  return null;
}

function factRetire(state: RawKiokuState, e: FactRetireEvent): Missing {
  const fact = state.facts.get(e.id);
  if (fact === undefined) return e.id;
  state.facts.set(e.id, { ...fact, retired: e.reason, updated: e.ts });
  return null;
}

function factLink(state: RawKiokuState, e: FactLinkEvent): Missing {
  const src = nodeExists(state, e.from_id);
  if (src === null) return e.from_id;
  const dst = nodeExists(state, e.to_id);
  if (dst === null) return e.to_id;
  const reason = factLinkRefusal(src, dst);
  if (reason !== null) {
    state.anomalies.push(`${e.eid}: fact.link refused, ${reason}`);
    return null;
  }
  const key = factLinkKey(src, dst, e.edge_type);
  const old = state.factLinks.get(key);
  state.factLinks.set(key, {
    from_id: src,
    to_id: dst,
    edge_type: e.edge_type,
    note: e.note ?? "",
    weight: e.weight ?? 1.0,
    account: e.account,
    repo: e.repo,
    actor: e.actor,
    created: old ? old.created : e.ts,
    updated: e.ts,
  });
  return null;
}

function factUnlink(state: RawKiokuState, e: FactUnlinkEvent): Missing {
  const src = nodeExists(state, e.from_id);
  if (src === null) return e.from_id;
  const dst = nodeExists(state, e.to_id);
  if (dst === null) return e.to_id;
  state.factLinks.delete(factLinkKey(src, dst, e.edge_type));
  return null;
}

function problemOpen(state: RawKiokuState, e: ProblemOpenEvent): Missing {
  if (state.problems.has(e.id)) {
    state.anomalies.push(`${e.eid}: problem ${e.id} opened twice`);
    return null;
  }
  state.problems.set(e.id, {
    id: e.id,
    name: e.name,
    slug: e.slug ?? "",
    notes: e.notes ?? "",
    domain: e.domain ?? "",
    opened_round: e.opened_round,
    source: e.source ?? null,
    account: e.account,
    repo: e.repo,
    status: "open",
    status_reason: "",
    created: e.ts,
    updated: e.ts,
    cites: 0,
    actor: e.actor,
  });
  return null;
}

function problemCite(state: RawKiokuState, e: ProblemCiteEvent): Missing {
  const problem = findProblem(state, e.problem);
  if (problem === undefined) return e.problem;
  updateProblem(state, problem.id, { cites: problem.cites + 1 });
  return null;
}

function problemClose(state: RawKiokuState, e: ProblemCloseEvent): Missing {
  const problem = findProblem(state, e.problem);
  if (problem === undefined) return e.problem;
  updateProblem(state, problem.id, { status: "closed", status_reason: e.reason, updated: e.ts });
  return null;
}

function repointProblemRefs(state: RawKiokuState): void {
  // The loop edits the map. A snapshot keeps the visit order and values that Python's list() gives.
  for (const [key, link] of Array.from(state.factLinks.entries())) {
    const newSrc = resolveAlias(state.aliases, link.from_id);
    const newDst = resolveAlias(state.aliases, link.to_id);
    if (newSrc === link.from_id && newDst === link.to_id) continue;
    state.factLinks.delete(key);
    if (newSrc === newDst) continue;
    const newKey = factLinkKey(newSrc, newDst, link.edge_type);
    const existing = state.factLinks.get(newKey);
    if (existing === undefined || link.updated > existing.updated) {
      const created = existing
        ? existing.created < link.created
          ? existing.created
          : link.created
        : link.created;
      state.factLinks.set(newKey, { ...link, from_id: newSrc, to_id: newDst, created });
    } else if (link.created < existing.created) {
      state.factLinks.set(newKey, { ...existing, created: link.created });
    }
  }
  for (const [id, loop] of state.sirkeLoops.entries()) {
    const pid = loop.problem_id;
    if (pid && resolveAlias(state.aliases, pid) !== pid) {
      state.sirkeLoops.set(id, { ...loop, problem_id: resolveAlias(state.aliases, pid) });
    }
  }
  for (const [id, record] of state.sirkeRecords.entries()) {
    const pid = record.problem_id;
    if (pid && resolveAlias(state.aliases, pid) !== pid) {
      state.sirkeRecords.set(id, { ...record, problem_id: resolveAlias(state.aliases, pid) });
    }
  }
}

function problemMerge(state: RawKiokuState, e: ProblemMergeEvent): Missing {
  for (const ident of [e.from, e.into]) {
    if (findProblem(state, ident) === undefined) return ident;
  }
  const source = resolveAlias(state.aliases, e.from);
  const target = resolveAlias(state.aliases, e.into);
  if (source === target) {
    state.anomalies.push(`${e.eid}: merge of ${e.from} into itself`);
    return null;
  }
  state.aliases.set(source, target);
  updateProblem(state, source, { status: "merged", status_reason: target, updated: e.ts });
  repointProblemRefs(state);
  return null;
}

function attemptAdd(state: RawKiokuState, e: AttemptAddEvent): Missing {
  if (findProblem(state, e.problem) === undefined) return e.problem;
  if (state.attempts.has(e.id)) {
    state.anomalies.push(`${e.eid}: attempt ${e.id} added twice`);
    return null;
  }
  state.attempts.set(e.id, {
    id: e.id,
    // Python keeps the problem as written. Readers resolve the alias.
    problem: e.problem,
    author: e.author,
    round: e.round,
    sample: e.sample ?? "",
    accepted: e.accepted,
    backfilled: e.backfilled,
    what: e.what,
    files: [...e.files],
    predicted: [...e.predicted],
    domain: e.domain,
    axis: e.axis ?? "",
    assumption: e.assumption ?? "",
    account: e.account,
    repo: e.repo,
    created: e.ts,
    observation: null,
  });
  return null;
}

function attemptObserve(state: RawKiokuState, e: AttemptObserveEvent): Missing {
  const attempt = state.attempts.get(e.attempt);
  if (attempt === undefined) return e.attempt;
  const reason = observationRefusal(attempt.author, e.judge, e.evidence);
  if (reason !== null) {
    state.anomalies.push(`${e.eid}: observation of ${e.attempt} refused, ${reason}`);
    return null;
  }
  const old = attempt.observation;
  if (old !== null) {
    const oldKey = eventKey(old);
    const newKey = eventKey(e);
    const loser = (oldKey > newKey ? oldKey : newKey).split(" ", 2)[1]!;
    state.anomalies.push(`${loser}: second observation of ${e.attempt}, ignored`);
    if (oldKey < newKey) return null;
  }
  state.attempts.set(e.attempt, {
    ...attempt,
    observation: {
      judge: e.judge,
      evidence: e.evidence,
      fixed: [...e.fixed],
      missed: [...e.missed],
      passed: e.passed,
      total: e.total,
      ts: e.ts,
      eid: e.eid,
    },
  });
  return null;
}

/** The fields that every Sirke child event shares. */
interface SirkeChildView {
  readonly op: string;
  readonly eid: string;
  readonly ts: string;
  readonly account: string;
  readonly repo: string;
  readonly id: string;
  readonly sirke_id: string;
  readonly depth: number;
  readonly author: string;
  readonly summary: string;
  readonly parent_record_id?: string | undefined;
  readonly problem_id?: string | undefined;
  readonly attempt_id?: string | undefined;
  readonly winner_record_id?: string | undefined;
  readonly best_record_id?: string | undefined;
  readonly findings?: ReadonlyArray<string> | undefined;
  readonly evidence?: ReadonlyArray<string> | undefined;
  readonly assumption?: string | undefined;
  readonly legacy_id?: string | undefined;
}

type LinkCheck =
  | { readonly missing: string; readonly resolvedProblemId: null }
  | { readonly missing: null; readonly resolvedProblemId: string | null };

function checkSirkeLinks(
  state: RawKiokuState,
  e: { readonly problem_id?: string | undefined; readonly attempt_id?: string | undefined },
): LinkCheck {
  let resolved: string | null = null;
  if (e.problem_id !== undefined) {
    if (findProblem(state, e.problem_id) === undefined) {
      return { missing: e.problem_id, resolvedProblemId: null };
    }
    resolved = resolveAlias(state.aliases, e.problem_id);
  }
  if (e.attempt_id !== undefined && !state.attempts.has(e.attempt_id)) {
    return { missing: e.attempt_id, resolvedProblemId: null };
  }
  return { missing: null, resolvedProblemId: resolved };
}

function sirkeOpen(state: RawKiokuState, e: SirkeOpenEvent): Missing {
  const sid = e.sirke_id;
  if (state.sirkeLoops.has(sid)) {
    state.anomalies.push(`${e.eid}: sirke loop ${sid} opened twice`);
    return null;
  }
  const links = checkSirkeLinks(state, e);
  if (links.missing !== null) return links.missing;
  const depth = e.depth ?? 0;
  const maxDepth = e.max_depth ?? 3;
  if (depth > maxDepth) {
    state.anomalies.push(`${e.eid}: sirke.open depth ${depth} exceeds max_depth ${maxDepth}`);
    return null;
  }
  const status = e.status ?? "open";
  state.sirkeLoops.set(sid, {
    id: sid,
    slug: e.slug ?? "",
    title: e.title,
    status,
    account: e.account,
    repo: e.repo,
    author: e.author,
    summary: e.summary,
    problem_id: links.resolvedProblemId,
    attempt_id: e.attempt_id ?? null,
    max_depth: maxDepth,
    max_depth_seen: depth,
    budget: e.budget ?? 6,
    spoke_count: 0,
    record_count: 1,
    winner_record_id: null,
    best_record_id: null,
    legacy_id: e.legacy_id ?? "",
    used_axes: {},
    created: e.ts,
    updated: e.ts,
  });
  state.sirkeRecords.set(sid, {
    id: sid,
    sirke_id: sid,
    parent_record_id: null,
    op: e.op,
    kind: "circle",
    depth,
    axis: "",
    status,
    author: e.author,
    summary: e.summary,
    findings: [...(e.findings ?? [])],
    evidence: [...(e.evidence ?? [])],
    assumption: e.assumption ?? "",
    scores: null,
    problem_id: links.resolvedProblemId,
    attempt_id: e.attempt_id ?? null,
    winner_record_id: null,
    best_record_id: null,
    legacy_id: e.legacy_id ?? "",
    account: e.account,
    repo: e.repo,
    created: e.ts,
  });
  return null;
}

type ChildSetup =
  | { readonly kind: "missing"; readonly missing: string }
  | { readonly kind: "skip" }
  | {
      readonly kind: "ok";
      readonly loop: RawSirkeLoop;
      readonly parentId: string;
      readonly resolvedProblemId: string | null;
    };

function childSetup(state: RawKiokuState, e: SirkeChildView): ChildSetup {
  const sid = e.sirke_id;
  const loop = state.sirkeLoops.get(sid);
  if (loop === undefined) return { kind: "missing", missing: sid };
  const parentId = e.parent_record_id || sid;
  const parent = state.sirkeRecords.get(parentId);
  if (parent === undefined) return { kind: "missing", missing: parentId };
  if (parent.sirke_id !== sid) {
    state.anomalies.push(
      `${e.eid}: ${e.op} parent ${parentId} belongs to loop ${parent.sirke_id}, not ${sid}`,
    );
    return { kind: "skip" };
  }
  if (state.sirkeRecords.has(e.id)) {
    state.anomalies.push(`${e.eid}: sirke record ${e.id} added twice`);
    return { kind: "skip" };
  }
  const links = checkSirkeLinks(state, e);
  if (links.missing !== null) return { kind: "missing", missing: links.missing };
  const refs: ReadonlyArray<readonly [string, string | undefined]> = [
    ["winner_record_id", e.winner_record_id],
    ["best_record_id", e.best_record_id],
  ];
  for (const [refKey, refId] of refs) {
    if (refId === undefined) continue;
    const refRecord = state.sirkeRecords.get(refId);
    if (refRecord === undefined) return { kind: "missing", missing: refId };
    if (refRecord.sirke_id !== sid) {
      state.anomalies.push(
        `${e.eid}: ${e.op} ${refKey} ${refId} belongs to loop ${refRecord.sirke_id}, not ${sid}`,
      );
      return { kind: "skip" };
    }
  }
  if (e.depth > loop.max_depth) {
    state.anomalies.push(
      `${e.eid}: ${e.op} depth ${e.depth} exceeds loop max_depth ${loop.max_depth}`,
    );
    return { kind: "skip" };
  }
  return { kind: "ok", loop, parentId, resolvedProblemId: links.resolvedProblemId };
}

interface AppendOptions {
  readonly kind: string;
  readonly axis?: string;
  readonly status: string;
  readonly scores?: Readonly<Record<string, unknown>> | null;
  readonly loopUpdates?: Partial<RawSirkeLoop>;
}

function appendSirkeRecord(
  state: RawKiokuState,
  e: SirkeChildView,
  setup: Extract<ChildSetup, { kind: "ok" }>,
  options: AppendOptions,
): void {
  const { loop, parentId, resolvedProblemId } = setup;
  state.sirkeRecords.set(e.id, {
    id: e.id,
    sirke_id: e.sirke_id,
    parent_record_id: parentId,
    op: e.op,
    kind: options.kind,
    depth: e.depth,
    axis: options.axis ?? "",
    status: options.status,
    author: e.author,
    summary: e.summary,
    findings: [...(e.findings ?? [])],
    evidence: [...(e.evidence ?? [])],
    assumption: e.assumption ?? "",
    scores: options.scores ?? null,
    problem_id: resolvedProblemId,
    attempt_id: e.attempt_id ?? null,
    winner_record_id: e.winner_record_id ?? null,
    best_record_id: e.best_record_id ?? null,
    legacy_id: e.legacy_id ?? "",
    account: e.account,
    repo: e.repo,
    created: e.ts,
  });
  state.sirkeLoops.set(e.sirke_id, {
    ...loop,
    max_depth_seen: Math.max(loop.max_depth_seen, e.depth),
    record_count: loop.record_count + 1,
    updated: e.ts,
    ...options.loopUpdates,
  });
}

function sirkeVerdict(state: RawKiokuState, e: SirkeVerdictEvent): Missing {
  const setup = childSetup(state, e);
  if (setup.kind === "missing") return setup.missing;
  if (setup.kind === "skip") return null;
  const attemptAuthor =
    e.attempt_id !== undefined ? (state.attempts.get(e.attempt_id)?.author ?? null) : null;
  const reason = sirkeVerdictRefusal(e.author, e.evidence, attemptAuthor);
  if (reason !== null) {
    state.anomalies.push(`${e.eid}: sirke.verdict refused, ${reason}`);
    return null;
  }
  appendSirkeRecord(state, e, setup, {
    kind: "verdict",
    status: e.status,
    loopUpdates: SIRKE_TERMINAL_STATUSES.has(setup.loop.status) ? {} : { status: e.status },
  });
  return null;
}

function sirkeSpoke(state: RawKiokuState, e: SirkeSpokeEvent): Missing {
  const setup = childSetup(state, e);
  if (setup.kind === "missing") return setup.missing;
  if (setup.kind === "skip") return null;
  const kind = e.kind ?? "spoke";
  const axis = e.axis;
  const bucket = `${setup.parentId}|${e.depth}|${kind}`;
  const siblings = setup.loop.used_axes[bucket] ?? [];
  const reason = sirkeAxisRefusal(kind, e.depth, axis, siblings);
  if (reason !== null) {
    state.anomalies.push(`${e.eid}: sirke.spoke refused, ${reason}`);
    return null;
  }
  const usedAxes = axis ? { ...setup.loop.used_axes, [bucket]: [...siblings, axis] } : undefined;
  appendSirkeRecord(state, e, setup, {
    kind,
    axis,
    status: e.status,
    loopUpdates: {
      ...(usedAxes !== undefined ? { used_axes: usedAxes } : {}),
      ...(kind === "spoke" ? { spoke_count: setup.loop.spoke_count + 1 } : {}),
      ...(setup.loop.status === "open" || setup.loop.status === "no-go"
        ? { status: "running" }
        : {}),
    },
  });
  return null;
}

function sirkeCompare(state: RawKiokuState, e: SirkeCompareEvent): Missing {
  const setup = childSetup(state, e);
  if (setup.kind === "missing") return setup.missing;
  if (setup.kind === "skip") return null;
  const evidenceError = sirkeEvidenceRefusal(e.evidence);
  if (evidenceError !== null) {
    state.anomalies.push(`${e.eid}: sirke.compare refused, ${evidenceError}`);
    return null;
  }
  const scoresError = sirkeScoresRefusal(e.scores);
  if (scoresError !== null) {
    state.anomalies.push(`${e.eid}: sirke.compare refused, ${scoresError}`);
    return null;
  }
  appendSirkeRecord(state, e, setup, {
    kind: "comparison",
    status: e.status ?? "closed",
    scores: e.scores,
  });
  return null;
}

function sirkeDecide(state: RawKiokuState, e: SirkeDecideEvent): Missing {
  const setup = childSetup(state, e);
  if (setup.kind === "missing") return setup.missing;
  if (setup.kind === "skip") return null;
  const evidenceError = sirkeEvidenceRefusal(e.evidence);
  if (evidenceError !== null) {
    state.anomalies.push(`${e.eid}: sirke.decide refused, ${evidenceError}`);
    return null;
  }
  // A branch-level "pruned" decision does not overwrite the loop status.
  appendSirkeRecord(state, e, setup, {
    kind: "decision",
    status: e.status,
    scores: e.scores ?? null,
    loopUpdates: {
      ...(e.status !== "pruned" ? { status: e.status } : {}),
      ...(e.winner_record_id ? { winner_record_id: e.winner_record_id } : {}),
    },
  });
  return null;
}

function sirkeEscalate(state: RawKiokuState, e: SirkeEscalateEvent): Missing {
  const setup = childSetup(state, e);
  if (setup.kind === "missing") return setup.missing;
  if (setup.kind === "skip") return null;
  const evidenceError = sirkeEvidenceRefusal(e.evidence);
  if (evidenceError !== null) {
    state.anomalies.push(`${e.eid}: sirke.escalate refused, ${evidenceError}`);
    return null;
  }
  const status = e.status ?? "escalated";
  const settled = ["winner", "merged-in", "closed"].includes(setup.loop.status);
  appendSirkeRecord(state, e, setup, {
    kind: "escalation",
    status,
    loopUpdates: {
      ...(settled ? {} : { status }),
      ...(e.best_record_id ? { best_record_id: e.best_record_id } : {}),
    },
  });
  return null;
}

function applyHandler(state: RawKiokuState, event: KiokuEvent): Missing {
  switch (event.op) {
    case "fact.put":
      return factPut(state, event);
    case "fact.retire":
      return factRetire(state, event);
    case "fact.link":
      return factLink(state, event);
    case "fact.unlink":
      return factUnlink(state, event);
    case "problem.open":
      return problemOpen(state, event);
    case "problem.cite":
      return problemCite(state, event);
    case "problem.close":
      return problemClose(state, event);
    case "problem.merge":
      return problemMerge(state, event);
    case "attempt.add":
      return attemptAdd(state, event);
    case "attempt.observe":
      return attemptObserve(state, event);
    case "sirke.open":
      return sirkeOpen(state, event);
    case "sirke.verdict":
      return sirkeVerdict(state, event);
    case "sirke.spoke":
      return sirkeSpoke(state, event);
    case "sirke.compare":
      return sirkeCompare(state, event);
    case "sirke.decide":
      return sirkeDecide(state, event);
    case "sirke.escalate":
      return sirkeEscalate(state, event);
  }
}

/** The record an event creates. A waiting event that names this ID can run once it exists. */
function createdId(event: KiokuEvent): string | null {
  switch (event.op) {
    case "fact.put":
    case "problem.open":
    case "attempt.add":
    case "sirke.verdict":
    case "sirke.spoke":
    case "sirke.compare":
    case "sirke.decide":
    case "sirke.escalate":
      return event.id;
    case "sirke.open":
      return event.sirke_id;
    default:
      return null;
  }
}

/** A merge can make an alias name resolve, so release the events that wait on it. */
function releasedByMerge(state: RawKiokuState, event: KiokuEvent): Array<string> {
  if (event.op !== "problem.merge") return [];
  return [...state.orphans.keys()].filter(
    (ident) => state.aliases.has(ident) && findProblem(state, ident) !== undefined,
  );
}

function runEvent(state: RawKiokuState, event: KiokuEvent): void {
  const missing = applyHandler(state, event);
  if (missing !== null) {
    const waiting = state.orphans.get(missing);
    if (waiting) waiting.push(event);
    else state.orphans.set(missing, [event]);
    return;
  }
  const created = createdId(event);
  const releaseIds = [...(created !== null ? [created] : []), ...releasedByMerge(state, event)];
  for (const ident of releaseIds) {
    const waiting = state.orphans.get(ident) ?? [];
    state.orphans.delete(ident);
    for (const orphan of waiting.toSorted((a, b) => compareKeys(eventKey(a), eventKey(b)))) {
      runEvent(state, orphan);
    }
  }
}

/** Apply one event. A repeated event ID changes nothing. */
function applyKiokuEvent(state: RawKiokuState, event: KiokuEvent): void {
  if (state.seen.has(event.eid)) return;
  state.seen.add(event.eid);
  const key = eventKey(event);
  if (key > state.lastKey) state.lastKey = key;
  runEvent(state, event);
}

export function foldRawEvents(
  events: ReadonlyArray<KiokuEvent>,
  broken: ReadonlyArray<string> = [],
): RawKiokuState {
  const state = createRawState(broken);
  const sorted = events.toSorted((a, b) => compareKeys(eventKey(a), eventKey(b)));
  for (const event of sorted) applyKiokuEvent(state, event);
  return state;
}

/** The anomaly lines that `kioku.db` stores: fold anomalies plus events that still wait. */
export function waitingAnomalies(state: RawKiokuState): ReadonlyArray<string> {
  const waiting: Array<string> = [];
  for (const [missing, events] of state.orphans.entries()) {
    for (const event of events) {
      waiting.push(`${event.eid}: ${event.op} names unknown record ${missing}`);
    }
  }
  return waiting;
}
