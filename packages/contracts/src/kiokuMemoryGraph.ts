import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope } from "./auth.ts";
import { IsoDateTime, NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Canonical Kioku ID formats: F (fact), P (problem), A (attempt), S (Sirke loop), R (Sirke record). */
export const KiokuFactId = TrimmedNonEmptyString.check(Schema.isPattern(/^F.+/));
export type KiokuFactId = typeof KiokuFactId.Type;

export const KiokuProblemId = TrimmedNonEmptyString.check(Schema.isPattern(/^P.+/));
export type KiokuProblemId = typeof KiokuProblemId.Type;

export const KiokuAttemptId = TrimmedNonEmptyString.check(Schema.isPattern(/^A.+/));
export type KiokuAttemptId = typeof KiokuAttemptId.Type;

export const KiokuSirkeLoopId = TrimmedNonEmptyString.check(Schema.isPattern(/^S.+/));
export type KiokuSirkeLoopId = typeof KiokuSirkeLoopId.Type;

export const KiokuSirkeRecordId = TrimmedNonEmptyString.check(Schema.isPattern(/^R.+/));
export type KiokuSirkeRecordId = typeof KiokuSirkeRecordId.Type;

export const KiokuLinkEndpointId = TrimmedNonEmptyString.check(Schema.isPattern(/^[FP].+/));
export type KiokuLinkEndpointId = typeof KiokuLinkEndpointId.Type;

export const KiokuFactType = Schema.Literals(["user", "project", "reference", "decision"]);
export type KiokuFactType = typeof KiokuFactType.Type;

export const KiokuFact = Schema.Struct({
  id: KiokuFactId,
  title: TrimmedNonEmptyString,
  body: Schema.String,
  type: KiokuFactType,
  account: Schema.String,
  repo: Schema.String,
  tags: Schema.Array(Schema.String),
  retired: Schema.Boolean,
  retired_at: Schema.optionalKey(IsoDateTime),
  author: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuFact = typeof KiokuFact.Type;

export const KiokuProblemStatus = Schema.Literals(["open", "resolved", "closed"]);
export type KiokuProblemStatus = typeof KiokuProblemStatus.Type;

/** Canonical (non-merged) problem record; merged stubs fold into `aliases`. */
export const KiokuProblem = Schema.Struct({
  id: KiokuProblemId,
  slug: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  root_cause: Schema.String,
  status: KiokuProblemStatus,
  aliases: Schema.Array(Schema.String),
  account: Schema.String,
  repo: Schema.String,
  tags: Schema.Array(Schema.String),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuProblem = typeof KiokuProblem.Type;

export const KiokuAttemptStatus = Schema.Literals(["pending", "observed", "backfilled"]);
export type KiokuAttemptStatus = typeof KiokuAttemptStatus.Type;

export const KiokuAttemptVerdict = Schema.Literals(["pass", "fail", "partial", "inconclusive"]);
export type KiokuAttemptVerdict = typeof KiokuAttemptVerdict.Type;

export const KiokuAttempt = Schema.Struct({
  id: KiokuAttemptId,
  problem_id: KiokuProblemId,
  author: Schema.String,
  prediction: Schema.String,
  status: KiokuAttemptStatus,
  judge: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(KiokuAttemptVerdict),
  evidence: Schema.optionalKey(Schema.String),
  passed: Schema.optionalKey(Schema.Finite),
  total: Schema.optionalKey(Schema.Finite),
  score: Schema.optionalKey(Schema.Finite),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  created: IsoDateTime,
  observed_at: Schema.optionalKey(IsoDateTime),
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
  from_id: KiokuLinkEndpointId,
  to_id: KiokuLinkEndpointId,
  edge_type: KiokuFactLinkEdgeType,
  note: Schema.optionalKey(Schema.String),
  weight: Schema.Finite.pipe(Schema.withDecodingDefault(Effect.succeed(1.0))),
  account: Schema.String,
  repo: Schema.String,
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuFactLink = typeof KiokuFactLink.Type;

export const KiokuSirkeLoop = Schema.Struct({
  id: KiokuSirkeLoopId,
  slug: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  status: Schema.String,
  account: Schema.String,
  repo: Schema.String,
  author: Schema.String,
  summary: Schema.String,
  problem_id: Schema.optionalKey(KiokuProblemId),
  attempt_id: Schema.optionalKey(KiokuAttemptId),
  max_depth: NonNegativeInt,
  max_depth_seen: NonNegativeInt,
  budget: NonNegativeInt,
  spoke_count: NonNegativeInt,
  record_count: NonNegativeInt,
  winner_record_id: Schema.optionalKey(KiokuSirkeRecordId),
  best_record_id: Schema.optionalKey(KiokuSirkeRecordId),
  created: IsoDateTime,
  updated: IsoDateTime,
});
export type KiokuSirkeLoop = typeof KiokuSirkeLoop.Type;

export const KiokuSirkeAxis = Schema.Literals(["A", "B", "C", "D", "E", "F", ""]);
export type KiokuSirkeAxis = typeof KiokuSirkeAxis.Type;

export const KiokuSirkeAxisLabel = Schema.Literals([
  "premise",
  "approach",
  "scope",
  "tool",
  "order",
  "source_of_truth",
  "",
]);
export type KiokuSirkeAxisLabel = typeof KiokuSirkeAxisLabel.Type;

export const KiokuSirkeRecordStatus = Schema.Literals([
  "open",
  "go",
  "no-go",
  "running",
  "passed",
  "failed",
  "winner",
  "pruned",
  "merged-in",
  "parked",
  "closed",
  "escalated",
]);
export type KiokuSirkeRecordStatus = typeof KiokuSirkeRecordStatus.Type;

export const KiokuSirkeRecord = Schema.Struct({
  id: KiokuSirkeRecordId,
  sirke_id: KiokuSirkeLoopId,
  parent_record_id: Schema.optionalKey(KiokuSirkeRecordId),
  op: Schema.String,
  kind: Schema.String,
  depth: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
  axis: KiokuSirkeAxis,
  axis_label: KiokuSirkeAxisLabel,
  status: KiokuSirkeRecordStatus,
  author: Schema.String,
  summary: Schema.String,
  findings: Schema.Array(Schema.String),
  evidence: Schema.Array(Schema.String),
  assumption: Schema.optionalKey(Schema.String),
  scores: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
  problem_id: Schema.optionalKey(KiokuProblemId),
  attempt_id: Schema.optionalKey(KiokuAttemptId),
  winner_record_id: Schema.optionalKey(KiokuSirkeRecordId),
  best_record_id: Schema.optionalKey(KiokuSirkeRecordId),
  created: IsoDateTime,
});
export type KiokuSirkeRecord = typeof KiokuSirkeRecord.Type;

export const KiokuGitSyncState = Schema.Literals([
  "clean",
  "uncommitted",
  "behind",
  "diverged",
  "unavailable",
]);
export type KiokuGitSyncState = typeof KiokuGitSyncState.Type;

export const KiokuGitSyncStatus = Schema.Struct({
  state: KiokuGitSyncState,
  branch: Schema.optionalKey(Schema.String),
  uncommittedCount: NonNegativeInt,
  behindCount: NonNegativeInt,
  aheadCount: NonNegativeInt,
  lastSyncedAt: Schema.optionalKey(IsoDateTime),
  error: Schema.optionalKey(Schema.String),
});
export type KiokuGitSyncStatus = typeof KiokuGitSyncStatus.Type;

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

export const MemoryGraphGetInput = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  allScopes: Schema.optionalKey(Schema.Boolean),
  includeRetired: Schema.optionalKey(Schema.Boolean),
});
export type MemoryGraphGetInput = typeof MemoryGraphGetInput.Type;

export const MemoryFactUpsertInput = Schema.Struct({
  id: Schema.optionalKey(KiokuFactId),
  title: TrimmedNonEmptyString,
  body: Schema.String,
  type: KiokuFactType,
  account: Schema.String,
  repo: Schema.String,
  tags: Schema.Array(Schema.String),
});
export type MemoryFactUpsertInput = typeof MemoryFactUpsertInput.Type;

export const MemoryFactUpsertResult = Schema.Struct({
  fact: KiokuFact,
});
export type MemoryFactUpsertResult = typeof MemoryFactUpsertResult.Type;

export const MemoryFactRetireInput = Schema.Struct({
  id: KiokuFactId,
  retired: Schema.Boolean,
});
export type MemoryFactRetireInput = typeof MemoryFactRetireInput.Type;

export const MemoryFactRetireResult = Schema.Struct({
  fact: KiokuFact,
});
export type MemoryFactRetireResult = typeof MemoryFactRetireResult.Type;

export const MemoryFactLinkInput = Schema.Struct({
  from_id: KiokuLinkEndpointId,
  to_id: KiokuLinkEndpointId,
  edge_type: KiokuFactLinkEdgeType,
  note: Schema.optionalKey(Schema.String),
  weight: Schema.optionalKey(Schema.Finite),
  account: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
});
export type MemoryFactLinkInput = typeof MemoryFactLinkInput.Type;

export const MemoryFactLinkResult = Schema.Struct({
  link: KiokuFactLink,
});
export type MemoryFactLinkResult = typeof MemoryFactLinkResult.Type;

export const MemoryFactUnlinkInput = Schema.Struct({
  from_id: KiokuLinkEndpointId,
  to_id: KiokuLinkEndpointId,
  edge_type: KiokuFactLinkEdgeType,
});
export type MemoryFactUnlinkInput = typeof MemoryFactUnlinkInput.Type;

export const MemoryFactUnlinkResult = Schema.Struct({
  removed: Schema.Boolean,
});
export type MemoryFactUnlinkResult = typeof MemoryFactUnlinkResult.Type;

export const MemorySimObserveInput = Schema.Struct({
  attempt_id: KiokuAttemptId,
  judge: TrimmedNonEmptyString,
  verdict: KiokuAttemptVerdict,
  evidence: TrimmedNonEmptyString,
  passed: Schema.optionalKey(Schema.Finite),
  total: Schema.optionalKey(Schema.Finite),
});
export type MemorySimObserveInput = typeof MemorySimObserveInput.Type;

export const MemorySimObserveResult = Schema.Struct({
  attempt: KiokuAttempt,
});
export type MemorySimObserveResult = typeof MemorySimObserveResult.Type;

export const MemoryProblemMergeInput = Schema.Struct({
  source_problem_id: KiokuProblemId,
  target_problem_id: KiokuProblemId,
  reason: Schema.optionalKey(Schema.String),
});
export type MemoryProblemMergeInput = typeof MemoryProblemMergeInput.Type;

export const MemoryProblemMergeResult = Schema.Struct({
  targetProblem: KiokuProblem,
  mergedProblemId: KiokuProblemId,
});
export type MemoryProblemMergeResult = typeof MemoryProblemMergeResult.Type;

export const MemoryGitSyncInput = Schema.Struct({});
export type MemoryGitSyncInput = typeof MemoryGitSyncInput.Type;

export const MemoryGitSyncResult = Schema.Struct({
  gitSync: KiokuGitSyncStatus,
});
export type MemoryGitSyncResult = typeof MemoryGitSyncResult.Type;

/**
 * Memory write scopes kept separate from `CLIENT_GUARDED_RPC_SCOPES` until `WsRpcGroup`
 * registers `memory.*` handlers on the server.
 */
export const MEMORY_GUARDED_RPC_SCOPES = {
  [MEMORY_WS_METHODS.factUpsert]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factRetire]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factLink]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.factUnlink]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.simObserve]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.problemMerge]: AuthOrchestrationOperateScope,
  [MEMORY_WS_METHODS.gitSync]: AuthOrchestrationOperateScope,
} as const;
export type MemoryGuardedRpcTag = keyof typeof MEMORY_GUARDED_RPC_SCOPES;
