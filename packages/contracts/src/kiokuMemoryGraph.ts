import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope } from "./auth.ts";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Canonical memory model. It follows the `#46` camelCase `memory.graph.get` snapshot.
 * The `#198` `kioku graph --json` payload uses snake_case keys. The client codec in
 * `client-runtime/rpc/memoryWireCodec.ts` renames them before it decodes with these schemas.
 */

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
  Schema.isPattern(kiokuIdPattern("R")),
);
export type KiokuSirkeRecordId = typeof KiokuSirkeRecordId.Type;

export const KiokuLinkEndpointId = TrimmedNonEmptyString.check(
  Schema.isPattern(kiokuIdPattern("FP")),
);
export type KiokuLinkEndpointId = typeof KiokuLinkEndpointId.Type;

const NullableString = Schema.NullOr(Schema.String);

/** A `#46` fact or problem carries a source reference object. The UI does not read it. */
const OpaqueSource = Schema.NullOr(Schema.Unknown);

/** Fact types the `memory.fact.upsert` input accepts. A read can return other strings. */
export const KiokuFactType = Schema.Literals(["user", "project", "reference", "decision"]);
export type KiokuFactType = typeof KiokuFactType.Type;

/** `retired` holds the retire reason, or `null` for an active fact. */
export const KiokuFact = Schema.Struct({
  id: KiokuFactId,
  type: Schema.String,
  name: NullableString,
  description: NullableString,
  body: Schema.String,
  account: Schema.String,
  repo: Schema.String,
  status: NullableString,
  retired: NullableString,
  actor: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(OpaqueSource),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuFact = typeof KiokuFact.Type;

export const KiokuProblem = Schema.Struct({
  id: KiokuProblemId,
  slug: Schema.String,
  name: NullableString,
  notes: NullableString,
  domain: Schema.optionalKey(Schema.String),
  openedRound: Schema.optionalKey(Schema.String),
  status: NullableString,
  statusReason: Schema.optionalKey(Schema.String),
  cites: Schema.optionalKey(Schema.Finite),
  // `#46` omits `aliases` on a bare problem. The decode default keeps the type a plain array.
  aliases: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  actor: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(OpaqueSource),
  account: Schema.String,
  repo: Schema.String,
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuProblem = typeof KiokuProblem.Type;

export const KiokuAttemptState = Schema.Literals(["pending", "observed", "backfilled"]);
export type KiokuAttemptState = typeof KiokuAttemptState.Type;

export const KiokuAttemptObservation = Schema.Struct({
  judge: Schema.String,
  evidence: Schema.String,
  fixed: Schema.Array(Schema.String),
  missed: Schema.Array(Schema.String),
  passed: Schema.NullOr(Schema.Finite),
  total: Schema.NullOr(Schema.Finite),
  ts: Schema.optionalKey(Schema.String),
  eid: Schema.optionalKey(Schema.String),
});
export type KiokuAttemptObservation = typeof KiokuAttemptObservation.Type;

export const KiokuAttempt = Schema.Struct({
  id: KiokuAttemptId,
  problem: KiokuProblemId,
  author: Schema.String,
  what: NullableString,
  axis: Schema.optionalKey(Schema.String),
  assumption: Schema.optionalKey(NullableString),
  round: Schema.optionalKey(Schema.String),
  sample: Schema.optionalKey(Schema.String),
  accepted: Schema.optionalKey(Schema.Boolean),
  backfilled: Schema.optionalKey(Schema.Boolean),
  files: Schema.Array(Schema.String),
  predicted: Schema.Array(Schema.String),
  domain: Schema.optionalKey(Schema.String),
  account: Schema.String,
  repo: Schema.String,
  created: IsoDateTime,
  observation: Schema.NullOr(KiokuAttemptObservation),
  state: Schema.optionalKey(KiokuAttemptState),
});
export type KiokuAttempt = typeof KiokuAttempt.Type;

export const KiokuFactLinkEdgeType = Schema.Literals([
  "relates_to",
  "supersedes",
  "contradicts",
  "belongs_to",
]);
export type KiokuFactLinkEdgeType = typeof KiokuFactLinkEdgeType.Type;

export const KiokuFactLink = Schema.Struct({
  fromId: KiokuLinkEndpointId,
  toId: KiokuLinkEndpointId,
  edgeType: KiokuFactLinkEdgeType,
  note: NullableString,
  weight: Schema.Finite,
  account: Schema.String,
  repo: Schema.String,
  actor: Schema.optionalKey(Schema.String),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuFactLink = typeof KiokuFactLink.Type;

/** `status` is an open string on the wire (`open`, `running`, `winner`, ...). */
export const KiokuSirkeLoop = Schema.Struct({
  id: KiokuSirkeLoopId,
  slug: Schema.String,
  title: Schema.String,
  status: Schema.String,
  account: Schema.String,
  repo: Schema.String,
  author: Schema.String,
  summary: Schema.String,
  problemId: Schema.NullOr(KiokuProblemId),
  attemptId: Schema.NullOr(KiokuAttemptId),
  maxDepth: NonNegativeInt,
  maxDepthSeen: NonNegativeInt,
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

export const KiokuSirkeAxis = Schema.Literals(["A", "B", "C", "D", "E", "F", ""]);
export type KiokuSirkeAxis = typeof KiokuSirkeAxis.Type;

export const KiokuSirkeRecord = Schema.Struct({
  id: KiokuSirkeRecordId,
  sirkeId: KiokuSirkeLoopId,
  parentRecordId: Schema.NullOr(KiokuSirkeRecordId),
  op: Schema.String,
  kind: Schema.String,
  depth: NonNegativeInt,
  axis: KiokuSirkeAxis,
  axisLabel: Schema.String,
  status: Schema.String,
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

export const KiokuGitSyncStatus = Schema.Struct({
  configured: Schema.Boolean,
  repoDir: NullableString,
  isGitRepo: Schema.Boolean,
  branch: NullableString,
  dirtyCount: NonNegativeInt,
  aheadCount: NonNegativeInt,
  behindCount: NonNegativeInt,
  hasRemote: Schema.Boolean,
  lastError: NullableString,
});
export type KiokuGitSyncStatus = typeof KiokuGitSyncStatus.Type;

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

export const KiokuGraphScope = Schema.Struct({
  account: Schema.optionalKey(Schema.NullOr(Schema.String)),
  repo: Schema.optionalKey(Schema.NullOr(Schema.String)),
  allScopes: Schema.Boolean,
});
export type KiokuGraphScope = typeof KiokuGraphScope.Type;

export const KiokuMemoryGraphSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  scope: KiokuGraphScope,
  facts: Schema.Array(KiokuFact),
  problems: Schema.Array(KiokuProblem),
  attempts: Schema.Array(KiokuAttempt),
  factLinks: Schema.Array(KiokuFactLink),
  sirkeLoops: Schema.Array(KiokuSirkeLoop),
  sirkeRecords: Schema.Array(KiokuSirkeRecord),
  gitSync: Schema.optionalKey(KiokuGitSyncStatus),
  source: Schema.optionalKey(KiokuGraphSource),
  generatedAt: Schema.optionalKey(IsoDateTime),
});
export type KiokuMemoryGraphSnapshot = typeof KiokuMemoryGraphSnapshot.Type;

export const MEMORY_WS_METHODS = {
  graphGet: "memory.graph.get",
  factUpsert: "memory.fact.upsert",
  factRetire: "memory.fact.retire",
  factLink: "memory.fact.link",
  factUnlink: "memory.fact.unlink",
  simObserve: "memory.sim.observe",
  problemMerge: "memory.problem.merge",
  gitSync: "memory.git.sync",
} as const;
export type MemoryWsMethod = (typeof MEMORY_WS_METHODS)[keyof typeof MEMORY_WS_METHODS];

export const KiokuMemoryRpcErrorCode = Schema.Literals([
  "not_configured",
  "validation",
  "gate_refused",
  "not_found",
  "sirke_invariant",
  "lock_busy",
  "storage",
  "git",
]);
export type KiokuMemoryRpcErrorCode = typeof KiokuMemoryRpcErrorCode.Type;

export class KiokuMemoryRpcError extends Schema.TaggedError<KiokuMemoryRpcError>()(
  "KiokuMemoryRpcError",
  {
    code: KiokuMemoryRpcErrorCode,
    message: Schema.String,
  },
) {}

/**
 * Scope fields every write RPC accepts. The server fills an omitted key from its default scope.
 * `#46` rejects an empty string, so a client omits a blank field.
 */
const writeScopeFields = {
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
} as const;

export const MemoryGraphGetInput = Schema.Struct({
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  allScopes: Schema.optionalKey(Schema.Boolean),
  includeRetired: Schema.optionalKey(Schema.Boolean),
});
export type MemoryGraphGetInput = typeof MemoryGraphGetInput.Type;

/** Upserting an existing ID also clears its retired state. This is how the UI unretires. */
export const MemoryFactUpsertInput = Schema.Struct({
  id: Schema.optionalKey(KiokuFactId),
  type: KiokuFactType,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  body: Schema.String,
  ...writeScopeFields,
});
export type MemoryFactUpsertInput = typeof MemoryFactUpsertInput.Type;

export const MemoryFactUpsertResult = KiokuFact;
export type MemoryFactUpsertResult = typeof MemoryFactUpsertResult.Type;

export const MemoryFactRetireInput = Schema.Struct({
  id: KiokuFactId,
  reason: TrimmedNonEmptyString,
  ...writeScopeFields,
});
export type MemoryFactRetireInput = typeof MemoryFactRetireInput.Type;

export const MemoryFactRetireResult = KiokuFact;
export type MemoryFactRetireResult = typeof MemoryFactRetireResult.Type;

export const MemoryFactLinkInput = Schema.Struct({
  fromId: KiokuLinkEndpointId,
  toId: KiokuLinkEndpointId,
  edgeType: KiokuFactLinkEdgeType,
  note: Schema.optionalKey(Schema.String),
  weight: Schema.optionalKey(Schema.Finite),
  ...writeScopeFields,
});
export type MemoryFactLinkInput = typeof MemoryFactLinkInput.Type;

export const MemoryFactLinkResult = KiokuFactLink;
export type MemoryFactLinkResult = typeof MemoryFactLinkResult.Type;

export const MemoryFactUnlinkInput = Schema.Struct({
  fromId: KiokuLinkEndpointId,
  toId: KiokuLinkEndpointId,
  edgeType: KiokuFactLinkEdgeType,
  reason: Schema.optionalKey(Schema.String),
  ...writeScopeFields,
});
export type MemoryFactUnlinkInput = typeof MemoryFactUnlinkInput.Type;

export const MemoryFactUnlinkResult = Schema.Struct({
  removed: Schema.Boolean,
  fromId: KiokuLinkEndpointId,
  toId: KiokuLinkEndpointId,
  edgeType: KiokuFactLinkEdgeType,
});
export type MemoryFactUnlinkResult = typeof MemoryFactUnlinkResult.Type;

export const MemorySimObserveInput = Schema.Struct({
  attempt: KiokuAttemptId,
  judge: TrimmedNonEmptyString,
  evidence: TrimmedNonEmptyString,
  fixed: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  missed: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  passed: NonNegativeInt,
  total: NonNegativeInt,
  ...writeScopeFields,
});
export type MemorySimObserveInput = typeof MemorySimObserveInput.Type;

export const MemorySimObserveResult = KiokuAttempt;
export type MemorySimObserveResult = typeof MemorySimObserveResult.Type;

export const MemoryProblemMergeInput = Schema.Struct({
  from: KiokuProblemId,
  into: KiokuProblemId,
  ...writeScopeFields,
});
export type MemoryProblemMergeInput = typeof MemoryProblemMergeInput.Type;

/** The server returns the target problem after the merge. */
export const MemoryProblemMergeResult = KiokuProblem;
export type MemoryProblemMergeResult = typeof MemoryProblemMergeResult.Type;

export const MemoryGitSyncInput = Schema.Struct({
  commitMessage: Schema.optionalKey(TrimmedNonEmptyString),
  push: Schema.optionalKey(Schema.Boolean),
});
export type MemoryGitSyncInput = typeof MemoryGitSyncInput.Type;

export const MemoryGitSyncResult = Schema.Struct({
  committed: Schema.Boolean,
  pulled: Schema.Boolean,
  pushed: Schema.Boolean,
  commitSha: NullableString,
  status: KiokuGitSyncStatus,
});
export type MemoryGitSyncResult = typeof MemoryGitSyncResult.Type;

/**
 * Memory write scopes kept separate from `CLIENT_GUARDED_RPC_SCOPES` until `WsRpcGroup`
 * registers `memory.*` handlers on the server. A git sync can commit and push, so it
 * needs the source-control scope.
 */
export const MEMORY_GUARDED_RPC_SCOPES = {
  [MEMORY_WS_METHODS.factUpsert]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factRetire]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factLink]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factUnlink]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.simObserve]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.problemMerge]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.gitSync]: AuthSourceControlWriteScope,
} as const;
export type MemoryGuardedRpcTag = keyof typeof MEMORY_GUARDED_RPC_SCOPES;
