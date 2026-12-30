import {
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  GOVERNANCE_ROLE_IDS,
  GOVERNANCE_ROLE_PRESETS,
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
  MERGE_RULE_UI_NAMES,
  NonNegativeInt,
  PositiveInt,
  ProviderInstanceId,
  ThreadConstitutionEscalationForbiddenError,
  buildMainMergeGrant,
  evaluateLocalShellMergeGuard,
  renderEffectiveAuthorityHeader,
  resolveMainMergeGrant,
  type MainMergeGrantInput,
  type MainMergeGrantPreset,
  type MergeBlockCauseCode,
} from "@deva/contracts";
import { resolveT3McpToolDefinition } from "@deva/shared/t3McpToolPresentation";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { governanceFailure } from "../mcp/toolkits/thread/handlers.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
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
import { assertConstitutionChangeAllowed } from "./ThreadGovernanceEscalationGuard.ts";
import { defaultConstitution } from "./threadConstitutionRecord.ts";
import {
  MAX_MERGE_FAILURE_CAUSE_CHARS,
  MERGE_BLOCK_CAUSE_CATALOG,
  type MergeBlockCauseFactsMap,
  decodeStoredMergeError,
  encodeStoredMergeError,
  fitMergeErrorForCard,
  formatForgeFailure,
  formatMergeFailureForApproval,
  formatReviewErrorCause,
  renderMergeBlockCause,
} from "./mergeBlockCauses.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadGovernanceService } from "./ThreadGovernanceService.ts";

const FORBIDDEN_WORDS =
  /\b(?:governance|governed|policy|policies|grant|grants|granted|kill switch)\b/i;
const CONTRACTION = /\b\w+'(?:t|re|ve|ll|d|m)\b/i;

const decodeNeedsYouUnknown = Schema.decodeUnknownEffect(CoordinatorNeedsYouItem);
const decodeDeniedUnknown = Schema.decodeUnknownEffect(GovernanceMergeDeniedError);
const decodeOperation = Schema.decodeEffect(GovernanceOperationError);
const decodeAuthorizedUnknown = Schema.decodeUnknownEffect(GovernanceMergeAuthorizeResult);
const decodeApprovalUnknown = Schema.decodeUnknownEffect(GovernanceMergeApproval);
const decodeEventUnknown = Schema.decodeUnknownEffect(GovernanceEvent);
const decodeDenied = Schema.decodeEffect(GovernanceMergeDeniedError);
const decodeApprovalRequired = Schema.decodeEffect(GovernanceApprovalRequiredError);
const decodeNotReady = Schema.decodeEffect(GovernanceMergeNotReadyError);

const SAMPLE_FACTS_BY_CODE: MergeBlockCauseFactsMap = {
  main_merges_paused: undefined,
  human_only_rule: undefined,
  owner_required_for_main: { baseRef: "main" },
  role_cannot_merge: { role: "worker" },
  role_lost_merge_authority: { role: "worker" },
  wrong_actor_thread: undefined,
  orch_no_owner_approval: undefined,
  capping_owner_approval: { owners: ["owner-1"] },
  github_plan_limit: { preset: "standard" },
  branch_protection_unknown: { baseRef: "main" },
  checks_missing: undefined,
  required_check_missing: { name: "ci" },
  check_failed: { name: "ci" },
  check_pending: { name: "ci" },
  no_trusted_check_app: undefined,
  no_required_checks: undefined,
  check_untrusted_source: { name: "ci" },
  check_first_run_failed: { name: "ci" },
  check_run_failed: { name: "ci" },
  protected_path_changed: { files: ["CODEOWNERS"] },
  package_scripts_changed: { files: ["package.json"] },
  test_files_deleted: { files: ["src/app.test.ts"] },
  test_patch_omitted: { path: "src/app.test.ts" },
  tests_muted: { path: "src/app.test.ts" },
  test_metrics_missing: undefined,
  test_count_dropped: { base: 10, head: 9 },
  coverage_dropped: { base: 80, head: 79 },
  tests_required: undefined,
  pr_already_merged: undefined,
  pr_closed: undefined,
  pr_draft: undefined,
  pr_mergeability_unknown: undefined,
  pr_behind_base: { baseRef: "main" },
  pr_has_conflicts: undefined,
  pr_blocked_by_github: undefined,
  pr_not_mergeable: { state: "unstable" },
  open_review_threads: { count: 2 },
  line_limit_exceeded: { changedLines: 500, max: 400 },
  daily_merge_limit_reached: { max: 5 },
  review_commit_locked: undefined,
  review_not_independent: { family: "claude" },
  review_wrong_commit: undefined,
  review_rejected: { findings: ["Missing null check"] },
  review_test_quality_rejected: undefined,
  review_author_unknown: undefined,
  review_no_independent_model: undefined,
  review_unavailable: undefined,
  review_skipped_other_failure: undefined,
  merge_in_flight: undefined,
  pr_head_changed: { headSha: HEAD_SHA },
  pr_base_changed: { baseRef: "release" },
  approval_not_valid_for_main: undefined,
  pr_merged_other_commit: { actualSha: "1111111", approvedSha: "2222222" },
  approval_mismatch: undefined,
  approval_not_pending: undefined,
  approval_not_found: undefined,
  decision_forbidden: { cappedByOwner: false },
  settings_unreadable: undefined,
  pr_unreadable: undefined,
  changed_files_unreadable: undefined,
  checks_unreadable: undefined,
  package_scripts_unreadable: undefined,
  test_metrics_unreadable: undefined,
  daily_usage_unreadable: undefined,
  merge_outcome_unknown: undefined,
  github_rate_limited: { target: { kind: "read", fact: "CI checks" } },
  github_auth_failed: {
    target: { kind: "read", fact: "CI checks" },
    httpStatus: "HTTP 403",
  },
  github_cli_missing: { target: { kind: "read", fact: "CI checks" } },
  github_timeout: { target: { kind: "read", fact: "CI checks" } },
  github_invalid_response: { target: { kind: "read", fact: "CI checks" } },
  github_merge_refused: {
    httpStatus: "HTTP 409",
    quotedMessage: "Base branch was modified",
  },
  github_request_failed: {
    target: { kind: "read", fact: "CI checks" },
    httpStatus: "HTTP 502",
    permanentStatus: false,
  },
  unsupported_pr_url: undefined,
  local_merge_guard_blocked: undefined,
};

