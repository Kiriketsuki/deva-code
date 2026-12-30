import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { GovernanceRoleId } from "./governanceRoles.ts";
import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  ForwardCompatibleMergeBlockCause,
  ForwardCompatibleMergeBlockCauseCode,
  ForwardCompatibleMergeBlockCauses,
} from "./mergeBlockCauses.ts";

export const OWNER_SCOPE_TARGET_MAX_LENGTH = 200;
export const OWNER_SCOPE_PATHS_MAX_ITEMS = 50;
export const OWNER_SCOPE_PATH_MAX_LENGTH = 300;
export const THREAD_STAKEHOLDERS_MAX_ITEMS = 16;

export const OwnerScopeKind = Schema.Literals(["product", "repo", "subproduct"]);
export type OwnerScopeKind = typeof OwnerScopeKind.Type;

export const OwnerScope = Schema.Struct({
  kind: OwnerScopeKind,
  target: TrimmedNonEmptyString.check(Schema.isMaxLength(OWNER_SCOPE_TARGET_MAX_LENGTH)),
  paths: Schema.optional(
    Schema.Array(
      TrimmedNonEmptyString.check(Schema.isMaxLength(OWNER_SCOPE_PATH_MAX_LENGTH)),
    ).check(Schema.isMaxLength(OWNER_SCOPE_PATHS_MAX_ITEMS)),
  ),
});
export type OwnerScope = typeof OwnerScope.Type;

export const OrchMergeMode = Schema.Literals(["autonomous", "report_to_owner"]);
export type OrchMergeMode = typeof OrchMergeMode.Type;

/** One Owner an Orch serves. An Orch that spans two or more Owners has one edge per Owner. */
export const StakeholderEdge = Schema.Struct({
  ownerThreadId: ThreadId,
  orchMergeMode: OrchMergeMode,
});
export type StakeholderEdge = typeof StakeholderEdge.Type;

export const ThreadStakeholders = Schema.Array(StakeholderEdge).check(
  Schema.isMaxLength(THREAD_STAKEHOLDERS_MAX_ITEMS),
);

/**
 * The strictest stakeholder wins. An Orch with no stakeholder edge fails closed and reports.
 */
export function resolveStrictestOrchMergeMode(
  stakeholders: ReadonlyArray<StakeholderEdge>,
): OrchMergeMode {
  if (stakeholders.length === 0) return "report_to_owner";
  return stakeholders.every((edge) => edge.orchMergeMode === "autonomous")
    ? "autonomous"
    : "report_to_owner";
}

export const MainMergeGrantPreset = Schema.Literals([
  "human_only",
  "standard",
  "strict",
  "autonomous",
]);
export type MainMergeGrantPreset = typeof MainMergeGrantPreset.Type;

/**
 * The anti-gaming checks every automatic main merge must pass under `standard` and `strict`.
 * The server verifies each one against `(headSha, baseSha, diffHash)` and fails closed.
 * `human_only` allows no automatic main merge, so it needs none of them.
 */
export const MAIN_MERGE_INVARIANTS = [
  /** First-run green required checks from allowlisted GitHub App ids, never agent output. */
  "first_run_green_checks",
  /** No protected path changes, and no change to the `scripts` of a `package.json`. */
  "protected_paths_untouched",
  /** No deleted tests, no new `.skip`/`.only`, and no drop in test count or coverage. */
  "monotonic_test_ratchet",
  /** A read-only reviewer of a different model family returns GO bound to `headSha`. */
  "independent_gate_review",
  /** Clean mergeable state, not a draft, no open review threads, within the caps. */
  "pr_hygiene",
] as const;
export type MainMergeInvariant = (typeof MAIN_MERGE_INVARIANTS)[number];

/**
 * CI, lint, type and coverage configuration, CI scripts, and the role, policy, gate and migration
 * files. A pattern without a slash matches the file name at any depth. Matching ignores case.
 * Standard and Strict always include these paths, even for grants saved before a path was added.
 */
