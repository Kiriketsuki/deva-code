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
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { sanitizeGovernanceDetail } from "./governanceDetail.ts";

export const MAX_MERGE_FAILURE_CAUSE_CHARS = 200;

const USER_DECIDES_STEP = "The user approves or declines this merge.";

export interface MergeBlockCauseFacts {
  readonly baseRef?: string | undefined;
  readonly role?: string | undefined;
  readonly owners?: ReadonlyArray<string> | undefined;
  readonly preset?: MainMergeGrantPreset | undefined;
  readonly name?: string | undefined;
  readonly files?: ReadonlyArray<string> | undefined;
  readonly path?: string | undefined;
  readonly base?: number | undefined;
  readonly head?: number | undefined;
  readonly state?: string | undefined;
  readonly count?: number | undefined;
  readonly changedLines?: number | undefined;
  readonly max?: number | undefined;
  readonly family?: string | undefined;
  readonly findings?: ReadonlyArray<string> | undefined;
  readonly shortSha?: string | undefined;
  readonly actualSha?: string | undefined;
  readonly approvedSha?: string | undefined;
  readonly fact?: string | undefined;
  readonly httpStatus?: string | undefined;
  readonly quotedMessage?: string | undefined;
  readonly permanentStatus?: boolean | undefined;
  readonly cappedByOwner?: boolean | undefined;
}

export interface RenderedMergeBlockCause {
  readonly cause: MergeBlockCause;
  readonly message: string;
  readonly nextStep: string;
  readonly reason: string;
}

interface MergeBlockCauseEntry {
  readonly kind: MergeBlockCauseKind;
  readonly message: (facts?: MergeBlockCauseFacts) => string;
  readonly nextStep: (facts?: MergeBlockCauseFacts) => string;
}

const PRESET_LABELS: Readonly<Record<MainMergeGrantPreset, string>> = {
  human_only: "Human only",
  standard: "Standard",
  strict: "Strict",
  autonomous: "Autonomous",
};

const shortenQuoted = (text: string, maxChars: number): string => {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
};

const cleanDynamicText = (raw: string): string =>
  sanitizeGovernanceDetail(raw)
    .replace(/\b(?:gh|git|curl)\s+(?:api|pr|merge|push)\b[^.]*\.?/gi, "")
    .replace(/[;—]/g, ",")
    .replace(/\s+/g, " ")
    .trim();

const formatBoundedList = (items: ReadonlyArray<string> | undefined, maxChars: number): string => {
  const joined = (items ?? [])
    .map((item) => cleanDynamicText(item))
    .filter((item) => item.length > 0)
    .join(", ");
  return shortenQuoted(joined || "protected items", maxChars);
};

const formatBoundedName = (value: string | undefined, fallback: string, maxChars = 60): string =>
  shortenQuoted(cleanDynamicText(value ?? "") || fallback, maxChars);

const formatFindings = (findings: ReadonlyArray<string> | undefined, maxChars: number): string => {
  const cleaned = (findings ?? [])
    .map((item) => cleanDynamicText(item))
    .filter((item) => item.length > 0)
    .join(" | ");
  return shortenQuoted(cleaned, maxChars);
};

const formatBoundedMessage = (
  prefix: string,
  dynamic: string,
  suffix: string,
  nextStep: string,
): string => {
  const overhead = prefix.length + suffix.length + 1 + nextStep.length;
  const budget = Math.max(16, MAX_MERGE_FAILURE_CAUSE_CHARS - overhead);
  return `${prefix}${shortenQuoted(dynamic, budget)}${suffix}`;
};

const MERGE_REFUSED_STEP = "Open this pull request on GitHub and fix what blocks the merge.";
const REVIEW_REJECTED_STEP = "Fix the review findings and push a new commit.";
const GITHUB_AUTH_STEP = "Check the GitHub login in Settings > Source control & issues.";
const TRY_AGAIN_STEP = "Try the merge again.";

export const MERGE_BLOCK_CAUSE_CATALOG: Readonly<
  Record<MergeBlockCauseCode, MergeBlockCauseEntry>
