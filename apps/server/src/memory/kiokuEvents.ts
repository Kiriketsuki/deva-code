import {
  SIRKE_AXIS_LABELS,
  type KiokuAttempt,
  type KiokuAttemptObservation,
  type KiokuFact,
  type KiokuFactEdgeType,
  type KiokuFactLink,
  type KiokuFactType,
  type KiokuProblem,
  type KiokuSourceRef,
  type SirkeAxis,
  type SirkeAxisOrEmpty,
  type SirkeCompareStatus,
  type SirkeDecideStatus,
  type SirkeDepth,
  type SirkeEscalateStatus,
  type SirkeLoop,
  type SirkeRecord,
  type SirkeSpokeKind,
  type SirkeSpokeStatus,
  type SirkeSpokeSummary,
  type SirkeStatus,
  type SirkeVerdictStatus,
} from "@deva/contracts";

import { cleanText, observationRefusal } from "./kiokuGate.ts";
import {
  ACCOUNT_PATTERN,
  HOST_PATTERN,
  isValidKiokuTs,
  kiokuHost,
  kiokuIdPattern,
  newKiokuId,
  nowKiokuTs,
  slugifyKiokuName,
} from "./kiokuIds.ts";

const KIOKU_EVENT_OPS = [
  "fact.put",
  "fact.retire",
  "problem.open",
  "problem.cite",
  "problem.close",
  "problem.merge",
  "attempt.add",
  "attempt.observe",
  "fact.link",
  "fact.unlink",
  "sirke.open",
  "sirke.verdict",
  "sirke.spoke",
  "sirke.compare",
  "sirke.decide",
  "sirke.escalate",
] as const;

export type KiokuEventOp = (typeof KIOKU_EVENT_OPS)[number];

export interface KiokuEventEnvelope {
  readonly v: 1;
  readonly eid: string;
  readonly ts: string;
  readonly host: string;
  readonly op: KiokuEventOp;
  readonly actor: string;
  readonly account: string;
  readonly repo: string;
}

export interface FactPutEvent extends KiokuEventEnvelope {
  readonly op: "fact.put";
  readonly id: string;
  readonly type: KiokuFactType;
  readonly name: string;
  readonly description?: string;
  readonly body: string;
  readonly source?: KiokuSourceRef;
}

export interface FactRetireEvent extends KiokuEventEnvelope {
  readonly op: "fact.retire";
  readonly id: string;
  readonly reason: string;
}

export interface ProblemOpenEvent extends KiokuEventEnvelope {
  readonly op: "problem.open";
  readonly id: string;
  readonly name: string;
  readonly slug?: string;
  readonly notes?: string;
  readonly domain?: string;
  readonly opened_round: string;
  readonly source?: KiokuSourceRef;
}

export interface ProblemCiteEvent extends KiokuEventEnvelope {
  readonly op: "problem.cite";
  readonly problem: string;
  readonly note?: string;
}

export interface ProblemCloseEvent extends KiokuEventEnvelope {
  readonly op: "problem.close";
  readonly problem: string;
  readonly reason: string;
}

export interface ProblemMergeEvent extends KiokuEventEnvelope {
  readonly op: "problem.merge";
  readonly from: string;
  readonly into: string;
}

export interface AttemptAddEvent extends KiokuEventEnvelope {
  readonly op: "attempt.add";
  readonly id: string;
  readonly problem: string;
  readonly author: string;
  readonly round: string;
  readonly sample?: string;
  readonly accepted: boolean;
  readonly backfilled: boolean;
  readonly what: string;
  readonly files: ReadonlyArray<string>;
  readonly predicted: ReadonlyArray<string>;
  readonly domain: string;
  readonly axis?: SirkeAxisOrEmpty;
  readonly assumption?: string;
}

export interface AttemptObserveEvent extends KiokuEventEnvelope {
  readonly op: "attempt.observe";
  readonly attempt: string;
  readonly judge: string;
  readonly evidence: string;
  readonly fixed: ReadonlyArray<string>;
  readonly missed: ReadonlyArray<string>;
  readonly passed: number;
  readonly total: number;
}

export interface FactLinkEvent extends KiokuEventEnvelope {
  readonly op: "fact.link";
  readonly from_id: string;
  readonly to_id: string;
  readonly edge_type: KiokuFactEdgeType;
  readonly note?: string;
  readonly weight?: number;
}

export interface FactUnlinkEvent extends KiokuEventEnvelope {
  readonly op: "fact.unlink";
  readonly from_id: string;
  readonly to_id: string;
  readonly edge_type: KiokuFactEdgeType;
  readonly reason?: string;
}

export interface SirkeOpenEvent extends KiokuEventEnvelope {
  readonly op: "sirke.open";
  readonly sirke_id: string;
  readonly title: string;
  readonly author: string;
  readonly summary: string;
  readonly slug?: string;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly depth?: SirkeDepth;
  readonly status?: "open";
  readonly assumption?: string;
  readonly findings?: ReadonlyArray<string>;
  readonly evidence?: ReadonlyArray<string>;
  readonly max_depth?: SirkeDepth;
  readonly budget?: number;
  readonly legacy_id?: string;
  readonly thread_id?: string;
}

export interface SirkeVerdictEvent extends KiokuEventEnvelope {
  readonly op: "sirke.verdict";
  readonly id: string;
  readonly sirke_id: string;
  readonly status: SirkeVerdictStatus;
  readonly depth: SirkeDepth;
  readonly author: string;
  readonly summary: string;
  readonly findings: ReadonlyArray<string>;
  readonly evidence: ReadonlyArray<string>;
  readonly parent_record_id?: string;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly assumption?: string;
  readonly legacy_id?: string;
}

export interface SirkeSpokeEvent extends KiokuEventEnvelope {
  readonly op: "sirke.spoke";
  readonly id: string;
  readonly sirke_id: string;
  readonly depth: SirkeDepth;
  readonly axis: SirkeAxisOrEmpty;
  readonly status: SirkeSpokeStatus;
  readonly author: string;
  readonly summary: string;
  readonly kind?: SirkeSpokeKind;
  readonly parent_record_id?: string;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly assumption?: string;
  readonly findings?: ReadonlyArray<string>;
  readonly evidence?: ReadonlyArray<string>;
  readonly legacy_id?: string;
  readonly branch?: string;
  readonly thread_id?: string;
}