export const DEFAULT_MAIN_MERGE_PROTECTED_PATHS: ReadonlyArray<string> = [
  ".github/**",
  "CODEOWNERS",
  "evals/**",
  "**/scripts/**",
  "oxlint-plugin-deva/**",
  ".vite-hooks/**",
  "patches/**",
  ".pnpmfile.cjs",
  "pnpm-workspace.yaml",
  "tsconfig*.json",
  "*vitest*",
  "*vite.config*",
  "*oxlint*",
  "knip*",
  "biome*",
  "eslint*",
  ".prettierrc*",
  "codecov*",
  ".nycrc*",
  ".c8rc*",
  "**/*threadConstitution*",
  "**/*_ThreadConstitutions.ts",
  "**/governance*",
  "**/ThreadGovernance*",
  "**/MainMergeGate*",
  "**/GateReviewRunner*",
  "**/RpcAuthorization*",
  "**/clientRpcPermissions*",
  "**/McpToolAccess*",
];

export const MainMergeGrant = Schema.Struct({
  preset: MainMergeGrantPreset,
  maxChangedLines: Schema.NullOr(NonNegativeInt),
  maxAutoMergesPerDay: Schema.NullOr(NonNegativeInt),
  requireChecksPassing: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  requireCleanMergeable: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  requireReviewApproval: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  requireCoverageArtifact: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  requireTestsForNonDoc: Schema.Boolean,
  allowedCheckAppIds: Schema.Array(NonNegativeInt),
  protectedPaths: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
  updatedBy: TrimmedNonEmptyString,
});
export type MainMergeGrant = typeof MainMergeGrant.Type;

/** A client asks for a preset and may narrow it. The server stamps `updatedAt` and `updatedBy`. */
export const MainMergeGrantInput = Schema.Struct({
  preset: MainMergeGrantPreset,
  maxChangedLines: Schema.optional(Schema.NullOr(NonNegativeInt)),
  maxAutoMergesPerDay: Schema.optional(Schema.NullOr(NonNegativeInt)),
  requireChecksPassing: Schema.optional(Schema.Boolean),
  requireCleanMergeable: Schema.optional(Schema.Boolean),
  requireReviewApproval: Schema.optional(Schema.Boolean),
  requireCoverageArtifact: Schema.optional(Schema.Boolean),
  requireTestsForNonDoc: Schema.optional(Schema.Boolean),
  allowedCheckAppIds: Schema.optional(Schema.Array(NonNegativeInt)),
  protectedPaths: Schema.optional(Schema.Array(Schema.String)),
});
export type MainMergeGrantInput = typeof MainMergeGrantInput.Type;

type MainMergeGrantLimits = Omit<MainMergeGrant, "updatedAt" | "updatedBy">;

const MAIN_MERGE_GRANT_PRESET_LIMITS: Readonly<Record<MainMergeGrantPreset, MainMergeGrantLimits>> =
  {
    autonomous: {
      preset: "autonomous",
      maxChangedLines: null,
      maxAutoMergesPerDay: null,
      requireTestsForNonDoc: false,
      requireChecksPassing: true,
      requireCleanMergeable: true,
      requireReviewApproval: false,
      requireCoverageArtifact: false,
      allowedCheckAppIds: [],
      protectedPaths: [],
    },
    human_only: {
      preset: "human_only",
      maxChangedLines: NonNegativeInt.make(0),
      maxAutoMergesPerDay: NonNegativeInt.make(0),
      requireTestsForNonDoc: true,
      allowedCheckAppIds: [],
      requireChecksPassing: true,
      requireCleanMergeable: true,
      requireReviewApproval: true,
      requireCoverageArtifact: true,
      protectedPaths: DEFAULT_MAIN_MERGE_PROTECTED_PATHS,
    },
    standard: {
      preset: "standard",
      maxChangedLines: NonNegativeInt.make(400),
      maxAutoMergesPerDay: NonNegativeInt.make(3),
      requireTestsForNonDoc: false,
      allowedCheckAppIds: [],
      requireChecksPassing: true,
      requireCleanMergeable: true,
      requireReviewApproval: true,
      requireCoverageArtifact: true,
      protectedPaths: DEFAULT_MAIN_MERGE_PROTECTED_PATHS,
    },
    strict: {
      preset: "strict",
      maxChangedLines: NonNegativeInt.make(150),
      maxAutoMergesPerDay: NonNegativeInt.make(1),
      requireTestsForNonDoc: true,
      allowedCheckAppIds: [],
      requireChecksPassing: true,
      requireCleanMergeable: true,
      requireReviewApproval: true,
      requireCoverageArtifact: true,
      protectedPaths: DEFAULT_MAIN_MERGE_PROTECTED_PATHS,
    },
  };

