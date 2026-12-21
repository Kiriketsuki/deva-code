import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const KiokuFactType = Schema.Literals(["user", "project", "reference", "decision"]);
export type KiokuFactType = typeof KiokuFactType.Type;

export const KiokuFactEdgeType = Schema.Literals([
  "relates_to",
  "supersedes",
  "contradicts",
  "belongs_to",
]);
export type KiokuFactEdgeType = typeof KiokuFactEdgeType.Type;

export const KiokuFactStatus = Schema.Literals(["active", "retired"]);
export type KiokuFactStatus = typeof KiokuFactStatus.Type;

export const KiokuProblemStatus = Schema.Literals(["open", "closed", "merged"]);
export type KiokuProblemStatus = typeof KiokuProblemStatus.Type;

export const KiokuAttemptStatus = Schema.Literals(["pending", "observed", "backfilled"]);
export type KiokuAttemptStatus = typeof KiokuAttemptStatus.Type;

export const SirkeAxis = Schema.Literals(["A", "B", "C", "D", "E", "F"]);
export type SirkeAxis = typeof SirkeAxis.Type;

export const SirkeAxisOrEmpty = Schema.Literals(["A", "B", "C", "D", "E", "F", ""]);
export type SirkeAxisOrEmpty = typeof SirkeAxisOrEmpty.Type;

export const SIRKE_AXIS_LABELS: Readonly<Record<SirkeAxis, string>> = {
  A: "premise",
  B: "approach",
  C: "scope",
  D: "tool",
  E: "order",
  F: "source_of_truth",
};

export const SirkeRecordKind = Schema.Literals([
  "open",
  "circle",
  "verdict",
  "idea",
  "spoke",
  "turn",
  "comparison",
  "decision",
  "postmortem",
  "escalation",
]);
export type SirkeRecordKind = typeof SirkeRecordKind.Type;

export const SirkeSpokeKind = Schema.Literals(["spoke", "idea", "turn", "postmortem"]);
export type SirkeSpokeKind = typeof SirkeSpokeKind.Type;

export const SirkeVerdictStatus = Schema.Literals(["go", "no-go"]);
export type SirkeVerdictStatus = typeof SirkeVerdictStatus.Type;

export const SirkeSpokeStatus = Schema.Literals([
  "open",
  "running",
  "passed",
  "failed",
  "winner",
  "pruned",
  "merged-in",
  "parked",
]);
export type SirkeSpokeStatus = typeof SirkeSpokeStatus.Type;

export const SirkeCompareStatus = Schema.Literals(["open", "passed", "failed", "closed"]);
export type SirkeCompareStatus = typeof SirkeCompareStatus.Type;

export const SirkeDecideStatus = Schema.Literals([
  "winner",
  "pruned",
  "merged-in",
  "parked",
  "closed",
  "go",
]);
export type SirkeDecideStatus = typeof SirkeDecideStatus.Type;

export const SirkeEscalateStatus = Schema.Literals(["escalated", "parked"]);
export type SirkeEscalateStatus = typeof SirkeEscalateStatus.Type;

export const SirkeStatus = Schema.Literals([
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
export type SirkeStatus = typeof SirkeStatus.Type;

export const SirkeDepth = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }));
export type SirkeDepth = typeof SirkeDepth.Type;

export const KiokuSourceRef = Schema.Struct({
  path: TrimmedNonEmptyString,
  sha256: Schema.String,
  frontmatter: Schema.String,
  key: Schema.optionalKey(TrimmedNonEmptyString),
});
export type KiokuSourceRef = typeof KiokuSourceRef.Type;

export const KiokuFact = Schema.Struct({
  id: TrimmedNonEmptyString,
  type: KiokuFactType,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  body: Schema.String,
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  status: KiokuFactStatus,
  retired: Schema.NullOr(Schema.String),
  actor: Schema.String,
  created: Schema.String,
  updated: Schema.String,
  source: Schema.optionalKey(Schema.NullOr(KiokuSourceRef)),
});
export type KiokuFact = typeof KiokuFact.Type;

