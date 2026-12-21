import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  KiokuFact,
  KiokuProblem,
  KiokuAttempt,
  KiokuFactLink,
  KiokuGitSyncStatus,
  KiokuGraphScope,
  SirkeAxisOrEmpty,
  SirkeDepth,
  SirkeRecordKind,
  SirkeStatus,
} from "./kiokuMemory.ts";

/** Optional machine prefix, such as `kiraext.`, in front of the letter-dash-body ID. */
const KIOKU_ID_PREFIX = "(?:[a-z0-9][a-z0-9-]*\\.)?";
const KIOKU_ID_BODY = "-[0-9A-Za-z_-]+$";

const kiokuIdPattern = (letters: string) =>
  new RegExp(`^${KIOKU_ID_PREFIX}[${letters}]${KIOKU_ID_BODY}`);

export const KiokuFactId = TrimmedNonEmptyString.check(Schema.isPattern(kiokuIdPattern("F")));
export type KiokuFactId = typeof KiokuFactId.Type;

export const KiokuProblemId = TrimmedNonEmptyString.check(Schema.isPattern(kiokuIdPattern("P")));
export type KiokuProblemId = typeof KiokuProblemId.Type;

export const KiokuAttemptId = TrimmedNonEmptyString.check(Schema.isPattern(kiokuIdPattern("A")));
export type KiokuAttemptId = typeof KiokuAttemptId.Type;

export const KiokuSirkeLoopId = TrimmedNonEmptyString.check(Schema.isPattern(kiokuIdPattern("S")));
export type KiokuSirkeLoopId = typeof KiokuSirkeLoopId.Type;

export const KiokuSirkeRecordId = TrimmedNonEmptyString.check(
  Schema.isPattern(kiokuIdPattern("SR")),
);
export type KiokuSirkeRecordId = typeof KiokuSirkeRecordId.Type;

export const KiokuLinkEndpointId = TrimmedNonEmptyString.check(
  Schema.isPattern(kiokuIdPattern("FP")),
);
export type KiokuLinkEndpointId = typeof KiokuLinkEndpointId.Type;

// CLI graphs include merge aliases. Server snapshots omit them.
export const MemoryGraphProblem = Schema.Struct({
  ...KiokuProblem.fields,
  id: KiokuProblemId,
  aliases: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type MemoryGraphProblem = typeof MemoryGraphProblem.Type;

const NullableString = Schema.NullOr(Schema.String);

export const KiokuSirkeLoop = Schema.Struct({
  id: KiokuSirkeLoopId,
  slug: Schema.String,
  title: Schema.String,
  status: SirkeStatus,
  account: Schema.String,
  repo: Schema.String,
  author: Schema.String,
  summary: Schema.String,
  problemId: Schema.NullOr(KiokuProblemId),
  attemptId: Schema.NullOr(KiokuAttemptId),
  maxDepth: SirkeDepth,
  maxDepthSeen: SirkeDepth,
  budget: NonNegativeInt,
  spokeCount: NonNegativeInt,
  recordCount: NonNegativeInt,
  winnerRecordId: Schema.NullOr(KiokuSirkeRecordId),
  bestRecordId: Schema.NullOr(KiokuSirkeRecordId),
  legacyId: Schema.optionalKey(NullableString),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuSirkeLoop = typeof KiokuSirkeLoop.Type;

export const KiokuSirkeRecord = Schema.Struct({
  id: KiokuSirkeRecordId,
  sirkeId: KiokuSirkeLoopId,
  parentRecordId: Schema.NullOr(KiokuSirkeRecordId),
  op: Schema.String,
  kind: SirkeRecordKind,
  depth: SirkeDepth,
  axis: SirkeAxisOrEmpty,
  axisLabel: Schema.String,
  status: SirkeStatus,
  author: Schema.String,
  summary: Schema.String,
  findings: Schema.Array(Schema.String),
  evidence: Schema.Array(Schema.String),
  assumption: NullableString,
  scores: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  problemId: Schema.NullOr(KiokuProblemId),
  attemptId: Schema.NullOr(KiokuAttemptId),
  winnerRecordId: Schema.optionalKey(Schema.NullOr(KiokuSirkeRecordId)),
  bestRecordId: Schema.optionalKey(Schema.NullOr(KiokuSirkeRecordId)),
  legacyId: Schema.optionalKey(NullableString),
  account: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  created: IsoDateTime,
});
export type KiokuSirkeRecord = typeof KiokuSirkeRecord.Type;

export type KiokuGitSyncState = "clean" | "uncommitted" | "behind" | "diverged" | "unavailable";

/** The wire carries counters only. This derives the one state label that the UI shows. */
export function deriveKiokuGitSyncState(status: KiokuGitSyncStatus | undefined): KiokuGitSyncState {
  if (
    status === undefined ||
    !status.configured ||
    !status.isGitRepo ||
    status.lastError !== null
  ) {
    return "unavailable";
  }
  if (status.behindCount > 0 && status.aheadCount > 0) return "diverged";
  if (status.behindCount > 0) return "behind";
  if (status.dirtyCount > 0 || status.aheadCount > 0) return "uncommitted";
  return "clean";
}

/**
 * The kioku gate compares the part before `@` without case, so `Agent@host` and `agent` name one
 * identity. The UI and the fallback store use this to refuse a judge who authored the attempt.
 */
export const isKiokuSelfJudge = (author: string, judge: string): boolean => {
  const identity = (name: string) => name.trim().split("@")[0]!.trim().toLowerCase();
  return identity(judge).length > 0 && identity(judge) === identity(author);
};

export const KiokuGraphSource = Schema.Literals(["server", "fallback"]);
export type KiokuGraphSource = typeof KiokuGraphSource.Type;

export const KiokuMemoryGraphSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  scope: KiokuGraphScope,
  facts: Schema.Array(Schema.Struct({ ...KiokuFact.fields, id: KiokuFactId })),
  problems: Schema.Array(MemoryGraphProblem),
  attempts: Schema.Array(
    Schema.Struct({ ...KiokuAttempt.fields, id: KiokuAttemptId, problem: KiokuProblemId }),
  ),
  factLinks: Schema.Array(KiokuFactLink),
  sirkeLoops: Schema.Array(KiokuSirkeLoop),
  sirkeRecords: Schema.Array(KiokuSirkeRecord),
  gitSync: Schema.optionalKey(KiokuGitSyncStatus),
  source: Schema.optionalKey(KiokuGraphSource),
  generatedAt: Schema.optionalKey(IsoDateTime),
});
export type KiokuMemoryGraphSnapshot = typeof KiokuMemoryGraphSnapshot.Type;