export function buildMainMergeGrant(
  preset: MainMergeGrantPreset,
  stamp: { readonly updatedAt: string; readonly updatedBy: string },
): MainMergeGrant {
  return {
    ...MAIN_MERGE_GRANT_PRESET_LIMITS[preset],
    updatedAt: IsoDateTime.make(stamp.updatedAt),
    updatedBy: TrimmedNonEmptyString.make(stamp.updatedBy),
  };
}

/**
 * Applies a grant request to its preset. Outside Autonomous a request can only narrow the preset: lower caps, more
 * protected paths, and a test requirement that stays on once the preset sets it.
 */
export function resolveMainMergeGrant(
  input: MainMergeGrantInput,
  stamp: { readonly updatedAt: string; readonly updatedBy: string },
): MainMergeGrant {
  const base = buildMainMergeGrant(input.preset, stamp);
  if (input.preset === "autonomous") {
    return {
      ...base,
      requireChecksPassing: input.requireChecksPassing ?? base.requireChecksPassing,
      requireCleanMergeable: input.requireCleanMergeable ?? base.requireCleanMergeable,
      requireReviewApproval: input.requireReviewApproval ?? base.requireReviewApproval,
      requireCoverageArtifact: input.requireCoverageArtifact ?? base.requireCoverageArtifact,
      maxChangedLines: input.maxChangedLines ?? base.maxChangedLines,
      maxAutoMergesPerDay: input.maxAutoMergesPerDay ?? base.maxAutoMergesPerDay,
      requireTestsForNonDoc: input.requireTestsForNonDoc ?? base.requireTestsForNonDoc,
      allowedCheckAppIds: input.allowedCheckAppIds ?? base.allowedCheckAppIds,
      protectedPaths: input.protectedPaths ?? base.protectedPaths,
    };
  }
  return {
    ...base,
    maxChangedLines: NonNegativeInt.make(
      Math.min(base.maxChangedLines ?? 0, input.maxChangedLines ?? Infinity),
    ),
    maxAutoMergesPerDay: NonNegativeInt.make(
      Math.min(base.maxAutoMergesPerDay ?? 0, input.maxAutoMergesPerDay ?? Infinity),
    ),
    requireTestsForNonDoc: base.requireTestsForNonDoc || input.requireTestsForNonDoc === true,
    allowedCheckAppIds: input.allowedCheckAppIds ?? base.allowedCheckAppIds,
    protectedPaths: [...new Set([...base.protectedPaths, ...(input.protectedPaths ?? [])])],
  };
}

/**
 * Who asks for a governance change. The server sets it from the transport: a WebSocket RPC is the
 * user, and an MCP call is the agent of the calling thread. A client never supplies it.
 */
export interface GovernanceActor {
  readonly kind: "user" | "agent";
  readonly threadId?: ThreadId;
}

export const GovernanceMergeDecision = Schema.Literals(["allowed", "approval_required", "denied"]);
export type GovernanceMergeDecision = typeof GovernanceMergeDecision.Type;

export const GovernanceApprovalStatus = Schema.Literals([
  "pending",
  "approved",
  "rejected",
  "expired",
]);
export type GovernanceApprovalStatus = typeof GovernanceApprovalStatus.Type;