> = {
  main_merges_paused: {
    kind: "change_rule",
    message: () => "Pause main merges is on. It stops each merge into the default branch.",
    nextStep: () => "Turn off Pause main merges under Merge rules in Settings.",
  },
  human_only_rule: {
    kind: "user_must_decide",
    message: () => "This thread uses the Human only rule for main merges.",
    nextStep: () => USER_DECIDES_STEP,
  },
  owner_required_for_main: {
    kind: "change_rule",
    message: (facts) =>
      `Only an Owner thread with merge permission can merge into ${formatBoundedName(facts?.baseRef, "main")}.`,
    nextStep: () => "Send this pull request to the Owner thread.",
  },
  role_cannot_merge: {
    kind: "change_rule",
    message: (facts) =>
      `The ${formatBoundedName(facts?.role, "current")} role cannot merge pull requests.`,
    nextStep: () => "Report to the parent thread.",
  },
  role_lost_merge_authority: {
    kind: "change_rule",
    message: (facts) =>
      `This thread now holds the ${formatBoundedName(facts?.role, "current")} role and cannot use the earlier approval.`,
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
    message: (facts) =>
      facts?.owners && facts.owners.length > 0
        ? `Stakeholder Owners must approve this merge first: ${formatBoundedList(facts.owners, 70)}.`
        : "A Stakeholder Owner must approve this merge first.",
    nextStep: () => "Wait for the listed Stakeholder Owners to approve this merge.",
  },
  github_plan_limit: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read required checks because this GitHub plan has no branch protection API. The ${PRESET_LABELS[facts?.preset ?? "standard"]} rule requires them.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  branch_protection_unknown: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read branch protection for ${formatBoundedName(facts?.baseRef, "main")} from GitHub. GitHub did not confirm its required checks.`,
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
    message: (facts) =>
      `Required check ${formatBoundedName(facts?.name, "ci")} did not run on this commit.`,
    nextStep: (facts) => `Run check ${formatBoundedName(facts?.name, "ci")} on GitHub.`,
  },
  check_failed: {
    kind: "fix_pr",
    message: (facts) => `Check ${formatBoundedName(facts?.name, "ci")} failed on this commit.`,
    nextStep: (facts) =>
      `Fix the failure in ${formatBoundedName(facts?.name, "ci")} and push a new commit.`,
  },
  check_pending: {
    kind: "wait",
    message: (facts) => `Check ${formatBoundedName(facts?.name, "ci")} still runs on this commit.`,
    nextStep: (facts) =>
      `Wait for ${formatBoundedName(facts?.name, "ci")} to finish, then try the merge again.`,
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
      `Check ${formatBoundedName(facts?.name, "ci")} came from an untrusted GitHub app or commit status.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  check_first_run_failed: {
    kind: "fix_pr",
    message: (facts) =>
      `The first run of check ${formatBoundedName(facts?.name, "ci")} failed on this commit.`,
    nextStep: (facts) => `Fix ${formatBoundedName(facts?.name, "ci")} and push a new commit.`,
  },
  check_run_failed: {
    kind: "fix_pr",
    message: (facts) =>
      `A run of check ${formatBoundedName(facts?.name, "ci")} failed on this commit.`,
    nextStep: (facts) => `Fix ${formatBoundedName(facts?.name, "ci")} and push a new commit.`,
  },
  protected_path_changed: {
    kind: "user_must_decide",
    message: (facts) =>
      formatBoundedMessage(
        "This pull request edits protected files: ",
        formatBoundedList(facts?.files, 120),
        ".",
        USER_DECIDES_STEP,
      ),
    nextStep: () => USER_DECIDES_STEP,
  },
  package_scripts_changed: {
    kind: "user_must_decide",
    message: (facts) =>
      formatBoundedMessage(
        "This pull request edits package scripts in ",
        formatBoundedList(facts?.files, 120),
        ".",
        USER_DECIDES_STEP,
      ),
    nextStep: () => USER_DECIDES_STEP,
  },
  test_files_deleted: {
    kind: "user_must_decide",
    message: (facts) =>
      formatBoundedMessage(
        "This pull request deletes test files: ",
        formatBoundedList(facts?.files, 120),
        ".",
        USER_DECIDES_STEP,
      ),
    nextStep: () => USER_DECIDES_STEP,
  },
  test_patch_omitted: {
    kind: "unreadable_fact",
    message: (facts) =>
      formatBoundedMessage(
        "Deva Code could not read the diff for test file ",
        formatBoundedName(facts?.path, "the test file", 90),
        " from GitHub.",
        USER_DECIDES_STEP,
      ),
    nextStep: () => USER_DECIDES_STEP,
  },
  tests_muted: {
    kind: "fix_pr",
    message: (facts) =>
      `This pull request skips or limits tests in ${formatBoundedName(facts?.path, "a test file", 70)}.`,
    nextStep: (facts) =>
      `Remove the muted test markers in ${formatBoundedName(facts?.path, "the test file", 50)} and push a new commit.`,
  },
  test_metrics_missing: {
    kind: "unreadable_fact",
    message: () => "Deva Code found no CI test count and coverage report for both commits.",
    nextStep: () => "Publish the deva-test-metrics check in CI.",
  },
  test_count_dropped: {
    kind: "fix_pr",
    message: (facts) =>
      `The test count dropped from ${facts?.base ?? 0} to ${facts?.head ?? 0}.`,
    nextStep: (facts) =>
      `Restore the test count to at least ${facts?.base ?? 0} and push a new commit.`,
  },
  coverage_dropped: {
    kind: "fix_pr",
    message: (facts) => `Test coverage dropped from ${facts?.base ?? 0}% to ${facts?.head ?? 0}%.`,
    nextStep: (facts) =>
      `Add tests to reach ${facts?.base ?? 0}% coverage and push a new commit.`,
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
    message: () => "This pull request still has draft status on GitHub.",
    nextStep: () => "Mark this pull request ready for review on GitHub.",
  },
  pr_mergeability_unknown: {
    kind: "wait",
    message: () => "GitHub still computes whether this pull request can merge cleanly.",
    nextStep: () => "Wait a few seconds, then try the merge again.",
  },
  pr_behind_base: {
    kind: "fix_pr",
    message: (facts) =>
      `This pull request falls behind ${formatBoundedName(facts?.baseRef, "main")}.`,
    nextStep: (facts) =>
      `Update this branch from ${formatBoundedName(facts?.baseRef, "main")} on GitHub.`,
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
      `GitHub reports this pull request as ${formatBoundedName(facts?.state, "not mergeable")} instead of clean.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  open_review_threads: {
    kind: "fix_pr",
    message: (facts) => {
      const count = facts?.count ?? 1;
      return count === 1
        ? "This pull request has 1 unresolved review thread on GitHub."
        : `This pull request has ${count} unresolved review threads on GitHub.`;
    },
    nextStep: () => "Resolve the open review threads on GitHub.",
  },
  line_limit_exceeded: {
    kind: "user_must_decide",
    message: (facts) =>
      `This pull request changes ${facts?.changedLines ?? 0} lines, above the ${facts?.max ?? 0} line limit.`,
    nextStep: () => USER_DECIDES_STEP,
  },
  daily_merge_limit_reached: {
    kind: "user_must_decide",
    message: (facts) =>
      facts?.max !== undefined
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
      `The reviewer model family (${formatBoundedName(facts?.family, "unknown")}) matches an author model family on this thread.`,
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
      const findings = formatFindings(facts?.findings, 100);
      return findings.length > 0
        ? formatBoundedMessage(
            "The independent reviewer rejected this change: ",
            findings,
            ".",
            REVIEW_REJECTED_STEP,
          )
        : "The independent reviewer rejected this change.";
    },
    nextStep: () => REVIEW_REJECTED_STEP,
  },
  review_test_quality_rejected: {
    kind: "fix_pr",
    message: () => "The independent reviewer rejected the test quality of this pull request.",
    nextStep: () => "Strengthen the tests and push a new commit.",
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
      `New commits landed on this pull request (head is now ${formatBoundedName(facts?.shortSha, "updated")}).`,
    nextStep: (facts) =>
      `Request the merge again for commit ${formatBoundedName(facts?.shortSha, "the new head")}.`,
  },
  pr_base_changed: {
    kind: "user_must_decide",
    message: (facts) =>
      `This pull request now targets branch ${formatBoundedName(facts?.baseRef, "main")} instead of the approved base.`,
    nextStep: (facts) =>
      `Request the merge again for target branch ${formatBoundedName(facts?.baseRef, "main")}.`,
  },
  approval_not_valid_for_main: {
    kind: "user_must_decide",
    message: () => "This approval does not cover a merge into the main branch.",
    nextStep: () => "Request a new main merge approval from the Owner thread.",
  },
  pr_merged_other_commit: {
    kind: "fix_pr",
    message: (facts) =>
      `GitHub merged commit ${formatBoundedName(facts?.actualSha, "unknown")} instead of the approved commit ${formatBoundedName(facts?.approvedSha, "unknown")}.`,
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
      facts?.cappedByOwner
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
  github_auth_failed: {
    kind: "unreadable_fact",
    message: (facts) => {
      const fact = facts?.fact ?? "GitHub data";
      return facts?.httpStatus
        ? `Deva Code could not read ${fact} because GitHub refused access (${facts.httpStatus}).`
        : `Deva Code could not read ${fact} because GitHub refused access.`;
    },
    nextStep: () => GITHUB_AUTH_STEP,
  },
  github_cli_missing: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read ${facts?.fact ?? "GitHub data"} because it could not start the GitHub CLI.`,
    nextStep: () => "Install gh on this server and sign in.",
  },
  github_timeout: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read ${facts?.fact ?? "GitHub data"} because the GitHub CLI timed out after 60 seconds.`,
    nextStep: () => TRY_AGAIN_STEP,
  },
  github_invalid_response: {
    kind: "unreadable_fact",
    message: (facts) =>
      `Deva Code could not read ${facts?.fact ?? "GitHub data"} because GitHub returned an unreadable reply.`,
    nextStep: () => TRY_AGAIN_STEP,
  },
  github_merge_refused: {
    kind: "fix_pr",
    message: (facts) => {
      const quoted = facts?.quotedMessage ? cleanDynamicText(facts.quotedMessage) : "";
      const statusPart = facts?.httpStatus ? ` (${facts.httpStatus})` : "";
      if (quoted.length === 0) return `GitHub refused the merge${statusPart}.`;
      return formatBoundedMessage(
        `GitHub refused the merge${statusPart}: `,
        quoted.replace(/\.+$/, ""),
        ".",
        MERGE_REFUSED_STEP,
      );
    },
    nextStep: () => MERGE_REFUSED_STEP,
  },
  github_request_failed: {
    kind: "unreadable_fact",
    message: (facts) => {
      const fact = facts?.fact ?? "GitHub data";
      return facts?.httpStatus
        ? `Deva Code could not read ${fact} from GitHub (${facts.httpStatus}).`
        : `Deva Code could not reach GitHub to read ${fact}.`;
    },
    nextStep: (facts) =>
      facts?.permanentStatus ? "Open this pull request on GitHub." : TRY_AGAIN_STEP,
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

export function renderMergeBlockCause(
  code: MergeBlockCauseCode,
  facts?: MergeBlockCauseFacts,
): RenderedMergeBlockCause {
  const entry = MERGE_BLOCK_CAUSE_CATALOG[code];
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
  const cleaned = cleanDynamicText(detail)
    .replace(/^HTTP\s+\d{3}\s*/i, "")
    .replace(/\bCheck the GitHub account override.*$/i, "")
    .trim();
  return cleaned.length > 0 ? cleaned : undefined;
};

const isMergeOperation = (operation: string | undefined): boolean =>
  operation === "forge.merge" || operation === "merge";

const inferForgeCauseCode = (
  detail: string | undefined,
  operation?: string,
): MergeBlockCauseCode | undefined => {
  if (!detail) return undefined;
  const status = extractHttpStatus(detail);
  if (/supports only github\.com/i.test(detail)) return "unsupported_pr_url";
  if (/could not start the github cli/i.test(detail)) return "github_cli_missing";
  if (/timed out/i.test(detail)) return "github_timeout";
  if (/invalid json|could not read the github cli response/i.test(detail)) {
    return "github_invalid_response";
  }
  if (
    status === "HTTP 401" ||
    status === "HTTP 403" ||
    /bad credentials|not accessible by integration|gh auth login|host .* turned off|host disabled|no github credential/i.test(
      detail,
    )
  ) {
    return "github_auth_failed";
  }
  if (isMergeOperation(operation) || /not mergeable|did not merge/i.test(detail)) {
    return "github_merge_refused";
  }
  if (status !== undefined || /error connecting|gh exited with code/i.test(detail)) {
    return "github_request_failed";
  }
  return undefined;
}

export function formatForgeUnreadableCause(
  fallbackCode: MergeBlockCauseCode,
  fact: string,
  error: GovernanceOperationError,
): RenderedMergeBlockCause {
  const httpStatus = extractHttpStatus(error.detail);
  const code = error.causeCode ?? inferForgeCauseCode(error.detail, error.operation);
  if (code === undefined) {
    return renderMergeBlockCause(fallbackCode, { fact, httpStatus });
  }
  if (code === "github_merge_refused") {
    return renderMergeBlockCause(code, {
      httpStatus,
      quotedMessage: extractMergeRefusalMessage(error.detail),
    });
  }
  return renderMergeBlockCause(code, {
    fact,
    httpStatus,
    permanentStatus: isPermanentHttpStatus(httpStatus),
  });
}

export function formatReviewErrorCause(error: GovernanceOperationError): RenderedMergeBlockCause {
  if (error.causeCode === "review_no_independent_model") {
    return renderMergeBlockCause("review_no_independent_model");
  }
  const causeText = error.detail ?? (error.cause instanceof Error ? error.cause.message : "");
  if (
    /every model family|no text generator|author model family is unknown|no longer set up/i.test(
      causeText,
    )
  ) {
    return renderMergeBlockCause("review_no_independent_model");
  }
  return renderMergeBlockCause("review_unavailable");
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
    const text = error.reasons[0] ?? error.message;
    return { code, text };
  }
  if (error._tag === "GovernanceOperationError") {
    if (error.causeCode !== undefined && error.detail && error.detail.trim().length > 0) {
      return { code: error.causeCode, text: sanitizeGovernanceDetail(error.detail) };
    }
    const rendered = formatForgeUnreadableCause(
      isMergeOperation(error.operation) ? "github_merge_refused" : "pr_unreadable",
      isMergeOperation(error.operation) ? "the merge state" : "this pull request",
      error,
    );
    return { code: rendered.cause.code, text: rendered.reason };
  }
  return { code: null, text: error.message };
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
  return encodeStoredJson({ code: input.code, text: input.text });
}

export function decodeStoredMergeError(
  raw: string | null | undefined,
  fallbackSanitize: (value: string) => string,
): { readonly code: MergeBlockCauseCode | null; readonly text: string } | null {
  if (!raw || raw.trim().length === 0) return null;
  const parsed = decodeStoredJson(raw);
  if (Option.isSome(parsed)) {
    const knownCode =
      parsed.value.code === null
        ? null
        : Option.getOrNull(decodeKnownCauseCode(parsed.value.code));
    const cleaned = sanitizeGovernanceDetail(parsed.value.text);
    const text = cleaned.length > 0 ? cleaned : fallbackSanitize(parsed.value.text);
    return { code: knownCode, text };
  }
  return { code: null, text: fallbackSanitize(raw) };
}