export const KiokuFactLink = Schema.Struct({
  fromId: TrimmedNonEmptyString,
  toId: TrimmedNonEmptyString,
  edgeType: KiokuFactEdgeType,
  note: Schema.String,
  weight: Schema.Finite,
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  actor: Schema.String,
  created: Schema.String,
  updated: Schema.String,
});
export type KiokuFactLink = typeof KiokuFactLink.Type;

export const KiokuProblem = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  slug: Schema.String,
  notes: Schema.String,
  domain: Schema.String,
  openedRound: Schema.String,
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  status: KiokuProblemStatus,
  statusReason: Schema.String,
  cites: Schema.Int,
  actor: Schema.String,
  created: Schema.String,
  updated: Schema.String,
  source: Schema.optionalKey(Schema.NullOr(KiokuSourceRef)),
});
export type KiokuProblem = typeof KiokuProblem.Type;

export const KiokuAttemptObservation = Schema.Struct({
  judge: TrimmedNonEmptyString,
  evidence: TrimmedNonEmptyString,
  fixed: Schema.Array(Schema.String),
  missed: Schema.Array(Schema.String),
  passed: Schema.Int,
  total: Schema.Int,
  ts: Schema.String,
  eid: Schema.String,
});
export type KiokuAttemptObservation = typeof KiokuAttemptObservation.Type;

export const KiokuAttempt = Schema.Struct({
  id: TrimmedNonEmptyString,
  problem: TrimmedNonEmptyString,
  author: TrimmedNonEmptyString,
  round: Schema.String,
  sample: Schema.String,
  accepted: Schema.Boolean,
  backfilled: Schema.Boolean,
  what: Schema.String,
  files: Schema.Array(Schema.String),
  predicted: Schema.Array(Schema.String),
  domain: Schema.String,
  axis: SirkeAxisOrEmpty,
  assumption: Schema.String,
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  status: KiokuAttemptStatus,
  created: Schema.String,
  observation: Schema.NullOr(KiokuAttemptObservation),
});
export type KiokuAttempt = typeof KiokuAttempt.Type;

export const SirkeRecord = Schema.Struct({
  id: TrimmedNonEmptyString,
  sirkeId: TrimmedNonEmptyString,
  parentRecordId: Schema.NullOr(Schema.String),
  kind: SirkeRecordKind,
  depth: SirkeDepth,
  axis: SirkeAxisOrEmpty,
  status: SirkeStatus,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  findings: Schema.Array(Schema.String),
  evidence: Schema.Array(Schema.String),
  assumption: Schema.NullOr(Schema.String),
  scores: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  problemId: Schema.NullOr(Schema.String),
  attemptId: Schema.NullOr(Schema.String),
  legacyId: Schema.NullOr(Schema.String),
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  at: Schema.String,
  eid: Schema.String,
  branch: Schema.optionalKey(Schema.NullOr(Schema.String)),
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type SirkeRecord = typeof SirkeRecord.Type;

export const SirkeSpokeSummary = Schema.Struct({
  id: TrimmedNonEmptyString,
  depth: SirkeDepth,
  axis: SirkeAxisOrEmpty,
  status: SirkeStatus,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  branch: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
});
export type SirkeSpokeSummary = typeof SirkeSpokeSummary.Type;

export const SirkeLoop = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  slug: Schema.String,
  status: SirkeStatus,
  depth: SirkeDepth,
  maxDepth: SirkeDepth,
  budget: Schema.Int,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  account: TrimmedNonEmptyString,
  repo: TrimmedNonEmptyString,
  problemId: Schema.NullOr(Schema.String),
  attemptId: Schema.NullOr(Schema.String),
  winnerRecordId: Schema.NullOr(Schema.String),
  bestRecordId: Schema.NullOr(Schema.String),
  openFindings: Schema.Array(Schema.String),
  axesUsedByDepth: Schema.Record(Schema.String, Schema.Array(SirkeAxis)),
  spokes: Schema.Array(SirkeSpokeSummary),
  statusLine: Schema.String,
  escalated: Schema.Boolean,
  created: Schema.String,
  updated: Schema.String,
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type SirkeLoop = typeof SirkeLoop.Type;

export const KiokuGitSyncStatus = Schema.Struct({
  configured: Schema.Boolean,
  repoDir: Schema.NullOr(Schema.String),
  isGitRepo: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  dirtyCount: Schema.Int,
  aheadCount: Schema.Int,
  behindCount: Schema.Int,
  hasRemote: Schema.Boolean,
  lastError: Schema.NullOr(Schema.String),
});
export type KiokuGitSyncStatus = typeof KiokuGitSyncStatus.Type;

export const KiokuGitSyncResult = Schema.Struct({
  committed: Schema.Boolean,
  pulled: Schema.Boolean,
  pushed: Schema.Boolean,
  commitSha: Schema.NullOr(Schema.String),
  status: KiokuGitSyncStatus,
});
export type KiokuGitSyncResult = typeof KiokuGitSyncResult.Type;

export const KiokuGraphScope = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  repo: Schema.NullOr(Schema.String),
  allScopes: Schema.Boolean,
});
export type KiokuGraphScope = typeof KiokuGraphScope.Type;

