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
import * as ProjectionStore from "./ProjectionStore.ts";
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

  const emit = (event: GovernanceEvent) => events.publish(event);

  const mergeEvent = (
    type: Extract<GovernanceEvent, { readonly prUrl: string }>["type"],
    actor: GovernanceActor,
    input: { readonly threadId: ThreadId; readonly prUrl: string; readonly headSha: string },
    reasons: ReadonlyArray<string>,
    extra?: {
      readonly baseBranchClass?: GovernanceBaseBranchClass | undefined;
      readonly mergeCommitSha?: string | null;
      readonly approvalId?: string;
      readonly baseRef?: string;
      readonly details?: MainMergeRequestDetails;
    },
  ) =>
    nowIso.pipe(
      Effect.flatMap((occurredAt) =>
        emit({
          type,
          occurredAt,
          actor: actorLabel(actor),
          threadId: input.threadId,
          prUrl: canonicalPullRequestUrl(input.prUrl),
          headSha: input.headSha,
          reasons,
          ...(extra?.approvalId ? { approvalId: extra.approvalId } : {}),
          ...(extra?.baseRef ? { baseRef: extra.baseRef } : {}),
          ...extra?.details,
          ...(extra?.baseBranchClass === undefined
            ? {}
            : { baseBranchClass: extra.baseBranchClass }),
          ...(extra?.mergeCommitSha === undefined ? {} : { mergeCommitSha: extra.mergeCommitSha }),
        }),
      ),
    );

  /** An agent acts only for its own thread. The user can act for any thread. */
  const checkActorThread = (actor: GovernanceActor, threadId: ThreadId) =>
    actor.kind === "user" || actor.threadId === threadId
      ? Effect.void
      : Effect.fail(
          new GovernanceMergeDeniedError({
            threadId,
            prUrl: "",
            reasons: ["An agent can ask for merges only for its own thread."],
          }),
        );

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

  const readApprovals = (where: {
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
    `.pipe(
      Effect.map((rows) => rows.flatMap((row) => Option.toArray(approvalFromRow(row)))),
      Effect.mapError(opError("governance.readApprovals")),
    );

  const requestApproval = Effect.fn("ThreadGovernanceService.requestApproval")(function* (
    input: GovernanceMergeAuthorizeInput,
    pr: GovernancePullRequest,
    capping: ReadonlyArray<ThreadId>,
    details?: MainMergeRequestDetails,
  ) {
    if (details) {
      // Pending main requests store their details in decision_note. Integration requests leave it null.
      yield* sql`
        UPDATE governance_merge_approvals SET status='expired', decision_note=NULL
        WHERE thread_id=${input.threadId} AND pr_url=${pr.prUrl} AND head_sha<>${pr.headSha}
          AND status='pending' AND decision_note IS NOT NULL
      `.pipe(Effect.mapError(opError("governance.expireApproval")));
    }
    const existing = yield* readApprovals({
      threadId: input.threadId,
      prUrl: pr.prUrl,
      headSha: pr.headSha,
      status: "pending",
    });
    const pending = existing.find(
      (row) => row.baseRef === pr.baseRef && Boolean(row.mainRequest) === Boolean(details),
    );
    if (pending) {
      if (details)
        yield* sql`UPDATE governance_merge_approvals SET decision_note=${encodeRequest(details)} WHERE id=${pending.id} AND status='pending'`.pipe(
          Effect.mapError(opError("governance.refreshApproval")),
        );
      return pending.id;
    }
    const id = NodeCrypto.randomUUID();
    const createdAt = yield* nowIso;
    yield* sql`
      INSERT INTO governance_merge_approvals (
        id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
        owner_decisions_json, status, created_at,decision_note
      ) VALUES (
        ${id}, ${input.threadId}, ${pr.prUrl}, ${pr.headSha}, ${pr.baseRef},
        ${encodeIds(capping)}, '{}', 'pending', ${createdAt},${details ? encodeRequest(details) : null}
      )
    `.pipe(Effect.mapError(opError("governance.requestApproval")));
    return id;
  });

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
    if (!canMerge) return denied([`The ${constitution.threadRole} role cannot merge.`], base);
    if (constitution.threadRole === "owner") {
      return {
        decision: "allowed",
        reasons: ["The Owner merges into an integration branch."],
        cappingOwnerThreadIds: [],
        ...base,
      } as const;
    }
    if (constitution.threadRole !== "orch") {
      return denied([`The ${constitution.threadRole} role cannot merge.`], base);
    }
    if (resolveStrictestOrchMergeMode(constitution.stakeholders) === "autonomous") {
      return {
        decision: "allowed",
        reasons: ["Every stakeholder Owner lets this Orch merge."],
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
        reasons: ["A capping Owner approved this head."],
        cappingOwnerThreadIds: approved[0].cappingOwnerThreadIds,
        approvalId: approved[0].id,
        ...base,
      } as const;
    }
    const capping = constitution.stakeholders
      .filter((edge) => edge.orchMergeMode === "report_to_owner")
      .map((edge) => edge.ownerThreadId);
    const approvalId = yield* requestApproval(input, pr, capping);
    return {
      decision: "approval_required",
      reasons: [
        capping.length === 0
          ? "The Orch has no stakeholder Owner, so the user must approve."
          : `Capping Owners must approve: ${capping.join(", ")}.`,
      ],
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
        denied(
          [`Only an Owner with a main-branch merge policy can merge into ${pr.baseRef}.`],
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
            reasons: ["The pull request meets the Owner’s main merge policy."],
            cappingOwnerThreadIds: [],
            invariantResults: result.invariantResults,
            ...base,
          } as const)
        : denied(result.reasons, { ...base, invariantResults: result.invariantResults }),
      notReadyReasons: result.notReadyReasons,
    };
  });

  const paused = settings.getSettings.pipe(
    Effect.map((value) => value.governanceMainAutoMergePaused),
    Effect.orElseSucceed(() => true),
  );
  const overrideReason = "Authorized by explicit human merge override for this turn.";
  const pauseReason = "The global kill switch has paused main merges.";

  /**
   * A merged or closed pull request cannot use an approval, so its open requests expire. Only a
   * request created at or before `readAt` expires. A later request can follow a reopen that the
   * stale read did not see. The event tells each client to withdraw the request card.
   */
  const expireClosedApprovals = Effect.fn("ThreadGovernanceService.expireClosedApprovals")(
    function* (actor: GovernanceActor, pr: GovernancePullRequest, readAt: string) {
      const open = yield* readApprovals({ prUrl: pr.prUrl }).pipe(
        Effect.map((rows) =>
          rows.filter(
            (row) =>
              (row.status === "pending" || row.status === "approved") && row.createdAt <= readAt,
          ),
        ),
      );
      for (const row of open) {
        const rows = yield* sql<{ readonly id: string }>`
          UPDATE governance_merge_approvals SET status='expired'
          WHERE id=${row.id} AND status IN ('pending','approved') AND created_at <= ${readAt}
          RETURNING id
        `.pipe(Effect.mapError(opError("governance.expireApproval")));
        if (rows.length === 0) continue;
        // Old clients decode this event type, and the reason names the new status.
        yield* mergeEvent("governance.merge.approval_decided", actor, row, ["expired"], {
          approvalId: row.id,
          baseRef: row.baseRef,
        });
      }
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
      const read = yield* forge.readPullRequest(input.prUrl).pipe(Effect.option);
      if (Option.isNone(read)) {
        return {
          pr: null,
          result: denied(["Could not read this pull request from GitHub."]),
        };
      }
      const pr = read.value;
      if (pr.state !== "open") {
        yield* expireClosedApprovals(auditActor, pr, readAt);
        return { pr, result: denied(["The pull request is not open."]) };
      }
      if (pr.headSha !== input.headSha) {
        return {
          pr,
          result: denied([`The pull request changed. Request approval for commit ${pr.headSha}.`]),
        };
      }
      const constitution = yield* constitutions
        .get(input.threadId)
        .pipe(Effect.mapError(opError("governance.readConstitution")));
      const baseClass = yield* classifyBase(pr);
      const isPaused = yield* paused;
      if (baseClass === "main" && isPaused)
        return { pr, result: denied([pauseReason], { baseBranchClass: baseClass }) };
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
    yield* mergeEvent(type, actor, input, result.reasons);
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
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: [`The ${role} role can no longer merge. The approval does not carry over.`],
      });
    }
  });

  const executeWithApproval = Effect.fn("ThreadGovernanceService.executeWithApproval")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
    approvalId: string,
  ) {
    yield* checkActorThread(actor, input.threadId);
    yield* recheckMergeRole(actor, input);
    const [approval] = yield* readApprovals({ id: approvalId });
    const matches =
      approval !== undefined &&
      approval.status === "approved" &&
      approval.threadId === input.threadId &&
      approval.prUrl === input.prUrl &&
      approval.headSha === input.headSha;
    if (!matches) {
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: ["The approval is not approved for this thread, pull request, and head."],
      });
    }
    const readAt = yield* nowIso;
    const pr = yield* forge.readPullRequest(input.prUrl);
    if (pr.state !== "open") yield* expireClosedApprovals(actor, pr, readAt);
    const baseClass = yield* classifyBase(pr);
    if (
      pr.state !== "open" ||
      pr.headSha !== input.headSha ||
      approval.baseRef !== pr.baseRef ||
      (baseClass === "main" &&
        (approval.decidedByActor !== "user" || approval.cappingOwnerThreadIds.length !== 0))
    ) {
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: ["The pull request changed since the approval. Ask again."],
      });
    }
    if (baseClass === "main" && (yield* paused))
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: [pauseReason],
      });
    return {
      pr,
      baseClass,
      grant: null as MainMergeGrant | null,
      reasons: [`Approved by ${approval.decidedByActor}.`],
      reserve: false,
    };
  });

  const requestMainApproval = Effect.fn("ThreadGovernanceService.requestMainApproval")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
    pr: GovernancePullRequest,
    reasons: ReadonlyArray<string>,
  ) {
    const checks = yield* forge.listChecks(pr).pipe(
      Effect.map(summarizeChecks),
      Effect.orElseSucceed(() => null),
    );
    const details = {
      prNumber: pr.number,
      prTitle: pr.title,
      changedLines: pr.additions + pr.deletions,
      reasons,
      ...checks,
    };
    const approvalId = yield* sql
      .withTransaction(requestApproval({ ...input, baseRef: pr.baseRef }, pr, [], details))
      .pipe(Effect.mapError(opError("governance.requestApproval")));
    yield* mergeEvent("governance.merge.approval_requested", actor, input, reasons, {
      approvalId,
      baseBranchClass: "main",
      baseRef: pr.baseRef,
      details,
    });
    return yield* new GovernanceApprovalRequiredError({
      threadId: input.threadId,
      prUrl: input.prUrl,
      approvalId,
      reasons,
    });
  });
  const executeTarget = Effect.fn("ThreadGovernanceService.executeTarget")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
  ) {
    if (input.approvalId !== undefined) {
      return yield* executeWithApproval(actor, input, input.approvalId);
    }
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
    // No approval can repair GitHub state, so the refusal opens none and stays retryable.
    if (result.decision === "denied" && evaluation.notReadyReasons?.length) {
      return yield* new GovernanceMergeNotReadyError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: result.reasons,
      });
    }
    if (result.decision === "approval_required" && result.approvalId !== undefined) {
      return yield* new GovernanceApprovalRequiredError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        approvalId: result.approvalId,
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
        return yield* requestMainApproval(actor, input, pr, result.reasons);
      }
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: result.reasons,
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
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: ["The daily cap of automatic main merges is used up."],
      });
    }
    return date;
  });

  /** Gives the slot back unless the forge merged the PR after all, as a timeout can hide. */
  const releaseMainSlot = (input: GovernanceMergeExecuteInput, date: string) =>
    forge.readPullRequest(input.prUrl).pipe(
      Effect.map((pr) => pr.state === "merged"),
      Effect.orElseSucceed(() => false),
      Effect.flatMap((merged) =>
        merged ? Effect.void : gate.releaseMerge(input.threadId, date).pipe(Effect.ignore),
      ),
    );

  const executeMerge: Service["executeMerge"] = Effect.fn("ThreadGovernanceService.executeMerge")(
    function* (actor, rawInput) {
      const input = { ...rawInput, prUrl: canonicalPullRequestUrl(rawInput.prUrl) };
      const target = yield* executeTarget(actor, input);
      const slot =
        target.baseClass === "main" && target.reserve && target.grant?.maxAutoMergesPerDay !== null
          ? yield* reserveMainSlot(input, target.grant).pipe(
              Effect.catchTags({
                GovernanceMergeDeniedError: (error) =>
                  requestMainApproval(actor, input, target.pr, error.reasons),
              }),
            )
          : null;
      // A review can take long enough for a human to pause merges.
      if (target.baseClass === "main" && (yield* paused)) {
        if (slot !== null) yield* gate.releaseMerge(input.threadId, slot);
        return yield* new GovernanceMergeDeniedError({
          threadId: input.threadId,
          prUrl: input.prUrl,
          reasons: [pauseReason],
        });
      }
      // The forge merges only while the head is still the authorized one.
      const merged = yield* forge
        .merge(target.pr, input.headSha)
        .pipe(Effect.tapError(() => (slot === null ? Effect.void : releaseMainSlot(input, slot))));
      yield* sql`UPDATE governance_merge_approvals SET status='expired' WHERE pr_url=${input.prUrl} AND status IN ('pending','approved')`.pipe(
        Effect.ignore,
      );
      yield* mergeEvent(
        "governance.merge.executed",
        actor,
        input,
        [...target.reasons, `Merged at ${merged.mergeCommitSha ?? "an unknown commit"}.`],
        {
          ...(input.approvalId ? { approvalId: input.approvalId } : {}),
          baseRef: target.pr.baseRef,
          baseBranchClass: target.baseClass,
          mergeCommitSha: merged.mergeCommitSha,
        },
      );
      return { merged: true, mergeCommitSha: merged.mergeCommitSha };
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

  const notPending = new GovernanceOperationError({
    operation: "governance.decideApproval",
    cause: new Error("The approval is not pending."),
  });

  const decideApproval: Service["decideApproval"] = Effect.fn(
    "ThreadGovernanceService.decideApproval",
  )(function* (actor, input) {
    const [approval] = yield* readApprovals({ id: input.approvalId });
    if (approval === undefined || approval.status !== "pending") {
      return yield* notPending;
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
        return yield* new ThreadConstitutionEscalationForbiddenError({
          threadId: approval.threadId,
          reason: "Only the user or a capping Owner can decide this approval.",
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
          const next = applyApprovalDecision(current, actor, input.decision);
          const final = next.status !== "pending";
          yield* sql`
          UPDATE governance_merge_approvals
          SET status = ${next.status}, owner_decisions_json = ${encodeDecisions(next.ownerDecisions)},
            decided_by_actor = ${final ? actorLabel(actor) : null},
            decision_note = ${final ? (input.note ?? null) : null},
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
          error._tag === "GovernanceOperationError"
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
          `${PLAN_LIMIT_NOTE} GitHub cannot protect ${baseRef}. Governance treats the default branch as main and other branches as integration branches.`,
        ],
      };
    }
    if (protection.status === "unknown") {
      return {
        status: "unknown",
        protected: false,
        issues: [
          `GitHub gave no clear protection state for ${baseRef}. Governance treats it as main. Check the token scope.`,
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
    yield* userOnly(actor, actor.threadId ?? ThreadId.make("unknown"), "set the kill switch");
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
    checkBranchProtection,
    setKillSwitch,
  });
});

export const layer = Layer.effect(ThreadGovernanceService, make);
