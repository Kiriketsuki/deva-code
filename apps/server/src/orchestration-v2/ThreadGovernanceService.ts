// oxlint-disable effecttsgo/node-builtin-import -- approval ids are synchronous random helpers
import * as NodeCrypto from "node:crypto";

import {
  type GovernanceActor,
  type GovernanceApprovalsDecideInput,
  type GovernanceApprovalsListInput,
  GovernanceApprovalRequiredError,
  type GovernanceBaseBranchClass,
  type GovernanceBranchProtectionCheckResult,
  type GovernanceError,
  type GovernanceEvent,
  type GovernanceKillSwitchSetInput,
  type GovernanceKillSwitchSetResult,
  type GovernanceMergeApproval,
  type MainMergeRequestDetails,
  type GovernanceMergeAuthorizeInput,
  type GovernanceMergeAuthorizeResult,
  GovernanceMergeDeniedError,
  type GovernanceMergeExecuteInput,
  GovernanceMergeNotReadyError,
  type GovernanceMergeExecuteResult,
  type GovernanceMergeRevertInput,
  type GovernanceMergeRevertResult,
  GovernanceOperationError,
  IsoDateTime,
  type MainMergeGrant,
  type MergeBlockCause,
  type MergeBlockCauseCode,
  type ModelSelection,
  type ThreadConstitution,
  ThreadConstitutionEscalationForbiddenError,
  ThreadId,
  resolveConstitutionAuthority,
  resolveStrictestOrchMergeMode,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { type ModelFamily, modelFamilyOf } from "./GateReviewRunner.ts";
import {
  actorLabel,
  applyApprovalDecision,
  encodeRequest,
  approvalFromRow,
  type ApprovalRow,
  encodeDecisions,
  encodeIds,
} from "./governanceApprovalStore.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import {
  canonicalPullRequestUrl,
  GovernanceForgeGateway,
  type GovernancePullRequest,
  parseGitHubPullRequestUrl,
  PLAN_LIMIT_NOTE,
} from "./GovernanceForgeGateway.ts";
import { summarizeChecks } from "./MainMergeGateInvariants.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";
import { sanitizeGovernanceDetail } from "./governanceDetail.ts";
import { sanitizeMergeFailureCause } from "./mergeApprovalNeedsYou.ts";
import {
  decodeStoredMergeError,
  encodeStoredMergeError,
  formatForgeFailure,
  formatMergeFailureForApproval,
  renderMergeBlockCause,
  type RenderedMergeBlockCause,
} from "./mergeBlockCauses.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as BotRunAuthority from "../bots/BotRunAuthority.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

/** The thread facts governance needs: the models that wrote the work and its linked PR URLs. */
export interface GovernanceThreadFacts {
  readonly activeTurnHumanMergeOverride?: boolean;
  readonly modelSelection: ModelSelection | null;
  /** Every model the thread's runs used, so a model switch cannot hide an author family. */
  readonly runModels: ReadonlyArray<{ readonly instanceId: string; readonly model: string }>;
  readonly pullRequestUrls: ReadonlyArray<string>;
}

/**
 * The model families that wrote on a thread: every run model plus the current selection. A thread
 * with no known model gives `unknown`, which fails the review closed.
 */
function authorFamiliesOf(facts: GovernanceThreadFacts): ReadonlyArray<ModelFamily> {
  const families = new Set<ModelFamily>(
    facts.runModels.map((run) => modelFamilyOf(run.instanceId, run.model)),
  );
  if (facts.modelSelection !== null) {
    families.add(modelFamilyOf(facts.modelSelection.instanceId, facts.modelSelection.model));
  }
  return families.size === 0 ? ["unknown"] : [...families];
}

export class GovernanceThreadDirectory extends Context.Service<
  GovernanceThreadDirectory,
  { readonly read: (threadId: ThreadId) => Effect.Effect<GovernanceThreadFacts> }
>()("deva/orchestration-v2/ThreadGovernanceService/GovernanceThreadDirectory") {}

export const hasActiveTurnMergeOverride = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql`
    SELECT 1 FROM orchestration_v2_projection_runs r
    JOIN orchestration_v2_projection_messages m ON m.run_id = r.run_id AND m.thread_id = r.thread_id
    WHERE r.thread_id = ${threadId} AND r.status = 'running' AND m.role = 'user'
      AND json_extract(m.payload_json, '$.envelope.origin') = 'human'
      AND json_extract(m.payload_json, '$.envelope.mergeOverride') = 'turn'
    LIMIT 1
  `.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orElseSucceed(() => false),
  );

export const layerThreadDirectory = Layer.effect(
  GovernanceThreadDirectory,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const sql = yield* SqlClient.SqlClient;
    const read = Effect.fn("GovernanceThreadDirectory.read")(function* (threadId: ThreadId) {
      const shell = yield* projections
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      // An unreadable run history reads as an unknown author, so the review fails closed.
      const runModels = yield* sql<{
        readonly instance_id: string | null;
        readonly model: string | null;
      }>`
        SELECT DISTINCT
          json_extract(payload_json, '$.modelSelection.instanceId') AS instance_id,
          json_extract(payload_json, '$.modelSelection.model') AS model
        FROM orchestration_v2_projection_runs
        WHERE thread_id = ${threadId}
      `.pipe(
        Effect.map((rows) =>
          rows.map((row) => ({ instanceId: row.instance_id ?? "", model: row.model ?? "" })),
        ),
        Effect.orElseSucceed(() => [{ instanceId: "", model: "" }]),
      );
      const activeTurnHumanMergeOverride = yield* hasActiveTurnMergeOverride(sql, threadId);
      return {
        activeTurnHumanMergeOverride,
        modelSelection: shell?.modelSelection ?? null,
        runModels,
        pullRequestUrls: shell?.pullRequests?.map((link) => link.url) ?? [],
      } satisfies GovernanceThreadFacts;
    });
    return GovernanceThreadDirectory.of({ read });
  }),
);

export interface DecideAndMergeApprovalInput {
  readonly approvalId: string;
  readonly decision: "approved" | "rejected";
}

export type DecideAndMergeApprovalResult =
  | {
      readonly outcome: "merged";
      readonly approval: GovernanceMergeApproval;
      readonly mergeCommitSha: string | null;
      readonly threadMessage: string;
    }
  | {
      readonly outcome: "declined";
      readonly approval: GovernanceMergeApproval;
      readonly threadMessage: string;
    }
  | {
      readonly outcome: "failed";
      readonly approval: GovernanceMergeApproval;
      readonly cause: string;
      readonly expired: boolean;
      readonly notifyThread: boolean;
      readonly threadMessage: string;
    };

class MergeInFlightError extends Schema.TaggedError<MergeInFlightError>()("MergeInFlightError", {
  threadId: ThreadId,
  prUrl: Schema.String,
}) {}

const toMergeInFlightDenied = (error: MergeInFlightError) => {
  const rendered = renderMergeBlockCause("merge_in_flight");
  return new GovernanceMergeDeniedError({
    threadId: error.threadId,
    prUrl: error.prUrl,
    reasons: [rendered.reason],
    causes: [rendered.cause],
  });
};

type Service = {
  readonly authorizeMerge: (
    actor: GovernanceActor,
    input: GovernanceMergeAuthorizeInput,
  ) => Effect.Effect<GovernanceMergeAuthorizeResult, GovernanceError>;
  readonly executeMerge: (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
  ) => Effect.Effect<GovernanceMergeExecuteResult, GovernanceError>;
  readonly revertMerge: (
    actor: GovernanceActor,
    input: GovernanceMergeRevertInput,
  ) => Effect.Effect<GovernanceMergeRevertResult, GovernanceError>;
  readonly listApprovals: (
    input: GovernanceApprovalsListInput,
  ) => Effect.Effect<ReadonlyArray<GovernanceMergeApproval>, GovernanceError>;
  readonly decideApproval: (
    actor: GovernanceActor,
    input: GovernanceApprovalsDecideInput,
  ) => Effect.Effect<GovernanceMergeApproval, GovernanceError>;
  readonly decideAndMergeApproval: (
    actor: GovernanceActor,
    input: DecideAndMergeApprovalInput,
  ) => Effect.Effect<DecideAndMergeApprovalResult, GovernanceError>;
  readonly reconcilePullRequestFromForge: (prUrl: string) => Effect.Effect<number, GovernanceError>;
  readonly checkBranchProtection: (
    threadId: ThreadId,
    baseRef: string,
  ) => Effect.Effect<GovernanceBranchProtectionCheckResult, GovernanceError>;
  readonly setKillSwitch: (
    actor: GovernanceActor,
    input: GovernanceKillSwitchSetInput,
  ) => Effect.Effect<GovernanceKillSwitchSetResult, GovernanceError>;
};