export const GovernanceOwnerDecision = Schema.Literals(["approved", "rejected"]);
export type GovernanceOwnerDecision = typeof GovernanceOwnerDecision.Type;

export const MainMergeRequestDetails = Schema.Struct({
  prNumber: NonNegativeInt,
  prTitle: Schema.String,
  changedLines: NonNegativeInt,
  checksPassed: Schema.optional(NonNegativeInt),
  checksTotal: Schema.optional(NonNegativeInt),
  reasons: Schema.Array(Schema.String),
  /** Older clients drop unknown codes during decode, so never pair causes and reasons by index. */
  causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
});
export type MainMergeRequestDetails = typeof MainMergeRequestDetails.Type;

export const GovernanceMergeApproval = Schema.Struct({
  mainRequest: Schema.optional(MainMergeRequestDetails),
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  prUrl: TrimmedNonEmptyString,
  headSha: TrimmedNonEmptyString,
  baseRef: TrimmedNonEmptyString,
  cappingOwnerThreadIds: Schema.Array(ThreadId),
  /** Each capping Owner's own decision. The approval releases only when every one approves. */
  ownerDecisions: Schema.Record(ThreadId, GovernanceOwnerDecision).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  status: GovernanceApprovalStatus,
  decidedByActor: Schema.NullOr(Schema.String),
  decisionNote: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type GovernanceMergeApproval = typeof GovernanceMergeApproval.Type;

const MergeTarget = {
  threadId: ThreadId,
  prUrl: TrimmedNonEmptyString,
  headSha: TrimmedNonEmptyString,
};

export const GovernanceMergeAuthorizeInput = Schema.Struct({
  ...MergeTarget,
  baseRef: TrimmedNonEmptyString,
});
export type GovernanceMergeAuthorizeInput = typeof GovernanceMergeAuthorizeInput.Type;

export const GovernanceBaseBranchClass = Schema.Literals(["main", "integration"]);
export type GovernanceBaseBranchClass = typeof GovernanceBaseBranchClass.Type;

export const MainMergeInvariantSchema = Schema.Literals(MAIN_MERGE_INVARIANTS);

export const MainMergeInvariantResult = Schema.Struct({
  invariant: MainMergeInvariantSchema,
  passed: Schema.Boolean,
  reason: Schema.String,
  cause: ForwardCompatibleMergeBlockCause,
});
export type MainMergeInvariantResult = typeof MainMergeInvariantResult.Type;

export const GovernanceMergeAuthorizeResult = Schema.Struct({
  decision: GovernanceMergeDecision,
  reasons: Schema.Array(Schema.String),
  /** Older clients drop unknown codes during decode, so never pair causes and reasons by index. */
  causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
  cappingOwnerThreadIds: Schema.Array(ThreadId),
  approvalId: Schema.optional(TrimmedNonEmptyString),
  /** The base class the server read from the forge. An agent's `baseRef` claim never sets it. */
  baseBranchClass: Schema.optional(GovernanceBaseBranchClass),
  invariantResults: Schema.optional(Schema.Array(MainMergeInvariantResult)),
});
export type GovernanceMergeAuthorizeResult = typeof GovernanceMergeAuthorizeResult.Type;

export const GovernanceMergeExecuteInput = Schema.Struct({
  enforceOwnerPolicy: Schema.optional(Schema.Boolean),
  ...MergeTarget,
  approvalId: Schema.optional(TrimmedNonEmptyString),
  requestApprovalReason: Schema.optional(TrimmedNonEmptyString),
});
export type GovernanceMergeExecuteInput = typeof GovernanceMergeExecuteInput.Type;

export const GovernanceMergeExecuteResult = Schema.Struct({
  merged: Schema.Boolean,
  mergeCommitSha: Schema.NullOr(Schema.String),
});
export type GovernanceMergeExecuteResult = typeof GovernanceMergeExecuteResult.Type;

export const GovernanceMergeRevertInput = Schema.Struct({
  threadId: ThreadId,
  prUrl: TrimmedNonEmptyString,
  reason: TrimmedNonEmptyString,
});
export type GovernanceMergeRevertInput = typeof GovernanceMergeRevertInput.Type;

export const GovernanceMergeRevertResult = Schema.Struct({
  revertPrUrl: Schema.NullOr(Schema.String),
});
export type GovernanceMergeRevertResult = typeof GovernanceMergeRevertResult.Type;

export const GovernanceApprovalsListInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  status: Schema.optional(GovernanceApprovalStatus),
});
export type GovernanceApprovalsListInput = typeof GovernanceApprovalsListInput.Type;

