import {
  type GovernanceActor,
  GovernanceMergeApproval,
  MainMergeRequestDetails,
  type GovernanceOwnerDecision,
  GovernanceOwnerDecision as GovernanceOwnerDecisionSchema,
  ThreadId,
} from "@deva/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface ApprovalRow {
  readonly id: string;
  readonly thread_id: string;
  readonly pr_url: string;
  readonly head_sha: string;
  readonly base_ref: string;
  readonly capping_owner_thread_ids_json: string;
  readonly owner_decisions_json: string;
  readonly status: string;
  readonly decided_by_actor: string | null;
  readonly decision_note: string | null;
  readonly request_details_json?: string | null;
  readonly last_merge_error?: string | null;
  readonly created_at: string;
  readonly updated_at?: string | null;
  readonly decided_at: string | null;
}

const OwnerDecisions = Schema.Record(ThreadId, GovernanceOwnerDecisionSchema);
// Main approvals store details in decision_note while pending. Orch approvals use request_details_json.
const requestDetails = Schema.fromJsonString(MainMergeRequestDetails);
const decodeRequest = Schema.decodeUnknownOption(requestDetails);
export const encodeRequest = Schema.encodeSync(requestDetails);
const decodeApproval = Schema.decodeUnknownOption(GovernanceMergeApproval);
const decodeIds = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(ThreadId)));
const decodeDecisions = Schema.decodeUnknownOption(Schema.fromJsonString(OwnerDecisions));
export const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(ThreadId)));
export const encodeDecisions = Schema.encodeSync(Schema.fromJsonString(OwnerDecisions));

export const approvalDetailsFromRow = (row: ApprovalRow): MainMergeRequestDetails | undefined => {
  if (row.status === "pending" && row.decision_note) {
    const main = Option.getOrUndefined(decodeRequest(row.decision_note));
    if (main !== undefined) return main;
  }
  return row.request_details_json
    ? Option.getOrUndefined(decodeRequest(row.request_details_json))
    : undefined;
};

export const approvalFromRow = (row: ApprovalRow) =>
  decodeApproval({
    id: row.id,
    threadId: row.thread_id,
    prUrl: row.pr_url,
    headSha: row.head_sha,
    baseRef: row.base_ref,
    cappingOwnerThreadIds: Option.getOrElse(decodeIds(row.capping_owner_thread_ids_json), () => []),
    ownerDecisions: Option.getOrElse(decodeDecisions(row.owner_decisions_json), () => ({})),
    status: row.status,
    decidedByActor: row.decided_by_actor,
    decisionNote: row.status === "pending" ? null : row.decision_note,
    ...(row.status === "pending" && row.decision_note
      ? { mainRequest: Option.getOrUndefined(decodeRequest(row.decision_note)) }
      : {}),
    createdAt: row.created_at,
    decidedAt: row.decided_at,
  });

export const actorLabel = (actor: GovernanceActor) =>
  actor.kind === "user" ? "user" : `agent:${actor.threadId ?? "unknown"}`;

export interface ApprovalDecisionResult {
  readonly status: "pending" | GovernanceOwnerDecision;
  readonly ownerDecisions: Readonly<Record<ThreadId, GovernanceOwnerDecision>>;
}

/**
 * Applies one decision. The user decides at once, as the final human override. A capping Owner
 * records its own vote. One rejection rejects, and the merge releases only when every capping
 * Owner approved, so the strictest Owner wins.
 */
export function applyApprovalDecision(
  approval: GovernanceMergeApproval,
  actor: GovernanceActor,
  decision: GovernanceOwnerDecision,
): ApprovalDecisionResult {
  if (actor.kind === "user") return { status: decision, ownerDecisions: approval.ownerDecisions };
  // An agent with no thread cannot cast an Owner vote, so the approval stays as it was.
  if (actor.threadId === undefined) {
    return { status: "pending", ownerDecisions: approval.ownerDecisions };
  }
  const ownerDecisions: Record<string, GovernanceOwnerDecision> = {
    ...approval.ownerDecisions,
    [actor.threadId]: decision,
  };
  if (decision === "rejected") return { status: "rejected", ownerDecisions };
  const everyOwnerApproved = approval.cappingOwnerThreadIds.every(
    (ownerThreadId) => ownerDecisions[ownerThreadId] === "approved",
  );
  return { status: everyOwnerApproved ? "approved" : "pending", ownerDecisions };
}