export class ThreadGovernanceService extends Context.Service<ThreadGovernanceService, Service>()(
  "deva/orchestration-v2/ThreadGovernanceService",
) {}

const denied = (
  reasons: ReadonlyArray<string>,
  extra?: Partial<GovernanceMergeAuthorizeResult>,
): GovernanceMergeAuthorizeResult => ({
  decision: "denied",
  reasons,
  cappingOwnerThreadIds: [],
  ...extra,
});

const deniedCause = (
  rendered: RenderedMergeBlockCause,
  extra?: Partial<GovernanceMergeAuthorizeResult>,
): GovernanceMergeAuthorizeResult =>
  denied([rendered.reason], { causes: [rendered.cause], ...extra });

const causesField = (causes: ReadonlyArray<MergeBlockCause> | undefined) =>
  causes && causes.length > 0 ? { causes } : {};

const MAX_REQUEST_APPROVAL_REASON_CHARS = 200;

const CHECK_NOT_READY_CODES: ReadonlySet<MergeBlockCauseCode> = new Set([
  "check_failed",
  "check_first_run_failed",
  "check_run_failed",
  "check_pending",
]);

const REQUESTABLE_NOT_READY_CODES: ReadonlySet<MergeBlockCauseCode> = new Set([
  ...CHECK_NOT_READY_CODES,
  "pr_blocked_by_github",
]);

const UNREQUESTABLE_MERGEABLE_STATES: ReadonlySet<string> = new Set([
  "dirty",
  "behind",
  "unknown",
  "draft",
]);

const sanitizeRequestApprovalReason = (raw: string | undefined): string | null => {
  if (raw === undefined) return null;
  const cleaned = sanitizeGovernanceDetail(raw)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .replace(/[;\u2014]/g, ",")
    .trim();
  if (cleaned.length === 0) return null;
  return cleaned.length <= MAX_REQUEST_APPROVAL_REASON_CHARS
    ? cleaned
    : `${cleaned.slice(0, MAX_REQUEST_APPROVAL_REASON_CHARS - 3).trimEnd()}...`;
};

const canRequestApprovalForNotReady = (
  causes: ReadonlyArray<MergeBlockCause> | undefined,
  pr: GovernancePullRequest,
) =>
  pr.state === "open" &&
  !pr.isDraft &&
  !UNREQUESTABLE_MERGEABLE_STATES.has(pr.mergeableState) &&
  causes !== undefined &&
  causes.some((cause) => CHECK_NOT_READY_CODES.has(cause.code)) &&
  causes.every((cause) => REQUESTABLE_NOT_READY_CODES.has(cause.code));

const withRequestedApprovalReason = (
  reasons: ReadonlyArray<string>,
  causes: ReadonlyArray<MergeBlockCause> | undefined,
  rawReason: string | undefined,
): ReadonlyArray<string> => {
  const sanitized = sanitizeRequestApprovalReason(rawReason);
  if (sanitized === null) return reasons;
  if (!causes?.some((cause) => CHECK_NOT_READY_CODES.has(cause.code))) return reasons;
  const note = `Requested by thread: ${sanitized}`;
  return reasons.includes(note) ? reasons : [...reasons, note];
};

const hasPolicyCause = (details: MainMergeRequestDetails): boolean =>
  !details.causes?.length ||
  details.causes.some((cause) => !REQUESTABLE_NOT_READY_CODES.has(cause.code));

const preservePolicyDetailsOnRefresh = (
  existing: MainMergeRequestDetails | undefined,
  incoming: MainMergeRequestDetails,
  requestedReason: string | null,
): MainMergeRequestDetails => {
  if (existing === undefined || !hasPolicyCause(existing) || hasPolicyCause(incoming)) {
    return incoming;
  }
  return {
    ...existing,
    reasons: withRequestedApprovalReason(
      existing.reasons,
      existing.causes,
      requestedReason ?? undefined,
    ),
  };
};