export const GovernanceApprovalsListResult = Schema.Struct({
  approvals: Schema.Array(GovernanceMergeApproval),
});
export type GovernanceApprovalsListResult = typeof GovernanceApprovalsListResult.Type;

export const GovernanceApprovalsDecideInput = Schema.Struct({
  approvalId: TrimmedNonEmptyString,
  decision: Schema.Literals(["approved", "rejected"]),
  note: Schema.optional(Schema.String),
});
export type GovernanceApprovalsDecideInput = typeof GovernanceApprovalsDecideInput.Type;

export const GovernanceApprovalsDecideResult = Schema.Struct({
  approval: GovernanceMergeApproval,
});
export type GovernanceApprovalsDecideResult = typeof GovernanceApprovalsDecideResult.Type;

export const GovernanceBranchProtectionCheckInput = Schema.Struct({
  threadId: ThreadId,
  baseRef: TrimmedNonEmptyString,
});
export type GovernanceBranchProtectionCheckInput = typeof GovernanceBranchProtectionCheckInput.Type;

export const GovernanceBranchProtectionStatus = Schema.Literals([
  "protected",
  "unprotected",
  "unknown",
]);
export type GovernanceBranchProtectionStatus = typeof GovernanceBranchProtectionStatus.Type;

export const GovernanceBranchProtectionCheckResult = Schema.Struct({
  /** `unknown` when GitHub gives no clear answer. Governance treats it as protected. */
  status: Schema.optional(GovernanceBranchProtectionStatus),
  protected: Schema.Boolean,
  issues: Schema.Array(Schema.String),
});
export type GovernanceBranchProtectionCheckResult =
  typeof GovernanceBranchProtectionCheckResult.Type;

export const GovernanceKillSwitchSetInput = Schema.Struct({
  paused: Schema.Boolean,
  reason: Schema.optional(Schema.String),
});
export type GovernanceKillSwitchSetInput = typeof GovernanceKillSwitchSetInput.Type;

export const GovernanceKillSwitchSetResult = Schema.Struct({
  paused: Schema.Boolean,
  updatedAt: IsoDateTime,
});
export type GovernanceKillSwitchSetResult = typeof GovernanceKillSwitchSetResult.Type;

const GovernanceEventBase = {
  occurredAt: IsoDateTime,
  actor: Schema.String,
};

/** Structured governance events. The orchestration event bus and live clients consume these. */
export const GovernanceEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literals([
      "governance.merge.authorized",
      "governance.merge.denied",
      "governance.merge.approval_requested",
      "governance.merge.approval_decided",
      "governance.merge.executed",
      "governance.merge.reverted",
    ]),
    ...GovernanceEventBase,
    approvalId: Schema.optional(Schema.String),
    baseRef: Schema.optional(Schema.String),
    prNumber: Schema.optional(NonNegativeInt),
    prTitle: Schema.optional(Schema.String),
    changedLines: Schema.optional(NonNegativeInt),
    checksPassed: Schema.optional(NonNegativeInt),
    checksTotal: Schema.optional(NonNegativeInt),
    threadId: ThreadId,
    prUrl: Schema.String,
    headSha: Schema.String,
    reasons: Schema.Array(Schema.String),
    causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
    /** The base class the server read. A client shows the revert toast only for `main`. */
    baseBranchClass: Schema.optional(GovernanceBaseBranchClass),
    mergeCommitSha: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("governance.grant.updated"),
    ...GovernanceEventBase,
    threadId: ThreadId,
    grant: Schema.NullOr(MainMergeGrant),
    threadRole: Schema.optional(GovernanceRoleId),
    stakeholders: Schema.optional(ThreadStakeholders),
  }),
  Schema.Struct({
    type: Schema.Literal("governance.kill_switch.set"),
    ...GovernanceEventBase,
    paused: Schema.Boolean,
    reason: Schema.optional(Schema.String),
  }),
]);
export type GovernanceEvent = typeof GovernanceEvent.Type;

