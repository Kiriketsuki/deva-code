import {
  type KiokuFactEdgeType,
  type KiokuFactType,
  type KiokuSourceRef,
  type SirkeAxisOrEmpty,
  type SirkeCompareStatus,
  type SirkeDecideStatus,
  type SirkeDepth,
  type SirkeEscalateStatus,
  type SirkeSpokeKind,
  type SirkeSpokeStatus,
  type SirkeVerdictStatus,
} from "@deva/contracts";

import {
  ACCOUNT_PATTERN,
  HOST_PATTERN,
  isValidKiokuTs,
  kiokuHost,
  kiokuIdPattern,
  newKiokuId,
  nowKiokuTs,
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

/** The Python kioku `fact.put` schema has no `decision` type. Deva keeps that distinction in `deva-meta.jsonl`. */
export type KiokuEventFactType = Exclude<KiokuFactType, "decision">;

export interface FactPutEvent extends KiokuEventEnvelope {
  readonly op: "fact.put";
  readonly id: string;
  readonly type: KiokuEventFactType;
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
const NODE_ID_RE = /^[a-z0-9][a-z0-9-]*\.[FP]-[0-9A-HJKMNP-TV-Z]{16}$/;
const PARENT_RECORD_RE = /^[a-z0-9][a-z0-9-]*\.[SR]-[0-9A-HJKMNP-TV-Z]{16}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const FACT_TYPES = new Set<string>(["user", "project", "reference"]);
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

/** Python kioku schemas pin the shape of every reference ID and the string-only legacy fields. */
function invalidReference(raw: Record<string, unknown>): string | null {
  const checks: ReadonlyArray<readonly [string, RegExp | null]> = [
    ["problem_id", PID_RE],
    ["attempt_id", AID_RE],
    ["parent_record_id", PARENT_RECORD_RE],
    ["winner_record_id", RID_RE],
    ["best_record_id", RID_RE],
    ["legacy_id", null],
    ["assumption", null],
  ];
  for (const [key, pattern] of checks) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || (pattern !== null && !pattern.test(value))) {
      return `$.${key}: invalid value`;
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

  const referenceError = invalidReference(raw);
  if (referenceError !== null) return fail(referenceError);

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
      if (typeof raw.from_id !== "string" || !NODE_ID_RE.test(raw.from_id)) {
        return fail("$.from_id: invalid fact or problem ID");
      }
      if (typeof raw.to_id !== "string" || !NODE_ID_RE.test(raw.to_id)) {
        return fail("$.to_id: invalid fact or problem ID");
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
      if (typeof raw.from_id !== "string" || !NODE_ID_RE.test(raw.from_id)) {
        return fail("$.from_id: invalid fact or problem ID");
      }
      if (typeof raw.to_id !== "string" || !NODE_ID_RE.test(raw.to_id)) {
        return fail("$.to_id: invalid fact or problem ID");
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
        ]),
      );
      if (unknown) return fail(unknown);
      if (typeof raw.sirke_id !== "string" || !SID_RE.test(raw.sirke_id)) {
        return fail("$.sirke_id: invalid Sirke ID");
      }
      if (!isNonBlankString(raw.title)) return fail("$.title: nonblank string");
      if (!isNonBlankString(raw.author)) return fail("$.author: nonblank string");
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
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
      if (raw.findings !== undefined && !isStringArray(raw.findings, true)) {
        return fail("$.findings: string[]");
      }
      if (raw.evidence !== undefined && !isStringArray(raw.evidence, true)) {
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
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
      if (!isStringArray(raw.findings, true)) return fail("$.findings: string[]");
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
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
      if (raw.kind !== undefined && (typeof raw.kind !== "string" || !SPOKE_KINDS.has(raw.kind))) {
        return fail("$.kind: invalid spoke kind");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings, true)) {
        return fail("$.findings: string[]");
      }
      if (raw.evidence !== undefined && !isStringArray(raw.evidence, true)) {
        return fail("$.evidence: string[]");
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
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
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
      if (raw.findings !== undefined && !isStringArray(raw.findings, true)) {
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
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      if (raw.scores !== undefined && !isPlainObject(raw.scores)) {
        return fail("$.scores: expected object");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings, true)) {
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
      if (!isNonBlankString(raw.summary)) return fail("$.summary: nonblank string");
      if (!isNonBlankStringArray(raw.evidence) || raw.evidence.length === 0) {
        return fail("$.evidence: non-empty nonblank string[]");
      }
      if (
        raw.status !== undefined &&
        (typeof raw.status !== "string" || !ESCALATE_STATUSES.has(raw.status))
      ) {
        return fail("$.status: invalid escalate status");
      }
      if (raw.findings !== undefined && !isStringArray(raw.findings, true)) {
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