function renderSampleCause(code: MergeBlockCauseCode) {
  const entry = MERGE_BLOCK_CAUSE_CATALOG[code];
  const facts = SAMPLE_FACTS_BY_CODE[code] as never;
  const message = entry.message(facts);
  const nextStep = entry.nextStep(facts);
  return {
    cause: { code, kind: entry.kind },
    message,
    nextStep,
    reason: `${message} ${nextStep}`,
  };
}

// Compile-time check: missing or unexpected facts fail type checking.
function _assertStrictCauseFactTypes() {
  // @ts-expect-error check_failed requires { name }
  renderMergeBlockCause("check_failed");
  // @ts-expect-error check_failed requires { name }
  renderMergeBlockCause("check_failed", {});
  // @ts-expect-error github_plan_limit requires { preset }
  renderMergeBlockCause("github_plan_limit");
  // @ts-expect-error line_limit_exceeded requires both changedLines and max
  renderMergeBlockCause("line_limit_exceeded", { changedLines: 10 });
  // @ts-expect-error main_merges_paused takes no facts
  renderMergeBlockCause("main_merges_paused", { baseRef: "main" });
}
void _assertStrictCauseFactTypes;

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
  options?: { readonly paused?: boolean | undefined },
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
      const rendered = renderSampleCause(code);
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

  it("uses honest wording when optional facts are absent and writes agent-facing approval fallback", () => {
    const dailyWithoutMax = renderMergeBlockCause("daily_merge_limit_reached", {});
    assert.strictEqual(
      dailyWithoutMax.message,
      "This Owner reached its daily limit of automatic main merges.",
    );
    assert.notInclude(dailyWithoutMax.message, "0");

    const bareApproval = new GovernanceApprovalRequiredError({
      threadId: OWNER,
      prUrl: PR_URL,
      approvalId: "a1",
    });
    assert.include(bareApproval.message, "needs the approval of the user");
    assert.notInclude(bareApproval.message, "needs your approval");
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

  it("keeps full owner ids, check names, 10 files, and 1,000-char findings in reasons, and caps only last_merge_error", () => {
    const ownerId = `mcp:launch:${"a".repeat(64)}`;
    assert.strictEqual(ownerId.length, 75);
    const ownerRendered = renderMergeBlockCause("capping_owner_approval", { owners: [ownerId] });
    assert.include(ownerRendered.reason, ownerId);

    const checkName = `ci/${"long-check-segment-".repeat(4)}final-check`;
    assert.strictEqual(checkName.length, 90);
    const checkRendered = renderMergeBlockCause("check_failed", { name: checkName });
    assert.include(checkRendered.reason, checkName);

    const files = Array.from({ length: 14 }, (_, i) => `packages/mod-${i + 1}/src/protected.ts`);
    const filesRendered = renderMergeBlockCause("protected_path_changed", { files });
    for (const file of files.slice(0, 10)) {
      assert.include(filesRendered.reason, file);
    }
    assert.notInclude(filesRendered.reason, files[10]!);
    assert.include(filesRendered.reason, "and 4 more");

    const dottedFinding = renderMergeBlockCause("review_rejected", {
      findings: ["Missing null check."],
    });
    assert.strictEqual(
      dottedFinding.message,
      "The independent reviewer rejected this change: Missing null check.",
    );
    assert.notInclude(dottedFinding.message, "..");

    const mediumFinding = `Missing check ${"a".repeat(480)}`;
    const mediumRejected = renderMergeBlockCause("review_rejected", { findings: [mediumFinding] });
    assert.include(mediumRejected.reason, mediumFinding);

    const longFinding = `Secret ghp_secret1234567890 ${"y".repeat(1200)}`;
    const longRejected = renderMergeBlockCause("review_rejected", { findings: [longFinding] });
    assert.isAbove(longRejected.message.length, 900);
    assert.isAtMost(longRejected.message.length, 1060);
    assert.isTrue(longRejected.message.endsWith("..."));
    assert.isFalse(longRejected.message.endsWith("...."));
    assert.notInclude(longRejected.reason, "ghp_secret");

    const longRefusal = renderMergeBlockCause("github_merge_refused", {
      httpStatus: "HTTP 409",
      quotedMessage: `Base branch was modified ${"x".repeat(400)}`,
    });
    assert.isAbove(longRefusal.reason.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    const cardError = fitMergeErrorForCard(longRefusal.reason);
    assert.isAtMost(cardError.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    assert.isTrue(cardError.endsWith(longRefusal.nextStep));
    assert.include(cardError, "HTTP 409");

    const encoded = encodeStoredMergeError({
      code: longRefusal.cause.code,
      text: longRefusal.reason,
    });
    const decoded = decodeStoredMergeError(encoded, (raw) => raw);
    assert.isNotNull(decoded);
    assert.isAtMost(decoded!.text.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    assert.isTrue(decoded!.text.endsWith(longRefusal.nextStep));
  });

  it("preserves CLI-like substrings inside check, file, and branch names while redacting tokens", () => {
    const check = renderMergeBlockCause("check_failed", { name: "gh pr merge check" });
    assert.include(check.message, 'Check "gh pr merge check" failed');
    assert.strictEqual(check.nextStep, "Fix this check and push a new commit.");
    assert.notInclude(check.nextStep, "gh pr merge check");

    const quotedCheck = renderMergeBlockCause("check_failed", { name: 'ci "quoted" check' });
    assert.strictEqual(quotedCheck.message, `Check "ci 'quoted' check" failed on this commit.`);

    const file = renderMergeBlockCause("tests_muted", { path: "src/git merge helper.test.ts" });
    assert.include(file.message, "src/git merge helper.test.ts");
    assert.notInclude(file.nextStep, "git merge");

    const branch = renderMergeBlockCause("pr_behind_base", { baseRef: "feature/gh pr merge test" });
    assert.include(branch.message, "feature/gh pr merge test");
    assert.notInclude(branch.nextStep, "feature/gh pr merge test");

    const secretName = renderMergeBlockCause("check_failed", { name: "ci ghp_secret1234567890" });
    assert.notInclude(secretName.reason, "ghp_secret");
    assert.include(secretName.reason, "[redacted]");
  });

  it("shows a name of 200 characters in full and shortens a longer name to 200", () => {
    const fullName = "n".repeat(200);
    const shortName = `${"n".repeat(197)}...`;

    for (const [name, shown] of [
      [fullName, fullName],
      [`${fullName}n`, shortName],
      ["n".repeat(5000), shortName],
    ] as const) {
      assert.strictEqual(
        renderMergeBlockCause("check_failed", { name }).message,
        `Check "${shown}" failed on this commit.`,
      );
      assert.strictEqual(
        renderMergeBlockCause("pr_behind_base", { baseRef: name }).message,
        `This pull request is behind ${shown}.`,
      );
    }
  });

  it("keeps names out of next steps and keeps fitMergeErrorForCard bounded and idempotent for 500-char names across all codes", () => {
    const longName = `long-name-${"x".repeat(490)}`;
    assert.strictEqual(longName.length, 500);
    const longFacts: MergeBlockCauseFactsMap = {
      ...SAMPLE_FACTS_BY_CODE,
      owner_required_for_main: { baseRef: longName },
      role_cannot_merge: { role: longName },
      role_lost_merge_authority: { role: longName },
      capping_owner_approval: { owners: [longName] },
      branch_protection_unknown: { baseRef: longName },
      required_check_missing: { name: longName },
      check_failed: { name: longName },
      check_pending: { name: longName },
      check_untrusted_source: { name: longName },
      check_first_run_failed: { name: longName },
      check_run_failed: { name: longName },
      protected_path_changed: { files: [longName] },
      package_scripts_changed: { files: [longName] },
      test_files_deleted: { files: [longName] },
      test_patch_omitted: { path: longName },
      tests_muted: { path: longName },
      pr_behind_base: { baseRef: longName },
      pr_not_mergeable: { state: longName },
      review_not_independent: { family: longName },
      pr_base_changed: { baseRef: longName },
    };

    for (const code of MERGE_BLOCK_CAUSE_CODES) {
      const entry = MERGE_BLOCK_CAUSE_CATALOG[code];
      const facts = longFacts[code] as never;
      const message = entry.message(facts);
      const nextStep = entry.nextStep(facts);
      const reason = `${message} ${nextStep}`;
      assert.notInclude(nextStep, "long-name-", `nextStep leaked name for ${code}: ${nextStep}`);
      const card = fitMergeErrorForCard(reason);
      assert.isAtMost(card.length, MAX_MERGE_FAILURE_CAUSE_CHARS, `card too long for ${code}`);
      assert.isTrue(card.endsWith(nextStep), `card dropped nextStep for ${code}: ${card}`);
      assert.strictEqual(fitMergeErrorForCard(card), card, `not idempotent for ${code}`);
    }

    const hugeStep = `Short. ${"z".repeat(250)}`;
    const bounded = fitMergeErrorForCard(hugeStep);
    assert.isAtMost(bounded.length, MAX_MERGE_FAILURE_CAUSE_CHARS);
    assert.strictEqual(fitMergeErrorForCard(bounded), bounded);
  });

  it("sanitizes tokens in formatMergeFailureForApproval, preserves normal catalog texts, and handles non-forge operation errors", () => {
    for (const code of MERGE_BLOCK_CAUSE_CODES) {
      const rendered = renderSampleCause(code);
      const formatted = formatMergeFailureForApproval(
        new GovernanceMergeDeniedError({
          threadId: OWNER,
          prUrl: PR_URL,
          reasons: [rendered.reason],
          causes: [rendered.cause],
        }),
      );
      assert.strictEqual(formatted.code, code);
      assert.strictEqual(formatted.text, rendered.reason, `normal text changed for ${code}`);
    }

    const deniedWithToken = formatMergeFailureForApproval(
      new GovernanceMergeDeniedError({
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Blocked with ghp_secret1234567890 and Bearer supersecret."],
        causes: [{ code: "pr_closed", kind: "fix_pr" }],
      }),
    );
    assert.notInclude(deniedWithToken.text, "ghp_secret");
    assert.notInclude(deniedWithToken.text, "supersecret");
    assert.include(deniedWithToken.text, "[redacted]");

    const notReadyWithToken = formatMergeFailureForApproval(
      new GovernanceMergeNotReadyError({
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Pending with ghp_secret1234567890."],
        causes: [{ code: "check_pending", kind: "wait" }],
      }),
    );
    assert.notInclude(notReadyWithToken.text, "ghp_secret");

    const forbiddenWithToken = formatMergeFailureForApproval(
      new ThreadConstitutionEscalationForbiddenError({
        threadId: OWNER,
        reason: "Denied with ghp_secret1234567890.",
      }),
    );
    assert.isNull(forbiddenWithToken.code);
    assert.notInclude(forbiddenWithToken.text, "ghp_secret");

    const dbError = new GovernanceOperationError({ operation: "governance.recordMergeFailure" });
    assert.strictEqual(dbError.message, "Deva Code could not finish this step.");
    assert.deepStrictEqual(formatMergeFailureForApproval(dbError), {
      code: null,
      text: "Deva Code could not finish this step. Try the merge again.",
    });
  });

  it("never guesses cause codes from error text when causeCode is absent", () => {
    const forgeNoCode = formatForgeFailure(
      "checks_unreadable",
      { kind: "read", fact: "CI checks" },
      new GovernanceOperationError({
        operation: "forge.listChecks",
        detail:
          "HTTP 403 The GitHub CLI timed out after 60 seconds. Could not start the GitHub CLI.",
      }),
    );
    assert.strictEqual(forgeNoCode.cause.code, "checks_unreadable");

    const reviewNoCode = formatReviewErrorCause(
      new GovernanceOperationError({
        operation: "gateReview.run",
        detail: "No read-only reviewer outside every model family that wrote on the thread.",
      }),
    );
    assert.strictEqual(reviewNoCode.cause.code, "review_unavailable");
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
      const needsYou = yield* decodeNeedsYouUnknown({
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

      const denied = yield* decodeDeniedUnknown({
        _tag: "GovernanceMergeDeniedError",
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Future cause."],
        causes: [{ code: "future_2027_code", kind: "future_kind" }],
      });
      assert.deepStrictEqual(denied.causes, []);
      assert.include(denied.message, "Future cause.");

      const operation = yield* decodeOperation({
        _tag: "GovernanceOperationError",
        operation: "forge.merge",
        detail: "Future error detail.",
        causeCode: "future_2027_code",
      });
      assert.isUndefined(operation.causeCode);
      assert.strictEqual(operation.message, "Future error detail.");

      const authorized = yield* decodeAuthorizedUnknown({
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

      const approval = yield* decodeApprovalUnknown({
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

      const event = yield* decodeEventUnknown({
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
      const denied = yield* decodeDenied({
        _tag: "GovernanceMergeDeniedError",
        threadId: OWNER,
        prUrl: PR_URL,
        reasons: ["Legacy refusal text."],
      });
      assert.isUndefined(denied.causes);
      assert.strictEqual(denied.message, `Not merged: ${PR_URL}. Legacy refusal text.`);

      const approvalReq = yield* decodeApprovalRequired({
        _tag: "GovernanceApprovalRequiredError",
        threadId: OWNER,
        prUrl: PR_URL,
        approvalId: "a1",
        reasons: ["Legacy approval reason."],
      });
      assert.isUndefined(approvalReq.causes);
      assert.include(approvalReq.message, "Legacy approval reason.");

      const notReady = yield* decodeNotReady({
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

describe("real blocked merge paths and verdict parity with 05ee999e175", () => {
  const planLimitReply = {
    stdout: JSON.stringify({
      message: "Upgrade to GitHub Pro or make this repository public to enable this feature.",
      documentation_url: "https://docs.github.com/rest/branches/branch-protection",
      status: "403",
    }),
    stderr:
      "gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)",
  };

  // Hand-written expected verdicts matching the base behavior at 05ee999e175.
  const verdictCases: ReadonlyArray<{
    readonly name: string;
    readonly preset?: MainMergeGrantInput;
    readonly paused?: boolean;
    readonly edit?: (forge: FakeForge) => void;
    readonly input?: Partial<typeof mergeInput>;
    readonly expectedOutcome:
      | "merged"
      | "GovernanceApprovalRequiredError"
      | "GovernanceMergeNotReadyError"
      | "GovernanceMergeDeniedError";
    readonly expectedMerges: number;
    readonly expectedApprovals: number;
    readonly expectedCode?: MergeBlockCauseCode;
    readonly mustMatch?: RegExp;
    readonly mustNotMatch?: RegExp;
  }> = [
    {
      name: "Autonomous green main PR merges",
      preset: { preset: "autonomous" },
      expectedOutcome: "merged",
      expectedMerges: 1,
      expectedApprovals: 0,
    },
    {
      name: "GitHub plan limit under Autonomous merges",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.protection = {};
        forge.protectionReplies = { main: planLimitReply };
      },
      expectedOutcome: "merged",
      expectedMerges: 1,
      expectedApprovals: 0,
    },
    {
      name: "GitHub plan limit under Standard opens approval",
      preset: { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
      edit: (forge) => {
        forge.protection = {};
        forge.protectionReplies = { main: planLimitReply };
      },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "github_plan_limit",
      mustMatch:
        /GitHub plan has no branch protection API.*The user approves or declines this merge/,
      mustNotMatch: /Try again|Try the merge again|Upgrade to GitHub/i,
    },
    {
      name: "GitHub plan limit under Strict opens approval",
      preset: { preset: "strict", allowedCheckAppIds: [CHECK_APP_ID] },
      edit: (forge) => {
        forge.protection = {};
        forge.protectionReplies = { main: planLimitReply };
      },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "github_plan_limit",
      mustMatch: /Strict rule requires them.*The user approves or declines this merge/,
      mustNotMatch: /Try again|Try the merge again|Upgrade to GitHub/i,
    },
    {
      name: "HTTP 403 rate limit on branch protection still opens approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.protection = {};
        forge.protectionReplies = {
          main: {
            stdout: JSON.stringify({
              message: "API rate limit exceeded for user",
              status: "403",
            }),
            stderr: "gh: API rate limit exceeded for user (HTTP 403)",
          },
        };
      },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "github_rate_limited",
      mustMatch: /reached its rate limit.*Wait a few minutes, then try the merge again/,
      mustNotMatch: /Settings > Source control & issues/,
    },
    {
      name: "HTTP 403 no access on branch protection opens approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.protection = {};
        forge.fail = new Set(["readBranchProtection"]);
        forge.failureDetail = "HTTP 403 Resource not accessible by integration";
        forge.failureCauseCode = "github_auth_failed";
      },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "github_auth_failed",
      mustMatch: /HTTP 403.*Settings > Source control & issues/,
      mustNotMatch: /Try again|Try the merge again/i,
    },
    {
      name: "HTTP 403 no access on PR read denies with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.fail = new Set(["readPullRequest"]);
        forge.failureDetail = "HTTP 403 Resource not accessible by integration";
        forge.failureCauseCode = "github_auth_failed";
      },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "github_auth_failed",
      mustMatch: /could not read this pull request.*HTTP 403.*Settings > Source control & issues/,
      mustNotMatch: /Try again|Try the merge again/i,
    },
    {
      name: "missing gh CLI on PR read denies with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.fail = new Set(["readPullRequest"]);
        forge.failureDetail =
          "Could not start the GitHub CLI. Check that gh is installed on the server.";
        forge.failureCauseCode = "github_cli_missing";
      },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "github_cli_missing",
      mustMatch: /could not start the GitHub CLI.*Install gh on this server and sign in/,
      mustNotMatch: /Try again|Try the merge again/i,
    },
    {
      name: "GitHub CLI timeout on PR read denies with retry step",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.fail = new Set(["readPullRequest"]);
        forge.failureDetail = "The GitHub CLI timed out after 60 seconds.";
        forge.failureCauseCode = "github_timeout";
      },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "github_timeout",
      mustMatch: /timed out after 60 seconds.*Try the merge again/,
    },
    {
      name: "failed check returns not_ready with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
      },
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "check_failed",
      mustMatch: /Check "ci" failed on this commit.*Fix this check and push a new commit/,
    },
    {
      name: "running check returns not_ready with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.checks = [{ ...forge.checks[0]!, status: "in_progress", conclusion: null }];
      },
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "check_pending",
      mustMatch:
        /Check "ci" still runs on this commit.*Wait for this check to finish, then try the merge again/,
    },
    {
      name: "paused merges denies with no approval",
      preset: { preset: "autonomous" },
      paused: true,
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "main_merges_paused",
      mustMatch: /Pause main merges is on.*Resume main merges under Merge rules in Settings/,
    },
    {
      name: "Human only opens approval",
      preset: { preset: "human_only" },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "human_only_rule",
      mustMatch: /Human only rule for main merges.*The user approves or declines this merge/,
    },
    {
      name: "daily merge limit opens approval",
      preset: { preset: "autonomous", maxAutoMergesPerDay: 0 },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "daily_merge_limit_reached",
      mustMatch: /daily limit of 0 automatic main merges.*The user approves or declines this merge/,
    },
    {
      name: "protected path opens approval",
      preset: { preset: "autonomous", protectedPaths: ["src/**"] },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "protected_path_changed",
      mustMatch: /edits protected files: src\/cache\.ts.*The user approves or declines this merge/,
    },
    {
      name: "new commit denies with no approval",
      preset: { preset: "autonomous" },
      input: { headSha: "d".repeat(40) },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_head_changed",
      mustMatch: new RegExp(
        `This pull request has new commits \\(head is now ${HEAD_SHA.slice(0, 7)}\\)\\. Request the merge again for commit ${HEAD_SHA}\\.`,
      ),
    },
    {
      name: "closed pull request denies with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, state: "closed" };
      },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_closed",
      mustMatch: /pull request as closed.*Reopen this pull request on GitHub/,
    },
    {
      name: "already merged pull request denies with no approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, state: "merged" };
      },
      expectedOutcome: "GovernanceMergeDeniedError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_already_merged",
      mustMatch: /already merged this pull request.*No action is necessary/,
    },
    {
      name: "unknown mergeable state returns not_ready and asks to wait a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_mergeability_unknown",
      mustMatch: /still computes whether this pull request can merge.*Wait a few seconds/,
    },
    {
      name: "merge conflict (dirty) does not tell user to retry in a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "dirty" };
      },
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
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
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_behind_base",
      mustMatch: /is behind main.*Update this branch from its base branch on GitHub/,
      mustNotMatch: /few seconds|Retry the merge later/i,
    },
    {
      name: "blocked by GitHub does not tell user to retry in a few seconds",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "blocked" };
      },
      expectedOutcome: "GovernanceMergeNotReadyError",
      expectedMerges: 0,
      expectedApprovals: 0,
      expectedCode: "pr_blocked_by_github",
      mustMatch: /GitHub branch protection blocks.*Meet the GitHub branch protection rules/,
      mustNotMatch: /few seconds|Retry the merge later/i,
    },
    {
      name: "conflicting check reports still need approval",
      preset: { preset: "autonomous" },
      edit: (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unstable" };
      },
      expectedOutcome: "GovernanceApprovalRequiredError",
      expectedMerges: 0,
      expectedApprovals: 1,
      expectedCode: "pr_not_mergeable",
      mustMatch: /CI checks passing.*has not passed.*The user approves or declines this merge/,
      mustNotMatch: /unstable|instead of clean/i,
    },
  ];

  it.effect.each(verdictCases)("$name", (scenario) => {
    const forge = makeFakeForge();
    scenario.edit?.(forge);
    return runStack(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* setOwnerGrant(scenario.preset);
        if (scenario.expectedOutcome === "merged") {
          const result = yield* governance.executeMerge(agent(OWNER), {
            ...mergeInput,
            ...scenario.input,
          });
          assert.isTrue(result.merged);
          assert.strictEqual(forge.merges.length, scenario.expectedMerges);
          assert.strictEqual(yield* approvalCount, scenario.expectedApprovals);
          return;
        }
        const error = yield* Effect.flip(
          governance.executeMerge(agent(OWNER), { ...mergeInput, ...scenario.input }),
        );
        assert.strictEqual(error._tag, scenario.expectedOutcome);
        assert.strictEqual(forge.merges.length, scenario.expectedMerges);
        assert.strictEqual(yield* approvalCount, scenario.expectedApprovals);
        if (
          scenario.expectedCode !== undefined &&
          (error._tag === "GovernanceApprovalRequiredError" ||
            error._tag === "GovernanceMergeNotReadyError" ||
            error._tag === "GovernanceMergeDeniedError")
        ) {
          assert.strictEqual(error.causes?.[0]?.code, scenario.expectedCode);
        }
        if (scenario.mustMatch) assert.match(error.message, scenario.mustMatch);
        if (scenario.mustNotMatch) assert.notMatch(error.message, scenario.mustNotMatch);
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
          assert.deepStrictEqual(result.causes, [
            { code: "check_first_run_failed", kind: "fix_pr" },
          ]);
          const review = result.invariantResults?.find(
            (entry) => entry.invariant === "independent_gate_review",
          );
          assert.strictEqual(review?.cause?.code, "review_skipped_other_failure");
        }),
      );
    },
  );

  it.effect(
    "gives the full 40-char commit id in pr_head_changed so retrying with it merges cleanly",
    () => {
      const forge = makeFakeForge();
      return runStack(
        forge,
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* setOwnerGrant({ preset: "autonomous" });
          const error = yield* Effect.flip(
            governance.executeMerge(agent(OWNER), {
              ...mergeInput,
              headSha: "d".repeat(40),
            }),
          );
          assert.strictEqual(error._tag, "GovernanceMergeDeniedError");
          const match = /Request the merge again for commit ([0-9a-f]{40})\./.exec(error.message);
          assert.isNotNull(match);
          const merged = yield* governance.executeMerge(agent(OWNER), {
            ...mergeInput,
            headSha: match![1]!,
          });
          assert.isTrue(merged.merged);
          assert.strictEqual(forge.merges.length, 1);
          assert.strictEqual(forge.merges[0]?.headSha, HEAD_SHA);
        }),
      );
    },
  );

  const makeTextGeneratorGateLayer = (input: {
    readonly forge: FakeForge;
    readonly kind: "anthropic" | "openaiCompatible";
    readonly models: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  }) => {
    const reviewerLayer = layerTextGenerators.pipe(
      Layer.provide(
        Layer.mergeAll(
          ServerSettings.layerTest({
            textGenerators: {
              [ProviderInstanceId.make("gen")]: {
                kind: input.kind,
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
              listModels: () => Effect.succeed({ models: input.models as never }),
            }),
          ),
        ),
      ),
      Layer.orDie,
    );
    return makeGovernanceLayer({
      forge: input.forge,
      reviewer: makeFakeReviewer(),
      reviewerLayer,
    });
  };

  it.effect(
    "reports missing independent reviewer with its own code and web Settings next step",
    () => {
      const forge = makeFakeForge();
      const layer = makeTextGeneratorGateLayer({
        forge,
        kind: "anthropic",
        models: [{ id: "claude-opus-5-5", name: "Claude" }],
      });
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
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "reports unknown author model family as review_author_unknown instead of asking to add a generator",
    () => {
      const forge = makeFakeForge();
      const layer = makeTextGeneratorGateLayer({
        forge,
        kind: "openaiCompatible",
        models: [{ id: "gpt-5.5", name: "GPT" }],
      });
      return Effect.gen(function* () {
        const gate = yield* MainMergeGateService.MainMergeGateService;
        const result = yield* gate.evaluate({
          ownerThreadId: OWNER,
          grant: resolveMainMergeGrant(
            { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
            { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" },
          ),
          pr: forge.pr,
          authorFamilies: ["unknown"],
        });
        assert.isFalse(result.passed);
        assert.deepStrictEqual(result.causes, [
          { code: "review_author_unknown", kind: "user_must_decide" },
        ]);
        assert.strictEqual(
          result.reasons[0],
          "Deva Code does not know which model wrote this change, so no reviewer counts as independent. The user approves or declines this merge.",
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "reports a disappeared reviewer runner as review_unavailable so a retry can pick another",
    () => {
      const forge = makeFakeForge();
      const layer = makeTextGeneratorGateLayer({
        forge,
        kind: "openaiCompatible",
        models: [{ id: "gpt-5.5", name: "GPT" }],
      });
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
          { code: "review_unavailable", kind: "unreadable_fact" },
        ]);
        assert.include(result.reasons[0]!, "Try the merge again.");
        assert.notInclude(result.reasons[0]!, "Add a text generator");
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect(
    "describes forge.merge failures as merge errors and keeps GitHub refusal quotes on 403 and 409",
    () => {
      const refusalForge = makeFakeForge();
      refusalForge.fail = new Set(["merge"]);
      refusalForge.failureCauseCode = "github_merge_refused";
      refusalForge.failureDetail = "HTTP 409 Base branch was modified ghp_secret1234567890";

      const timeoutForge = makeFakeForge();
      timeoutForge.fail = new Set(["merge"]);
      timeoutForge.failureCauseCode = "github_timeout";
      timeoutForge.failureDetail = "The GitHub CLI timed out after 60 seconds.";

      const authForge = makeFakeForge();
      authForge.fail = new Set(["merge"]);
      authForge.failureCauseCode = "github_auth_failed";
      authForge.failureDetail =
        "HTTP 403 Protected branch update failed. Check the GitHub account override for acme in Settings → Source control & issues.";

      return Effect.gen(function* () {
        const refusalErr = yield* runStack(
          refusalForge,
          Effect.gen(function* () {
            const governance = yield* ThreadGovernanceService;
            yield* setOwnerGrant({ preset: "autonomous" });
            return yield* Effect.flip(governance.executeMerge(agent(OWNER), mergeInput));
          }),
        );
        assert.strictEqual(refusalErr._tag, "GovernanceOperationError");
        if (refusalErr._tag === "GovernanceOperationError") {
          assert.strictEqual(refusalErr.causeCode, "github_merge_refused");
          assert.include(
            refusalErr.message,
            "GitHub refused the merge (HTTP 409): Base branch was modified",
          );
          assert.include(
            refusalErr.message,
            "Open this pull request on GitHub and fix what blocks the merge.",
          );
          assert.notInclude(refusalErr.message, "ghp_secret");
        }

        const timeoutErr = yield* runStack(
          timeoutForge,
          Effect.gen(function* () {
            const governance = yield* ThreadGovernanceService;
            yield* setOwnerGrant({ preset: "autonomous" });
            return yield* Effect.flip(governance.executeMerge(agent(OWNER), mergeInput));
          }),
        );
        assert.strictEqual(timeoutErr._tag, "GovernanceOperationError");
        if (timeoutErr._tag === "GovernanceOperationError") {
          assert.strictEqual(timeoutErr.causeCode, "github_timeout");
          assert.strictEqual(
            timeoutErr.message,
            "Deva Code could not merge this pull request because the GitHub CLI timed out after 60 seconds. Try the merge again.",
          );
          assert.notInclude(timeoutErr.message, "could not read");
        }

        const authErr = yield* runStack(
          authForge,
          Effect.gen(function* () {
            const governance = yield* ThreadGovernanceService;
            yield* setOwnerGrant({ preset: "autonomous" });
            return yield* Effect.flip(governance.executeMerge(agent(OWNER), mergeInput));
          }),
        );
        assert.strictEqual(authErr._tag, "GovernanceOperationError");
        if (authErr._tag === "GovernanceOperationError") {
          assert.strictEqual(authErr.causeCode, "github_auth_failed");
          assert.strictEqual(
            authErr.message,
            "Deva Code could not merge this pull request because GitHub refused access (HTTP 403): Protected branch update failed. Check the GitHub login in Settings > Source control & issues.",
          );
          assert.notInclude(authErr.message, "could not read");
          assert.notMatch(authErr.message, /Try again|Try the merge again/i);
        }
      });
    },
  );
});

describe("merge rules copy alignment", () => {
  it("keeps every UI name in mergeBlockCauses identical to MERGE_RULE_UI_NAMES", () => {
    const paused = renderMergeBlockCause("main_merges_paused");
    assert.include(paused.message, MERGE_RULE_UI_NAMES.pauseMainMerges);
    assert.include(paused.nextStep, MERGE_RULE_UI_NAMES.resumeMainMerges);
    assert.include(paused.nextStep, MERGE_RULE_UI_NAMES.mergeRules);
    assert.include(paused.nextStep, MERGE_RULE_UI_NAMES.settings);

    const localGuard = renderMergeBlockCause("local_merge_guard_blocked");
    assert.include(localGuard.message, MERGE_RULE_UI_NAMES.localMergeGuard);
    assert.include(localGuard.message, MERGE_RULE_UI_NAMES.mergeRules);

    const humanOnly = renderMergeBlockCause("human_only_rule");
    assert.include(humanOnly.message, MERGE_RULE_UI_NAMES.presets.human_only);

    for (const preset of Object.keys(MERGE_RULE_UI_NAMES.presets) as Array<MainMergeGrantPreset>) {
      const planLimit = renderMergeBlockCause("github_plan_limit", { preset });
      assert.include(planLimit.message, MERGE_RULE_UI_NAMES.presets[preset]);
    }
  });

  it.effect("keeps agent and server merge texts free of retired merge words", () =>
    Effect.gen(function* () {
      const stamp = { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" };
      const texts: Array<string> = [
        GOVERNANCE_ROLE_PRESETS.none.description,
        ThreadToolkit.tools.deva_thread_constitution_update.description ?? "",
        ThreadToolkit.tools.deva_governance_merge_authorize.description ?? "",
        ThreadToolkit.tools.deva_governance_merge_execute.description ?? "",
      ];

      for (const toolName of ["deva_governance_merge_authorize", "deva_governance_merge_execute"]) {
        const def = resolveT3McpToolDefinition(toolName);
        assert.isNotNull(def);
        if (def !== null) {
          texts.push(def.displayName, ...def.labels);
        }
      }

      for (const role of GOVERNANCE_ROLE_IDS) {
        for (const standing of ["ask-first", "act-and-log", "autonomous"] as const) {
          texts.push(
            renderEffectiveAuthorityHeader({
              threadRole: role,
              standingAuthority: standing,
              stakeholders: [],
              mainMergeGrant: null,
              promptSnapshot: "",
              threadDoc: "",
            }),
          );
        }
      }

      for (const preset of ["human_only", "standard", "strict", "autonomous"] as const) {
        const header = renderEffectiveAuthorityHeader({
          threadRole: "owner",
          standingAuthority: "autonomous",
          stakeholders: [],
          mainMergeGrant: buildMainMergeGrant(preset, stamp),
          promptSnapshot: "",
          threadDoc: "",
        });
        // Strip literal protected filename globs (such as `**/governance*`) so prose is checked.
        texts.push(
          header.replace(
            /Protected paths: [^\n]+?\. Trusted CI apps:/,
            "Protected paths: <globs>. Trusted CI apps:",
          ),
        );
      }

      const base = { ...defaultConstitution(OWNER), threadRole: "owner" as const };
      const widened = { ...base, mainMergeGrant: buildMainMergeGrant("standard", stamp) };
      const escalationErr = yield* Effect.flip(
        assertConstitutionChangeAllowed(agent(OWNER), base, widened, {}),
      );
      texts.push(escalationErr.message);

      const forge = makeFakeForge();
      const killSwitchErr = yield* runStack(
        forge,
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          return yield* Effect.flip(governance.setKillSwitch(agent(OWNER), { paused: true }));
        }),
      );
      texts.push(killSwitchErr.message);

      for (const text of texts) {
        assert.notMatch(text, FORBIDDEN_WORDS, `Retired word found in: ${text}`);
      }
    }),
  );
});