export interface SirkeCompareEvent extends KiokuEventEnvelope {
  readonly op: "sirke.compare";
  readonly id: string;
  readonly sirke_id: string;
  readonly depth: SirkeDepth;
  readonly author: string;
  readonly summary: string;
  readonly evidence: ReadonlyArray<string>;
  readonly scores: Readonly<Record<string, unknown>>;
  readonly parent_record_id?: string;
  readonly status?: SirkeCompareStatus;
  readonly findings?: ReadonlyArray<string>;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly assumption?: string;
  readonly legacy_id?: string;
}

export interface SirkeDecideEvent extends KiokuEventEnvelope {
  readonly op: "sirke.decide";
  readonly id: string;
  readonly sirke_id: string;
  readonly depth: SirkeDepth;
  readonly status: SirkeDecideStatus;
  readonly author: string;
  readonly summary: string;
  readonly evidence: ReadonlyArray<string>;
  readonly parent_record_id?: string;
  readonly winner_record_id?: string;
  readonly scores?: Readonly<Record<string, unknown>>;
  readonly findings?: ReadonlyArray<string>;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly assumption?: string;
  readonly legacy_id?: string;
}

export interface SirkeEscalateEvent extends KiokuEventEnvelope {
  readonly op: "sirke.escalate";
  readonly id: string;
  readonly sirke_id: string;
  readonly depth: SirkeDepth;
  readonly author: string;
  readonly summary: string;
  readonly evidence: ReadonlyArray<string>;
  readonly parent_record_id?: string;
  readonly status?: SirkeEscalateStatus;
  readonly best_record_id?: string;
  readonly findings?: ReadonlyArray<string>;
  readonly assumption?: string;
  readonly problem_id?: string;
  readonly attempt_id?: string;
  readonly legacy_id?: string;
}

export type KiokuEvent =
  | FactPutEvent
  | FactRetireEvent
  | ProblemOpenEvent
  | ProblemCiteEvent
  | ProblemCloseEvent
  | ProblemMergeEvent
  | AttemptAddEvent
  | AttemptObserveEvent
  | FactLinkEvent
  | FactUnlinkEvent
  | SirkeOpenEvent
  | SirkeVerdictEvent
  | SirkeSpokeEvent
  | SirkeCompareEvent
  | SirkeDecideEvent
  | SirkeEscalateEvent;

const EID_RE = kiokuIdPattern("E");
const FID_RE = kiokuIdPattern("F");
const PID_RE = kiokuIdPattern("P");
const AID_RE = kiokuIdPattern("A");
const SID_RE = kiokuIdPattern("S");
const RID_RE = kiokuIdPattern("R");
const SHA256_RE = /^[0-9a-f]{64}$/;

const FACT_TYPES = new Set<string>(["user", "project", "reference", "decision"]);
const FACT_EDGE_TYPES = new Set<string>(["relates_to", "supersedes", "contradicts", "belongs_to"]);
const AXES_OR_EMPTY = new Set<string>(["A", "B", "C", "D", "E", "F", ""]);
const VERDICT_STATUSES = new Set<string>(["go", "no-go"]);
const SPOKE_STATUSES = new Set<string>([
  "open",
  "running",
  "passed",
  "failed",
  "winner",
  "pruned",
  "merged-in",
  "parked",
]);
const SPOKE_KINDS = new Set<string>(["spoke", "idea", "turn", "postmortem"]);
const COMPARE_STATUSES = new Set<string>(["open", "passed", "failed", "closed"]);
const DECIDE_STATUSES = new Set<string>([
  "winner",
  "pruned",
  "merged-in",
  "parked",
  "closed",
  "go",
]);
const ESCALATE_STATUSES = new Set<string>(["escalated", "parked"]);