export const KiokuGraphSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  configured: Schema.Boolean,
  repoDir: Schema.NullOr(Schema.String),
  scope: KiokuGraphScope,
  facts: Schema.Array(KiokuFact),
  problems: Schema.Array(KiokuProblem),
  attempts: Schema.Array(KiokuAttempt),
  factLinks: Schema.Array(KiokuFactLink),
  sirkeLoops: Schema.Array(SirkeLoop),
  sirkeRecords: Schema.Array(SirkeRecord),
  anomalies: Schema.Array(Schema.String),
  brokenLines: Schema.Array(Schema.String),
  gitSync: KiokuGitSyncStatus,
});
export type KiokuGraphSnapshot = typeof KiokuGraphSnapshot.Type;

export const KiokuProviderEnforcementMode = Schema.Literals([
  "hard-enforced",
  "mcp-controlled",
  "advisory",
]);
export type KiokuProviderEnforcementMode = typeof KiokuProviderEnforcementMode.Type;

export const KiokuProviderDriverKind = Schema.Literals([
  "claudeAgent",
  "codex",
  "antigravity",
  "opencode",
  "pi",
  "deepseekHarness",
  "acpRegistry",
]);
export type KiokuProviderDriverKind = typeof KiokuProviderDriverKind.Type;

export const KiokuProviderMemoryPolicy = Schema.Struct({
  driverKind: KiokuProviderDriverKind,
  mode: KiokuProviderEnforcementMode,
  active: Schema.Boolean,
  mechanism: Schema.String,
});
export type KiokuProviderMemoryPolicy = typeof KiokuProviderMemoryPolicy.Type;

export function buildKiokuProviderMemoryPolicies(settings: {
  readonly kiokuMemoryEnabled: boolean;
  readonly disableNativeProviderMemory: boolean;
}): ReadonlyArray<KiokuProviderMemoryPolicy> {
  const suppress = settings.kiokuMemoryEnabled && settings.disableNativeProviderMemory;
  return [
    {
      driverKind: "claudeAgent",
      mode: "hard-enforced",
      active: suppress,
      mechanism: "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1",
    },
    {
      driverKind: "codex",
      mode: "hard-enforced",
      active: suppress,
      mechanism: "features.memories=false, memories.*=false",
    },
    {
      driverKind: "opencode",
      mode: "mcp-controlled",
      active: settings.kiokuMemoryEnabled,
      mechanism: "Deva MCP + session instructions",
    },
    {
      driverKind: "pi",
      mode: "mcp-controlled",
      active: settings.kiokuMemoryEnabled,
      mechanism: "Deva MCP + extension system section",
    },
    {
      driverKind: "deepseekHarness",
      mode: "advisory",
      active: settings.kiokuMemoryEnabled,
      mechanism: "Deva MCP + ACP prompt context",
    },
    {
      driverKind: "acpRegistry",
      mode: "advisory",
      active: settings.kiokuMemoryEnabled,
      mechanism: "Deva MCP + ACP prompt context (advisory for custom agents)",
    },
    {
      driverKind: "antigravity",
      mode: "advisory",
      active: suppress,
      mechanism: "System prompt directive + Deva MCP (advisory)",
    },
  ];
}