const userOnly = (actor: GovernanceActor, threadId: ThreadId, what: string) =>
  actor.kind === "user"
    ? Effect.void
    : Effect.fail(
        new ThreadConstitutionEscalationForbiddenError({
          threadId,
          reason: `Only the user can ${what}.`,
        }),
      );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const forge = yield* GovernanceForgeGateway;
  const gate = yield* MainMergeGateService;
  const constitutions = yield* ThreadConstitutionService;
  const events = yield* GovernanceEventSink;
  const directory = yield* GovernanceThreadDirectory;

  const opError = (operation: string) => (cause: unknown) =>
    new GovernanceOperationError({ operation, cause });
  const nowIso = Effect.map(DateTime.now, (now) => IsoDateTime.make(DateTime.formatIso(now)));
  const inFlightMerges = new Set<string>();

  const emit = (event: GovernanceEvent) => events.publish(event);

  const actorString = (actor: GovernanceActor | "system") =>
    actor === "system" ? "system" : actorLabel(actor);

  const mergeEvent = (
    type: Extract<GovernanceEvent, { readonly prUrl: string }>["type"],
    actor: GovernanceActor | "system",
    input: { readonly threadId: ThreadId; readonly prUrl: string; readonly headSha: string },
    reasons: ReadonlyArray<string>,
    extra?: {
      readonly baseBranchClass?: GovernanceBaseBranchClass | undefined;
      readonly mergeCommitSha?: string | null;
      readonly approvalId?: string;
      readonly baseRef?: string;
      readonly details?: MainMergeRequestDetails;
      readonly causes?: ReadonlyArray<MergeBlockCause> | undefined;
    },
  ) =>
    nowIso.pipe(
      Effect.flatMap((occurredAt) =>
        emit({
          type,
          occurredAt,
          actor: actorString(actor),
          threadId: input.threadId,
          prUrl: canonicalPullRequestUrl(input.prUrl),
          headSha: input.headSha,
          reasons,
          ...(extra?.approvalId ? { approvalId: extra.approvalId } : {}),
          ...(extra?.baseRef ? { baseRef: extra.baseRef } : {}),
          ...extra?.details,
          ...causesField(extra?.causes ?? extra?.details?.causes),
          ...(extra?.baseBranchClass === undefined
            ? {}
            : { baseBranchClass: extra.baseBranchClass }),
          ...(extra?.mergeCommitSha === undefined ? {} : { mergeCommitSha: extra.mergeCommitSha }),
        }),
      ),
    );

  // Claim each merge by canonical PR URL so concurrent callers cannot merge twice.
  const withMergeClaim = <A, E, R>(
    rawPrUrl: string,
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | MergeInFlightError, R> => {
    const prUrl = canonicalPullRequestUrl(rawPrUrl);
    // Once claimed, run the merge and database record to completion even if the client disconnects.
    return Effect.uninterruptible(
      Effect.suspend((): Effect.Effect<A, E | MergeInFlightError, R> => {
        if (inFlightMerges.has(prUrl)) {
          return Effect.fail(new MergeInFlightError({ threadId, prUrl }));
        }
        inFlightMerges.add(prUrl);
        return effect.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              inFlightMerges.delete(prUrl);
            }),
          ),
        );
      }),
    );
  };

  /** An agent acts only for its own thread. The user can act for any thread. */
  const checkActorThread = (actor: GovernanceActor, threadId: ThreadId) => {
    if (actor.kind === "user") return Effect.void;
    if (actor.threadId === threadId)
      return BotRunAuthority.restricted(sql, threadId).pipe(
        Effect.mapError(opError("governance.readConstitution")),
        Effect.flatMap((blocked) =>
          blocked
            ? Effect.fail(
                new GovernanceMergeDeniedError({
                  threadId,
                  prUrl: "",
                  reasons: ["Bot runs cannot merge."],
                }),
              )
            : Effect.void,
        ),
      );
    const rendered = renderMergeBlockCause("wrong_actor_thread");
    return Effect.fail(
      new GovernanceMergeDeniedError({
        threadId,
        prUrl: "",
        reasons: [rendered.reason],
        causes: [rendered.cause],
      }),
    );
  };

  const classifyBase = (pr: GovernancePullRequest) =>
    pr.baseRef === pr.defaultBranch
      ? Effect.succeed<GovernanceBaseBranchClass>("main")
      : forge.readBranchProtection(pr.repository, pr.baseRef).pipe(
          // Only a clear "not protected" answer, or a plan that cannot protect any branch, makes
          // an integration branch. The default branch never reaches this read.
          Effect.map((protection): GovernanceBaseBranchClass =>
            protection.status === "unprotected" || protection.status === "plan_unavailable"
              ? "integration"
              : "main",
          ),
          // An unreadable protection state takes the stricter main path.
          Effect.orElseSucceed((): GovernanceBaseBranchClass => "main"),
        );

  const readSources = settings.getSettings.pipe(
    Effect.map((current) => ({ customRoles: current.threadCustomRoles })),
    Effect.mapError(opError("governance.readSettings")),
  );

  const authority = (constitution: ThreadConstitution) =>
    readSources.pipe(
      Effect.map((sources) =>
        resolveConstitutionAuthority(
          constitution.threadRole,
          constitution.customRoleId,
          sources.customRoles.find((role) => role.id === constitution.customRoleId),
        ),
      ),
    );

  const readApprovalRows = (where: {
    readonly id?: string;
    readonly threadId?: ThreadId;
    readonly status?: string;
    readonly prUrl?: string;
    readonly headSha?: string;
  }) =>
    sql<ApprovalRow>`
      SELECT * FROM governance_merge_approvals
      WHERE (${where.id ?? null} IS NULL OR id = ${where.id ?? null})
        AND (${where.threadId ?? null} IS NULL OR thread_id = ${where.threadId ?? null})
        AND (${where.status ?? null} IS NULL OR status = ${where.status ?? null})
        AND (${where.prUrl ?? null} IS NULL OR pr_url = ${where.prUrl ?? null})
        AND (${where.headSha ?? null} IS NULL OR head_sha = ${where.headSha ?? null})
      ORDER BY created_at DESC
    `.pipe(Effect.mapError(opError("governance.readApprovals")));

  const readApprovals = (where: {
    readonly id?: string;
    readonly threadId?: ThreadId;
    readonly status?: string;
    readonly prUrl?: string;
    readonly headSha?: string;
  }) =>
    readApprovalRows(where).pipe(
      Effect.map((rows) => rows.flatMap((row) => Option.toArray(approvalFromRow(row)))),
    );

  const requestApproval = Effect.fn("ThreadGovernanceService.requestApproval")(function* (
    input: GovernanceMergeAuthorizeInput,
    pr: GovernancePullRequest,
    capping: ReadonlyArray<ThreadId>,
    details?: MainMergeRequestDetails,
    isMain = false,
    requestedReason: string | null = null,
  ) {
    const now = yield* nowIso;
    let expiredRows: ReadonlyArray<GovernanceMergeApproval> = [];
    if (capping.length === 0) {
      // Main approvals keep details in decision_note. User-decidable Orch approvals use request_details_json.
      const rows = yield* sql<ApprovalRow>`
        UPDATE governance_merge_approvals
        SET status = 'expired',
          decision_note = CASE WHEN ${isMain ? 1 : 0} = 1 THEN NULL ELSE decision_note END,
          updated_at = ${now}
        WHERE thread_id = ${input.threadId}
          AND pr_url = ${pr.prUrl}
          AND (head_sha <> ${pr.headSha} OR base_ref <> ${pr.baseRef})
          AND status = 'pending'
          AND json_array_length(capping_owner_thread_ids_json) = 0
        RETURNING *
      `.pipe(Effect.mapError(opError("governance.expireApproval")));
      expiredRows = rows.flatMap((row) => Option.toArray(approvalFromRow(row)));
    }
    const existing = yield* readApprovals({
      threadId: input.threadId,
      prUrl: pr.prUrl,
      headSha: pr.headSha,
      status: "pending",
    });
    const pending = existing.find(
      (row) => row.baseRef === pr.baseRef && Boolean(row.mainRequest) === isMain,
    );
    if (pending) {
      const effectiveDetails =
        isMain && details
          ? preservePolicyDetailsOnRefresh(pending.mainRequest, details, requestedReason)
          : details;
      if (effectiveDetails) {
        if (isMain) {
          yield* sql`
            UPDATE governance_merge_approvals
            SET decision_note = ${encodeRequest(effectiveDetails)}, updated_at = ${now}
            WHERE id = ${pending.id} AND status = 'pending'
          `.pipe(Effect.mapError(opError("governance.refreshApproval")));
        } else {
          yield* sql`
            UPDATE governance_merge_approvals
            SET request_details_json = ${encodeRequest(effectiveDetails)}, updated_at = ${now}
            WHERE id = ${pending.id} AND status = 'pending'
          `.pipe(Effect.mapError(opError("governance.refreshApproval")));
        }
      } else {
        yield* sql`
          UPDATE governance_merge_approvals
          SET updated_at = ${now}
          WHERE id = ${pending.id} AND status = 'pending'
        `.pipe(Effect.mapError(opError("governance.refreshApproval")));
      }
      return { id: pending.id, expiredRows, details: effectiveDetails };
    }
    const id = NodeCrypto.randomUUID();
    yield* sql`
      INSERT INTO governance_merge_approvals (
        id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
        owner_decisions_json, status, created_at, updated_at, decision_note, request_details_json
      ) VALUES (
        ${id}, ${input.threadId}, ${pr.prUrl}, ${pr.headSha}, ${pr.baseRef},
        ${encodeIds(capping)}, '{}', 'pending', ${now}, ${now},
        ${isMain && details ? encodeRequest(details) : null},
        ${!isMain && details ? encodeRequest(details) : null}
      )
    `.pipe(Effect.mapError(opError("governance.requestApproval")));
    return { id, expiredRows, details };
  });

  const emitExpiredRows = (
    actor: GovernanceActor | "system",
    rows: ReadonlyArray<GovernanceMergeApproval>,
  ) =>
    Effect.forEach(
      rows,
      (row) =>
        mergeEvent("governance.merge.approval_decided", actor, row, ["expired"], {
          approvalId: row.id,
          baseRef: row.baseRef,
        }),
      { discard: true },
    );

  const authorizeIntegration = Effect.fn("ThreadGovernanceService.authorizeIntegration")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeAuthorizeInput,
    pr: GovernancePullRequest,
    constitution: ThreadConstitution,
  ) {
    const base = { baseBranchClass: "integration" as const };
    if (actor.kind === "user") {
      return {
        decision: "allowed",
        reasons: ["The user merges."],
        cappingOwnerThreadIds: [],
        ...base,
      } as const;
    }
    const { canMerge } = yield* authority(constitution);
    if (!canMerge) {
      return deniedCause(
        renderMergeBlockCause("role_cannot_merge", { role: constitution.threadRole }),
        base,
      );
    }
    if (constitution.threadRole === "owner") {
      return {
        decision: "allowed",
        reasons: ["The Owner merges into an integration branch."],
        cappingOwnerThreadIds: [],
        ...base,
      } as const;
    }
    if (constitution.threadRole !== "orch") {
      return deniedCause(
        renderMergeBlockCause("role_cannot_merge", { role: constitution.threadRole }),
        base,
      );
    }
    if (resolveStrictestOrchMergeMode(constitution.stakeholders) === "autonomous") {
      return {
        decision: "allowed",
        reasons: ["Every Stakeholder Owner lets this Orch merge."],
        cappingOwnerThreadIds: [],
        ...base,
      } as const;
    }
    const approved = yield* readApprovals({
      threadId: input.threadId,
      prUrl: pr.prUrl,
      headSha: pr.headSha,
      status: "approved",
    });
    if (approved[0] !== undefined && approved[0].baseRef === pr.baseRef) {
      return {
        decision: "allowed",
        reasons: ["A Stakeholder Owner approved this head."],
        cappingOwnerThreadIds: approved[0].cappingOwnerThreadIds,
        approvalId: approved[0].id,
        ...base,
      } as const;
    }
    const capping = constitution.stakeholders
      .filter((edge) => edge.orchMergeMode === "report_to_owner")
      .map((edge) => edge.ownerThreadId);
    const rendered =
      capping.length === 0
        ? renderMergeBlockCause("orch_no_owner_approval")
        : renderMergeBlockCause("capping_owner_approval", { owners: capping });
    const reasons = [rendered.reason];
    const causes = [rendered.cause];
    let details: MainMergeRequestDetails | undefined;
    if (capping.length === 0) {
      const checks = yield* forge.listChecks(pr).pipe(
        Effect.map(summarizeChecks),
        Effect.orElseSucceed(() => null),
      );
      details = {
        prNumber: pr.number,
        prTitle: pr.title,
        changedLines: pr.additions + pr.deletions,
        reasons,
        causes,
        ...checks,
      };
    }
    const { id: approvalId, expiredRows } = yield* sql
      .withTransaction(requestApproval(input, pr, capping, details, false))
      .pipe(Effect.mapError(opError("governance.requestApproval")));
    yield* emitExpiredRows(actor, expiredRows);
    return {
      decision: "approval_required",
      reasons,
      causes,
      cappingOwnerThreadIds: capping,
      approvalId,
      ...base,
    } as const;
  });

  const authorizeMain = Effect.fn("ThreadGovernanceService.authorizeMain")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeAuthorizeInput,
    pr: GovernancePullRequest,
    constitution: ThreadConstitution,
    facts: GovernanceThreadFacts | null,
  ) {
    const base = { baseBranchClass: "main" as const };
    const ready = (result: GovernanceMergeAuthorizeResult) => ({
      result,
      notReadyReasons: [] as ReadonlyArray<string>,
    });
    if (actor.kind === "user") {
      return ready({
        decision: "allowed",
        reasons: ["The user merges."],
        cappingOwnerThreadIds: [],
        ...base,
      });
    }
    const { canMerge } = yield* authority(constitution);
    if (constitution.threadRole !== "owner" || !canMerge) {
      return ready(
        deniedCause(
          renderMergeBlockCause("owner_required_for_main", { baseRef: pr.baseRef }),
          base,
        ),
      );
    }
    const result = yield* gate.evaluate({
      ownerThreadId: input.threadId,
      grant: constitution.mainMergeGrant,
      pr,
      authorFamilies: facts ? authorFamiliesOf(facts) : ["unknown"],
    });
    return {
      result: result.passed
        ? ({
            decision: "allowed",
            reasons: ["This pull request meets the Owner main merge rules."],
            cappingOwnerThreadIds: [],
            invariantResults: result.invariantResults,
            ...base,
          } as const)
        : denied(result.reasons, {
            ...base,
            ...causesField(result.causes),
            invariantResults: result.invariantResults,
          }),
      notReadyReasons: result.notReadyReasons,
    };
  });

  const paused = settings.getSettings.pipe(
    Effect.map((value) => value.governanceMainAutoMergePaused),
    Effect.orElseSucceed(() => true),
  );
  const overrideReason = "Authorized by explicit human merge override for this turn.";
  const pausedCause = () => renderMergeBlockCause("main_merges_paused");

  /**
   * Expires open approvals that no longer match the pull request state, head, or base branch.
   * Only rows created at or before `readAt` expire, so an older GitHub read never closes a newer approval.
   */
  const expireApprovalsForPr = Effect.fn("ThreadGovernanceService.expireApprovalsForPr")(function* (
    actor: GovernanceActor | "system",
    rawPrUrl: string,
    observed: {
      readonly state: "open" | "closed" | "merged";
      readonly headSha: string | null;
      readonly baseRef?: string | null | undefined;
      readonly readAt: string;
    },
  ) {
    const prUrl = canonicalPullRequestUrl(rawPrUrl);
    const open = yield* readApprovals({ prUrl }).pipe(
      Effect.map((rows) =>
        rows.filter((row) => {
          if (row.status !== "pending" && row.status !== "approved") return false;
          if (row.createdAt > observed.readAt) return false;
          if (observed.state !== "open") return true;
          const headMoved = observed.headSha !== null && row.headSha !== observed.headSha;
          const baseMoved =
            observed.baseRef !== undefined &&
            observed.baseRef !== null &&
            row.baseRef !== observed.baseRef;
          return headMoved || baseMoved;
        }),
      ),
    );
    let expiredCount = 0;
    const now = yield* nowIso;
    for (const row of open) {
      const rows = yield* sql<{ readonly id: string }>`
        UPDATE governance_merge_approvals
        SET status = 'expired', updated_at = ${now}
        WHERE id = ${row.id} AND status IN ('pending', 'approved') AND created_at <= ${observed.readAt}
        RETURNING id
      `.pipe(Effect.mapError(opError("governance.expireApproval")));
      if (rows.length === 0) continue;
      expiredCount += 1;
      // Old clients decode this event type, and the reason names the new status.
      yield* mergeEvent("governance.merge.approval_decided", actor, row, ["expired"], {
        approvalId: row.id,
        baseRef: row.baseRef,
      });
    }
    return expiredCount;
  });

  const expireClosedApprovals = Effect.fn("ThreadGovernanceService.expireClosedApprovals")(
    function* (actor: GovernanceActor, pr: GovernancePullRequest, readAt: string) {
      yield* expireApprovalsForPr(actor, pr.prUrl, {
        state: pr.state,
        headSha: pr.headSha,
        baseRef: pr.baseRef,
        readAt,
      });
    },
  );
  const evaluateAuthorization = Effect.fn("ThreadGovernanceService.evaluateAuthorization")(
    function* (
      actor: GovernanceActor,
      rawInput: GovernanceMergeAuthorizeInput,
      enforcePolicy = false,
      auditActor: GovernanceActor = actor,
    ) {
      const input = { ...rawInput, prUrl: canonicalPullRequestUrl(rawInput.prUrl) };
      yield* checkActorThread(actor, input.threadId);
      // The facts come first, so an override that appears during the forge read cannot apply.
      const facts = actor.kind === "agent" ? yield* directory.read(input.threadId) : null;
      const readAt = yield* nowIso;
      // The server reads the PR itself. It never trusts the base or head the caller names.
      const read = yield* forge.readPullRequest(input.prUrl).pipe(Effect.result);
      if (Result.isFailure(read)) {
        const rendered = formatForgeFailure(
          "pr_unreadable",
          { kind: "read", fact: "this pull request" },
          read.failure,
        );
        return {
          pr: null,
          result: deniedCause(rendered),
        };
      }
      const pr = read.success;
      if (pr.state !== "open") {
        yield* expireClosedApprovals(auditActor, pr, readAt);
        return {
          pr,
          result: deniedCause(
            renderMergeBlockCause(pr.state === "merged" ? "pr_already_merged" : "pr_closed"),
          ),
        };
      }
      if (pr.headSha !== input.headSha) {
        return {
          pr,
          result: deniedCause(renderMergeBlockCause("pr_head_changed", { headSha: pr.headSha })),
        };
      }
      const constitution = yield* constitutions
        .get(input.threadId)
        .pipe(Effect.mapError(opError("governance.readConstitution")));
      const baseClass = yield* classifyBase(pr);
      const isPaused = yield* paused;
      if (baseClass === "main" && isPaused)
        return { pr, result: deniedCause(pausedCause(), { baseBranchClass: baseClass }) };
      if (!isPaused && !enforcePolicy && facts?.activeTurnHumanMergeOverride) {
        return {
          pr,
          result: {
            decision: "allowed",
            reasons: [overrideReason],
            baseBranchClass: baseClass,
            cappingOwnerThreadIds: [],
          } satisfies GovernanceMergeAuthorizeResult,
        };
      }
      if (baseClass !== "main") {
        const result = yield* authorizeIntegration(actor, input, pr, constitution);
        return { pr, result, constitution };
      }
      const main = yield* authorizeMain(actor, input, pr, constitution, facts);
      return { pr, result: main.result, constitution, notReadyReasons: main.notReadyReasons };
    },
  );

  const authorizeMerge: Service["authorizeMerge"] = Effect.fn(
    "ThreadGovernanceService.authorizeMerge",
  )(function* (actor, input) {
    const { result } = yield* evaluateAuthorization(actor, input);
    const type =
      result.decision === "allowed"
        ? "governance.merge.authorized"
        : result.decision === "approval_required"
          ? "governance.merge.approval_requested"
          : "governance.merge.denied";
    yield* mergeEvent(type, actor, input, result.reasons, { causes: result.causes });
    return result;
  });

  /** The executing thread must still be an Orch or Owner that can merge. A role can change after approval. */
  const recheckMergeRole = Effect.fn("ThreadGovernanceService.recheckMergeRole")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
  ) {
    if (actor.kind === "user") return;
    const constitution = yield* constitutions
      .get(input.threadId)
      .pipe(Effect.mapError(opError("governance.readConstitution")));
    const { canMerge } = yield* authority(constitution);
    const role = constitution.threadRole;
    if (!canMerge || (role !== "orch" && role !== "owner")) {
      const rendered = renderMergeBlockCause("role_lost_merge_authority", { role });
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: [rendered.reason],
        causes: [rendered.cause],
      });
    }
  });

  const requestMainApproval = Effect.fn("ThreadGovernanceService.requestMainApproval")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
    pr: GovernancePullRequest,
    reasons: ReadonlyArray<string>,
    causes?: ReadonlyArray<MergeBlockCause>,
    requestedReason: string | null = null,
  ) {
    const checks = yield* forge.listChecks(pr).pipe(
      Effect.map(summarizeChecks),
      Effect.orElseSucceed(() => null),
    );
    const details: MainMergeRequestDetails = {
      prNumber: pr.number,
      prTitle: pr.title,
      changedLines: pr.additions + pr.deletions,
      reasons,
      ...causesField(causes),
      ...checks,
    };
    const {
      id: approvalId,
      expiredRows,
      details: effectiveDetails,
    } = yield* sql
      .withTransaction(
        requestApproval({ ...input, baseRef: pr.baseRef }, pr, [], details, true, requestedReason),
      )
      .pipe(Effect.mapError(opError("governance.requestApproval")));
    const finalDetails = effectiveDetails ?? details;
    const finalReasons = finalDetails.reasons;
    const finalCauses = finalDetails.causes;
    yield* emitExpiredRows(actor, expiredRows);
    yield* mergeEvent("governance.merge.approval_requested", actor, input, finalReasons, {
      approvalId,
      baseBranchClass: "main",
      baseRef: pr.baseRef,
      details: finalDetails,
      causes: finalCauses,
    });
    return yield* new GovernanceApprovalRequiredError({
      threadId: input.threadId,
      prUrl: input.prUrl,
      approvalId,
      reasons: finalReasons,
      ...causesField(finalCauses),
      inNeedsYou: true,
    });
  });

  const executeTarget = Effect.fn("ThreadGovernanceService.executeTarget")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
  ) {
    const enforcePolicy = actor.kind === "user" && input.enforceOwnerPolicy === true;
    // One call runs one evaluation on one PR read. The caller retries a not-ready refusal.
    // The policy actor applies the Owner policy, and the real actor stays the audit actor.
    const evaluation = yield* evaluateAuthorization(
      enforcePolicy ? { kind: "agent", threadId: input.threadId } : actor,
      {
        ...input,
        baseRef: "unused",
      },
      enforcePolicy,
      actor,
    );
    const { pr, result, constitution } = evaluation;
    const requestedReason = sanitizeRequestApprovalReason(input.requestApprovalReason);
    // No approval opens by default for not-ready checks or GitHub state. The thread can still
    // request a card on purpose with a reason when checks fail or cannot run.
    if (result.decision === "denied" && evaluation.notReadyReasons?.length) {
      if (
        requestedReason !== null &&
        pr &&
        constitution?.threadRole === "owner" &&
        result.baseBranchClass === "main" &&
        result.invariantResults &&
        canRequestApprovalForNotReady(result.causes, pr) &&
        !(yield* paused)
      ) {
        return yield* requestMainApproval(
          actor,
          input,
          pr,
          withRequestedApprovalReason(result.reasons, result.causes, requestedReason),
          result.causes,
          requestedReason,
        );
      }
      return yield* new GovernanceMergeNotReadyError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: result.reasons,
        ...causesField(result.causes),
      });
    }
    if (result.decision === "approval_required" && result.approvalId !== undefined) {
      yield* mergeEvent("governance.merge.approval_requested", actor, input, result.reasons, {
        approvalId: result.approvalId,
        baseBranchClass: result.baseBranchClass,
        causes: result.causes,
        ...(pr ? { baseRef: pr.baseRef } : {}),
      });
      return yield* new GovernanceApprovalRequiredError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        approvalId: result.approvalId,
        reasons: result.reasons,
        ...causesField(result.causes),
        inNeedsYou: result.cappingOwnerThreadIds.length === 0,
      });
    }
    if (result.decision !== "allowed" || pr === null) {
      if (
        pr &&
        constitution?.threadRole === "owner" &&
        result.baseBranchClass === "main" &&
        result.invariantResults &&
        !(yield* paused)
      ) {
        return yield* requestMainApproval(
          actor,
          input,
          pr,
          withRequestedApprovalReason(result.reasons, result.causes, requestedReason ?? undefined),
          result.causes,
        );
      }
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: result.reasons,
        ...causesField(result.causes),
      });
    }
    const baseClass: GovernanceBaseBranchClass = result.baseBranchClass ?? "main";
    return {
      pr,
      baseClass,
      grant: constitution?.mainMergeGrant ?? null,
      reasons: result.reasons,
      reserve: !!constitution && (actor.kind === "agent" || enforcePolicy),
    };
  });

  /**
   * Takes today's cap slot before the forge call. Two parallel merges both pass the read-only
   * hygiene check, so only this one-statement reservation enforces the cap.
   */
  const reserveMainSlot = Effect.fn("ThreadGovernanceService.reserveMainSlot")(function* (
    input: GovernanceMergeExecuteInput,
    grant: MainMergeGrant | null,
  ) {
    const date = yield* gate.reserveMerge(input.threadId, grant?.maxAutoMergesPerDay ?? 0);
    if (date === null) {
      const rendered = renderMergeBlockCause("daily_merge_limit_reached", {
        max: grant?.maxAutoMergesPerDay ?? undefined,
      });
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: [rendered.reason],
        causes: [rendered.cause],
      });
    }
    return date;
  });

  /**
   * One shared merge path for executeMerge and decideAndMergeApproval.
   * Claims the canonical PR URL, verifies live PR state, base class, and kill switch, merges,
   * handles unknown forge outcomes, expires open approvals, and emits governance events.
   */
  const runVerifiedMerge = Effect.fn("ThreadGovernanceService.runVerifiedMerge")(function* (input: {
    readonly actor: GovernanceActor;
    readonly threadId: ThreadId;
    readonly prUrl: string;
    readonly headSha: string;
    readonly baseRef?: string | undefined;
    readonly preReadPr?: GovernancePullRequest | undefined;
    readonly preBaseClass?: GovernanceBaseBranchClass | undefined;
    readonly reasons: ReadonlyArray<string>;
    readonly approvalId?: string | undefined;
    readonly approval?: GovernanceMergeApproval | undefined;
    readonly markApprovalDecidedByUser?: boolean | undefined;
    readonly reserveGrant?: MainMergeGrant | null | undefined;
    readonly reserve?: boolean | undefined;
    readonly beforeMergeCheck?: () => Effect.Effect<void, GovernanceError>;
  }) {
    const prUrl = canonicalPullRequestUrl(input.prUrl);
    return yield* withMergeClaim(
      prUrl,
      input.threadId,
      Effect.gen(function* () {
        if (input.beforeMergeCheck) yield* input.beforeMergeCheck();
        let pr = input.preReadPr;
        if (pr === undefined) {
          const readAt = yield* nowIso;
          pr = yield* forge.readPullRequest(prUrl).pipe(
            Effect.mapError((error) => {
              const rendered = formatForgeFailure(
                "pr_unreadable",
                { kind: "read", fact: "this pull request" },
                error,
              );
              return new GovernanceOperationError({
                operation: error.operation,
                detail: rendered.reason,
                causeCode: rendered.cause.code,
                cause: error,
              });
            }),
          );
          if (pr.state !== "open") {
            yield* expireApprovalsForPr(input.actor, prUrl, {
              state: pr.state,
              headSha: pr.headSha,
              baseRef: pr.baseRef,
              readAt,
            });
            const rendered = renderMergeBlockCause(
              pr.state === "merged" ? "pr_already_merged" : "pr_closed",
            );
            return yield* new GovernanceMergeDeniedError({
              threadId: input.threadId,
              prUrl,
              reasons: [rendered.reason],
              causes: [rendered.cause],
            });
          }
          if (
            pr.headSha !== input.headSha ||
            (input.baseRef !== undefined && pr.baseRef !== input.baseRef)
          ) {
            yield* expireApprovalsForPr(input.actor, prUrl, {
              state: "open",
              headSha: pr.headSha,
              baseRef: pr.baseRef,
              readAt,
            });
            const rendered =
              pr.headSha !== input.headSha
                ? renderMergeBlockCause("pr_head_changed", { headSha: pr.headSha })
                : renderMergeBlockCause("pr_base_changed", { baseRef: pr.baseRef });
            return yield* new GovernanceMergeDeniedError({
              threadId: input.threadId,
              prUrl,
              reasons: [rendered.reason],
              causes: [rendered.cause],
            });
          }
        }
        const baseClass = input.preBaseClass ?? (yield* classifyBase(pr));
        if (
          input.approval !== undefined &&
          baseClass === "main" &&
          (input.approval.decidedByActor !== "user" ||
            input.approval.cappingOwnerThreadIds.length !== 0)
        ) {
          const rendered = renderMergeBlockCause("approval_not_valid_for_main");
          return yield* new GovernanceMergeDeniedError({
            threadId: input.threadId,
            prUrl,
            reasons: [rendered.reason],
            causes: [rendered.cause],
          });
        }
        if (baseClass === "main" && (yield* paused)) {
          const rendered = pausedCause();
          return yield* new GovernanceMergeDeniedError({
            threadId: input.threadId,
            prUrl,
            reasons: [rendered.reason],
            causes: [rendered.cause],
          });
        }
        const slot =
          baseClass === "main" &&
          input.reserve === true &&
          input.reserveGrant?.maxAutoMergesPerDay !== null
            ? yield* reserveMainSlot(
                { threadId: input.threadId, prUrl, headSha: input.headSha },
                input.reserveGrant ?? null,
              ).pipe(
                Effect.catchTags({
                  GovernanceMergeDeniedError: (error) =>
                    requestMainApproval(
                      input.actor,
                      { threadId: input.threadId, prUrl, headSha: input.headSha },
                      pr,
                      error.reasons,
                      error.causes,
                    ),
                }),
              )
            : null;
        // Re-check Pause main merges right before calling the forge.
        if (baseClass === "main" && (yield* paused)) {
          if (slot !== null) yield* gate.releaseMerge(input.threadId, slot).pipe(Effect.ignore);
          const rendered = pausedCause();
          return yield* new GovernanceMergeDeniedError({
            threadId: input.threadId,
            prUrl,
            reasons: [rendered.reason],
            causes: [rendered.cause],
          });
        }
        // The forge merges only while the head is still the authorized one.
        const mergeAttempt = yield* forge.merge(pr, input.headSha).pipe(Effect.result);
        let mergeCommitSha: string | null = null;
        if (Result.isSuccess(mergeAttempt)) {
          mergeCommitSha = mergeAttempt.success.mergeCommitSha;
        } else {
          const rereadAt = yield* nowIso;
          const reread = yield* forge.readPullRequest(prUrl).pipe(Effect.option);
          if (Option.isSome(reread)) {
            if (reread.value.state === "merged") {
              if (
                reread.value.headSha === input.headSha &&
                (input.baseRef === undefined || reread.value.baseRef === input.baseRef)
              ) {
                mergeCommitSha = null;
              } else {
                if (slot !== null)
                  yield* gate.releaseMerge(input.threadId, slot).pipe(Effect.ignore);
                yield* expireApprovalsForPr(input.actor, prUrl, {
                  state: reread.value.state,
                  headSha: reread.value.headSha,
                  baseRef: reread.value.baseRef,
                  readAt: rereadAt,
                });
                const rendered = renderMergeBlockCause("pr_merged_other_commit", {
                  actualSha: reread.value.headSha.slice(0, 7),
                  approvedSha: input.headSha.slice(0, 7),
                });
                return yield* new GovernanceMergeDeniedError({
                  threadId: input.threadId,
                  prUrl,
                  reasons: [rendered.reason],
                  causes: [rendered.cause],
                });
              }
            } else {
              if (slot !== null) yield* gate.releaseMerge(input.threadId, slot).pipe(Effect.ignore);
              if (reread.value.state !== "open") {
                yield* expireApprovalsForPr(input.actor, prUrl, {
                  state: reread.value.state,
                  headSha: reread.value.headSha,
                  baseRef: reread.value.baseRef,
                  readAt: rereadAt,
                });
                const rendered = renderMergeBlockCause("pr_closed");
                return yield* new GovernanceMergeDeniedError({
                  threadId: input.threadId,
                  prUrl,
                  reasons: [rendered.reason],
                  causes: [rendered.cause],
                });
              }
              if (
                reread.value.headSha !== input.headSha ||
                (input.baseRef !== undefined && reread.value.baseRef !== input.baseRef)
              ) {
                yield* expireApprovalsForPr(input.actor, prUrl, {
                  state: "open",
                  headSha: reread.value.headSha,
                  baseRef: reread.value.baseRef,
                  readAt: rereadAt,
                });
                const rendered =
                  reread.value.headSha !== input.headSha
                    ? renderMergeBlockCause("pr_head_changed", { headSha: reread.value.headSha })
                    : renderMergeBlockCause("pr_base_changed", { baseRef: reread.value.baseRef });
                return yield* new GovernanceMergeDeniedError({
                  threadId: input.threadId,
                  prUrl,
                  reasons: [rendered.reason],
                  causes: [rendered.cause],
                });
              }
              const rendered = formatForgeFailure(
                "github_merge_refused",
                { kind: "merge" },
                mergeAttempt.failure,
              );
              return yield* new GovernanceOperationError({
                operation: mergeAttempt.failure.operation,
                detail: rendered.reason,
                causeCode: rendered.cause.code,
                cause: mergeAttempt.failure,
              });
            }
          } else {
            // Preserve prior gate behavior: release the daily cap slot when re-read fails.
            if (slot !== null) yield* gate.releaseMerge(input.threadId, slot).pipe(Effect.ignore);
            const rendered = renderMergeBlockCause("merge_outcome_unknown");
            return yield* new GovernanceOperationError({
              operation: "forge.merge",
              detail: rendered.reason,
              causeCode: rendered.cause.code,
              cause: mergeAttempt.failure,
            });
          }
        }
        const mergedAt = yield* nowIso;
        if (input.markApprovalDecidedByUser && input.approvalId !== undefined) {
          const note = mergeCommitSha ? `Merged at ${mergeCommitSha.slice(0, 7)}.` : "Merged.";
          yield* sql`
            UPDATE governance_merge_approvals
            SET status = 'expired',
              decided_by_actor = ${actorLabel(input.actor)},
              decision_note = ${note},
              last_merge_error = NULL,
              updated_at = ${mergedAt},
              decided_at = ${mergedAt}
            WHERE id = ${input.approvalId} AND status IN ('pending', 'approved')
          `.pipe(Effect.ignore);
          yield* mergeEvent(
            "governance.merge.approval_decided",
            input.actor,
            { threadId: input.threadId, prUrl, headSha: input.headSha },
            ["approved"],
            { approvalId: input.approvalId, baseRef: pr.baseRef },
          );
        }
        const expiredOther = yield* sql<ApprovalRow>`
          UPDATE governance_merge_approvals
          SET status = 'expired', updated_at = ${mergedAt}
          WHERE pr_url = ${prUrl} AND status IN ('pending', 'approved')
          RETURNING *
        `.pipe(
          Effect.map((rows) => rows.flatMap((row) => Option.toArray(approvalFromRow(row)))),
          Effect.orElseSucceed(() => [] as ReadonlyArray<GovernanceMergeApproval>),
        );
        yield* emitExpiredRows(input.actor, expiredOther);
        yield* mergeEvent(
          "governance.merge.executed",
          input.actor,
          { threadId: input.threadId, prUrl, headSha: input.headSha },
          [...input.reasons, `Merged at ${mergeCommitSha ?? "an unknown commit"}.`],
          {
            ...(input.approvalId ? { approvalId: input.approvalId } : {}),
            baseRef: pr.baseRef,
            baseBranchClass: baseClass,
            mergeCommitSha,
          },
        );
        return { merged: true, mergeCommitSha, pr, baseClass };
      }),
    );
  });

  const executeMerge: Service["executeMerge"] = Effect.fn("ThreadGovernanceService.executeMerge")(
    function* (actor, rawInput) {
      const input = { ...rawInput, prUrl: canonicalPullRequestUrl(rawInput.prUrl) };
      if (input.approvalId !== undefined) {
        yield* checkActorThread(actor, input.threadId);
        yield* recheckMergeRole(actor, input);
        const approvalId = input.approvalId;
        const [approval] = yield* readApprovals({ id: approvalId });
        const matches =
          approval !== undefined &&
          approval.status === "approved" &&
          approval.threadId === input.threadId &&
          approval.prUrl === input.prUrl &&
          approval.headSha === input.headSha;
        if (!matches) {
          const rendered = renderMergeBlockCause("approval_mismatch");
          return yield* new GovernanceMergeDeniedError({
            threadId: input.threadId,
            prUrl: input.prUrl,
            reasons: [rendered.reason],
            causes: [rendered.cause],
          });
        }
        const result = yield* runVerifiedMerge({
          actor,
          threadId: input.threadId,
          prUrl: input.prUrl,
          headSha: input.headSha,
          baseRef: approval.baseRef,
          reasons: [`Approved by ${approval.decidedByActor}.`],
          approvalId,
          approval,
          beforeMergeCheck: () =>
            readApprovals({ id: approvalId }).pipe(
              Effect.flatMap(([current]) => {
                if (current !== undefined && current.status === "approved") return Effect.void;
                const rendered = renderMergeBlockCause("approval_mismatch");
                return Effect.fail(
                  new GovernanceMergeDeniedError({
                    threadId: input.threadId,
                    prUrl: input.prUrl,
                    reasons: [rendered.reason],
                    causes: [rendered.cause],
                  }),
                );
              }),
            ),
        }).pipe(
          Effect.catchTags({
            MergeInFlightError: (error) => Effect.fail(toMergeInFlightDenied(error)),
          }),
        );
        return { merged: result.merged, mergeCommitSha: result.mergeCommitSha };
      }
      const target = yield* executeTarget(actor, input);
      const result = yield* runVerifiedMerge({
        actor,
        threadId: input.threadId,
        prUrl: input.prUrl,
        headSha: input.headSha,
        baseRef: target.pr.baseRef,
        preReadPr: target.pr,
        preBaseClass: target.baseClass,
        reasons: target.reasons,
        reserveGrant: target.grant,
        reserve: target.reserve,
      }).pipe(
        Effect.catchTags({
          MergeInFlightError: (error) => Effect.fail(toMergeInFlightDenied(error)),
        }),
      );
      return { merged: result.merged, mergeCommitSha: result.mergeCommitSha };
    },
  );

  const revertMerge: Service["revertMerge"] = Effect.fn("ThreadGovernanceService.revertMerge")(
    function* (actor, rawInput) {
      const input = { ...rawInput, prUrl: canonicalPullRequestUrl(rawInput.prUrl) };
      yield* userOnly(actor, input.threadId, "revert a merge");
      // Reset the grant first. If the revert then fails, the Owner still has no automatic merges.
      // The constitution service emits governance.grant.updated for this reset.
      yield* constitutions
        .update({ threadId: input.threadId, mainMergeGrant: { preset: "human_only" } }, actor)
        .pipe(Effect.mapError(opError("governance.resetGrant")));
      const reverted = yield* forge.revert(input.prUrl);
      yield* mergeEvent("governance.merge.reverted", actor, { ...input, headSha: "" }, [
        input.reason,
      ]);
      return reverted;
    },
  );

  const listApprovals: Service["listApprovals"] = Effect.fn(
    "ThreadGovernanceService.listApprovals",
  )(function* (input) {
    return yield* readApprovals({
      ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
      ...(input.status === undefined ? {} : { status: input.status }),
    });
  });

  const notPendingCause = renderMergeBlockCause("approval_not_pending");
  const notPending = new GovernanceOperationError({
    operation: "governance.decideApproval",
    detail: notPendingCause.reason,
    causeCode: notPendingCause.cause.code,
    cause: new Error("The approval is not pending."),
  });

  const decideApproval: Service["decideApproval"] = Effect.fn(
    "ThreadGovernanceService.decideApproval",
  )(function* (actor, input) {
    const [approval] = yield* readApprovals({ id: input.approvalId });
    if (approval === undefined || approval.status !== "pending") {
      return yield* notPending;
    }
    const prUrl = canonicalPullRequestUrl(approval.prUrl);
    if (inFlightMerges.has(prUrl)) {
      const rendered = renderMergeBlockCause("merge_in_flight");
      return yield* new GovernanceMergeDeniedError({
        threadId: approval.threadId,
        prUrl,
        reasons: [rendered.reason],
        causes: [rendered.cause],
      });
    }
    if (actor.kind !== "user") {
      const decider = actor.threadId;
      const capping = decider !== undefined && approval.cappingOwnerThreadIds.includes(decider);
      const owner =
        decider === undefined
          ? false
          : (yield* constitutions
              .get(decider)
              .pipe(Effect.mapError(opError("governance.readConstitution")))).threadRole ===
            "owner";
      if (!capping || !owner) {
        const rendered = renderMergeBlockCause("decision_forbidden", { cappedByOwner: true });
        return yield* new ThreadConstitutionEscalationForbiddenError({
          threadId: approval.threadId,
          reason: rendered.reason,
        });
      }
    }
    const decidedAt = yield* nowIso;
    // Read and write in one transaction, so two Owners deciding at once cannot lose a vote.
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const [current] = yield* readApprovals({ id: approval.id });
          if (current === undefined || current.status !== "pending") return yield* notPending;
          // Re-check inside the transaction right before UPDATE so a merge claim and decline cannot race.
          if (inFlightMerges.has(prUrl)) {
            return yield* toMergeInFlightDenied(
              new MergeInFlightError({ threadId: current.threadId, prUrl }),
            );
          }
          const next = applyApprovalDecision(current, actor, input.decision);
          const final = next.status !== "pending";
          yield* sql`
          UPDATE governance_merge_approvals
          SET status = ${next.status}, owner_decisions_json = ${encodeDecisions(next.ownerDecisions)},
            decided_by_actor = ${final ? actorLabel(actor) : null},
            decision_note = ${final ? (input.note ?? null) : null},
            updated_at = ${decidedAt},
            decided_at = ${final ? decidedAt : null}
          WHERE id = ${current.id} AND status = 'pending'
        `;
          return {
            ...current,
            status: next.status,
            ownerDecisions: next.ownerDecisions,
            decidedByActor: final ? actorLabel(actor) : null,
            decisionNote: final ? (input.note ?? null) : null,
            decidedAt: final ? decidedAt : null,
          } satisfies GovernanceMergeApproval;
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          error._tag === "GovernanceOperationError" || error._tag === "GovernanceMergeDeniedError"
            ? error
            : opError("governance.decideApproval")(error),
        ),
        Effect.tap((row) =>
          mergeEvent("governance.merge.approval_decided", actor, row, [row.status], {
            approvalId: row.id,
            baseRef: row.baseRef,
          }),
        ),
      );
  });

  const prLabelOf = (prUrl: string) => {
    const parsed = parseGitHubPullRequestUrl(prUrl);
    return parsed ? `PR #${parsed.number} (${parsed.repository})` : prUrl;
  };

  const decideAndMergeApproval: Service["decideAndMergeApproval"] = Effect.fn(
    "ThreadGovernanceService.decideAndMergeApproval",
  )(function* (actor, input) {
    if (actor.kind !== "user") {
      const rendered = renderMergeBlockCause("decision_forbidden", { cappedByOwner: false });
      return yield* new ThreadConstitutionEscalationForbiddenError({
        threadId: actor.threadId ?? ThreadId.make("unknown"),
        reason: rendered.reason,
      });
    }
    const [rawRow] = yield* readApprovalRows({ id: input.approvalId });
    const approval = rawRow ? Option.getOrUndefined(approvalFromRow(rawRow)) : undefined;
    if (rawRow === undefined || approval === undefined) {
      const rendered = renderMergeBlockCause("approval_not_found");
      return yield* new GovernanceOperationError({
        operation: "governance.decideAndMergeApproval",
        detail: rendered.reason,
        causeCode: rendered.cause.code,
      });
    }
    if (approval.status !== "pending") {
      const rendered = renderMergeBlockCause("approval_not_pending");
      return yield* new GovernanceOperationError({
        operation: "governance.decideAndMergeApproval",
        detail: rendered.reason,
        causeCode: rendered.cause.code,
      });
    }
    if (approval.cappingOwnerThreadIds.length !== 0) {
      const rendered = renderMergeBlockCause("capping_owner_approval", {
        owners: approval.cappingOwnerThreadIds,
      });
      return yield* new ThreadConstitutionEscalationForbiddenError({
        threadId: approval.threadId,
        reason: rendered.reason,
      });
    }
    const prUrl = canonicalPullRequestUrl(approval.prUrl);
    const prLabel = prLabelOf(prUrl);

    if (input.decision === "rejected") {
      return yield* withMergeClaim(
        prUrl,
        approval.threadId,
        Effect.gen(function* () {
          const decidedAt = yield* nowIso;
          const updated = yield* sql<ApprovalRow>`
            UPDATE governance_merge_approvals
            SET status = 'rejected',
              decided_by_actor = 'user',
              decision_note = NULL,
              last_merge_error = NULL,
              updated_at = ${decidedAt},
              decided_at = ${decidedAt}
            WHERE id = ${approval.id} AND status = 'pending'
            RETURNING *
          `.pipe(Effect.mapError(opError("governance.decideAndMergeApproval")));
          const next = updated[0] ? Option.getOrUndefined(approvalFromRow(updated[0])) : undefined;
          if (next === undefined) return yield* notPending;
          yield* mergeEvent("governance.merge.approval_decided", actor, next, ["rejected"], {
            approvalId: next.id,
            baseRef: next.baseRef,
          });
          return {
            outcome: "declined" as const,
            approval: next,
            threadMessage: `The user declined the merge of ${prLabel} into ${approval.baseRef}.`,
          };
        }),
      ).pipe(
        Effect.catchTags({
          MergeInFlightError: (error) => Effect.fail(toMergeInFlightDenied(error)),
        }),
      );
    }

    const previousCause =
      decodeStoredMergeError(rawRow.last_merge_error, sanitizeMergeFailureCause)?.text ?? null;

    const merged = yield* runVerifiedMerge({
      actor,
      threadId: approval.threadId,
      prUrl,
      headSha: approval.headSha,
      baseRef: approval.baseRef,
      reasons: ["Approved by user."],
      approvalId: approval.id,
      markApprovalDecidedByUser: true,
      beforeMergeCheck: () =>
        readApprovals({ id: approval.id }).pipe(
          Effect.flatMap(([current]) =>
            current !== undefined && current.status === "pending"
              ? Effect.void
              : Effect.fail(notPending),
          ),
        ),
    }).pipe(Effect.result);

    if (Result.isSuccess(merged)) {
      const [latest] = yield* readApprovals({ id: approval.id });
      const shaText = merged.success.mergeCommitSha
        ? ` at ${merged.success.mergeCommitSha.slice(0, 7)}`
        : "";
      return {
        outcome: "merged" as const,
        approval: latest ?? { ...approval, status: "expired", decidedByActor: "user" },
        mergeCommitSha: merged.success.mergeCommitSha,
        threadMessage: `Merged ${prLabel} into ${approval.baseRef}${shaText}.`,
      };
    }

    const failure = merged.failure;
    // Propagate concurrency conflicts directly without recording a merge error on the card.
    if (failure._tag === "MergeInFlightError") {
      return yield* toMergeInFlightDenied(failure);
    }
    if (failure === notPending) {
      return yield* failure;
    }

    const failureInfo = formatMergeFailureForApproval(failure);
    const cause = failureInfo.text;
    const [afterRow] = yield* readApprovalRows({ id: approval.id });
    const afterApproval = afterRow ? Option.getOrUndefined(approvalFromRow(afterRow)) : undefined;
    if (afterApproval !== undefined && afterApproval.status !== "pending") {
      return {
        outcome: "failed" as const,
        approval: afterApproval,
        cause,
        expired: true,
        notifyThread: true,
        threadMessage: `Merge approval closed for ${prLabel} into ${approval.baseRef}. ${cause}`,
      };
    }

    const now = yield* nowIso;
    const encodedError = encodeStoredMergeError(failureInfo);
    yield* sql`
      UPDATE governance_merge_approvals
      SET last_merge_error = ${encodedError}, updated_at = ${now}
      WHERE id = ${approval.id} AND status = 'pending'
    `.pipe(Effect.mapError(opError("governance.recordMergeFailure")));

    const [updated] = yield* readApprovals({ id: approval.id });
    return {
      outcome: "failed" as const,
      approval: updated ?? approval,
      cause,
      expired: false,
      notifyThread: cause !== previousCause,
      threadMessage: `Not merged: ${prLabel} into ${approval.baseRef}. ${cause}`,
    };
  });

  const reconcilePullRequestFromForge: Service["reconcilePullRequestFromForge"] = Effect.fn(
    "ThreadGovernanceService.reconcilePullRequestFromForge",
  )(function* (rawPrUrl) {
    const prUrl = canonicalPullRequestUrl(rawPrUrl);
    const readAt = yield* nowIso;
    const read = yield* forge.readPullRequest(prUrl).pipe(Effect.option);
    if (Option.isNone(read)) return 0;
    const pr = read.value;
    return yield* expireApprovalsForPr("system", pr.prUrl, {
      state: pr.state,
      headSha: pr.headSha,
      baseRef: pr.baseRef,
      readAt,
    });
  });

  const checkBranchProtection: Service["checkBranchProtection"] = Effect.fn(
    "ThreadGovernanceService.checkBranchProtection",
  )(function* (threadId, baseRef) {
    const facts = yield* directory.read(threadId);
    const repository = facts.pullRequestUrls
      .map((url) => parseGitHubPullRequestUrl(url)?.repository)
      .find((value) => value !== undefined);
    if (repository === undefined) {
      return {
        status: "unknown",
        protected: false,
        issues: ["No linked GitHub pull request names the repository, so the check cannot run."],
      };
    }
    const protection = yield* forge.readBranchProtection(repository, baseRef);
    // The wire status stays one of the three that older clients decode.
    if (protection.status === "plan_unavailable") {
      return {
        status: "unprotected",
        protected: false,
        issues: [
          `${PLAN_LIMIT_NOTE} GitHub cannot protect ${baseRef}. Merge rules treat the default branch as main and other branches as integration branches.`,
        ],
      };
    }
    if (protection.status === "unknown") {
      return {
        status: "unknown",
        protected: false,
        issues: [
          `GitHub gave no clear protection state for ${baseRef}. Merge rules treat it as main. Check the token scope.`,
        ],
      };
    }
    const issues = [
      ...(protection.protected ? [] : [`Branch ${baseRef} has no GitHub branch protection.`]),
      ...(protection.protected && protection.requiredCheckNames.length === 0
        ? [`Branch ${baseRef} requires no status checks.`]
        : []),
      ...(protection.protected && !protection.enforceAdmins
        ? [`Admins can bypass the protection of ${baseRef}.`]
        : []),
      ...(protection.allowsForcePushes ? [`Branch ${baseRef} allows force pushes.`] : []),
    ];
    return { status: protection.status, protected: protection.protected, issues };
  });

  const setKillSwitch: Service["setKillSwitch"] = Effect.fn(
    "ThreadGovernanceService.setKillSwitch",
  )(function* (actor, input) {
    yield* userOnly(actor, actor.threadId ?? ThreadId.make("unknown"), "change Pause main merges");
    yield* settings
      .updateSettings({ governanceMainAutoMergePaused: input.paused })
      .pipe(Effect.mapError(opError("governance.setKillSwitch")));
    const updatedAt = yield* nowIso;
    yield* emit({
      type: "governance.kill_switch.set",
      occurredAt: updatedAt,
      actor: actorLabel(actor),
      paused: input.paused,
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    });
    return { paused: input.paused, updatedAt };
  });

  return ThreadGovernanceService.of({
    authorizeMerge,
    executeMerge,
    revertMerge,
    listApprovals,
    decideApproval,
    decideAndMergeApproval,
    reconcilePullRequestFromForge,
    checkBranchProtection,
    setKillSwitch,
  });
});

export const layer = Layer.effect(ThreadGovernanceService, make);