const ENVELOPE_KEYS = new Set(["v", "eid", "ts", "host", "op", "actor", "account", "repo"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && /\S/.test(value);
}

function isStringArray(value: unknown, nonEmptyItems = false): value is ReadonlyArray<string> {
  if (!Array.isArray(value)) return false;
  return value.every((item) =>
    nonEmptyItems ? typeof item === "string" && item.length > 0 : typeof item === "string",
  );
}

function isNonBlankStringArray(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((item) => isNonBlankString(item));
}

function isDepth(value: unknown): value is SirkeDepth {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 3;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isValidSource(value: unknown): value is KiokuSourceRef {
  if (!isPlainObject(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== "path" && key !== "sha256" && key !== "frontmatter" && key !== "key") {
      return false;
    }
  }
  if (!isNonEmptyString(value.path)) return false;
  if (typeof value.sha256 !== "string" || !SHA256_RE.test(value.sha256)) return false;
  if (typeof value.frontmatter !== "string") return false;
  if (value.key !== undefined && !isNonEmptyString(value.key)) return false;
  return true;
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): string | null {
  for (const key of Object.keys(obj)) {
    if (!ENVELOPE_KEYS.has(key) && !allowed.has(key)) {
      return `unexpected key '${key}'`;
    }
  }
  return null;
}

export type KiokuEventValidationResult =
  | { readonly ok: true; readonly event: KiokuEvent }
  | { readonly ok: false; readonly error: string };

export function validateKiokuEvent(raw: unknown): KiokuEventValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "event must be a JSON object" };
  }
  if (raw.v !== 1) return { ok: false, error: "$.v: expected 1" };
  if (typeof raw.eid !== "string" || !EID_RE.test(raw.eid)) {
    return { ok: false, error: "$.eid: invalid event ID" };
  }
  if (typeof raw.ts !== "string" || !isValidKiokuTs(raw.ts)) {
    return { ok: false, error: "$.ts: invalid microsecond UTC timestamp" };
  }
  if (typeof raw.host !== "string" || !HOST_PATTERN.test(raw.host)) {
    return { ok: false, error: "$.host: invalid host" };
  }
  if (!isNonEmptyString(raw.actor)) return { ok: false, error: "$.actor: required string" };
  if (typeof raw.account !== "string" || !ACCOUNT_PATTERN.test(raw.account)) {
    return { ok: false, error: "$.account: invalid account slug" };
  }
  if (!isNonEmptyString(raw.repo)) return { ok: false, error: "$.repo: required string" };
  if (typeof raw.op !== "string") return { ok: false, error: "$.op: required string" };

  const fail = (error: string): KiokuEventValidationResult => ({ ok: false, error });

  switch (raw.op) {
    case "fact.put": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set(["id", "type", "name", "description", "body", "source"]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !FID_RE.test(raw.id)) return fail("$.id: invalid fact ID");
      if (typeof raw.type !== "string" || !FACT_TYPES.has(raw.type)) {
        return fail("$.type: invalid fact type");
      }
      if (!isNonEmptyString(raw.name)) return fail("$.name: required string");
      if (raw.description !== undefined && typeof raw.description !== "string") {
        return fail("$.description: expected string");
      }
      if (typeof raw.body !== "string") return fail("$.body: expected string");
      if (raw.source !== undefined && !isValidSource(raw.source)) {
        return fail("$.source: invalid source ref");
      }
      return { ok: true, event: raw as unknown as FactPutEvent };
    }

    case "fact.retire": {
      const unknown = rejectUnknownKeys(raw, new Set(["id", "reason"]));
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !FID_RE.test(raw.id)) return fail("$.id: invalid fact ID");
      if (!isNonEmptyString(raw.reason)) return fail("$.reason: required string");
      return { ok: true, event: raw as unknown as FactRetireEvent };
    }

    case "fact.link": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set(["from_id", "to_id", "edge_type", "note", "weight"]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.from_id !== "string" || !FID_RE.test(raw.from_id)) {
        return fail("$.from_id: invalid fact ID");
      }
      if (typeof raw.to_id !== "string" || !FID_RE.test(raw.to_id)) {
        return fail("$.to_id: invalid fact ID");
      }
      if (typeof raw.edge_type !== "string" || !FACT_EDGE_TYPES.has(raw.edge_type)) {
        return fail("$.edge_type: invalid edge type");
      }
      if (raw.note !== undefined && typeof raw.note !== "string") {
        return fail("$.note: expected string");
      }
      if (
        raw.weight !== undefined &&
        (typeof raw.weight !== "number" || !Number.isFinite(raw.weight))
      ) {
        return fail("$.weight: expected finite number");
      }
      return { ok: true, event: raw as unknown as FactLinkEvent };
    }

    case "fact.unlink": {
      const unknown = rejectUnknownKeys(raw, new Set(["from_id", "to_id", "edge_type", "reason"]));
      if (unknown) return fail(unknown);
      if (typeof raw.from_id !== "string" || !FID_RE.test(raw.from_id)) {
        return fail("$.from_id: invalid fact ID");
      }
      if (typeof raw.to_id !== "string" || !FID_RE.test(raw.to_id)) {
        return fail("$.to_id: invalid fact ID");
      }
      if (typeof raw.edge_type !== "string" || !FACT_EDGE_TYPES.has(raw.edge_type)) {
        return fail("$.edge_type: invalid edge type");
      }
      if (raw.reason !== undefined && typeof raw.reason !== "string") {
        return fail("$.reason: expected string");
      }
      return { ok: true, event: raw as unknown as FactUnlinkEvent };
    }

    case "problem.open": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set(["id", "name", "slug", "notes", "domain", "opened_round", "source"]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !PID_RE.test(raw.id)) {
        return fail("$.id: invalid problem ID");
      }
      if (!isNonEmptyString(raw.name)) return fail("$.name: required string");
      if (raw.slug !== undefined && typeof raw.slug !== "string") return fail("$.slug: string");
      if (raw.notes !== undefined && typeof raw.notes !== "string") return fail("$.notes: string");
      if (raw.domain !== undefined && typeof raw.domain !== "string") {
        return fail("$.domain: string");
      }
      if (!isNonEmptyString(raw.opened_round)) return fail("$.opened_round: required string");
      if (raw.source !== undefined && !isValidSource(raw.source)) {
        return fail("$.source: invalid source ref");
      }
      return { ok: true, event: raw as unknown as ProblemOpenEvent };
    }

    case "problem.cite": {
      const unknown = rejectUnknownKeys(raw, new Set(["problem", "note"]));
      if (unknown) return fail(unknown);
      if (typeof raw.problem !== "string" || !PID_RE.test(raw.problem)) {
        return fail("$.problem: invalid problem ID");
      }
      if (raw.note !== undefined && typeof raw.note !== "string") return fail("$.note: string");
      return { ok: true, event: raw as unknown as ProblemCiteEvent };
    }

    case "problem.close": {
      const unknown = rejectUnknownKeys(raw, new Set(["problem", "reason"]));
      if (unknown) return fail(unknown);
      if (typeof raw.problem !== "string" || !PID_RE.test(raw.problem)) {
        return fail("$.problem: invalid problem ID");
      }
      if (!isNonEmptyString(raw.reason)) return fail("$.reason: required string");
      return { ok: true, event: raw as unknown as ProblemCloseEvent };
    }

    case "problem.merge": {
      const unknown = rejectUnknownKeys(raw, new Set(["from", "into"]));
      if (unknown) return fail(unknown);
      if (typeof raw.from !== "string" || !PID_RE.test(raw.from)) {
        return fail("$.from: invalid problem ID");
      }
      if (typeof raw.into !== "string" || !PID_RE.test(raw.into)) {
        return fail("$.into: invalid problem ID");
      }
      return { ok: true, event: raw as unknown as ProblemMergeEvent };
    }

    case "attempt.add": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "problem",
          "author",
          "round",
          "sample",
          "accepted",
          "backfilled",
          "what",
          "files",
          "predicted",
          "domain",
          "axis",
          "assumption",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !AID_RE.test(raw.id)) {
        return fail("$.id: invalid attempt ID");
      }
      if (typeof raw.problem !== "string" || !PID_RE.test(raw.problem)) {
        return fail("$.problem: invalid problem ID");
      }
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (!isNonEmptyString(raw.round)) return fail("$.round: required string");
      if (raw.sample !== undefined && typeof raw.sample !== "string") {
        return fail("$.sample: expected string");
      }
      if (typeof raw.accepted !== "boolean") return fail("$.accepted: expected boolean");
      if (typeof raw.backfilled !== "boolean") return fail("$.backfilled: expected boolean");
      if (!isNonEmptyString(raw.what)) return fail("$.what: required string");
      if (!isStringArray(raw.files, true)) return fail("$.files: expected string[]");
      if (!isStringArray(raw.predicted, true)) return fail("$.predicted: expected string[]");
      if (!isNonEmptyString(raw.domain)) return fail("$.domain: required string");
      if (
        raw.axis !== undefined &&
        (typeof raw.axis !== "string" || !AXES_OR_EMPTY.has(raw.axis))
      ) {
        return fail("$.axis: expected A..F or empty");
      }
      if (raw.assumption !== undefined && typeof raw.assumption !== "string") {
        return fail("$.assumption: expected string");
      }
      return { ok: true, event: raw as unknown as AttemptAddEvent };
    }

    case "attempt.observe": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set(["attempt", "judge", "evidence", "fixed", "missed", "passed", "total"]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.attempt !== "string" || !AID_RE.test(raw.attempt)) {
        return fail("$.attempt: invalid attempt ID");
      }
      if (!isNonBlankString(raw.judge)) return fail("$.judge: nonblank string");
      if (!isNonBlankString(raw.evidence)) return fail("$.evidence: nonblank string");
      if (!isStringArray(raw.fixed, true)) return fail("$.fixed: expected string[]");
      if (!isStringArray(raw.missed, true)) return fail("$.missed: expected string[]");
      if (!isNonNegInt(raw.passed)) return fail("$.passed: non-negative integer");
      if (!isNonNegInt(raw.total)) return fail("$.total: non-negative integer");
      return { ok: true, event: raw as unknown as AttemptObserveEvent };
    }

    case "sirke.open": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "sirke_id",
          "title",
          "author",
          "summary",
          "slug",
          "problem_id",
          "attempt_id",
          "depth",
          "status",
          "assumption",
          "findings",
          "evidence",
          "max_depth",
          "budget",
          "legacy_id",
          "thread_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isNonEmptyString(raw.title)) return fail("$.title: required string");
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: expected string");
      if (raw.slug !== undefined && typeof raw.slug !== "string") return fail("$.slug: string");
      if (raw.problem_id !== undefined && !isNonEmptyString(raw.problem_id)) {
        return fail("$.problem_id: expected string");
      }
      if (raw.attempt_id !== undefined && !isNonEmptyString(raw.attempt_id)) {
        return fail("$.attempt_id: expected string");
      }
      if (raw.depth !== undefined && !isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (raw.status !== undefined && raw.status !== "open") return fail("$.status: expected open");
      if (raw.assumption !== undefined && typeof raw.assumption !== "string") {
        return fail("$.assumption: string");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings)) {
        return fail("$.findings: string[]");
      }
      if (raw.evidence !== undefined && !isStringArray(raw.evidence)) {
        return fail("$.evidence: string[]");
      }
      if (raw.max_depth !== undefined && !isDepth(raw.max_depth)) {
        return fail("$.max_depth: integer 0..3");
      }
      if (
        raw.budget !== undefined &&
        (typeof raw.budget !== "number" || !Number.isInteger(raw.budget) || raw.budget < 1)
      ) {
        return fail("$.budget: positive integer");
      }
      if (raw.legacy_id !== undefined && typeof raw.legacy_id !== "string") {
        return fail("$.legacy_id: string");
      }
      if (raw.thread_id !== undefined && !isNonEmptyString(raw.thread_id)) {
        return fail("$.thread_id: string");
      }
      return { ok: true, event: raw as unknown as SirkeOpenEvent };
    }

    case "sirke.verdict": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "sirke_id",
          "status",
          "depth",
          "author",
          "summary",
          "findings",
          "evidence",
          "parent_record_id",
          "problem_id",
          "attempt_id",
          "assumption",
          "legacy_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !RID_RE.test(raw.id)) {
        return fail("$.id: invalid Sirke record ID");
      }
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (typeof raw.status !== "string" || !VERDICT_STATUSES.has(raw.status)) {
        return fail("$.status: expected go or no-go");
      }
      if (!isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: string");
      if (!isStringArray(raw.findings)) return fail("$.findings: string[]");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      return { ok: true, event: raw as unknown as SirkeVerdictEvent };
    }

    case "sirke.spoke": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "sirke_id",
          "depth",
          "axis",
          "status",
          "author",
          "summary",
          "kind",
          "parent_record_id",
          "problem_id",
          "attempt_id",
          "assumption",
          "findings",
          "evidence",
          "legacy_id",
          "branch",
          "thread_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !RID_RE.test(raw.id)) {
        return fail("$.id: invalid Sirke record ID");
      }
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (typeof raw.axis !== "string" || !AXES_OR_EMPTY.has(raw.axis)) {
        return fail("$.axis: expected A..F or empty");
      }
      if (typeof raw.status !== "string" || !SPOKE_STATUSES.has(raw.status)) {
        return fail("$.status: invalid spoke status");
      }
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: string");
      if (raw.kind !== undefined && (typeof raw.kind !== "string" || !SPOKE_KINDS.has(raw.kind))) {
        return fail("$.kind: invalid spoke kind");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings)) {
        return fail("$.findings: string[]");
      }
      if (raw.evidence !== undefined && !isStringArray(raw.evidence)) {
        return fail("$.evidence: string[]");
      }
      if (raw.branch !== undefined && typeof raw.branch !== "string") {
        return fail("$.branch: string");
      }
      if (raw.thread_id !== undefined && typeof raw.thread_id !== "string") {
        return fail("$.thread_id: string");
      }
      return { ok: true, event: raw as unknown as SirkeSpokeEvent };
    }

    case "sirke.compare": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "sirke_id",
          "depth",
          "author",
          "summary",
          "evidence",
          "scores",
          "parent_record_id",
          "status",
          "findings",
          "problem_id",
          "attempt_id",
          "assumption",
          "legacy_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !RID_RE.test(raw.id)) {
        return fail("$.id: invalid Sirke record ID");
      }
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: string");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      if (!isPlainObject(raw.scores)) return fail("$.scores: expected object");
      if (
        raw.status !== undefined &&
        (typeof raw.status !== "string" || !COMPARE_STATUSES.has(raw.status))
      ) {
        return fail("$.status: invalid compare status");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings)) {
        return fail("$.findings: string[]");
      }
      return { ok: true, event: raw as unknown as SirkeCompareEvent };
    }

    case "sirke.decide": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "sirke_id",
          "depth",
          "status",
          "author",
          "summary",
          "evidence",
          "parent_record_id",
          "winner_record_id",
          "scores",
          "findings",
          "problem_id",
          "attempt_id",
          "assumption",
          "legacy_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !RID_RE.test(raw.id)) {
        return fail("$.id: invalid Sirke record ID");
      }
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (typeof raw.status !== "string" || !DECIDE_STATUSES.has(raw.status)) {
        return fail("$.status: invalid decide status");
      }
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: string");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      if (raw.scores !== undefined && !isPlainObject(raw.scores)) {
        return fail("$.scores: expected object");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings)) {
        return fail("$.findings: string[]");
      }
      return { ok: true, event: raw as unknown as SirkeDecideEvent };
    }

    case "sirke.escalate": {
      const unknown = rejectUnknownKeys(
        raw,
        new Set([
          "id",
          "sirke_id",
          "depth",
          "author",
          "summary",
          "evidence",
          "parent_record_id",
          "status",
          "best_record_id",
          "findings",
          "assumption",
          "problem_id",
          "attempt_id",
          "legacy_id",
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.id !== "string" || !RID_RE.test(raw.id)) {
        return fail("$.id: invalid Sirke record ID");
      }
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isDepth(raw.depth)) return fail("$.depth: integer 0..3");
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (typeof raw.summary !== "string") return fail("$.summary: string");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      if (
        raw.status !== undefined &&
        (typeof raw.status !== "string" || !ESCALATE_STATUSES.has(raw.status))
      ) {
        return fail("$.status: invalid escalate status");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings)) {
        return fail("$.findings: string[]");
      }
      return { ok: true, event: raw as unknown as SirkeEscalateEvent };
    }

    default:
      return fail(`unknown event op '${raw.op}'`);
  }
}

