import {
  CoordinatorNeedsYouId,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouStatus,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
} from "@deva/contracts";

import { approvalDetailsFromRow, type ApprovalRow } from "./governanceApprovalStore.ts";
import { sanitizeGovernanceDetail } from "./governanceDetail.ts";
import { parseGitHubPullRequestUrl } from "./GovernanceForgeGateway.ts";
import {
  decodeStoredMergeError,
  MAX_MERGE_FAILURE_CAUSE_CHARS,
  renderMergeBlockCause,
} from "./mergeBlockCauses.ts";

const MERGE_APPROVAL_NEEDS_YOU_PREFIX = "merge-approval:";
export const MERGE_APPROVAL_APPROVE_OPTION_ID = "approve_once";
export const MERGE_APPROVAL_DECLINE_OPTION_ID = "decline";

export interface MergeApprovalQueueRow extends ApprovalRow {
  readonly project_id: string | null;
}

export const mergeApprovalNeedsYouId = (approvalId: string): CoordinatorNeedsYouId =>
  CoordinatorNeedsYouId.make(`${MERGE_APPROVAL_NEEDS_YOU_PREFIX}${approvalId}`);

export const parseMergeApprovalNeedsYouId = (id: string): string | null => {
  if (!id.startsWith(MERGE_APPROVAL_NEEDS_YOU_PREFIX)) return null;
  const approvalId = id.slice(MERGE_APPROVAL_NEEDS_YOU_PREFIX.length).trim();
  return approvalId.length > 0 ? approvalId : null;
};

/** Strips tokens, URLs, and raw CLI command lines before storing or showing a merge error. */
export function sanitizeMergeFailureCause(raw: string, token?: string): string {
  const sanitized = sanitizeGovernanceDetail(raw, token)
    .replace(/\b(?:gh|git|curl)\s+(?:api|pr|merge|push)\b[^.]*\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const text = sanitized.length > 0 ? sanitized : "The merge failed.";
  return text.length <= MAX_MERGE_FAILURE_CAUSE_CHARS
    ? text
    : `${text.slice(0, MAX_MERGE_FAILURE_CAUSE_CHARS - 3).trimEnd()}...`;
}

const shortRepoName = (repository: string): string => {
  const slash = repository.lastIndexOf("/");
  return slash >= 0 ? repository.slice(slash + 1) : repository;
};

const defaultCauseForRow = (row: ApprovalRow) =>
  renderMergeBlockCause(row.decision_note !== null ? "human_only_rule" : "orch_no_owner_approval");

const statusForRow = (
  row: ApprovalRow,
): {
  readonly status: CoordinatorNeedsYouStatus;
  readonly chosenOptionId: string | null;
  readonly humanNote: string | null;
  readonly resolvedAt: IsoDateTime | null;
} => {
  if (row.status === "pending") {
    return { status: "open", chosenOptionId: null, humanNote: null, resolvedAt: null };
  }
  if (row.status === "approved") {
    return {
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: row.decision_note,
      resolvedAt: row.decided_at ? IsoDateTime.make(row.decided_at) : null,
    };
  }
  if (row.status === "rejected") {
    return {
      status: "dismissed",
      chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
      humanNote: row.decision_note,
      resolvedAt: row.decided_at ? IsoDateTime.make(row.decided_at) : null,
    };
  }
  if (row.decided_by_actor === "user" && row.decided_at !== null) {
    return {
      status: "resolved",
      chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
      humanNote: row.decision_note,
      resolvedAt: IsoDateTime.make(row.decided_at),
    };
  }
  return {
    status: "dismissed",
    chosenOptionId: null,
    humanNote: row.decision_note,
    resolvedAt: IsoDateTime.make(row.decided_at ?? row.updated_at ?? row.created_at),
  };
};

export function buildMergeApprovalNeedsYouItem(
  row: MergeApprovalQueueRow,
): CoordinatorNeedsYouItem {
  const parsed = parseGitHubPullRequestUrl(row.pr_url);
  const repository = parsed?.repository ?? row.pr_url;
  const details = approvalDetailsFromRow(row);
  const prNumber = details?.prNumber ?? parsed?.number ?? 0;
  const prTitle = details?.prTitle ?? "";
  const fallbackCause = defaultCauseForRow(row);
  const reasons =
    details && details.reasons.length > 0 ? details.reasons : [fallbackCause.reason];
  const causes =
    details?.causes && details.causes.length > 0
      ? details.causes
      : details && details.reasons.length > 0
        ? undefined
        : [fallbackCause.cause];
  const storedError =
    row.status === "pending"
      ? decodeStoredMergeError(row.last_merge_error, sanitizeMergeFailureCause)
      : null;
  const lastError = storedError?.text ?? null;
  const lastErrorCode = storedError?.code ?? null;

  const title =
    prNumber > 0 && parsed !== undefined
      ? `Merge #${prNumber} into ${row.base_ref}, ${shortRepoName(repository)}`
      : `Merge pull request into ${row.base_ref}`;

  const summaryLines: Array<string> = [];
  if (lastError !== null) {
    summaryLines.push(`NOT MERGED: ${lastError}`);
  }
  summaryLines.push(prTitle.length > 0 ? `${repository}: ${prTitle}` : repository);
  if (details !== undefined) {
    summaryLines.push(
      details.checksTotal !== undefined && details.checksPassed !== undefined
        ? `${details.changedLines} lines, ${details.checksPassed} of ${details.checksTotal} checks`
        : `${details.changedLines} lines`,
    );
  }
  summaryLines.push(`Why you: ${reasons.join(" ")}`);

  const state = statusForRow(row);
  const createdAt = IsoDateTime.make(row.created_at);
  const updatedAt = IsoDateTime.make(row.updated_at ?? row.decided_at ?? row.created_at);

  return {
    id: mergeApprovalNeedsYouId(row.id),
    threadId: ThreadId.make(row.thread_id),
    projectId: row.project_id === null ? null : ProjectId.make(row.project_id),
    title,
    summary: summaryLines.join("\n"),
    category: "risk",
    priority: "high",
    options: [
      { id: MERGE_APPROVAL_APPROVE_OPTION_ID, label: "Approve once", tone: "primary" },
      { id: MERGE_APPROVAL_DECLINE_OPTION_ID, label: "Decline", tone: "danger" },
    ],
    dedupeKey: `${MERGE_APPROVAL_NEEDS_YOU_PREFIX}${row.id}`,
    revision: PositiveInt.make(1),
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    mergeApproval: {
      approvalId: row.id,
      prUrl: row.pr_url,
      repository,
      prNumber: NonNegativeInt.make(prNumber),
      prTitle,
      baseRef: row.base_ref,
      headSha: row.head_sha,
      ...(details === undefined ? {} : { changedLines: details.changedLines }),
      ...(details?.checksPassed === undefined ? {} : { checksPassed: details.checksPassed }),
      ...(details?.checksTotal === undefined ? {} : { checksTotal: details.checksTotal }),
      reasons: [...reasons],
      ...(causes === undefined ? {} : { causes: [...causes] }),
      lastError,
      lastErrorCode,
    },
    status: state.status,
    chosenOptionId: state.chosenOptionId,
    humanNote: state.humanNote,
    steerStatus: "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt,
    updatedAt,
    resolvedAt: state.resolvedAt,
  };
}
