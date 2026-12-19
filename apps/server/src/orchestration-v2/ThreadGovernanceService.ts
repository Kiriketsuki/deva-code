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
  GovernanceMergeApproval,
  type GovernanceMergeAuthorizeInput,
  type GovernanceMergeAuthorizeResult,
  GovernanceMergeDeniedError,
  type GovernanceMergeExecuteInput,
  type GovernanceMergeExecuteResult,
  type GovernanceMergeRevertInput,
  type GovernanceMergeRevertResult,
  GovernanceOperationError,
  IsoDateTime,
  type ModelSelection,
  type ServerSettings as ServerSettingsValue,
  type ThreadConstitution,
  ThreadConstitutionEscalationForbiddenError,
  ThreadId,
  resolveEffectiveAuthority,
  resolveStrictestOrchMergeMode,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { modelFamilyOf } from "./GateReviewRunner.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import {
  GovernanceForgeGateway,
  type GovernancePullRequest,
  parseGitHubPullRequestUrl,
} from "./GovernanceForgeGateway.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";

/** The thread facts governance needs: the model that wrote the work and its linked PR URLs. */
export interface GovernanceThreadFacts {
  readonly modelSelection: ModelSelection | null;
  readonly pullRequestUrls: ReadonlyArray<string>;
}

export class GovernanceThreadDirectory extends Context.Service<
  GovernanceThreadDirectory,
  { readonly read: (threadId: ThreadId) => Effect.Effect<GovernanceThreadFacts> }
>()("deva/orchestration-v2/ThreadGovernanceService/GovernanceThreadDirectory") {}

export const layerThreadDirectory = Layer.effect(
  GovernanceThreadDirectory,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const read = Effect.fn("GovernanceThreadDirectory.read")(function* (threadId: ThreadId) {
      const shell = yield* projections
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      return {
        modelSelection: shell?.modelSelection ?? null,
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

const GH_MERGE = /\bgh\s+(?:pr\s+merge\b|api\b[^\n]*\/pulls\/\d+\/merge\b)/;

/**
 * Checks one local shell command. It blocks `gh pr merge` into the default or a protected branch
 * while the thread has no automatic main merge grant. An unknown base counts as protected.
 * @public
 */
export function evaluateLocalShellMergeGuard(input: {
  readonly command: string;
  readonly constitution: Pick<ThreadConstitution, "mainMergeGrant">;
  readonly settings: Pick<ServerSettingsValue, "governanceLocalShellGuardEnabled">;
  readonly defaultBranch: string;
  readonly baseRef?: string | undefined;
  readonly protectedBranches?: ReadonlyArray<string> | undefined;
}): { readonly blocked: boolean; readonly reason: string | null } {
  if (!input.settings.governanceLocalShellGuardEnabled) return { blocked: false, reason: null };
  if (!GH_MERGE.test(input.command)) return { blocked: false, reason: null };
  const grant = input.constitution.mainMergeGrant;
  if (grant !== null && grant.preset !== "human_only") return { blocked: false, reason: null };
  const base = input.baseRef;
  const protectedBase =
    base === undefined ||
    base === input.defaultBranch ||
    (input.protectedBranches ?? []).includes(base);
  return protectedBase
    ? {
        blocked: true,
        reason: `Only a human merges into ${base ?? input.defaultBranch}. Use the governance merge tools.`,
      }
    : { blocked: false, reason: null };
}

interface ApprovalRow {
  readonly id: string;
  readonly thread_id: string;
  readonly pr_url: string;
  readonly head_sha: string;
  readonly base_ref: string;
  readonly capping_owner_thread_ids_json: string;
  readonly status: string;
  readonly decided_by_actor: string | null;
  readonly decision_note: string | null;
  readonly created_at: string;
  readonly decided_at: string | null;
}

const decodeApproval = Schema.decodeUnknownOption(GovernanceMergeApproval);
const decodeIds = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ThreadId)));
const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ThreadId)));

const approvalFromRow = (row: ApprovalRow) =>
  decodeApproval({
    id: row.id,
    threadId: row.thread_id,
    prUrl: row.pr_url,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    cappingOwnerThreadIds: Option.getOrElse(decodeIds(row.capping_owner_thread_ids_json), () => []),
    status: row.status,
    decidedByActor: row.decided_by_actor,
    decisionNote: row.decision_note,
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  });