export function makeKiokuEvent<T extends KiokuEvent>(
  op: T["op"],
  envelope: {
    readonly actor: string;
    readonly account: string;
    readonly repo: string;
    readonly host?: string;
    readonly ts?: string;
    readonly eid?: string;
  },
  fields: Omit<T, keyof KiokuEventEnvelope>,
): T {
  const host = envelope.host ?? kiokuHost();
  const base: Record<string, unknown> = {
    v: 1,
    eid: envelope.eid ?? newKiokuId("E", host),
    ts: envelope.ts ?? nowKiokuTs(),
    host,
    op,
    actor: envelope.actor,
    account: envelope.account,
    repo: envelope.repo,
  };
  for (const [key, value] of Object.entries(fields as Record<string, unknown>)) {
    if (value !== undefined) {
      base[key] = value;
    }
  }
  return base as unknown as T;
}

function eventSortKey(event: Pick<KiokuEventEnvelope, "ts" | "eid">): string {
  return `${event.ts} ${event.eid}`;
}

export function factLinkKey(fromId: string, toId: string, edgeType: KiokuFactEdgeType): string {
  return `${fromId}|${toId}|${edgeType}`;
}

export function resolveProblemAlias(
  aliases: ReadonlyMap<string, string>,
  problemId: string,
): string {
  const visited = new Set<string>();
  let current = problemId;
  while (aliases.has(current) && !visited.has(current)) {
    visited.add(current);
    current = aliases.get(current)!;
  }
  return current;
}

