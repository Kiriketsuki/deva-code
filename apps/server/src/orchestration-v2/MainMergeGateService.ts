// oxlint-disable effecttsgo/node-builtin-import -- review ids and prompt nonces are synchronous random helpers
import * as NodeCrypto from "node:crypto";

import {
  DEFAULT_MAIN_MERGE_PROTECTED_PATHS,
  GovernanceOperationError,
  type MainMergeGrant,
  type MainMergeInvariant,
  type MainMergeInvariantResult,
  MAIN_MERGE_INVARIANTS,
  type MergeBlockCause,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { GateReviewRunner, type ModelFamily, modelFamilyOf } from "./GateReviewRunner.ts";
import {
  GovernanceForgeGateway,
  type GovernanceChangedFile,
  type GovernancePullRequest,
  PLAN_LIMIT_NOTE,
} from "./GovernanceForgeGateway.ts";
import {
  buildGateReviewPrompt,
  computeDiffHash,
  evaluateFirstRunGreenChecks,
  evaluateCurrentChecks,
  evaluateGateReview,
  evaluateHygiene,
  evaluateProtectedPaths,
  evaluateTestRatchet,
  type GateInvariantResult,
  packageScriptsChanged,
} from "./MainMergeGateInvariants.ts";
import {
  formatForgeFailure,
  formatReviewErrorCause,
  renderMergeBlockCause,
  type RenderedMergeBlockCause,
} from "./mergeBlockCauses.ts";

export interface MainMergeGateInput {
  readonly ownerThreadId: ThreadId;
  readonly grant: MainMergeGrant | null;
  readonly pr: GovernancePullRequest;
  /** Every model family that wrote on the thread. The reviewer must come from none of them. */
  readonly authorFamilies: ReadonlyArray<ModelFamily>;
}

export interface MainMergeGateResult {
  readonly passed: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly causes: ReadonlyArray<MergeBlockCause>;
  readonly invariantResults: ReadonlyArray<MainMergeInvariantResult>;
  readonly diffHash: string | null;
  /**
   * The failure reasons when every failure waits on GitHub state, such as mergeability that GitHub
   * still computes or a check that still runs. No approval can repair them. Empty when the gate
   * passed or when any failure is a policy failure, because a person can waive that one.
   */
  readonly notReadyReasons: ReadonlyArray<string>;
}

/**
 * Evaluates the five anti-gaming invariants for one automatic main merge. Every forge, model, or
 * database failure fails the invariant it touches, so no error can turn into a pass.
 */
export class MainMergeGateService extends Context.Service<
  MainMergeGateService,
  {
    readonly evaluate: (input: MainMergeGateInput) => Effect.Effect<MainMergeGateResult>;
    readonly mergesToday: (
      ownerThreadId: ThreadId,
    ) => Effect.Effect<number, GovernanceOperationError>;
    /**
     * Takes one slot of today's cap in one statement, so two parallel merges cannot both pass
     * the cap. Returns the usage date of the slot, or null when the cap is used up.
     */
    readonly reserveMerge: (
      ownerThreadId: ThreadId,
      maxAutoMergesPerDay: number,
    ) => Effect.Effect<string | null, GovernanceOperationError>;
    /** Gives back a slot that `reserveMerge` took, for a merge that did not happen. */
    readonly releaseMerge: (
      ownerThreadId: ThreadId,
      usageDate: string,
    ) => Effect.Effect<void, GovernanceOperationError>;
  }
>()("deva/orchestration-v2/MainMergeGateService") {}

const encodeFindings = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const failAll = (rendered: RenderedMergeBlockCause): ReadonlyArray<MainMergeInvariantResult> =>
  MAIN_MERGE_INVARIANTS.map((invariant) => ({
    invariant,
    passed: false,
    reason: rendered.reason,
    cause: rendered.cause,
  }));

const skipped = (
  invariant: MainMergeInvariant,
  reason = "This merge rule does not require this check.",
): MainMergeInvariantResult => ({ invariant, passed: true, reason });

const failed = (
  invariant: MainMergeInvariant,
  rendered: RenderedMergeBlockCause,
): MainMergeInvariantResult => ({
  invariant,
  passed: false,
  reason: rendered.reason,
  cause: rendered.cause,
});

const singleCauseFailure = (rendered: RenderedMergeBlockCause): MainMergeGateResult => ({
  passed: false,
  reasons: [rendered.reason],
  causes: [rendered.cause],
  invariantResults: failAll(rendered),
  diffHash: null,
  notReadyReasons: [],
});

/**
 * Policy wins. The refusal is not ready only when every primary failure waits on GitHub.
 * A skipped review stays in `invariantResults` and leaves `reasons` and `causes`.
 */
const summarizeFailures = (results: ReadonlyArray<GateInvariantResult>) => {
  const failures = results.filter((result) => !result.passed);
  const primary = failures.filter(
    (result) => result.cause?.code !== "review_skipped_other_failure",
  );
  const shown = primary.length > 0 ? primary : failures;
  const reasons = shown.map((result) => result.reason);
  const causes = shown.flatMap((result) => (result.cause ? [result.cause] : []));
  const waits = primary.length > 0 && primary.every((result) => result.notReady === true);
  return { reasons, causes, notReadyReasons: waits ? reasons : [] };
};

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const settings = yield* ServerSettings.ServerSettingsService;
  const forge = yield* GovernanceForgeGateway;
  const reviewer = yield* GateReviewRunner;

  const sqlError = (operation: string) => (cause: unknown) =>
    new GovernanceOperationError({ operation, cause });

  const today = Effect.map(DateTime.now, (now) => DateTime.formatIso(now).slice(0, 10));

  const mergesToday: MainMergeGateService["Service"]["mergesToday"] = Effect.fn(
    "MainMergeGateService.mergesToday",
  )(function* (ownerThreadId) {
    const date = yield* today;
    const rows = yield* sql<{ readonly merge_count: number }>`
      SELECT merge_count FROM governance_main_merge_daily_usage
      WHERE owner_thread_id = ${ownerThreadId} AND usage_date = ${date}
    `.pipe(Effect.mapError(sqlError("gate.mergesToday")));
    return rows[0]?.merge_count ?? 0;
  });

  const reserveMerge: MainMergeGateService["Service"]["reserveMerge"] = Effect.fn(
    "MainMergeGateService.reserveMerge",
  )(function* (ownerThreadId, maxAutoMergesPerDay) {
    const date = yield* today;
    // The upsert returns no row when the cap blocks both the insert and the update.
    const rows = yield* sql<{ readonly merge_count: number }>`
      INSERT INTO governance_main_merge_daily_usage (owner_thread_id, usage_date, merge_count)
      SELECT ${ownerThreadId}, ${date}, 1 WHERE ${maxAutoMergesPerDay} > 0
      ON CONFLICT(owner_thread_id, usage_date) DO UPDATE SET merge_count = merge_count + 1
      WHERE merge_count < ${maxAutoMergesPerDay}
      RETURNING merge_count
    `.pipe(Effect.mapError(sqlError("gate.reserveMerge")));
    return rows.length === 0 ? null : date;
  });

  const releaseMerge: MainMergeGateService["Service"]["releaseMerge"] = Effect.fn(
    "MainMergeGateService.releaseMerge",
  )(function* (ownerThreadId, usageDate) {
    yield* sql`
      UPDATE governance_main_merge_daily_usage SET merge_count = merge_count - 1
      WHERE owner_thread_id = ${ownerThreadId} AND usage_date = ${usageDate} AND merge_count > 0
    `.pipe(Effect.mapError(sqlError("gate.releaseMerge")));
  });

  const changedScriptFiles = Effect.fn("MainMergeGateService.changedScriptFiles")(function* (
    pr: GovernancePullRequest,
    files: ReadonlyArray<GovernanceChangedFile>,
  ) {
    const isManifest = (path: string | undefined) =>
      path !== undefined && /(^|\/)package\.json$/.test(path);
    // A rename onto or away from a manifest adds or drops its scripts, so either side counts.
    const manifests = files.filter(
      (file) => isManifest(file.path) || isManifest(file.previousPath),
    );
    const changed: Array<string> = [];
    for (const file of manifests) {
      const basePath = file.previousPath ?? file.path;
      const expectsBase = file.status !== "added" && isManifest(basePath);
      const expectsHead = file.status !== "removed" && isManifest(file.path);
      const base = expectsBase
        ? yield* forge.readFileAt(pr.repository, basePath, pr.baseSha)
        : null;
      const head = expectsHead
        ? yield* forge.readFileAt(pr.repository, file.path, pr.headSha)
        : null;
      // A manifest the forge cannot read counts as changed, so the check fails closed.
      const unreadable = (expectsBase && base === null) || (expectsHead && head === null);
      if (unreadable || packageScriptsChanged(base, head)) changed.push(file.path);
    }
    return changed;
  });

  const checksInvariant = Effect.fn("MainMergeGateService.checksInvariant")(
    function* (pr: GovernancePullRequest, grant: MainMergeGrant) {
      const protection = yield* forge.readBranchProtection(pr.repository, pr.baseRef);
      const planLimited = protection.status === "plan_unavailable";
      const autonomous = grant.preset === "autonomous";
      // A bare 404 can hide required checks that the token cannot read, so a person decides.
      if (autonomous && protection.status === "unknown") {
        return failed(
          "first_run_green_checks",
          renderMergeBlockCause("branch_protection_unknown", { baseRef: pr.baseRef }),
        );
      }
      // Standard and Strict trust only checks that branch protection requires.
      // The plan gives none, so the check list cannot change the verdict.
      if (!autonomous && planLimited) {
        return failed(
          "first_run_green_checks",
          renderMergeBlockCause("github_plan_limit", { preset: grant.preset }),
        );
      }
      const checks = yield* forge.listChecks(pr);
      if (autonomous) {
        // The plan gives no required checks, so every current check must still pass.
        const result = evaluateCurrentChecks(checks, protection.requiredCheckNames);
        if (!result.passed) {
          return { ...result, reason: `"CI checks passing" is on. ${result.reason}` };
        }
        // The PR and its checks come from separate reads. Keep both rules strict if they disagree.
        if (grant.requireCleanMergeable && pr.mergeableState === "unstable") {
          return failed(
            "first_run_green_checks",
            renderMergeBlockCause("pr_not_mergeable", { state: pr.mergeableState }),
          );
        }
        return planLimited
          ? {
              ...result,
              reason: `${PLAN_LIMIT_NOTE} The gate used the checks on this commit. ${result.reason}`,
            }
          : result;
      }
      const result = evaluateFirstRunGreenChecks({
        checks,
        requiredCheckNames: protection.requiredCheckNames,
        allowedAppIds: grant.allowedCheckAppIds,
      });
      if (!result.passed) return result;
      // The PR and its checks come from separate reads. Keep both rules strict if they disagree.
      if (pr.mergeableState === "unstable") {
        return failed(
          "first_run_green_checks",
          renderMergeBlockCause("pr_not_mergeable", { state: pr.mergeableState }),
        );
      }
      return result;
    },
    Effect.catch((error) =>
      Effect.succeed(
        failed(
          "first_run_green_checks",
          formatForgeFailure(
            "checks_unreadable",
            {
              kind: "read",
              fact: error.operation.includes("BranchProtection")
                ? "branch protection"
                : "CI checks",
            },
            error,
          ),
        ),
      ),
    ),
  );

  const pathsInvariant = (
    pr: GovernancePullRequest,
    grant: MainMergeGrant,
    files: ReadonlyArray<GovernanceChangedFile>,
  ) =>
    changedScriptFiles(pr, files).pipe(
      Effect.map((scripts) =>
        evaluateProtectedPaths({
          files,
          // A grant stores its paths when issued, so the current defaults join it here.
          protectedPaths: [
            ...new Set([...DEFAULT_MAIN_MERGE_PROTECTED_PATHS, ...grant.protectedPaths]),
          ],
          changedScriptFiles: scripts,
        }),
      ),
      Effect.catch((error) =>
        Effect.succeed(
          failed(
            "protected_paths_untouched",
            formatForgeFailure(
              "package_scripts_unreadable",
              { kind: "read", fact: "package.json" },
              error,
            ),
          ),
        ),
      ),
    );

  const ratchetInvariant = Effect.fn("MainMergeGateService.ratchetInvariant")(
    function* (
      pr: GovernancePullRequest,
      grant: MainMergeGrant,
      files: ReadonlyArray<GovernanceChangedFile>,
    ) {
      if (grant.preset === "autonomous" && !grant.requireCoverageArtifact) {
        return evaluateTestRatchet({
          files,
          baseMetrics: null,
          headMetrics: null,
          skipCoverage: true,
          requireTestsForNonDoc: grant.requireTestsForNonDoc,
        });
      }
      const baseMetrics = yield* forge.readTestMetrics(
        pr.repository,
        pr.baseSha,
        grant.allowedCheckAppIds,
        grant.preset === "autonomous",
      );
      const headMetrics = yield* forge.readTestMetrics(
        pr.repository,
        pr.headSha,
        grant.allowedCheckAppIds,
        grant.preset === "autonomous",
      );
      return evaluateTestRatchet({
        files,
        baseMetrics,
        headMetrics,
        requireTestsForNonDoc: grant.requireTestsForNonDoc,
      });
    },
    Effect.catch((error) =>
      Effect.succeed(
        failed(
          "monotonic_test_ratchet",
          formatForgeFailure(
            "test_metrics_unreadable",
            { kind: "read", fact: "CI test metrics" },
            error,
          ),
        ),
      ),
    ),
  );

  const hygieneInvariant = (input: MainMergeGateInput, grant: MainMergeGrant) =>
    (grant.maxAutoMergesPerDay === null
      ? Effect.succeed(0)
      : mergesToday(input.ownerThreadId)
    ).pipe(
      Effect.map((count) =>
        evaluateHygiene({
          pr: input.pr,
          autonomous: grant.preset === "autonomous",
          requireCleanMergeable: grant.requireCleanMergeable,
          deferUnstableToChecks: grant.preset !== "autonomous" || grant.requireCleanMergeable,
          maxChangedLines: grant.maxChangedLines,
          mergesToday: count,
          maxAutoMergesPerDay: grant.maxAutoMergesPerDay,
        }),
      ),
      Effect.orElseSucceed(() =>
        failed("pr_hygiene", renderMergeBlockCause("daily_usage_unreadable")),
      ),
    );

  const readReviews = (pr: GovernancePullRequest) =>
    sql<{
      readonly base_sha: string;
      readonly diff_hash: string;
      readonly verdict: string;
      readonly test_quality_ok: number;
      readonly reviewer_provider: string;
      readonly reviewer_model: string;
    }>`
      SELECT base_sha, diff_hash, verdict, test_quality_ok, reviewer_provider, reviewer_model
      FROM governance_gate_reviews
      WHERE repository = ${pr.repository.toLowerCase()} AND head_sha = ${pr.headSha}
    `.pipe(Effect.mapError(sqlError("gate.readReviews")));

  const lookupStoredReview = Effect.fn("MainMergeGateService.lookupStoredReview")(
    function* (input: MainMergeGateInput, diffHash: string) {
      const { pr } = input;
      const reviews = yield* readReviews(pr);
      // The key is (repository, head), so a NO GO also locks any other PR URL for that head.
      if (reviews.some((review) => review.verdict !== "GO")) {
        return failed("independent_gate_review", renderMergeBlockCause("review_commit_locked"));
      }
      const reusable = reviews.find(
        (review) =>
          review.base_sha === pr.baseSha &&
          review.diff_hash === diffHash &&
          review.test_quality_ok === 1 &&
          !input.authorFamilies.includes(
            modelFamilyOf(review.reviewer_provider, review.reviewer_model),
          ),
      );
      if (reusable !== undefined) {
        return {
          invariant: "independent_gate_review",
          passed: true,
          reason: `A stored GO from ${reusable.reviewer_provider} binds this head and diff.`,
        } satisfies MainMergeInvariantResult;
      }
      return undefined;
    },
    Effect.catch((error) =>
      Effect.succeed(failed("independent_gate_review", formatReviewErrorCause(error))),
    ),
  );

  const runModelReview = Effect.fn("MainMergeGateService.runModelReview")(
    function* (
      input: MainMergeGateInput,
      files: ReadonlyArray<GovernanceChangedFile>,
      diffHash: string,
    ) {
      const { pr } = input;
      const nonce = NodeCrypto.randomBytes(16).toString("hex");
      const run = yield* reviewer.run({
        prompt: buildGateReviewPrompt({ nonce, pr, files }),
        authorFamilies: input.authorFamilies,
      });
      const outcome = evaluateGateReview({
        authorFamilies: input.authorFamilies,
        reviewerFamily: run.reviewerFamily,
        headSha: pr.headSha,
        verdict: run.payload.verdict,
        verdictHeadSha: run.payload.headSha,
        testQualityOk: run.payload.testQualityOk,
        findings: run.payload.findings,
      });
      if (outcome.record) {
        const now = DateTime.formatIso(yield* DateTime.now);
        yield* sql`
          INSERT INTO governance_gate_reviews (
            id, thread_id, repository, pr_url, head_sha, base_sha, diff_hash, reviewer_provider,
            reviewer_model, verdict, test_quality_ok, findings_json, created_at
          ) VALUES (
            ${NodeCrypto.randomUUID()}, ${input.ownerThreadId}, ${pr.repository.toLowerCase()},
            ${pr.prUrl}, ${pr.headSha}, ${pr.baseSha},
            ${diffHash}, ${run.reviewerProvider}, ${run.reviewerModel}, ${outcome.effectiveVerdict},
            ${outcome.effectiveVerdict === "GO" ? 1 : 0}, ${encodeFindings(run.payload.findings)},
            ${now}
          )
        `.pipe(Effect.mapError(sqlError("gate.recordReview")));
      }
      return outcome.result;
    },
    Effect.catch((error) =>
      Effect.succeed(failed("independent_gate_review", formatReviewErrorCause(error))),
    ),
  );

  const evaluate: MainMergeGateService["Service"]["evaluate"] = Effect.fn(
    "MainMergeGateService.evaluate",
  )(function* (input) {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (current._tag === "None") {
      return singleCauseFailure(renderMergeBlockCause("settings_unreadable"));
    }
    // Pause main merges stops merges first. It leaves every saved rule as it is.
    if (current.value.governanceMainAutoMergePaused) {
      return singleCauseFailure(renderMergeBlockCause("main_merges_paused"));
    }
    const grant = input.grant;
    if (grant === null || grant.preset === "human_only") {
      return singleCauseFailure(renderMergeBlockCause("human_only_rule"));
    }
    const auto = grant.preset === "autonomous";
    const reviewNeeded =
      !auto || (grant.requireReviewApproval && input.pr.reviewDecision !== "APPROVED");
    const testNeeded = !auto || grant.requireCoverageArtifact || grant.requireTestsForNonDoc;
    const needFiles = reviewNeeded || testNeeded || grant.protectedPaths.length > 0;
    const files = yield* Effect.result(
      needFiles ? forge.listChangedFiles(input.pr) : Effect.succeed([]),
    );
    if (files._tag === "Failure") {
      return singleCauseFailure(
        formatForgeFailure(
          "changed_files_unreadable",
          { kind: "read", fact: "the changed files" },
          files.failure,
        ),
      );
    }
    const diffHash = computeDiffHash(files.success);
    const [checks, paths, ratchet, hygiene] = yield* Effect.all(
      [
        auto && !grant.requireChecksPassing
          ? Effect.succeed(skipped("first_run_green_checks"))
          : checksInvariant(input.pr, grant),
        auto
          ? Effect.succeed(
              evaluateProtectedPaths({
                files: files.success,
                protectedPaths: grant.protectedPaths,
                changedScriptFiles: [],
              }),
            )
          : pathsInvariant(input.pr, grant, files.success),
        testNeeded
          ? ratchetInvariant(input.pr, grant, files.success)
          : Effect.succeed(skipped("monotonic_test_ratchet")),
        hygieneInvariant(input, grant),
      ],
      { concurrency: "unbounded" },
    );
    // Stored verdicts are cheap local reads and stay visible even when CI fails.
    // A new model review costs time and money, so it runs only when every server check passes.
    const storedReview = reviewNeeded ? yield* lookupStoredReview(input, diffHash) : undefined;
    const review = !reviewNeeded
      ? skipped(
          "independent_gate_review",
          grant.requireReviewApproval ? "GitHub shows an approved review." : undefined,
        )
      : storedReview !== undefined
        ? storedReview
        : checks.passed && paths.passed && ratchet.passed && hygiene.passed
          ? yield* runModelReview(input, files.success, diffHash)
          : failed(
              "independent_gate_review",
              renderMergeBlockCause("review_skipped_other_failure"),
            );
    const classified: ReadonlyArray<GateInvariantResult> = [
      checks,
      paths,
      ratchet,
      review,
      hygiene,
    ];
    const { reasons, causes, notReadyReasons } = summarizeFailures(classified);
    return {
      passed: classified.every((result) => result.passed),
      reasons,
      causes,
      // The class marker is internal. The wire result keeps the contract shape.
      invariantResults: classified.map(({ notReady: _notReady, ...result }) => result),
      diffHash: needFiles ? diffHash : null,
      notReadyReasons,
    };
  });

  return MainMergeGateService.of({ evaluate, mergesToday, reserveMerge, releaseMerge });
});

export const layer = Layer.effect(MainMergeGateService, make);