export const KiokuMemoryErrorCode = Schema.Literals([
  "not_configured",
  "validation",
  "gate_refused",
  "not_found",
  "sirke_invariant",
  "lock_busy",
  "storage",
  "git",
]);
export type KiokuMemoryErrorCode = typeof KiokuMemoryErrorCode.Type;

export class KiokuMemoryRpcError extends Schema.TaggedError<KiokuMemoryRpcError>()(
  "KiokuMemoryRpcError",
  {
    code: KiokuMemoryErrorCode,
    message: Schema.String,
  },
) {}

export const MemoryGraphGetInput = Schema.Struct({
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  allScopes: Schema.optionalKey(Schema.Boolean),
  includeRetired: Schema.optionalKey(Schema.Boolean),
});
export type MemoryGraphGetInput = typeof MemoryGraphGetInput.Type;

export const MemoryFactUpsertInput = Schema.Struct({
  id: Schema.optionalKey(TrimmedNonEmptyString),
  type: KiokuFactType,
  name: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  body: Schema.String,
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
  // A put over a retired fact brings it back, so the caller must ask for that.
  reactivate: Schema.optionalKey(Schema.Boolean),
});
export type MemoryFactUpsertInput = typeof MemoryFactUpsertInput.Type;

export const MemoryFactRetireInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  reason: TrimmedNonEmptyString,
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemoryFactRetireInput = typeof MemoryFactRetireInput.Type;

