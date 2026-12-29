import {
  type GovernanceError,
  type GovernanceOperationError,
  LOCAL_MERGE_GUARD_MESSAGE,
  LOCAL_MERGE_GUARD_NEXT_STEP,
  type MainMergeGrantPreset,
  type MergeBlockCause,
  MergeBlockCauseCode,
  type MergeBlockCauseKind,
} from "@deva/contracts";
import { redactCredentialTokens } from "@deva/shared/credentials";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { sanitizeGovernanceDetail } from "./governanceDetail.ts";

export const MAX_MERGE_FAILURE_CAUSE_CHARS = 200;
const MAX_NAME_CHARS = 200;
const MAX_REVIEW_FINDINGS_CHARS = 1000;
const MAX_EXTERNAL_QUOTE_CHARS = 1000;
const MAX_SHOWN_FILES = 10;

const USER_DECIDES_STEP = "The user approves or declines this merge.";
const MERGE_REFUSED_STEP = "Open this pull request on GitHub and fix what blocks the merge.";
const REVIEW_REJECTED_STEP = "Fix the review findings and push a new commit.";
const GITHUB_AUTH_STEP = "Check the GitHub login in Settings > Source control & issues.";
const FIX_CHECK_STEP = "Fix this check and push a new commit.";
const TRY_AGAIN_STEP = "Try the merge again.";

type ForgeFailureTarget =
  | { readonly kind: "read"; readonly fact: string }
  | { readonly kind: "merge" };

export interface MergeBlockCauseFactsMap {
  readonly main_merges_paused: undefined;
  readonly human_only_rule: undefined;
  readonly owner_required_for_main: { readonly baseRef: string };
  readonly role_cannot_merge: { readonly role: string };
  readonly role_lost_merge_authority: { readonly role: string };
  readonly wrong_actor_thread: undefined;
  readonly orch_no_owner_approval: undefined;
  readonly capping_owner_approval: { readonly owners: ReadonlyArray<string> };
  readonly github_plan_limit: { readonly preset: MainMergeGrantPreset };
  readonly branch_protection_unknown: { readonly baseRef: string };
  readonly checks_missing: undefined;
  readonly required_check_missing: { readonly name: string };
  readonly check_failed: { readonly name: string };
  readonly check_pending: { readonly name: string };
  readonly no_trusted_check_app: undefined;
  readonly no_required_checks: undefined;
  readonly check_untrusted_source: { readonly name: string };
  readonly check_first_run_failed: { readonly name: string };
  readonly check_run_failed: { readonly name: string };
  readonly protected_path_changed: { readonly files: ReadonlyArray<string> };
  readonly package_scripts_changed: { readonly files: ReadonlyArray<string> };
  readonly test_files_deleted: { readonly files: ReadonlyArray<string> };
  readonly test_patch_omitted: { readonly path: string };
  readonly tests_muted: { readonly path: string };
  readonly test_metrics_missing: undefined;
  readonly test_count_dropped: { readonly base: number; readonly head: number };
  readonly coverage_dropped: { readonly base: number; readonly head: number };
  readonly tests_required: undefined;
  readonly pr_already_merged: undefined;
  readonly pr_closed: undefined;
  readonly pr_draft: undefined;
  readonly pr_mergeability_unknown: undefined;
  readonly pr_behind_base: { readonly baseRef: string };
  readonly pr_has_conflicts: undefined;
  readonly pr_blocked_by_github: undefined;
  readonly pr_not_mergeable: { readonly state: string };
  readonly open_review_threads: { readonly count: number };
  readonly line_limit_exceeded: { readonly changedLines: number; readonly max: number };
  readonly daily_merge_limit_reached: { readonly max?: number | undefined };
  readonly review_commit_locked: undefined;
  readonly review_not_independent: { readonly family: string };
  readonly review_wrong_commit: undefined;
  readonly review_rejected: { readonly findings: ReadonlyArray<string> };
  readonly review_test_quality_rejected: undefined;
  readonly review_author_unknown: undefined;
  readonly review_no_independent_model: undefined;
  readonly review_unavailable: undefined;
  readonly review_skipped_other_failure: undefined;
  readonly merge_in_flight: undefined;
  readonly pr_head_changed: { readonly headSha: string };
  readonly pr_base_changed: { readonly baseRef: string };
  readonly approval_not_valid_for_main: undefined;
  readonly pr_merged_other_commit: { readonly actualSha: string; readonly approvedSha: string };
  readonly approval_mismatch: undefined;
  readonly approval_not_pending: undefined;
  readonly approval_not_found: undefined;
  readonly decision_forbidden: { readonly cappedByOwner?: boolean | undefined };
  readonly settings_unreadable: undefined;
  readonly pr_unreadable: undefined;
  readonly changed_files_unreadable: undefined;
  readonly checks_unreadable: undefined;
  readonly package_scripts_unreadable: undefined;
  readonly test_metrics_unreadable: undefined;
  readonly daily_usage_unreadable: undefined;
  readonly merge_outcome_unknown: undefined;
  readonly github_rate_limited: { readonly target: ForgeFailureTarget };
  readonly github_auth_failed: {
    readonly target: ForgeFailureTarget;
    readonly httpStatus?: string | undefined;
    readonly quotedMessage?: string | undefined;
  };
  readonly github_cli_missing: { readonly target: ForgeFailureTarget };
  readonly github_timeout: { readonly target: ForgeFailureTarget };
  readonly github_invalid_response: { readonly target: ForgeFailureTarget };
  readonly github_merge_refused: {
    readonly httpStatus?: string | undefined;
    readonly quotedMessage?: string | undefined;
  };
  readonly github_request_failed: {
    readonly target: ForgeFailureTarget;
    readonly httpStatus?: string | undefined;
    readonly permanentStatus?: boolean | undefined;
    readonly quotedMessage?: string | undefined;
  };
  readonly unsupported_pr_url: undefined;
  readonly local_merge_guard_blocked: undefined;
}