export class ThreadConstitutionEscalationForbiddenError extends Schema.TaggedError<ThreadConstitutionEscalationForbiddenError>()(
  "ThreadConstitutionEscalationForbiddenError",
  {
    threadId: ThreadId,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `This change widens the authority of thread ${this.threadId}: ${this.reason}`;
  }
}

export class GovernanceMergeDeniedError extends Schema.TaggedError<GovernanceMergeDeniedError>()(
  "GovernanceMergeDeniedError",
  {
    threadId: ThreadId,
    prUrl: Schema.String,
    reasons: Schema.Array(Schema.String),
    causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
  },
) {
  override get message(): string {
    return `Not merged: ${this.prUrl}. ${this.reasons.join(" ")}`;
  }
}

export class GovernanceApprovalRequiredError extends Schema.TaggedError<GovernanceApprovalRequiredError>()(
  "GovernanceApprovalRequiredError",
  {
    threadId: ThreadId,
    prUrl: Schema.String,
    approvalId: Schema.String,
    reasons: Schema.optional(Schema.Array(Schema.String)),
    causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
    /** False when capping Owners decide instead of the user in Needs You. */
    inNeedsYou: Schema.optional(Schema.Boolean),
  },
) {
  override get message(): string {
    if (this.inNeedsYou === false) {
      const prefix = this.reasons && this.reasons.length > 0 ? `${this.reasons.join(" ")} ` : "";
      return `${prefix}Opened a Stakeholder Owner approval request for ${this.prUrl} (${this.approvalId}).`;
    }
    if (this.reasons)
      return `${this.reasons.join(" ")} Opened an approval request in Needs You for ${this.prUrl} (${this.approvalId}). Do not add a deva_needs_you card for this approval.`;
    return `This merge of ${this.prUrl} needs the approval of the user in Needs You (${this.approvalId}). Do not add a deva_needs_you card for this approval.`;
  }
}

/**
 * GitHub does not yet mark the pull request ready to merge, for example while it computes
 * mergeability or while a check runs. No approval can repair this, so the server opens none.
 * The caller retries later, and the server then evaluates the full gate again.
 */
export class GovernanceMergeNotReadyError extends Schema.TaggedError<GovernanceMergeNotReadyError>()(
  "GovernanceMergeNotReadyError",
  {
    threadId: ThreadId,
    prUrl: Schema.String,
    reasons: Schema.Array(Schema.String),
    causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
  },
) {
  override get message(): string {
    return `Pull request ${this.prUrl} is not ready to merge yet. ${this.reasons.join(" ")} Deva Code opened no approval request.`;
  }
}

export class GovernanceOperationError extends Schema.TaggedError<GovernanceOperationError>()(
  "GovernanceOperationError",
  {
    operation: Schema.String,
    detail: Schema.optional(Schema.String),
    causeCode: ForwardCompatibleMergeBlockCauseCode,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail && this.detail.trim().length > 0
      ? this.detail
      : "Deva Code could not finish this step.";
  }
}

export const GovernanceError = Schema.Union([
  ThreadConstitutionEscalationForbiddenError,
  GovernanceMergeDeniedError,
  GovernanceApprovalRequiredError,
  GovernanceMergeNotReadyError,
  GovernanceOperationError,
]);
export type GovernanceError = typeof GovernanceError.Type;