export const MemoryFactLinkInput = Schema.Struct({
  fromId: TrimmedNonEmptyString,
  toId: TrimmedNonEmptyString,
  edgeType: KiokuFactEdgeType,
  note: Schema.optionalKey(Schema.String),
  weight: Schema.optionalKey(Schema.Finite),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemoryFactLinkInput = typeof MemoryFactLinkInput.Type;

export const MemoryFactUnlinkInput = Schema.Struct({
  fromId: TrimmedNonEmptyString,
  toId: TrimmedNonEmptyString,
  edgeType: KiokuFactEdgeType,
  reason: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemoryFactUnlinkInput = typeof MemoryFactUnlinkInput.Type;

export const MemoryFactUnlinkResult = Schema.Struct({
  removed: Schema.Boolean,
  fromId: TrimmedNonEmptyString,
  toId: TrimmedNonEmptyString,
  edgeType: KiokuFactEdgeType,
});
export type MemoryFactUnlinkResult = typeof MemoryFactUnlinkResult.Type;

export const MemorySimCiteInput = Schema.Struct({
  problem: TrimmedNonEmptyString,
  note: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySimCiteInput = typeof MemorySimCiteInput.Type;

export const MemorySimPredictInput = Schema.Struct({
  problem: TrimmedNonEmptyString,
  newProblemName: Schema.optionalKey(TrimmedNonEmptyString),
  newProblemNotes: Schema.optionalKey(Schema.String),
  author: TrimmedNonEmptyString,
  round: Schema.optionalKey(TrimmedNonEmptyString),
  sample: Schema.optionalKey(Schema.String),
  accepted: Schema.optionalKey(Schema.Boolean),
  backfilled: Schema.optionalKey(Schema.Boolean),
  what: TrimmedNonEmptyString,
  files: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  predicted: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  domain: Schema.optionalKey(TrimmedNonEmptyString),
  axis: Schema.optionalKey(SirkeAxisOrEmpty),
  assumption: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySimPredictInput = typeof MemorySimPredictInput.Type;

export const MemorySimObserveInput = Schema.Struct({
  attempt: TrimmedNonEmptyString,
  judge: TrimmedNonEmptyString,
  evidence: TrimmedNonEmptyString,
  fixed: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  missed: Schema.optionalKey(Schema.Array(TrimmedNonEmptyString)),
  passed: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  total: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySimObserveInput = typeof MemorySimObserveInput.Type;

export const MemoryProblemMergeInput = Schema.Struct({
  from: TrimmedNonEmptyString,
  into: TrimmedNonEmptyString,
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemoryProblemMergeInput = typeof MemoryProblemMergeInput.Type;

export const MemorySirkeOpenInput = Schema.Struct({
  title: TrimmedNonEmptyString,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  slug: Schema.optionalKey(Schema.String),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  assumption: Schema.optionalKey(Schema.String),
  findings: Schema.optionalKey(Schema.Array(Schema.String)),
  evidence: Schema.optionalKey(Schema.Array(Schema.String)),
  maxDepth: Schema.optionalKey(SirkeDepth),
  budget: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  legacyId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeOpenInput = typeof MemorySirkeOpenInput.Type;

export const MemorySirkeVerdictInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  status: SirkeVerdictStatus,
  depth: SirkeDepth,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  findings: Schema.Array(Schema.String),
  evidence: Schema.Array(TrimmedNonEmptyString),
  parentRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  assumption: Schema.optionalKey(Schema.String),
  legacyId: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeVerdictInput = typeof MemorySirkeVerdictInput.Type;

export const MemorySirkeSpokeInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  depth: SirkeDepth,
  axis: SirkeAxisOrEmpty,
  status: SirkeSpokeStatus,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  kind: Schema.optionalKey(SirkeSpokeKind),
  parentRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  assumption: Schema.optionalKey(Schema.String),
  findings: Schema.optionalKey(Schema.Array(Schema.String)),
  evidence: Schema.optionalKey(Schema.Array(Schema.String)),
  legacyId: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(TrimmedNonEmptyString),
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeSpokeInput = typeof MemorySirkeSpokeInput.Type;

export const MemorySirkeCompareInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  depth: SirkeDepth,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  evidence: Schema.Array(TrimmedNonEmptyString),
  scores: Schema.Record(Schema.String, Schema.Unknown),
  parentRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  status: Schema.optionalKey(SirkeCompareStatus),
  findings: Schema.optionalKey(Schema.Array(Schema.String)),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  assumption: Schema.optionalKey(Schema.String),
  legacyId: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeCompareInput = typeof MemorySirkeCompareInput.Type;

export const MemorySirkeDecideInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  depth: SirkeDepth,
  status: SirkeDecideStatus,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  evidence: Schema.Array(TrimmedNonEmptyString),
  parentRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  winnerRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  scores: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  findings: Schema.optionalKey(Schema.Array(Schema.String)),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  assumption: Schema.optionalKey(Schema.String),
  legacyId: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeDecideInput = typeof MemorySirkeDecideInput.Type;

export const MemorySirkeEscalateInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
  depth: SirkeDepth,
  author: TrimmedNonEmptyString,
  summary: Schema.String,
  evidence: Schema.Array(TrimmedNonEmptyString),
  parentRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  status: Schema.optionalKey(SirkeEscalateStatus),
  bestRecordId: Schema.optionalKey(TrimmedNonEmptyString),
  findings: Schema.optionalKey(Schema.Array(Schema.String)),
  assumption: Schema.optionalKey(Schema.String),
  problemId: Schema.optionalKey(TrimmedNonEmptyString),
  attemptId: Schema.optionalKey(TrimmedNonEmptyString),
  legacyId: Schema.optionalKey(Schema.String),
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  actor: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeEscalateInput = typeof MemorySirkeEscalateInput.Type;

export const MemorySirkeListInput = Schema.Struct({
  account: Schema.optionalKey(TrimmedNonEmptyString),
  repo: Schema.optionalKey(TrimmedNonEmptyString),
  status: Schema.optionalKey(SirkeStatus),
  threadId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type MemorySirkeListInput = typeof MemorySirkeListInput.Type;

export const MemorySirkeListResult = Schema.Struct({
  loops: Schema.Array(SirkeLoop),
});
export type MemorySirkeListResult = typeof MemorySirkeListResult.Type;

export const MemorySirkeGetInput = Schema.Struct({
  sirkeId: TrimmedNonEmptyString,
});
export type MemorySirkeGetInput = typeof MemorySirkeGetInput.Type;

export const MemorySirkeGetResult = Schema.Struct({
  loop: SirkeLoop,
  records: Schema.Array(SirkeRecord),
});
export type MemorySirkeGetResult = typeof MemorySirkeGetResult.Type;

export const MemoryGitSyncInput = Schema.Struct({
  commitMessage: Schema.optionalKey(TrimmedNonEmptyString),
  push: Schema.optionalKey(Schema.Boolean),
});
export type MemoryGitSyncInput = typeof MemoryGitSyncInput.Type;