export interface RenderedMergeBlockCause {
  readonly cause: MergeBlockCause;
  readonly message: string;
  readonly nextStep: string;
  readonly reason: string;
}

type MergeBlockCauseEntry<C extends MergeBlockCauseCode> = {
  readonly kind: MergeBlockCauseKind;
  readonly message: (facts: MergeBlockCauseFactsMap[C]) => string;
  readonly nextStep: (facts: MergeBlockCauseFactsMap[C]) => string;
};

type MergeBlockCauseCatalog = {
  readonly [C in MergeBlockCauseCode]: MergeBlockCauseEntry<C>;
};

const PRESET_LABELS: Readonly<Record<MainMergeGrantPreset, string>> = {
  human_only: "Human only",
  standard: "Standard",
  strict: "Strict",
  autonomous: "Autonomous",
};

const shortenText = (text: string, maxChars: number): string => {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
};

/** Removes control characters, tokens, quotes, semicolons, and em-dashes, and caps length. */
const sanitizeName = (raw: string): string => {
  const cleaned = redactCredentialTokens(raw)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .replace(
      /\b(?:authorization\s*:\s*(?:(?:basic|bearer|token)\s+)?|bearer\s+|(?:gh_token|github_token|access_token|token)\s*[=:]\s*)\S+/gi,
      "[redacted]",
    )
    .replace(/"/g, "'")
    .replace(/[;\u2014]/g, ",")
    .trim();
  return shortenText(cleaned, MAX_NAME_CHARS);
};

/** Cleans text from GitHub or a process, removing tokens, URLs, and raw CLI lines. */
const sanitizeExternalText = (raw: string, maxChars = MAX_EXTERNAL_QUOTE_CHARS): string => {
  const cleaned = redactCredentialTokens(raw)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[?&][^\s=&#]+=[^\s&#]*/g, "[redacted]")
    .replace(
      /\b(?:authorization\s*:\s*(?:(?:basic|bearer|token)\s+)?|bearer\s+|(?:gh_token|github_token|access_token|token)\s*[=:]\s*)\S+/gi,
      "[redacted]",
    )
    .replace(/\b(?:gh|git|curl)\s+(?:api|pr|merge|push)\b[^.]*\.?/gi, "")
    .replace(/[;\u2014]/g, ",")
    .replace(/\s+/g, " ")
    .trim();
  return shortenText(cleaned, maxChars);
};

const formatFileList = (files: ReadonlyArray<string>): string => {
  const cleaned = files.map(sanitizeName).filter((item) => item.length > 0);
  if (cleaned.length <= MAX_SHOWN_FILES) return cleaned.join(", ");
  const shown = cleaned.slice(0, MAX_SHOWN_FILES).join(", ");
  return `${shown}, and ${cleaned.length - MAX_SHOWN_FILES} more`;
};

const formatFindings = (findings: ReadonlyArray<string>): string => {
  const joined = findings
    .map((item) => sanitizeExternalText(item, MAX_REVIEW_FINDINGS_CHARS))
    .filter((item) => item.length > 0)
    .join(" | ");
  return shortenText(joined, MAX_REVIEW_FINDINGS_CHARS);
};

const targetAction = (target: ForgeFailureTarget): string =>
  target.kind === "merge" ? "merge this pull request" : `read ${target.fact}`;

export const MERGE_BLOCK_CAUSE_CATALOG: MergeBlockCauseCatalog = {
  main_merges_paused: {
    kind: "change_rule",
    message: () => "Pause main merges is on. It stops each merge into the default branch.",
    nextStep: () => "Resume main merges under Merge rules in Settings.",
  },
  human_only_rule: {
    kind: "user_must_decide",
    message: () => "This thread uses the Human only rule for main merges.",
    nextStep: () => USER_DECIDES_STEP,
  },
  owner_required_for_main: {
    kind: "change_rule",
    message: (facts) =>
      `Only an Owner thread with merge permission can merge into ${sanitizeName(facts.baseRef)}.`,
    nextStep: () => "Send this pull request to the Owner thread.",
  },
  role_cannot_merge: {
    kind: "change_rule",
    message: (facts) => `The ${sanitizeName(facts.role)} role cannot merge pull requests.`,
    nextStep: () => "Report to the parent thread.",
  },
  role_lost_merge_authority: {
    kind: "change_rule",
    message: (facts) =>
      `This thread now holds the ${sanitizeName(facts.role)} role and cannot use the earlier approval.`,
    nextStep: () => "Ask the Owner thread to merge this pull request.",
  },
  wrong_actor_thread: {
    kind: "change_rule",
    message: () => "An agent can request merges only for its own thread.",
    nextStep: () => "Run the merge from the owning thread.",
  },
  orch_no_owner_approval: {
    kind: "user_must_decide",
    message: () => "This Orch has no Stakeholder Owner, so a human must decide this merge.",
    nextStep: () => USER_DECIDES_STEP,
  },
  capping_owner_approval: {
    kind: "wait",
    message: (facts) => {
      const owners = facts.owners.map(sanitizeName).filter((id) => id.length > 0);
      return owners.length > 0
        ? `Stakeholder Owners must approve this merge first: ${owners.join(", ")}.`
        : "A Stakeholder Owner must approve this merge first.";
    },
    nextStep: () => "Wait for the listed Stakeholder Owners to approve this merge.",
  },
  github_plan_limit: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read required checks because this GitHub plan has no branch protection API. The ${PRESET_LABELS[facts.preset]} rule requires them.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  branch_protection_unknown: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read branch protection for ${sanitizeName(facts.baseRef)} from GitHub. GitHub did not confirm its required checks.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  checks_missing: {
    kind: "user_must_decide",
    message: () =>
      "GitHub reported no CI checks for this commit. The repository may have no checks at all.",
    nextStep: () => USER_DECIDES_STEP,
  },
  required_check_missing: {
    kind: "fix_pr",
    message: (facts) => `Required check "${sanitizeName(facts.name)}" did not run on this commit.`,
    nextStep: () => "Run this check on GitHub.",
  },
  check_failed: {
    kind: "fix_pr",
    message: (facts) => `Check "${sanitizeName(facts.name)}" failed on this commit.`,
    nextStep: () => FIX_CHECK_STEP,
  },
  check_pending: {
    kind: "wait",
    message: (facts) => `Check "${sanitizeName(facts.name)}" still runs on this commit.`,
    nextStep: () => "Wait for this check to finish, then try the merge again.",
  },
  no_trusted_check_app: {
    kind: "change_rule",
    message: () => "This rule lists no trusted GitHub app to verify CI checks.",
    nextStep: () => USER_DECIDES_STEP,
  },
  no_required_checks: {
    kind: "change_rule",
    message: () => "The base branch requires no status checks on GitHub.",
    nextStep: () => USER_DECIDES_STEP,
  },
  check_untrusted_source: {
    kind: "change_rule",
    message: (facts) =>
      `Check "${sanitizeName(facts.name)}" came from an untrusted GitHub app or commit status.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  check_first_run_failed: {
    kind: "fix_pr",
    message: (facts) =>
      `The first run of check "${sanitizeName(facts.name)}" failed on this commit.`,
    nextStep: () => FIX_CHECK_STEP,
  },
  check_run_failed: {
    kind: "fix_pr",
    message: (facts) => `A run of check "${sanitizeName(facts.name)}" failed on this commit.`,
    nextStep: () => FIX_CHECK_STEP,
  },
  protected_path_changed: {
    kind: "user_must_decide",
    message: (facts) => {
      const list = formatFileList(facts.files);
      return list.length > 0
        ? `This pull request edits protected files: ${list}.`
        : "This pull request edits protected files.";
    },
    nextStep: () => USER_DECIDES_STEP,
  },
  package_scripts_changed: {
    kind: "user_must_decide",
    message: (facts) => {
      const list = formatFileList(facts.files);
      return list.length > 0
        ? `This pull request edits package scripts in ${list}.`
        : "This pull request edits package scripts.";
    },
    nextStep: () => USER_DECIDES_STEP,
  },
  test_files_deleted: {
    kind: "user_must_decide",
    message: (facts) => {
      const list = formatFileList(facts.files);
      return list.length > 0
        ? `This pull request deletes test files: ${list}.`
        : "This pull request deletes test files.";
    },
    nextStep: () => USER_DECIDES_STEP,
  },
  test_patch_omitted: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read the diff for test file ${sanitizeName(facts.path)} from GitHub.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  tests_muted: {
    kind: "fix_pr",
    message: (facts) => `This pull request skips or limits tests in ${sanitizeName(facts.path)}.`,
    nextStep: () => "Remove the muted test markers and push a new commit.",
  },
  test_metrics_missing: {
    kind: "unreadable_fact",
    message: () => "Deva Code found no CI test count and coverage report for both commits.",
    nextStep: () => "Publish the deva-test-metrics check in CI.",
  },
  test_count_dropped: {
    kind: "fix_pr",
    message: (facts) => `The test count dropped from ${facts.base} to ${facts.head}.`,
    nextStep: (facts) => `Restore the test count to at least ${facts.base} and push a new commit.`,
  },
  coverage_dropped: {
    kind: "fix_pr",
    message: (facts) => `Test coverage dropped from ${facts.base}% to ${facts.head}%.`,
    nextStep: (facts) => `Add tests to reach ${facts.base}% coverage and push a new commit.`,
  },
  tests_required: {
    kind: "fix_pr",
    message: () => "This rule requires tests for code changes.",
    nextStep: () => "Add tests for the code changes and push a new commit.",
  },
  pr_already_merged: {
    kind: "nothing_to_do",
    message: () => "GitHub already merged this pull request.",
    nextStep: () => "No action is necessary.",
  },
  pr_closed: {
    kind: "fix_pr",
    message: () => "GitHub shows this pull request as closed.",
    nextStep: () => "Reopen this pull request on GitHub.",
  },
  pr_draft: {
    kind: "fix_pr",
    message: () => '"Clean & mergeable" blocks this draft pull request.',
    nextStep: () => "Mark this pull request ready for review on GitHub.",
  },
  pr_mergeability_unknown: {
    kind: "wait",
    message: () => "GitHub still computes whether this pull request can merge cleanly.",
    nextStep: () => "Wait a few seconds, then try the merge again.",
  },
  pr_behind_base: {
    kind: "fix_pr",
    message: (facts) => `This pull request is behind ${sanitizeName(facts.baseRef)}.`,
    nextStep: () => "Update this branch from its base branch on GitHub.",
  },
  pr_has_conflicts: {
    kind: "fix_pr",
    message: () => "This pull request has merge conflicts on GitHub.",
    nextStep: () => "Resolve the merge conflicts and push a new commit.",
  },
  pr_blocked_by_github: {
    kind: "fix_pr",
    message: () => "GitHub branch protection blocks this pull request from merging.",
    nextStep: () => "Meet the GitHub branch protection rules on this pull request.",
  },
  pr_not_mergeable: {
    kind: "user_must_decide",
    message: (facts) =>
      facts.state === "unstable"
        ? '"CI checks passing" is on. GitHub reports that a check has not passed.'
        : '"Clean & mergeable" is on. GitHub did not confirm that this pull request can merge.',
    nextStep: () => USER_DECIDES_STEP,
  },
  open_review_threads: {
    kind: "fix_pr",
    message: (facts) =>
      facts.count === 1
        ? "This pull request has 1 unresolved review thread on GitHub."
        : `This pull request has ${facts.count} unresolved review threads on GitHub.`,
    nextStep: () => "Resolve the open review threads on GitHub.",
  },
  line_limit_exceeded: {
    kind: "user_must_decide",
    message: (facts) =>
      `This pull request changes ${facts.changedLines} lines, above the ${facts.max} line limit.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  daily_merge_limit_reached: {
    kind: "user_must_decide",
    message: (facts) =>
      facts.max !== undefined
        ? `This Owner reached the daily limit of ${facts.max} automatic main merges.`
        : "This Owner reached its daily limit of automatic main merges.",
    nextStep: () => USER_DECIDES_STEP,
  },
  review_commit_locked: {
    kind: "fix_pr",
    message: () => "An independent reviewer already rejected this commit.",
    nextStep: () => REVIEW_REJECTED_STEP,
  },
  review_not_independent: {
    kind: "change_rule",
    message: (facts) =>
      `The reviewer model family (${sanitizeName(facts.family)}) matches an author model family on this thread.`,
    nextStep: () => "Add a text generator from another model family in Settings on the web.",
  },
  review_wrong_commit: {
    kind: "fix_pr",
    message: () => "The independent reviewer bound its verdict to a different commit.",
    nextStep: () => "Push a new commit for a fresh review.",
  },
  review_rejected: {
    kind: "fix_pr",
    message: (facts) => {
      const findings = formatFindings(facts.findings);
      if (findings.length === 0) return "The independent reviewer rejected this change.";
      if (findings.endsWith("...")) {
        return `The independent reviewer rejected this change: ${findings}`;
      }
      const trimmed = findings.replace(/\.+$/, "");
      return trimmed.length > 0
        ? `The independent reviewer rejected this change: ${trimmed}.`
        : "The independent reviewer rejected this change.";
    },
    nextStep: () => REVIEW_REJECTED_STEP,
  },
  review_test_quality_rejected: {
    kind: "fix_pr",
    message: () => "The independent reviewer rejected the test quality of this pull request.",
    nextStep: () => "Strengthen the tests and push a new commit.",
  },
  review_author_unknown: {
    kind: "user_must_decide",
    message: () =>
      "Deva Code does not know which model wrote this change, so no reviewer counts as independent.",
    nextStep: () => USER_DECIDES_STEP,
  },
  review_no_independent_model: {
    kind: "change_rule",
    message: () =>
      "Deva Code has no independent reviewer model set up outside the author model families.",
    nextStep: () => "Add a text generator from another model family in Settings on the web.",
  },
  review_unavailable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not finish the independent review for this commit.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  review_skipped_other_failure: {
    kind: "fix_pr",
    message: () => "The independent review skipped this commit because another check failed.",
    nextStep: () => "Fix the earlier failed check first.",
  },
  merge_in_flight: {
    kind: "wait",
    message: () => "Deva Code already runs a merge for this pull request.",
    nextStep: () => "Wait for the running merge to finish.",
  },
  pr_head_changed: {
    kind: "user_must_decide",
    message: (facts) =>
      `This pull request has new commits (head is now ${sanitizeName(facts.headSha).slice(0, 7)}).`,
    nextStep: (facts) => `Request the merge again for commit ${sanitizeName(facts.headSha)}.`,
  },
  pr_base_changed: {
    kind: "user_must_decide",
    message: (facts) =>
      `This pull request now targets branch ${sanitizeName(facts.baseRef)} instead of the approved base.`,
    nextStep: () => "Request the merge again for the new base branch.",
  },
  approval_not_valid_for_main: {
    kind: "user_must_decide",
    message: () => "This approval does not cover a merge into the main branch.",
    nextStep: () => "Request a new main merge approval from the Owner thread.",
  },
  pr_merged_other_commit: {
    kind: "fix_pr",
    message: (facts) =>
      `GitHub merged commit ${sanitizeName(facts.actualSha)} instead of the approved commit ${sanitizeName(facts.approvedSha)}.`,
    nextStep: () => "Inspect the merged commit on GitHub.",
  },
  approval_mismatch: {
    kind: "user_must_decide",
    message: () => "This approval does not match the thread, pull request, and commit.",
    nextStep: () => "Request a new merge approval for the current commit.",
  },
  approval_not_pending: {
    kind: "nothing_to_do",
    message: () => "Deva Code already closed this merge approval.",
    nextStep: () => "Look at the pull request on GitHub.",
  },
  approval_not_found: {
    kind: "unreadable_fact",
    message: () => "Deva Code did not find that merge approval.",
    nextStep: () => "Look at the pull request on GitHub.",
  },
  decision_forbidden: {
    kind: "user_must_decide",
    message: (facts) =>
      facts.cappedByOwner
        ? "Only the user or a Stakeholder Owner can decide this approval."
        : "Only the user can decide this merge approval.",
    nextStep: () => "Wait for the right approver to decide this merge.",
  },
  settings_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read the server settings for this merge.",
    nextStep: () => "Check the server logs.",
  },
  pr_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read this pull request from GitHub.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  changed_files_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read the changed files from GitHub.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  checks_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read CI checks from GitHub.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  package_scripts_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read package.json from GitHub.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  test_metrics_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read the CI test metrics from GitHub.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  daily_usage_unreadable: {
    kind: "unreadable_fact",
    message: () => "Deva Code could not read the daily merge count from its database.",
    nextStep: () => TRY_AGAIN_STEP,
  },
  merge_outcome_unknown: {
    kind: "unreadable_fact",
    message: () =>
      "The merge call failed, and Deva Code could not read GitHub again to confirm the result.",
    nextStep: () => "Open the pull request on GitHub to check its state.",
  },
  github_rate_limited: {
    kind: "wait",
    message: (facts) =>
      `Deva Code could not ${targetAction(facts.target)} because this GitHub login reached its rate limit.`,
    nextStep: () => "Wait a few minutes, then try the merge again.",
  },
  github_auth_failed: {
    kind: "unreadable_fact",
    message: (facts) => {
      const statusPart = facts.httpStatus ? ` (${facts.httpStatus})` : "";
      const quoted =
        facts.target.kind === "merge" && facts.quotedMessage
          ? sanitizeExternalText(facts.quotedMessage).replace(/\.+$/, "")
          : "";
      const action = targetAction(facts.target);
      const prefix = `Deva Code could not ${action} because GitHub refused access${statusPart}`;
      return quoted.length > 0 ? `${prefix}: ${quoted}.` : `${prefix}.`;
    },
    nextStep: () => GITHUB_AUTH_STEP,
  },
  github_cli_missing: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not ${targetAction(facts.target)} because it could not start the GitHub CLI.`,
    nextStep: () => "Install gh on this server and sign in.",
  },
  github_timeout: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not ${targetAction(facts.target)} because the GitHub CLI timed out after 60 seconds.`,
    nextStep: () => TRY_AGAIN_STEP,
  },
  github_invalid_response: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not ${targetAction(facts.target)} because GitHub returned an unreadable reply.`,
    nextStep: () => TRY_AGAIN_STEP,
  },
  github_merge_refused: {
    kind: "fix_pr",
    message: (facts) => {
      const quoted = facts.quotedMessage
        ? sanitizeExternalText(facts.quotedMessage).replace(/\.+$/, "")
        : "";
      const statusPart = facts.httpStatus ? ` (${facts.httpStatus})` : "";
      return quoted.length > 0
        ? `GitHub refused the merge${statusPart}: ${quoted}.`
        : `GitHub refused the merge${statusPart}.`;
    },
    nextStep: () => MERGE_REFUSED_STEP,
  },
  github_request_failed: {
    kind: "unreadable_fact",
    message: (facts) => {
      const statusPart = facts.httpStatus ? ` (${facts.httpStatus})` : "";
      if (facts.target.kind === "merge") {
        const quoted = facts.quotedMessage
          ? sanitizeExternalText(facts.quotedMessage).replace(/\.+$/, "")
          : "";
        if (quoted.length > 0) {
          return `Deva Code could not merge this pull request${statusPart}: ${quoted}.`;
        }
        return facts.httpStatus
          ? `Deva Code could not merge this pull request on GitHub (${facts.httpStatus}).`
          : "Deva Code could not reach GitHub to merge this pull request.";
      }
      return facts.httpStatus
        ? `Deva Code could not read ${facts.target.fact} from GitHub (${facts.httpStatus}).`
        : `Deva Code could not reach GitHub to read ${facts.target.fact}.`;
    },
    nextStep: (facts) =>
      facts.permanentStatus ? "Open this pull request on GitHub." : TRY_AGAIN_STEP,
  },
  unsupported_pr_url: {
    kind: "fix_pr",
    message: () => "Deva Code Merge rules support only github.com pull request URLs.",
    nextStep: () => "Use a github.com pull request URL.",
  },
  local_merge_guard_blocked: {
    kind: "change_rule",
    message: () => LOCAL_MERGE_GUARD_MESSAGE,
    nextStep: () => LOCAL_MERGE_GUARD_NEXT_STEP,
  },
};

export type MergeBlockCauseArgs<C extends MergeBlockCauseCode> =
  MergeBlockCauseFactsMap[C] extends undefined ? [] : [facts: MergeBlockCauseFactsMap[C]];

export function renderMergeBlockCause<C extends MergeBlockCauseCode>(
  code: C,
  ...args: MergeBlockCauseArgs<C>
): RenderedMergeBlockCause {
  const entry = MERGE_BLOCK_CAUSE_CATALOG[code];
  const facts = args[0] as MergeBlockCauseFactsMap[C];
  const message = entry.message(facts);
  const nextStep = entry.nextStep(facts);
  return {
    cause: { code, kind: entry.kind },
    message,
    nextStep,
    reason: `${message} ${nextStep}`,
  };
}

const HTTP_STATUS_PATTERN = /\bHTTP\s+(\d{3})\b/i;

const extractHttpStatus = (detail: string | undefined): string | undefined => {
  if (!detail) return undefined;
  const match = HTTP_STATUS_PATTERN.exec(detail);
  return match ? `HTTP ${match[1]}` : undefined;
};

const isPermanentHttpStatus = (httpStatus: string | undefined): boolean =>
  httpStatus !== undefined && /^HTTP 4(?!29)\d\d$/.test(httpStatus);

const extractMergeRefusalMessage = (detail: string | undefined): string | undefined => {
  if (!detail) return undefined;
  const cleaned = sanitizeExternalText(detail)
    .replace(/^HTTP\s+\d{3}\s*/i, "")
    .replace(
      /\b(?:Check the GitHub account override|(?:T3|Deva) Code used|If another GitHub account|Replace the token|Change the server's environment token|Check the gh account).*$/i,
      "",
    )
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
};

type GeneralForgeFallback =
  | "pr_unreadable"
  | "changed_files_unreadable"
  | "checks_unreadable"
  | "package_scripts_unreadable"
  | "test_metrics_unreadable"
  | "github_merge_refused";

export function formatForgeFailure(
  fallbackCode: GeneralForgeFallback,
  target: ForgeFailureTarget,
  error: GovernanceOperationError,
): RenderedMergeBlockCause {
  const httpStatus = extractHttpStatus(error.detail);
  const quotedMessage =
    target.kind === "merge" ? extractMergeRefusalMessage(error.detail) : undefined;
  switch (error.causeCode) {
    case "github_rate_limited":
      return renderMergeBlockCause("github_rate_limited", { target });
    case "github_auth_failed":
      return renderMergeBlockCause("github_auth_failed", { target, httpStatus, quotedMessage });
    case "github_cli_missing":
      return renderMergeBlockCause("github_cli_missing", { target });
    case "github_timeout":
      return renderMergeBlockCause("github_timeout", { target });
    case "github_invalid_response":
      return renderMergeBlockCause("github_invalid_response", { target });
    case "github_merge_refused":
      return renderMergeBlockCause("github_merge_refused", { httpStatus, quotedMessage });
    case "github_request_failed":
      return renderMergeBlockCause("github_request_failed", {
        target,
        httpStatus,
        permanentStatus: isPermanentHttpStatus(httpStatus),
        quotedMessage,
      });
    case "unsupported_pr_url":
      return renderMergeBlockCause("unsupported_pr_url");
    default:
      return fallbackCode === "github_merge_refused"
        ? renderMergeBlockCause("github_merge_refused", { httpStatus, quotedMessage })
        : renderMergeBlockCause(fallbackCode);
  }
}

export function formatReviewErrorCause(error: GovernanceOperationError): RenderedMergeBlockCause {
  if (error.causeCode === "review_author_unknown") {
    return renderMergeBlockCause("review_author_unknown");
  }
  if (error.causeCode === "review_no_independent_model") {
    return renderMergeBlockCause("review_no_independent_model");
  }
  return renderMergeBlockCause("review_unavailable");
}

/** Keeps the final next step intact while shortening only the message for `last_merge_error`. */
export function fitMergeErrorForCard(text: string): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= MAX_MERGE_FAILURE_CAUSE_CHARS) return cleaned;
  const matches = Array.from(cleaned.matchAll(/[.!?]\s+/g));
  const lastBoundary = matches.at(-1);
  if (lastBoundary === undefined || lastBoundary.index === undefined) {
    return shortenText(cleaned, MAX_MERGE_FAILURE_CAUSE_CHARS);
  }
  const splitAt = lastBoundary.index + lastBoundary[0].length;
  const message = cleaned.slice(0, lastBoundary.index + 1).trim();
  const nextStep = cleaned.slice(splitAt).trim();
  const budget = MAX_MERGE_FAILURE_CAUSE_CHARS - nextStep.length - 1;
  if (budget <= 4) return shortenText(nextStep, MAX_MERGE_FAILURE_CAUSE_CHARS);
  const shortened = message.slice(0, budget - 3).trimEnd();
  const trimmed = shortened.replace(/[.,:;\s]+$/, "");
  return `${trimmed}... ${nextStep}`;
}

export function formatMergeFailureForApproval(error: GovernanceError): {
  readonly code: MergeBlockCauseCode | null;
  readonly text: string;
} {
  if (
    error._tag === "GovernanceMergeDeniedError" ||
    error._tag === "GovernanceMergeNotReadyError"
  ) {
    const code = error.causes?.[0]?.code ?? null;
    const raw = error.reasons[0] ?? error.message;
    const cleaned = sanitizeGovernanceDetail(raw);
    const text = fitMergeErrorForCard(cleaned.length > 0 ? cleaned : raw);
    return { code, text };
  }
  if (error._tag === "GovernanceOperationError") {
    if (error.causeCode !== undefined && error.detail && error.detail.trim().length > 0) {
      return {
        code: error.causeCode,
        text: fitMergeErrorForCard(sanitizeExternalText(error.detail, MAX_EXTERNAL_QUOTE_CHARS)),
      };
    }
    const isMerge = error.operation === "forge.merge" || error.operation === "merge";
    const isForge = isMerge || error.operation.startsWith("forge.");
    if (!isForge && error.causeCode === undefined) {
      return {
        code: null,
        text: "Deva Code could not finish this step. Try the merge again.",
      };
    }
    const rendered = formatForgeFailure(
      isMerge ? "github_merge_refused" : "pr_unreadable",
      isMerge ? { kind: "merge" } : { kind: "read", fact: "this pull request" },
      error,
    );
    return { code: rendered.cause.code, text: fitMergeErrorForCard(rendered.reason) };
  }
  const cleaned = sanitizeGovernanceDetail(error.message);
  return { code: null, text: fitMergeErrorForCard(cleaned.length > 0 ? cleaned : error.message) };
}

const StoredMergeErrorJson = Schema.fromJsonString(
  Schema.Struct({
    code: Schema.NullOr(Schema.String),
    text: Schema.String,
  }),
);
const encodeStoredJson = Schema.encodeSync(StoredMergeErrorJson);
const decodeStoredJson = Schema.decodeUnknownOption(StoredMergeErrorJson);
const decodeKnownCauseCode = Schema.decodeUnknownOption(MergeBlockCauseCode);

export function encodeStoredMergeError(input: {
  readonly code: MergeBlockCauseCode | null;
  readonly text: string;
}): string {
  return encodeStoredJson({ code: input.code, text: fitMergeErrorForCard(input.text) });
}

export function decodeStoredMergeError(
  raw: string | null | undefined,
  fallbackSanitize: (value: string) => string,
): { readonly code: MergeBlockCauseCode | null; readonly text: string } | null {
  if (!raw || raw.trim().length === 0) return null;
  const parsed = decodeStoredJson(raw);
  if (Option.isSome(parsed)) {
    const knownCode =
      parsed.value.code === null ? null : Option.getOrNull(decodeKnownCauseCode(parsed.value.code));
    const cleaned = sanitizeGovernanceDetail(parsed.value.text);
    const text =
      cleaned.length > 0 ? fitMergeErrorForCard(cleaned) : fallbackSanitize(parsed.value.text);
    return { code: knownCode, text };
  }
  return { code: null, text: fallbackSanitize(raw) };
}
