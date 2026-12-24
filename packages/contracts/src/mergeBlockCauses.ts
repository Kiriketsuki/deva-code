import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  ForwardCompatibleNullable,
  ForwardCompatibleOptional,
} from "./baseSchemas.ts";

export const MERGE_BLOCK_CAUSE_KINDS = [
  "user_must_decide",
  "wait",
  "fix_pr",
  "change_rule",
  "unreadable_fact",
  "nothing_to_do",
] as const;

/** UI names shared by server merge block causes and the client Merge rules screens. */
export const MERGE_RULE_UI_NAMES = {
  settings: "Settings",
  mergeRules: "Merge rules",
  pauseMainMerges: "Pause main merges",
  resumeMainMerges: "Resume main merges",
  localMergeGuard: "Local merge guard",
  presets: {
    human_only: "Human only",
    standard: "Standard",
    strict: "Strict",
    autonomous: "Autonomous",
  },
} as const;
export const MergeBlockCauseKind = Schema.Literals(MERGE_BLOCK_CAUSE_KINDS);
export type MergeBlockCauseKind = typeof MergeBlockCauseKind.Type;

export const MERGE_BLOCK_CAUSE_CODES = [
  "main_merges_paused",
  "human_only_rule",
  "owner_required_for_main",
  "role_cannot_merge",
  "role_lost_merge_authority",
  "wrong_actor_thread",
  "orch_no_owner_approval",
  "capping_owner_approval",
  "github_plan_limit",
  "branch_protection_unknown",
  "checks_missing",
  "required_check_missing",
  "check_failed",
  "check_pending",
  "no_trusted_check_app",
  "no_required_checks",
  "check_untrusted_source",
  "check_first_run_failed",
  "check_run_failed",
  "protected_path_changed",
  "package_scripts_changed",
  "test_files_deleted",
  "test_patch_omitted",
  "tests_muted",
  "test_metrics_missing",
  "test_count_dropped",
  "coverage_dropped",
  "tests_required",
  "pr_already_merged",
  "pr_closed",
  "pr_draft",
  "pr_mergeability_unknown",
  "pr_behind_base",
  "pr_has_conflicts",
  "pr_blocked_by_github",
  "pr_not_mergeable",
  "open_review_threads",
  "line_limit_exceeded",
  "daily_merge_limit_reached",
  "review_commit_locked",
  "review_not_independent",
  "review_wrong_commit",
  "review_rejected",
  "review_test_quality_rejected",
  "review_author_unknown",
  "review_no_independent_model",
  "review_unavailable",
  "review_skipped_other_failure",
  "merge_in_flight",
  "pr_head_changed",
  "pr_base_changed",
  "approval_not_valid_for_main",
  "pr_merged_other_commit",
  "approval_mismatch",
  "approval_not_pending",
  "approval_not_found",
  "decision_forbidden",
  "settings_unreadable",
  "pr_unreadable",
  "changed_files_unreadable",
  "checks_unreadable",
  "package_scripts_unreadable",
  "test_metrics_unreadable",
  "daily_usage_unreadable",
  "merge_outcome_unknown",
  "github_rate_limited",
  "github_auth_failed",
  "github_cli_missing",
  "github_timeout",
  "github_invalid_response",
  "github_merge_refused",
  "github_request_failed",
  "unsupported_pr_url",
  "local_merge_guard_blocked",
] as const;
export const MergeBlockCauseCode = Schema.Literals(MERGE_BLOCK_CAUSE_CODES);
export type MergeBlockCauseCode = typeof MergeBlockCauseCode.Type;

export const MergeBlockCause = Schema.Struct({
  code: MergeBlockCauseCode,
  kind: MergeBlockCauseKind,
});
export type MergeBlockCause = typeof MergeBlockCause.Type;

/** Older clients drop unknown codes during decode, so never pair causes and reasons by index. */
export const ForwardCompatibleMergeBlockCauses = ForwardCompatibleArray(MergeBlockCause);
export const ForwardCompatibleMergeBlockCause = ForwardCompatibleOptional(MergeBlockCause);
export const ForwardCompatibleMergeBlockCauseCode = ForwardCompatibleOptional(MergeBlockCauseCode);
export const ForwardCompatibleNullableMergeBlockCauseCode =
  ForwardCompatibleNullable(MergeBlockCauseCode);
