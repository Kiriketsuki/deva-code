import {
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  GovernanceApprovalRequiredError,
  GovernanceEvent,
  GovernanceMergeApproval,
  GovernanceMergeAuthorizeResult,
  GovernanceMergeDeniedError,
  GovernanceMergeNotReadyError,
  GovernanceOperationError,
  IsoDateTime,
  MERGE_BLOCK_CAUSE_CODES,
  MERGE_BLOCK_CAUSE_KINDS,
  NonNegativeInt,
  PositiveInt,
  ProviderInstanceId,
  evaluateLocalShellMergeGuard,
  resolveMainMergeGrant,
  type MainMergeGrantInput,
  type MergeBlockCauseCode,
} from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { governanceFailure } from "../mcp/toolkits/thread/handlers.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { layerTextGenerators } from "./GateReviewRunner.ts";
import {
  CHECK_APP_ID,
  HEAD_SHA,
  OWNER,
  PR_URL,
  USER,
  agent,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
} from "./governance.testkit.ts";
import * as MainMergeGateService from "./MainMergeGateService.ts";
import {
  MAX_MERGE_FAILURE_CAUSE_CHARS,
  MERGE_BLOCK_CAUSE_CATALOG,
  decodeStoredMergeError,
  encodeStoredMergeError,
  renderMergeBlockCause,
} from "./mergeBlockCauses.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadGovernanceService } from "./ThreadGovernanceService.ts";

const FORBIDDEN_WORDS =
  /\b(?:governance|governed|policy|policies|grant|grants|granted|kill switch)\b/i;
const CONTRACTION = /\b\w+'(?:t|re|ve|ll|d|m)\b/i;

const SAMPLE_FACTS = {
  baseRef: "main",
  role: "worker",
  owners: ["owner-1"],
  preset: "standard" as const,
  name: "ci",
  files: ["CODEOWNERS"],
  path: "src/app.test.ts",
  base: 10,
  head: 9,
  state: "unstable",
  count: 2,
  changedLines: 500,
  max: 400,
  family: "claude",
  findings: ["Missing null check"],
  shortSha: "abcdef1",
  actualSha: "1111111",
  approvedSha: "2222222",
  fact: "CI checks",
  httpStatus: "HTTP 403",
  quotedMessage: "Base branch was modified",
  permanentStatus: false,
  cappedByOwner: false,
};

const approvalCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM governance_merge_approvals
  `;
  return rows[0]?.n ?? 0;
});

const runStack = <A, E>(
  forge: FakeForge,
  effect: Effect.Effect<
    A,
    E,
    | ThreadGovernanceService
    | ThreadConstitutionService
    | MainMergeGateService.MainMergeGateService
    | SqlClient.SqlClient
  >,
  options?: { readonly paused?: boolean },
) =>
  effect.pipe(
    Effect.provide(
      makeGovernanceLayer({
        forge,
        reviewer: makeFakeReviewer(),
        ...(options?.paused === undefined
          ? {}
          : { settings: { governanceMainAutoMergePaused: options.paused } }),
      }),
    ),
  );

const setOwnerGrant = (grant?: MainMergeGrantInput) =>
  Effect.gen(function* () {
    const constitutions = yield* ThreadConstitutionService;
    yield* constitutions.update(
      { threadId: OWNER, threadRole: "owner", ...(grant ? { mainMergeGrant: grant } : {}) },
      USER,
    );
  });

const mergeInput = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA };

describe("merge block causes table", () => {
  it("covers every code with a valid kind, one clean next step, and no forbidden words", () => {
    const allowedKinds = new Set<string>(MERGE_BLOCK_CAUSE_KINDS);
    for (const code of MERGE_BLOCK_CAUSE_CODES) {
      assert.isDefined(MERGE_BLOCK_CAUSE_CATALOG[code], `missing catalog entry for ${code}`);
      const rendered = renderMergeBlockCause(code, SAMPLE_FACTS);
      assert.strictEqual(rendered.cause.code, code);
      assert.isTrue(allowedKinds.has(rendered.cause.kind), `invalid kind for ${code}`);
      assert.isNotEmpty(rendered.message.trim(), `empty message for ${code}`);
      assert.isNotEmpty(rendered.nextStep.trim(), `empty nextStep for ${code}`);
      assert.strictEqual(rendered.reason, `${rendered.message} ${rendered.nextStep}`);

      for (const text of [rendered.message, rendered.nextStep]) {
        assert.notMatch(text, FORBIDDEN_WORDS, `forbidden word in ${code}: ${text}`);
        assert.notInclude(text, ";", `semicolon in ${code}: ${text}`);
        assert.notInclude(text, "\u2014", `em-dash in ${code}: ${text}`);
        assert.notMatch(text, CONTRACTION, `contraction in ${code}: ${text}`);
        const sentences = text
          .split(/[.!?](?:\s+|$)/)
          .map((sentence) => sentence.trim())
          .filter((sentence) => sentence.length > 0);
        for (const sentence of sentences) {
          const words = sentence.split(/\s+/).filter(Boolean);
          assert.isAtMost(words.length, 25, `over 25 words in ${code}: ${sentence}`);
        }
      }

      const stepSentences = rendered.nextStep
        .split(/[.!?](?:\s+|$)/)
        .map((sentence) => sentence.trim())
        .filter((sentence) => sentence.length > 0);
      assert.strictEqual(
        stepSentences.length,
        1,
        `expected one step for ${code}: ${rendered.nextStep}`,
      );

      const stepWithoutException = rendered.nextStep.replace("approves or declines", "DECIDES");
      assert.notMatch(
        stepWithoutException,
        /\bor\b/i,
        `nextStep contains "or" for ${code}: ${rendered.nextStep}`,
      );
    }
  });

  it("shares the local merge guard text with governanceShellGuard", () => {
    const rendered = renderMergeBlockCause("local_merge_guard_blocked");
    const guard = evaluateLocalShellMergeGuard({
      command: "gh pr merge 7",
      enabled: true,
      defaultBranch: "main",
      baseRef: "main",
    });
    assert.isTrue(guard.blocked);
    assert.strictEqual(guard.reason, rendered.reason);
  });

  it("shortens long quoted replies without cutting the next step", () => {
    const refused = renderMergeBlockCause("github_merge_refused", {
      httpStatus: "HTTP 409",
      quotedMessage: `Base branch was modified ${"x".repeat(400)}`,
    });
    assert.isAtMost(refused.reason.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    assert.isTrue(refused.reason.endsWith(refused.nextStep));
    assert.include(refused.reason, "HTTP 409");

    const rejected = renderMergeBlockCause("review_rejected", {
      findings: [`Secret ghp_secret1234567890 ${"y".repeat(400)}`],
    });
    assert.isAtMost(rejected.reason.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    assert.isTrue(rejected.reason.endsWith(rejected.nextStep));
    assert.notInclude(rejected.reason, "ghp_secret");
  });

  it("round-trips stored merge errors and decodes legacy plain text", () => {
    const rendered = renderMergeBlockCause("main_merges_paused");
    const encoded = encodeStoredMergeError({ code: rendered.cause.code, text: rendered.reason });
    const decoded = decodeStoredMergeError(encoded, (raw) => raw);
    assert.deepStrictEqual(decoded, { code: "main_merges_paused", text: rendered.reason });

    const future = decodeStoredMergeError(
      JSON.stringify({ code: "future_2027_cause", text: "New server cause. Take action." }),
      (raw) => raw,
    );
    assert.deepStrictEqual(future, { code: null, text: "New server cause. Take action." });

    const legacy = decodeStoredMergeError("Legacy merge failure text.", (raw) => raw);
    assert.deepStrictEqual(legacy, { code: null, text: "Legacy merge failure text." });
  });
});

describe("forward and backward wire compatibility", () => {
  it.effect("decodes an unknown future cause code without breaking the whole item or error", () =>
    Effect.gen(function* () {
      const needsYou = yield* Schema.decodeUnknownEffect(CoordinatorNeedsYouItem)({
        id: CoordinatorNeedsYouId.make("merge-approval:a1"),
        threadId: OWNER,
        projectId: null,
        title: "Merge #7 into main, widgets",
        summary: "Why you: Future cause.",
        category: "risk",
        priority: "high",
        options: [{ id: "approve_once", label: "Approve once", tone: "primary" }],
        allowCustomAnswer: false,
        defaultTaken: null,
        visualArtifact: null,
        mergeApproval: {
          approvalId: "a1",
          prUrl: PR_URL,
          repository: "acme/widgets",
          prNumber: NonNegativeInt.make(7),
          prTitle: "Add cache",
          baseRef: "main",
          headSha: HEAD_SHA,
          reasons: ["Future cause.", "Check ci failed."],
          causes: [
            { code: "future_2027_code", kind: "wait" },
            { code: "check_failed", kind: "fix_pr" },
          ],
          lastError: "Future merge error.",
          lastErrorCode: "future_2027_code",
        },
        status: "open",
        chosenOptionId: null,
        humanNote: null,
        steerStatus: "none",
        steerDelivery: null,
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-24T00:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-24T00:00:00.000Z"),
        resolvedAt: null,
        revision: PositiveInt.make(1),
      });
      assert.deepStrictEqual(needsYou.mergeApproval?.causes, [
        { code: "check_failed", kind: "fix_pr" },
      ]);
      assert.isNull(needsYou.mergeApproval?.lastErrorCode);
      assert.strictEqual(needsYou.mergeApproval?.lastError, "Future merge error.");

      const denied = yield* Schema.decodeUnknownEffect(GovernanceMergeDeniedError)({
        _tag: "GovernanceMergeDeniedError",
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Future cause."],
        causes: [{ code: "future_2027_code", kind: "future_kind" }],
      });
      assert.deepStrictEqual(denied.causes, []);
      assert.include(denied.message, "Future cause.");

      const operation = yield* Schema.decodeUnknownEffect(GovernanceOperationError)({
        _tag: "GovernanceOperationError",
        operation: "forge.merge",
        detail: "Future error detail.",
        causeCode: "future_2027_code",
      });
      assert.isUndefined(operation.causeCode);
      assert.strictEqual(operation.message, "Future error detail.");

      const authorized = yield* Schema.decodeUnknownEffect(GovernanceMergeAuthorizeResult)({
        decision: "denied",
        reasons: ["Future cause."],
        causes: [{ code: "future_2027_code", kind: "wait" }],
        cappingOwnerThreadIds: [],
        invariantResults: [
          {
            invariant: "pr_hygiene",
            passed: false,
            reason: "Future cause.",
            cause: { code: "future_2027_code", kind: "wait" },
          },
        ],
      });
      assert.deepStrictEqual(authorized.causes, []);
      assert.isUndefined(authorized.invariantResults?.[0]?.cause);

      const approval = yield* Schema.decodeUnknownEffect(GovernanceMergeApproval)({
        id: "a1",
        threadId: OWNER,
        prUrl: PR_URL,
        headSha: HEAD_SHA,
        baseRef: "main",
        cappingOwnerThreadIds: [],
        ownerDecisions: {},
        status: "pending",
        decidedByActor: null,
        decisionNote: null,
        mainRequest: {
          prNumber: 7,
          prTitle: "Add cache",
          changedLines: 10,
          reasons: ["Future cause."],
          causes: [{ code: "future_2027_code", kind: "wait" }],
        },
        createdAt: IsoDateTime.make("2026-12-24T00:00:00.000Z"),
        decidedAt: null,
      });
      assert.deepStrictEqual(approval.mainRequest?.causes, []);

      const event = yield* Schema.decodeUnknownEffect(GovernanceEvent)({
        type: "governance.merge.denied",
        occurredAt: IsoDateTime.make("2026-12-24T00:00:00.000Z"),
        actor: "user",
        threadId: OWNER,
        prUrl: PR_URL,
        headSha: HEAD_SHA,
        reasons: ["Future cause."],
        causes: [{ code: "future_2027_code", kind: "wait" }],
      });
      if (event.type === "governance.merge.denied") {
        assert.deepStrictEqual(event.causes, []);
      }
    }),
  );

  it.effect("decodes legacy errors without causes and preserves their text", () =>
    Effect.gen(function* () {
      const denied = yield* Schema.decodeUnknownEffect(GovernanceMergeDeniedError)({
        _tag: "GovernanceMergeDeniedError",
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Legacy refusal text."],
      });
      assert.isUndefined(denied.causes);
      assert.strictEqual(denied.message, `Not merged: ${PR_URL}. Legacy refusal text.`);

      const approvalReq = yield* Schema.decodeUnknownEffect(GovernanceApprovalRequiredError)({
        _tag: "GovernanceApprovalRequiredError",
        threadId: OWNER,
        prUrl: PR_URL,
        approvalId: "a1",
        reasons: ["Legacy approval reason."],
      });
      assert.isUndefined(approvalReq.causes);
      assert.include(approvalReq.message, "Legacy approval reason.");

      const notReady = yield* Schema.decodeUnknownEffect(GovernanceMergeNotReadyError)({
        _tag: "GovernanceMergeNotReadyError",
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Legacy not ready text."],
      });
      assert.isUndefined(notReady.causes);
      assert.include(notReady.message, "Legacy not ready text.");
    }),
  );
});

describe("real blocked merge paths and verdict parity", () => {
  const planLimitReply = {
    stdout: JSON.stringify({
      message: "Upgrade to GitHub Pro or make this repository public to enable this feature.",
      documentation_url: "https://docs.github.com/rest/branches/branch-protection",
      status: "403",
    }),
    stderr:
      "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)",
  };

  const cases: ReadonlyArray<{
    readonly name: string;
    readonly preset?: MainMergeGrantInput;
    readonly paused?: boolean;
    readonly edit?: (forge: FakeForge) => void;
    readonly input?: Partial<typeof mergeInput>;
    readonly expectedTag:
      | "GovernanceApprovalRequiredError"
      | "GovernanceMergeNotReadyError"
      | "GovernanceMergeDeniedError";
    readonly expectedApprovals: number;
    readonly expectedCode: MergeBlockCauseCode;
    readonly mustMatch: RegExp;
    readonly mustNotMatch?: RegExp;
  }> = [
    {
      name: "GitHub plan limit under Standard",
      preset: { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
      edit: (forge) => {
        forge.protection = {};
        forge.protectionReplies = { main: planLimitReply };
      },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "github_plan_limit",
      mustMatch:
        /GitHub plan has no branch protection API.*The user approves or declines this merge/,
      mustNotMatch: /Try again|Try the merge again|Upgrade to GitHub/i,
    },
    {
      name: "HTTP 403 no access on branch protection",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.protection = {};
        forge.fail = new Set(["readBranchProtection"]);
        forge.failureDetail = "HTTP 403 Resource not accessible by integration";
      },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "github_auth_failed",
      mustMatch: /HTTP 403.*Settings > Source control & issues/,
      mustNotMatch: /Try again|Try the merge again/i,
    },
    {
      name: "missing gh CLI on PR read",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.fail = new Set(["readPullRequest"]);
        forge.failureDetail =
          "Could not start the GitHub CLI. Check that gh is installed on the server.";
      },
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "github_cli_missing",
      mustMatch: /could not start the GitHub CLI.*Install gh on this server and sign in/,
      mustNotMatch: /Try again|Try the merge again/i,
    },
    {
      name: "GitHub CLI timeout on PR read",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.fail = new Set(["readPullRequest"]);
        forge.failureDetail = "The GitHub CLI timed out after 60 seconds.";
      },
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "github_timeout",
      mustMatch: /timed out after 60 seconds.*Try the merge again/,
    },
    {
      name: "failed check",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
      },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "check_failed",
      mustMatch: /Check ci failed on this commit.*Fix the failure in ci and push a new commit/,
    },
    {
      name: "running check",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.checks = [{ ...forge.checks[0]!, status: "in_progress", conclusion: null }];
      },
      expectedTag: "GovernanceMergeNotReadyError",
      expectedApprovals: 0,
      expectedCode: "check_pending",
      mustMatch:
        /Check ci still runs on this commit.*Wait for ci to finish, then try the merge again/,
    },
    {
      name: "paused merges",
      preset: { preset: "autonomous" },
      paused: true,
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "main_merges_paused",
      mustMatch:
        /Pause main merges is on.*Turn off Pause main merges under Merge rules in Settings/,
    },
    {
      name: "Human only",
      preset: { preset: "human_only" },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "human_only_rule",
      mustMatch: /Human only rule for main merges.*The user approves or declines this merge/,
    },
    {
      name: "daily merge limit",
      preset: { preset: "autonomous", maxAutoMergesPerDay: 0 },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "daily_merge_limit_reached",
      mustMatch: /daily limit of 0 automatic main merges.*The user approves or declines this merge/,
    },
    {
      name: "protected path",
      preset: { preset: "autonomous", protectedPaths: ["src/**"] },
      expectedTag: "GovernanceApprovalRequiredError",
      expectedApprovals: 1,
      expectedCode: "protected_path_changed",
      mustMatch: /edits protected files: src\/cache\.ts.*The user approves or declines this merge/,
    },
    {
      name: "new commit",
      preset: { preset: "autonomous" },
      input: { headSha: "d".repeat(40) },
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "pr_head_changed",
      mustMatch: /New commits landed on this pull request.*Request the merge again for commit/,
    },
    {
      name: "closed pull request",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, state: "closed" };
      },
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "pr_closed",
      mustMatch: /pull request as closed.*Reopen this pull request on GitHub/,
    },
    {
      name: "already merged pull request",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, state: "merged" };
      },
      expectedTag: "GovernanceMergeDeniedError",
      expectedApprovals: 0,
      expectedCode: "pr_already_merged",
      mustMatch: /already merged this pull request.*No action is necessary/,
    },
    {
      name: "merge conflict (dirty) does not tell user to retry in a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "dirty" };
      },
      expectedTag: "GovernanceMergeNotReadyError",
      expectedApprovals: 0,
      expectedCode: "pr_has_conflicts",
      mustMatch: /merge conflicts on GitHub.*Resolve the merge conflicts and push a new commit/,
      mustNotMatch: /few seconds|Retry the merge later/i,
    },
    {
      name: "branch behind base does not tell user to retry in a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "behind" };
      },
      expectedTag: "GovernanceMergeNotReadyError",
      expectedApprovals: 0,
      expectedCode: "pr_behind_base",
      mustMatch: /falls behind main.*Update this branch from main on GitHub/,
      mustNotMatch: /few seconds|Retry the merge later/i,
    },
    {
      name: "blocked by GitHub does not tell user to retry in a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "blocked" };
      },
      expectedTag: "GovernanceMergeNotReadyError",
      expectedApprovals: 0,
      expectedCode: "pr_blocked_by_github",
      mustMatch: /GitHub branch protection blocks.*Meet the GitHub branch protection rules/,
      mustNotMatch: /few seconds|Retry the merge later/i,
    },
  ];

  it.effect.each(cases)("$name", (scenario) => {
    const forge = makeFakeForge();
    scenario.edit?.(forge);
    return runStack(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* setOwnerGrant(scenario.preset);
        const error = yield* Effect.flip(
          governance.executeMerge(agent(OWNER), { ...mergeInput, ...scenario.input }),
        );
        assert.strictEqual(error._tag, scenario.expectedTag);
        assert.strictEqual(yield* approvalCount, scenario.expectedApprovals);
        assert.deepStrictEqual(forge.merges, []);
        if (
          error._tag === "GovernanceApprovalRequiredError" ||
          error._tag === "GovernanceMergeNotReadyError" ||
          error._tag === "GovernanceMergeDeniedError"
        ) {
          assert.strictEqual(error.causes?.[0]?.code, scenario.expectedCode);
        }
        assert.match(error.message, scenario.mustMatch);
        if (scenario.mustNotMatch) {
          assert.notMatch(error.message, scenario.mustNotMatch);
        }
        const mcpFailure = governanceFailure(error);
        assert.strictEqual(mcpFailure.message, error.message);
      }),
      { paused: scenario.paused },
    );
  });

  it.effect(
    "keeps review_skipped_other_failure in invariantResults and leaves it out of reasons",
    () => {
    const forge = makeFakeForge();
    forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
    return runStack(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* setOwnerGrant({ preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] });
        const result = yield* governance.authorizeMerge(agent(OWNER), {
          ...mergeInput,
          baseRef: "main",
        });
        assert.strictEqual(result.decision, "denied");
        assert.strictEqual(result.reasons.length, 1);
        assert.deepStrictEqual(result.causes, [{ code: "check_first_run_failed", kind: "fix_pr" }]);
        const review = result.invariantResults?.find(
          (entry) => entry.invariant === "independent_gate_review",
        );
        assert.strictEqual(review?.cause?.code, "review_skipped_other_failure");
      }),
    );
  });

  it.effect(
    "reports missing independent reviewer with its own code and web Settings next step",
    () => {
    const forge = makeFakeForge();
    const reviewerLayer = layerTextGenerators.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({
            textGenerators: {
              [ProviderInstanceId.make("gen")]: {
                kind: "anthropic",
                baseUrl: "https://models.example.test/v1",
                apiKey: "",
                enabled: true,
              },
            },
          }),
          Layer.succeed(
            TextGenerators.TextGenerators,
            TextGenerators.TextGenerators.of({
              runner: () => Effect.undefined,
              listModels: () =>
                Effect.succeed({ models: [{ id: "claude-opus-5-5", name: "Claude" } as never] }),
            }),
          ),
        ),
      ),
    );
    const baseLayer = makeGovernanceLayer({ forge, reviewer: makeFakeReviewer() });
    // Replace only GateReviewRunner with the real text-generator runner wired to same-family models.
    const gateLayer = MainMergeGateService.layer.pipe(
      Layer.provide(Layer.mergeAll(baseLayer, reviewerLayer)),
    );
    return Effect.gen(function* () {
      const gate = yield* MainMergeGateService.MainMergeGateService;
      const result = yield* gate.evaluate({
        ownerThreadId: OWNER,
        grant: resolveMainMergeGrant(
          { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
          { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" },
        ),
        pr: forge.pr,
        authorFamilies: ["claude"],
      });
      assert.isFalse(result.passed);
      assert.deepStrictEqual(result.causes, [
        { code: "review_no_independent_model", kind: "change_rule" },
      ]);
      assert.match(
        result.reasons[0]!,
        /no independent reviewer model.*Add a text generator from another model family in Settings on the web/,
      );
    }).pipe(Effect.provide(gateLayer));
  });

  it.effect(
    "quotes sanitized GitHub refusal message and HTTP status on forge.merge failure",
    () => {
    const forge = makeFakeForge();
    forge.fail = new Set(["merge"]);
    forge.failureDetail = "HTTP 409 Base branch was modified ghp_secret1234567890";
    return runStack(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* setOwnerGrant({ preset: "autonomous" });
        const error = yield* Effect.flip(governance.executeMerge(agent(OWNER), mergeInput));
        assert.strictEqual(error._tag, "GovernanceOperationError");
        if (error._tag === "GovernanceOperationError") {
          assert.strictEqual(error.causeCode, "github_merge_refused");
          assert.include(
            error.message,
            "GitHub refused the merge (HTTP 409): Base branch was modified",
          );
          assert.include(
            error.message,
            "Open this pull request on GitHub and fix what blocks the merge.",
          );
          assert.notInclude(error.message, "ghp_secret");
        }
      }),
    );
  });
});