function formatSirkeStatusLine(
  loop: Pick<
    SirkeLoop,
    | "sirkeId"
    | "status"
    | "depth"
    | "maxDepth"
    | "budget"
    | "spokes"
    | "axesUsedByDepth"
    | "winnerRecordId"
    | "escalated"
  >,
): string {
  const currentAxes = loop.axesUsedByDepth[String(loop.depth)] ?? [];
  const axisSummary =
    currentAxes.length > 0
      ? ` axes=${currentAxes.map((axis) => `${axis}:${SIRKE_AXIS_LABELS[axis]}`).join(",")}`
      : "";
  const winnerSummary = loop.winnerRecordId ? ` winner=${loop.winnerRecordId}` : "";
  const escalatedSummary = loop.escalated ? " escalated" : "";
  return `Sirke ${loop.sirkeId} [${loop.status}] d=${loop.depth}/${loop.maxDepth} spokes=${loop.spokes.length}/${loop.budget}${axisSummary}${winnerSummary}${escalatedSummary}`;
}

export interface FoldedKiokuState {
  readonly facts: Map<string, KiokuFact>;
  readonly factLinks: Map<string, KiokuFactLink>;
  readonly problems: Map<string, KiokuProblem>;
  readonly attempts: Map<string, KiokuAttempt>;
  readonly sirkeLoops: Map<string, SirkeLoop>;
  readonly sirkeRecords: Map<string, SirkeRecord>;
  readonly aliases: Map<string, string>;
  readonly anomalies: Array<string>;
  readonly orphans: Map<string, Array<KiokuEvent>>;
  readonly seen: Set<string>;
  readonly broken: Array<string>;
  lastKey: string;
}