const actorLabel = (actor: GovernanceActor) =>
  actor.kind === "user" ? "user" : `agent:${actor.threadId ?? "unknown"}`;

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
  ) =>
    nowIso.pipe(
      Effect.flatMap((occurredAt) =>
        emit({
          type,
          occurredAt,
          actor: actorLabel(actor),
          threadId: input.threadId,
          prUrl: input.prUrl,
          headSha: input.headSha,
          reasons,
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
          Effect.map((protection): GovernanceBaseBranchClass =>
            protection.protected ? "main" : "integration",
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
        resolveEffectiveAuthority(
          constitution.threadRole,
          sources.customRoles.find((role) => role.id === constitution.customRoleId) ?? null,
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
  ) {
    const existing = yield* readApprovals({
      threadId: input.threadId,
      prUrl: pr.prUrl,
      headSha: pr.headSha,
      status: "pending",
    });
    if (existing[0] !== undefined) return existing[0].id;
    const id = NodeCrypto.randomUUID();
    const createdAt = yield* nowIso;
    yield* sql`
      INSERT INTO governance_merge_approvals (
        id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json, status, created_at
      ) VALUES (
        ${id}, ${input.threadId}, ${pr.prUrl}, ${pr.headSha}, ${pr.baseRef},
        ${encodeIds(capping)}, 'pending', ${createdAt}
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
    if (approved[0] !== undefined) {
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
  ) {
    const base = { baseBranchClass: "main" as const };
    if (actor.kind === "user") {
      return {
        decision: "allowed",
        reasons: ["The user merges."],
        cappingOwnerThreadIds: [],
        ...base,
      } as const;
    }
    const { canMerge } = yield* authority(constitution);
    if (constitution.threadRole !== "owner" || !canMerge) {
      return denied([`Only an Owner with a main merge grant can merge into ${pr.baseRef}.`], base);
    }
    const facts = yield* directory.read(input.threadId);
    const authorFamily = modelFamilyOf(
      facts.modelSelection?.instanceId,
      facts.modelSelection?.model,
    );
    const result = yield* gate.evaluate({
      ownerThreadId: input.threadId,
      grant: constitution.mainMergeGrant,
      pr,
      authorFamily,
    });
    return result.passed
      ? ({
          decision: "allowed",
          reasons: ["Every main merge invariant passes."],
          cappingOwnerThreadIds: [],
          invariantResults: result.invariantResults,
          ...base,
        } as const)
      : denied(result.reasons, { ...base, invariantResults: result.invariantResults });
  });

  const evaluateAuthorization = Effect.fn("ThreadGovernanceService.evaluateAuthorization")(
    function* (actor: GovernanceActor, input: GovernanceMergeAuthorizeInput) {
      yield* checkActorThread(actor, input.threadId);
      // The server reads the PR itself. It never trusts the base or head the caller names.
      const read = yield* forge.readPullRequest(input.prUrl).pipe(Effect.option);
      if (Option.isNone(read)) {
        return {
          pr: null,
          result: denied(["The gate cannot read the pull request from the forge."]),
        };
      }
      const pr = read.value;
      if (pr.state !== "open") return { pr, result: denied(["The pull request is not open."]) };
      if (pr.headSha !== input.headSha) {
        return { pr, result: denied([`The head moved to ${pr.headSha}. Authorize that head.`]) };
      }
      const constitution = yield* constitutions
        .get(input.threadId)
        .pipe(Effect.mapError(opError("governance.readConstitution")));
      const baseClass = yield* classifyBase(pr);
      const result =
        baseClass === "main"
          ? yield* authorizeMain(actor, input, pr, constitution)
          : yield* authorizeIntegration(actor, input, pr, constitution);
      return { pr, result };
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

  const executeWithApproval = Effect.fn("ThreadGovernanceService.executeWithApproval")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
    approvalId: string,
  ) {
    yield* checkActorThread(actor, input.threadId);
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
    const pr = yield* forge.readPullRequest(input.prUrl);
    const baseClass = yield* classifyBase(pr);
    if (pr.state !== "open" || pr.headSha !== input.headSha || baseClass !== "integration") {
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: ["The pull request changed since the approval. Ask again."],
      });
    }
    return { pr, baseClass };
  });

  const executeTarget = Effect.fn("ThreadGovernanceService.executeTarget")(function* (
    actor: GovernanceActor,
    input: GovernanceMergeExecuteInput,
  ) {
    if (input.approvalId !== undefined) {
      return yield* executeWithApproval(actor, input, input.approvalId);
    }
    const { pr, result } = yield* evaluateAuthorization(actor, { ...input, baseRef: "unused" });
    if (result.decision === "approval_required" && result.approvalId !== undefined) {
      return yield* new GovernanceApprovalRequiredError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        approvalId: result.approvalId,
      });
    }
    if (result.decision !== "allowed" || pr === null) {
      return yield* new GovernanceMergeDeniedError({
        threadId: input.threadId,
        prUrl: input.prUrl,
        reasons: result.reasons,
      });
    }
    const baseClass: GovernanceBaseBranchClass = result.baseBranchClass ?? "main";
    return { pr, baseClass };
  });

  const executeMerge: Service["executeMerge"] = Effect.fn("ThreadGovernanceService.executeMerge")(
    function* (actor, input) {
      const target = yield* executeTarget(actor, input);
      // The forge merges only while the head is still the authorized one.
      const merged = yield* forge.merge(target.pr, input.headSha);
      if (target.baseClass === "main" && actor.kind === "agent") {
        yield* gate.recordMerge(input.threadId);
      }
      yield* mergeEvent("governance.merge.executed", actor, input, [
        `Merged at ${merged.mergeCommitSha ?? "an unknown commit"}.`,
      ]);
      return { merged: true, mergeCommitSha: merged.mergeCommitSha };
    },
  );

  const revertMerge: Service["revertMerge"] = Effect.fn("ThreadGovernanceService.revertMerge")(
    function* (actor, input) {
      yield* userOnly(actor, input.threadId, "revert a merge");
      // Reset the grant first. If the revert then fails, the Owner still has no automatic merges.
      const constitution = yield* constitutions
        .update({ threadId: input.threadId, mainMergeGrant: { preset: "human_only" } }, actor)
        .pipe(Effect.mapError(opError("governance.resetGrant")));
      const reverted = yield* forge.revert(input.prUrl);
      const occurredAt = yield* nowIso;
      yield* mergeEvent("governance.merge.reverted", actor, { ...input, headSha: "" }, [
        input.reason,
      ]);
      yield* emit({
        type: "governance.grant.updated",
        occurredAt,
        actor: actorLabel(actor),
        threadId: input.threadId,
        grant: constitution.mainMergeGrant,
      });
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

  const decideApproval: Service["decideApproval"] = Effect.fn(
    "ThreadGovernanceService.decideApproval",
  )(function* (actor, input) {
    const [approval] = yield* readApprovals({ id: input.approvalId });
    if (approval === undefined || approval.status !== "pending") {
      return yield* new GovernanceOperationError({
        operation: "governance.decideApproval",
        cause: new Error("The approval is not pending."),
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
        return yield* new ThreadConstitutionEscalationForbiddenError({
          threadId: approval.threadId,
          reason: "Only the user or a capping Owner can decide this approval.",
        });
      }
    }
    const decidedAt = yield* nowIso;
    yield* sql`
      UPDATE governance_merge_approvals
      SET status = ${input.decision}, decided_by_actor = ${actorLabel(actor)},
        decision_note = ${input.note ?? null}, decided_at = ${decidedAt}
      WHERE id = ${approval.id} AND status = 'pending'
    `.pipe(Effect.mapError(opError("governance.decideApproval")));
    return {
      ...approval,
      status: input.decision,
      decidedByActor: actorLabel(actor),
      decisionNote: input.note ?? null,
      decidedAt,
    };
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
        protected: false,
        issues: ["No linked GitHub pull request names the repository, so the check cannot run."],
      };
    }
    const protection = yield* forge.readBranchProtection(repository, baseRef);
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
    return { protected: protection.protected, issues };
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
