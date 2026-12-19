// oxlint-disable effecttsgo/node-builtin-import -- review ids and prompt nonces are synchronous random helpers
import * as NodeCrypto from "node:crypto";

import {
  GovernanceOperationError,
  type MainMergeGrant,
  type MainMergeInvariant,
  type MainMergeInvariantResult,
  MAIN_MERGE_INVARIANTS,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";
import { GateReviewRunner, type ModelFamily } from "./GateReviewRunner.ts";
import {
  GovernanceForgeGateway,
  type GovernanceChangedFile,
  type GovernancePullRequest,
} from "./GovernanceForgeGateway.ts";
import {
  buildGateReviewPrompt,
  computeDiffHash,
  evaluateFirstRunGreenChecks,
  evaluateGateReview,
  evaluateHygiene,
  evaluateProtectedPaths,
  evaluateTestRatchet,
  packageScriptsChanged,
} from "./MainMergeGateInvariants.ts";

export interface MainMergeGateInput {
  readonly ownerThreadId: ThreadId;
  readonly grant: MainMergeGrant | null;
  readonly pr: GovernancePullRequest;
  readonly authorFamily: ModelFamily;
}

export interface MainMergeGateResult {
  readonly passed: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly invariantResults: ReadonlyArray<MainMergeInvariantResult>;
  readonly diffHash: string | null;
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
    readonly recordMerge: (
      ownerThreadId: ThreadId,
    ) => Effect.Effect<void, GovernanceOperationError>;
  }
>()("deva/orchestration-v2/MainMergeGateService") {}

const encodeFindings = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const failAll = (reason: string): ReadonlyArray<MainMergeInvariantResult> =>
  MAIN_MERGE_INVARIANTS.map((invariant) => ({ invariant, passed: false, reason }));

const describe = (error: GovernanceOperationError) =>
  `The governance gate could not complete ${error.operation}, so it denies the merge.`;

const failed = (invariant: MainMergeInvariant, reason: string): MainMergeInvariantResult => ({
  invariant,
  passed: false,
  reason,
});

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

  const recordMerge: MainMergeGateService["Service"]["recordMerge"] = Effect.fn(
    "MainMergeGateService.recordMerge",
  )(function* (ownerThreadId) {
    const date = yield* today;
    yield* sql`
      INSERT INTO governance_main_merge_daily_usage (owner_thread_id, usage_date, merge_count)
      VALUES (${ownerThreadId}, ${date}, 1)
      ON CONFLICT(owner_thread_id, usage_date) DO UPDATE SET merge_count = merge_count + 1
    `.pipe(Effect.mapError(sqlError("gate.recordMerge")));
  });

  const changedScriptFiles = Effect.fn("MainMergeGateService.changedScriptFiles")(function* (
    pr: GovernancePullRequest,
    files: ReadonlyArray<GovernanceChangedFile>,
  ) {
    const manifests = files.filter((file) => /(^|\/)package\.json$/.test(file.path));
    const changed: Array<string> = [];
    for (const file of manifests) {
      const base =
        file.status === "added"
          ? null
          : yield* forge.readFileAt(pr.repository, file.previousPath ?? file.path, pr.baseSha);
      const head =
        file.status === "removed"
          ? null
          : yield* forge.readFileAt(pr.repository, file.path, pr.headSha);
      if (packageScriptsChanged(base, head)) changed.push(file.path);
    }
    return changed;
  });

  const checksInvariant = Effect.fn("MainMergeGateService.checksInvariant")(
    function* (pr: GovernancePullRequest, grant: MainMergeGrant) {
      const protection = yield* forge.readBranchProtection(pr.repository, pr.baseRef);
      const checks = yield* forge.listChecks(pr);
      return evaluateFirstRunGreenChecks({
        checks,
        requiredCheckNames: protection.requiredCheckNames,
        allowedAppIds: grant.allowedCheckAppIds,
      });
    },
    Effect.catch((error) => Effect.succeed(failed("first_run_green_checks", describe(error)))),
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
          protectedPaths: grant.protectedPaths,
          changedScriptFiles: scripts,
        }),
      ),
      Effect.catch((error) => Effect.succeed(failed("protected_paths_untouched", describe(error)))),
    );

  const ratchetInvariant = Effect.fn("MainMergeGateService.ratchetInvariant")(
    function* (
      pr: GovernancePullRequest,
      grant: MainMergeGrant,
      files: ReadonlyArray<GovernanceChangedFile>,
    ) {
      const baseMetrics = yield* forge.readTestMetrics(
        pr.repository,
        pr.baseSha,
        grant.allowedCheckAppIds,
      );
      const headMetrics = yield* forge.readTestMetrics(
        pr.repository,
        pr.headSha,
        grant.allowedCheckAppIds,
      );
      return evaluateTestRatchet({
        files,
        baseMetrics,
        headMetrics,
        requireTestsForNonDoc: grant.requireTestsForNonDoc,
      });
    },
    Effect.catch((error) => Effect.succeed(failed("monotonic_test_ratchet", describe(error)))),
  );

  const hygieneInvariant = (input: MainMergeGateInput, grant: MainMergeGrant) =>
    mergesToday(input.ownerThreadId).pipe(
      Effect.map((count) =>
        evaluateHygiene({
          pr: input.pr,
          maxChangedLines: grant.maxChangedLines,
          mergesToday: count,
          maxAutoMergesPerDay: grant.maxAutoMergesPerDay,
        }),
      ),
      Effect.catch((error) => Effect.succeed(failed("pr_hygiene", describe(error)))),
    );

  const readReviews = (pr: GovernancePullRequest) =>
    sql<{
      readonly base_sha: string;
      readonly diff_hash: string;
      readonly verdict: string;
      readonly test_quality_ok: number;
      readonly reviewer_provider: string;
    }>`
      SELECT base_sha, diff_hash, verdict, test_quality_ok, reviewer_provider
      FROM governance_gate_reviews
      WHERE pr_url = ${pr.prUrl} AND head_sha = ${pr.headSha}
    `.pipe(Effect.mapError(sqlError("gate.readReviews")));

  const reviewInvariant = Effect.fn("MainMergeGateService.reviewInvariant")(
    function* (
      input: MainMergeGateInput,
      files: ReadonlyArray<GovernanceChangedFile>,
      diffHash: string,
    ) {
      const { pr } = input;
      const reviews = yield* readReviews(pr);
      if (reviews.some((review) => review.verdict !== "GO")) {
        return failed(
          "independent_gate_review",
          `A NO GO review locks head ${pr.headSha}. Push a new commit for a new review.`,
        );
      }
      const reusable = reviews.find(
        (review) =>
          review.base_sha === pr.baseSha &&
          review.diff_hash === diffHash &&
          review.test_quality_ok === 1,
      );
      if (reusable !== undefined) {
        return {
          invariant: "independent_gate_review",
          passed: true,
          reason: `A stored GO from ${reusable.reviewer_provider} binds this head and diff.`,
        } satisfies MainMergeInvariantResult;
      }
      const nonce = NodeCrypto.randomBytes(16).toString("hex");
      const run = yield* reviewer.run({
        prompt: buildGateReviewPrompt({ nonce, pr, files }),
        authorFamily: input.authorFamily,
      });
      const outcome = evaluateGateReview({
        authorFamily: input.authorFamily,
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
            id, thread_id, pr_url, head_sha, base_sha, diff_hash, reviewer_provider,
            reviewer_model, verdict, test_quality_ok, findings_json, created_at
          ) VALUES (
            ${NodeCrypto.randomUUID()}, ${input.ownerThreadId}, ${pr.prUrl}, ${pr.headSha}, ${pr.baseSha},
            ${diffHash}, ${run.reviewerProvider}, ${run.reviewerModel}, ${outcome.effectiveVerdict},
            ${outcome.effectiveVerdict === "GO" ? 1 : 0}, ${encodeFindings(run.payload.findings)},
            ${now}
          )
        `.pipe(Effect.mapError(sqlError("gate.recordReview")));
      }
      return outcome.result;
    },
    Effect.catch((error) => Effect.succeed(failed("independent_gate_review", describe(error)))),
  );

  const evaluate: MainMergeGateService["Service"]["evaluate"] = Effect.fn(
    "MainMergeGateService.evaluate",
  )(function* (input) {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (current._tag === "None") {
      const reason = "The gate cannot read settings, so it denies the merge.";
      return {
        passed: false,
        reasons: [reason],
        invariantResults: failAll(reason),
        diffHash: null,
      };
    }
    // The kill switch pauses merges first. It leaves every grant as it is.
    if (current.value.governanceMainAutoMergePaused) {
      const reason = "The global kill switch pauses every automatic main merge.";
      return {
        passed: false,
        reasons: [reason],
        invariantResults: failAll(reason),
        diffHash: null,
      };
    }
    const grant = input.grant;
    if (grant === null || grant.preset === "human_only") {
      const reason = "The Owner has no standard or strict main merge grant.";
      return {
        passed: false,
        reasons: [reason],
        invariantResults: failAll(reason),
        diffHash: null,
      };
    }
    const files = yield* forge.listChangedFiles(input.pr).pipe(Effect.option);
    if (files._tag === "None") {
      const reason = "The gate cannot read the changed files, so it denies the merge.";
      return {
        passed: false,
        reasons: [reason],
        invariantResults: failAll(reason),
        diffHash: null,
      };
    }
    const diffHash = computeDiffHash(files.value);
    const [checks, paths, ratchet, hygiene] = yield* Effect.all(
      [
        checksInvariant(input.pr, grant),
        pathsInvariant(input.pr, grant, files.value),
        ratchetInvariant(input.pr, grant, files.value),
        hygieneInvariant(input, grant),
      ],
      { concurrency: "unbounded" },
    );
    // A model review costs time and money, so it runs only when every server check passes.
    const review =
      checks.passed && paths.passed && ratchet.passed && hygiene.passed
        ? yield* reviewInvariant(input, files.value, diffHash)
        : failed("independent_gate_review", "The review did not run because another check failed.");
    const invariantResults = [checks, paths, ratchet, review, hygiene];
    const reasons = invariantResults.filter((result) => !result.passed).map((r) => r.reason);
    return { passed: reasons.length === 0, reasons, invariantResults, diffHash };
  });

  return MainMergeGateService.of({ evaluate, mergesToday, recordMerge });
});

export const layer = Layer.effect(MainMergeGateService, make);