function createEmptyFoldedState(broken: ReadonlyArray<string> = []): FoldedKiokuState {
  return {
    facts: new Map(),
    factLinks: new Map(),
    problems: new Map(),
    attempts: new Map(),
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

function addOrphan(state: FoldedKiokuState, missing: string, event: KiokuEvent): void {
  const existing = state.orphans.get(missing);
  if (existing) {
    existing.push(event);
  } else {
    state.orphans.set(missing, [event]);
  }
}

function popOrphans(state: FoldedKiokuState, ident: string): Array<KiokuEvent> {
  const list = state.orphans.get(ident);
  if (!list) return [];
  state.orphans.delete(ident);
  return list.toSorted((a, b) => eventSortKey(a).localeCompare(eventSortKey(b)));
}

function maxDepthValue(a: SirkeDepth, b: SirkeDepth): SirkeDepth {
  return (a >= b ? a : b) as SirkeDepth;
}

function updateLoop(state: FoldedKiokuState, nextLoop: SirkeLoop): void {
  const withStatusLine: SirkeLoop = {
    ...nextLoop,
    statusLine: formatSirkeStatusLine(nextLoop),
  };
  state.sirkeLoops.set(withStatusLine.sirkeId, withStatusLine);
}

function applySingleEvent(state: FoldedKiokuState, event: KiokuEvent): string | null {
  switch (event.op) {
    case "fact.put": {
      const old = state.facts.get(event.id);
      const fact: KiokuFact = {
        id: event.id,
        type: event.type,
        name: event.name,
        description: event.description ?? "",
        body: event.body,
        account: event.account,
        repo: event.repo,
        status: "active",
        retired: null,
        actor: event.actor,
        created: old ? old.created : event.ts,
        updated: event.ts,
        ...(event.source !== undefined ? { source: event.source } : {}),
      };
      state.facts.set(event.id, fact);
      return null;
    }

    case "fact.retire": {
      const fact = state.facts.get(event.id);
      if (!fact) return event.id;
      state.facts.set(event.id, {
        ...fact,
        status: "retired",
        retired: event.reason,
        updated: event.ts,
      });
      return null;
    }

    case "fact.link": {
      if (!state.facts.has(event.from_id)) return event.from_id;
      if (!state.facts.has(event.to_id)) return event.to_id;
      const key = factLinkKey(event.from_id, event.to_id, event.edge_type);
      const old = state.factLinks.get(key);
      const link: KiokuFactLink = {
        fromId: event.from_id,
        toId: event.to_id,
        edgeType: event.edge_type,
        note: event.note ?? "",
        weight: event.weight ?? 1.0,
        account: event.account,
        repo: event.repo,
        actor: event.actor,
        created: old ? old.created : event.ts,
        updated: event.ts,
      };
      state.factLinks.set(key, link);
      return null;
    }

    case "fact.unlink": {
      const key = factLinkKey(event.from_id, event.to_id, event.edge_type);
      state.factLinks.delete(key);
      return null;
    }

    case "problem.open": {
      if (state.problems.has(event.id)) {
        state.anomalies.push(`${event.eid}: problem ${event.id} opened twice`);
        return null;
      }
      const problem: KiokuProblem = {
        id: event.id,
        name: event.name,
        slug: event.slug ?? "",
        notes: event.notes ?? "",
        domain: event.domain ?? "",
        openedRound: event.opened_round,
        account: event.account,
        repo: event.repo,
        status: "open",
        statusReason: "",
        cites: 0,
        actor: event.actor,
        created: event.ts,
        updated: event.ts,
        ...(event.source !== undefined ? { source: event.source } : {}),
      };
      state.problems.set(event.id, problem);
      return null;
    }

    case "problem.cite": {
      const resolvedId = resolveProblemAlias(state.aliases, event.problem);
      const problem = state.problems.get(resolvedId);
      if (!problem) return event.problem;
      state.problems.set(resolvedId, {
        ...problem,
        cites: problem.cites + 1,
      });
      return null;
    }

    case "problem.close": {
      const resolvedId = resolveProblemAlias(state.aliases, event.problem);
      const problem = state.problems.get(resolvedId);
      if (!problem) return event.problem;
      state.problems.set(resolvedId, {
        ...problem,
        status: "closed",
        statusReason: event.reason,
        updated: event.ts,
      });
      return null;
    }

    case "problem.merge": {
      const resolvedFrom = resolveProblemAlias(state.aliases, event.from);
      if (!state.problems.has(resolvedFrom)) return event.from;
      const resolvedInto = resolveProblemAlias(state.aliases, event.into);
      if (!state.problems.has(resolvedInto)) return event.into;
      if (resolvedFrom === resolvedInto) {
        state.anomalies.push(`${event.eid}: merge of ${event.from} into itself`);
        return null;
      }
      state.aliases.set(resolvedFrom, resolvedInto);
      const sourceProblem = state.problems.get(resolvedFrom)!;
      state.problems.set(resolvedFrom, {
        ...sourceProblem,
        status: "merged",
        statusReason: resolvedInto,
        updated: event.ts,
      });
      // Re-point folded attempts from merged source to target problem.
      for (const [aid, attempt] of state.attempts.entries()) {
        const nextProblem = resolveProblemAlias(state.aliases, attempt.problem);
        if (nextProblem !== attempt.problem) {
          state.attempts.set(aid, { ...attempt, problem: nextProblem });
        }
      }
      return null;
    }

    case "attempt.add": {
      const resolvedProblem = resolveProblemAlias(state.aliases, event.problem);
      if (!state.problems.has(resolvedProblem)) return event.problem;
      if (state.attempts.has(event.id)) {
        state.anomalies.push(`${event.eid}: attempt ${event.id} added twice`);
        return null;
      }
      const attempt: KiokuAttempt = {
        id: event.id,
        problem: resolvedProblem,
        author: event.author,
        round: event.round,
        sample: event.sample ?? "",
        accepted: event.accepted,
        backfilled: event.backfilled,
        what: event.what,
        files: [...event.files],
        predicted: [...event.predicted],
        domain: event.domain,
        axis: event.axis ?? "",
        assumption: event.assumption ?? "",
        account: event.account,
        repo: event.repo,
        status: event.backfilled ? "backfilled" : "pending",
        created: event.ts,
        observation: null,
      };
      state.attempts.set(event.id, attempt);
      return null;
    }

    case "attempt.observe": {
      const attempt = state.attempts.get(event.attempt);
      if (!attempt) return event.attempt;
      const refused = observationRefusal(attempt.author, event.judge, event.evidence);
      if (refused !== null) {
        state.anomalies.push(`${event.eid}: observation of ${event.attempt} refused, ${refused}`);
        return null;
      }
      if (attempt.observation !== null) {
        const oldKey = `${attempt.observation.ts} ${attempt.observation.eid}`;
        const newKey = eventSortKey(event);
        const loser = oldKey > newKey ? attempt.observation.eid : event.eid;
        state.anomalies.push(`${loser}: second observation of ${event.attempt}, ignored`);
        if (oldKey < newKey) {
          return null;
        }
      }
      const observation: KiokuAttemptObservation = {
        judge: event.judge,
        evidence: event.evidence,
        fixed: [...event.fixed],
        missed: [...event.missed],
        passed: event.passed,
        total: event.total,
        ts: event.ts,
        eid: event.eid,
      };
      state.attempts.set(event.attempt, {
        ...attempt,
        status: attempt.backfilled ? "backfilled" : "observed",
        observation,
      });
      return null;
    }

    case "sirke.open": {
      if (state.sirkeLoops.has(event.sirke_id)) {
        state.anomalies.push(`${event.eid}: sirke loop ${event.sirke_id} opened twice`);
        return null;
      }
      const depth: SirkeDepth = event.depth ?? 0;
      const maxDepth: SirkeDepth = event.max_depth ?? 3;
      const budget = event.budget ?? 6;
      const status: SirkeStatus = event.status ?? "open";
      const rootRecord: SirkeRecord = {
        id: event.sirke_id,
        sirkeId: event.sirke_id,
        parentRecordId: null,
        kind: "open",
        depth,
        axis: "",
        status,
        author: event.author,
        summary: event.summary,
        findings: [...(event.findings ?? [])],
        evidence: [...(event.evidence ?? [])],
        assumption: event.assumption ?? null,
        scores: null,
        problemId: event.problem_id ?? null,
        attemptId: event.attempt_id ?? null,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: null,
        threadId: event.thread_id ?? null,
      };
      state.sirkeRecords.set(rootRecord.id, rootRecord);
      const loop: SirkeLoop = {
        sirkeId: event.sirke_id,
        title: event.title,
        slug: event.slug ?? slugifyKiokuName(event.title),
        status,
        depth,
        maxDepth,
        budget,
        author: event.author,
        summary: event.summary,
        account: event.account,
        repo: event.repo,
        problemId: event.problem_id ?? null,
        attemptId: event.attempt_id ?? null,
        winnerRecordId: null,
        bestRecordId: null,
        openFindings: [...(event.findings ?? [])],
        axesUsedByDepth: {},
        spokes: [],
        statusLine: "",
        escalated: false,
        created: event.ts,
        updated: event.ts,
        threadId: event.thread_id ?? null,
      };
      updateLoop(state, loop);
      return null;
    }

    case "sirke.verdict": {
      const loop = state.sirkeLoops.get(event.sirke_id);
      if (!loop) return event.sirke_id;
      if (
        event.evidence.length === 0 ||
        !event.evidence.every((item) => cleanText(item).length > 0)
      ) {
        state.anomalies.push(`${event.eid}: sirke.verdict ${event.id} has blank evidence`);
        return null;
      }
      const record: SirkeRecord = {
        id: event.id,
        sirkeId: event.sirke_id,
        parentRecordId: event.parent_record_id ?? null,
        kind: "verdict",
        depth: event.depth,
        axis: "",
        status: event.status,
        author: event.author,
        summary: event.summary,
        findings: [...event.findings],
        evidence: [...event.evidence],
        assumption: event.assumption ?? null,
        scores: null,
        problemId: event.problem_id ?? loop.problemId,
        attemptId: event.attempt_id ?? loop.attemptId,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: null,
        threadId: loop.threadId ?? null,
      };
      state.sirkeRecords.set(record.id, record);
      updateLoop(state, {
        ...loop,
        status: event.status,
        depth: maxDepthValue(loop.depth, event.depth),
        openFindings: event.status === "go" ? [] : [...event.findings],
        updated: event.ts,
      });
      return null;
    }

    case "sirke.spoke": {
      const loop = state.sirkeLoops.get(event.sirke_id);
      if (!loop) return event.sirke_id;
      const kind = event.kind ?? "spoke";
      const record: SirkeRecord = {
        id: event.id,
        sirkeId: event.sirke_id,
        parentRecordId: event.parent_record_id ?? null,
        kind,
        depth: event.depth,
        axis: event.axis,
        status: event.status,
        author: event.author,
        summary: event.summary,
        findings: [...(event.findings ?? [])],
        evidence: [...(event.evidence ?? [])],
        assumption: event.assumption ?? null,
        scores: null,
        problemId: event.problem_id ?? loop.problemId,
        attemptId: event.attempt_id ?? loop.attemptId,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: event.branch ?? null,
        threadId: event.thread_id ?? null,
      };
      state.sirkeRecords.set(record.id, record);

      const axesUsedByDepth: Record<string, Array<SirkeAxis>> = {};
      for (const [depthKey, axes] of Object.entries(loop.axesUsedByDepth)) {
        axesUsedByDepth[depthKey] = [...axes];
      }
      if (event.axis !== "") {
        const depthKey = String(event.depth);
        const existingAxes = axesUsedByDepth[depthKey] ?? [];
        if (!existingAxes.includes(event.axis)) {
          axesUsedByDepth[depthKey] = [...existingAxes, event.axis].toSorted();
        }
      }

      let spokes: ReadonlyArray<SirkeSpokeSummary> = loop.spokes;
      if (kind === "spoke") {
        const summary: SirkeSpokeSummary = {
          id: event.id,
          depth: event.depth,
          axis: event.axis,
          status: event.status,
          author: event.author,
          summary: event.summary,
          branch: event.branch ?? null,
          threadId: event.thread_id ?? null,
        };
        const existingIndex = loop.spokes.findIndex((item) => item.id === event.id);
        spokes =
          existingIndex === -1
            ? [...loop.spokes, summary]
            : loop.spokes.map((item, idx) => (idx === existingIndex ? summary : item));
      }

      updateLoop(state, {
        ...loop,
        depth: maxDepthValue(loop.depth, event.depth),
        axesUsedByDepth,
        spokes,
        winnerRecordId: event.status === "winner" ? event.id : loop.winnerRecordId,
        updated: event.ts,
      });
      return null;
    }

    case "sirke.compare": {
      const loop = state.sirkeLoops.get(event.sirke_id);
      if (!loop) return event.sirke_id;
      const status: SirkeStatus = event.status ?? "open";
      const record: SirkeRecord = {
        id: event.id,
        sirkeId: event.sirke_id,
        parentRecordId: event.parent_record_id ?? null,
        kind: "comparison",
        depth: event.depth,
        axis: "",
        status,
        author: event.author,
        summary: event.summary,
        findings: [...(event.findings ?? [])],
        evidence: [...event.evidence],
        assumption: event.assumption ?? null,
        scores: { ...event.scores },
        problemId: event.problem_id ?? loop.problemId,
        attemptId: event.attempt_id ?? loop.attemptId,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: null,
        threadId: loop.threadId ?? null,
      };
      state.sirkeRecords.set(record.id, record);
      updateLoop(state, {
        ...loop,
        depth: maxDepthValue(loop.depth, event.depth),
        updated: event.ts,
      });
      return null;
    }

    case "sirke.decide": {
      const loop = state.sirkeLoops.get(event.sirke_id);
      if (!loop) return event.sirke_id;
      const record: SirkeRecord = {
        id: event.id,
        sirkeId: event.sirke_id,
        parentRecordId: event.parent_record_id ?? null,
        kind: "decision",
        depth: event.depth,
        axis: "",
        status: event.status,
        author: event.author,
        summary: event.summary,
        findings: [...(event.findings ?? [])],
        evidence: [...event.evidence],
        assumption: event.assumption ?? null,
        scores: event.scores ? { ...event.scores } : null,
        problemId: event.problem_id ?? loop.problemId,
        attemptId: event.attempt_id ?? loop.attemptId,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: null,
        threadId: loop.threadId ?? null,
      };
      state.sirkeRecords.set(record.id, record);

      const winnerId = event.winner_record_id ?? loop.winnerRecordId;
      const updatedSpokes =
        winnerId !== null
          ? loop.spokes.map((spoke) =>
              spoke.id === winnerId ? { ...spoke, status: "winner" as const } : spoke,
            )
          : loop.spokes;

      updateLoop(state, {
        ...loop,
        status: event.status,
        depth: maxDepthValue(loop.depth, event.depth),
        winnerRecordId: winnerId,
        spokes: updatedSpokes,
        openFindings: event.status === "go" || event.status === "closed" ? [] : loop.openFindings,
        updated: event.ts,
      });
      return null;
    }

    case "sirke.escalate": {
      const loop = state.sirkeLoops.get(event.sirke_id);
      if (!loop) return event.sirke_id;
      const status: SirkeStatus = event.status ?? "escalated";
      const record: SirkeRecord = {
        id: event.id,
        sirkeId: event.sirke_id,
        parentRecordId: event.parent_record_id ?? null,
        kind: "escalation",
        depth: event.depth,
        axis: "",
        status,
        author: event.author,
        summary: event.summary,
        findings: [...(event.findings ?? [])],
        evidence: [...event.evidence],
        assumption: event.assumption ?? null,
        scores: null,
        problemId: event.problem_id ?? loop.problemId,
        attemptId: event.attempt_id ?? loop.attemptId,
        legacyId: event.legacy_id ?? null,
        account: event.account,
        repo: event.repo,
        at: event.ts,
        eid: event.eid,
        branch: null,
        threadId: loop.threadId ?? null,
      };
      state.sirkeRecords.set(record.id, record);
      updateLoop(state, {
        ...loop,
        status,
        depth: maxDepthValue(loop.depth, event.depth),
        bestRecordId: event.best_record_id ?? loop.bestRecordId,
        escalated: true,
        updated: event.ts,
      });
      return null;
    }
  }
}

function createdRecordId(event: KiokuEvent): string | null {
  switch (event.op) {
    case "fact.put":
    case "problem.open":
    case "attempt.add":
      return event.id;
    case "sirke.open":
      return event.sirke_id;
    default:
      return null;
  }
}

function runEventWithOrphans(state: FoldedKiokuState, event: KiokuEvent): void {
  const missing = applySingleEvent(state, event);
  if (missing !== null) {
    addOrphan(state, missing, event);
    return;
  }

  const releaseIds: Array<string> = [];
  const created = createdRecordId(event);
  if (created !== null) {
    releaseIds.push(created);
  }
  if (event.op === "problem.merge") {
    for (const waitingId of state.orphans.keys()) {
      const resolved = resolveProblemAlias(state.aliases, waitingId);
      if (state.aliases.has(waitingId) && state.problems.has(resolved)) {
        releaseIds.push(waitingId);
      }
    }
  }

  for (const ident of releaseIds) {
    for (const orphan of popOrphans(state, ident)) {
      runEventWithOrphans(state, orphan);
    }
  }
}

function applyKiokuEvent(state: FoldedKiokuState, event: KiokuEvent): void {
  if (state.seen.has(event.eid)) return;
  state.seen.add(event.eid);
  const sortKey = eventSortKey(event);
  if (sortKey > state.lastKey) {
    state.lastKey = sortKey;
  }
  runEventWithOrphans(state, event);
}

export function foldKiokuEvents(
  events: ReadonlyArray<KiokuEvent>,
  broken: ReadonlyArray<string> = [],
  existingState?: FoldedKiokuState,
): FoldedKiokuState {
  const state = existingState ?? createEmptyFoldedState(broken);
  const sorted = events.toSorted((a, b) => eventSortKey(a).localeCompare(eventSortKey(b)));
  for (const event of sorted) {
    applyKiokuEvent(state, event);
  }
  return state;
}

export function collectAllAnomalies(state: FoldedKiokuState): ReadonlyArray<string> {
  const waiting: Array<string> = [];
  for (const [missing, events] of state.orphans.entries()) {
    for (const event of events) {
      waiting.push(`${event.eid}: ${event.op} names unknown record ${missing}`);
    }
  }
  return [...state.anomalies, ...waiting].toSorted();
}
