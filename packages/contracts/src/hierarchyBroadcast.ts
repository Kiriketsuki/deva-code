import * as Schema from "effect/Schema";
import type { OrchestrationV2AppThread } from "./orchestrationV2.ts";
import {
  ThreadId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ThreadGroupId, ThreadHierarchyRole } from "./threadTopology.ts";
import { utf8ByteLength } from "./threadConstitutionText.ts";
import { sanitizeEnvelopeMetadata } from "./envelopeMetadata.ts";

// Menus and server delivery must agree on ownership. A fork alone does not make a child.
export function resolveParentThreadId(thread: {
  readonly lineage:
    | Pick<OrchestrationV2AppThread["lineage"], "relationshipToParent" | "parentThreadId">
    | OrchestrationV2AppThread["lineage"];
  readonly hierarchyParentThreadId?: ThreadId | null | undefined;
}): ThreadId | null {
  // A subagent always belongs to its direct lineage parent, never an inherited grandparent.
  if (thread.lineage.relationshipToParent === "subagent") {
    return thread.lineage.parentThreadId;
  }
  return (
    thread.hierarchyParentThreadId ??
    (thread.lineage.relationshipToParent !== "fork" ? thread.lineage.parentThreadId : null)
  );
}

export const HierarchyBroadcastId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-zA-Z0-9_-]+$/),
);
export const HierarchyBroadcastScope = Schema.Literals(["direct_children", "all_descendants"]);
export const HierarchyBroadcastDelivery = Schema.Literals(["steer_active_only", "queue_next_turn"]);
export const HierarchyBroadcastRoot = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("thread"), threadId: ThreadId }),
  Schema.Struct({ kind: Schema.Literal("group"), groupId: ThreadGroupId }),
]);
export const HierarchyBroadcastSkipReason = Schema.Literals([
  "settled",
  "archived",
  "idle",
  "human_turn",
  "recipient_cap",
  "depth_cap",
  "blocked_by_question",
  "moved",
  "rejected",
]);
export const HierarchyBroadcastPreviewInput = Schema.Struct({
  root: HierarchyBroadcastRoot,
  scope: HierarchyBroadcastScope,
  delivery: HierarchyBroadcastDelivery,
  includeSettled: Schema.Boolean,
});
const thread = { threadId: ThreadId, title: Schema.String };
export const HierarchyBroadcastPreviewResult = Schema.Struct({
  recipients: Schema.Array(
    Schema.Struct({
      ...thread,
      hierarchyRole: Schema.optional(ThreadHierarchyRole),
      status: Schema.Literals(["active", "idle", "settled"]),
    }),
  ),
  skipped: Schema.Array(Schema.Struct({ ...thread, reason: HierarchyBroadcastSkipReason })).check(
    Schema.isMaxLength(50),
  ),
  recipientCount: NonNegativeInt,
  skippedTotal: NonNegativeInt,
  skippedCounts: Schema.Record(Schema.String, NonNegativeInt),
});
export const HierarchyBroadcastSendInput = Schema.Struct({
  ...HierarchyBroadcastPreviewInput.fields,
  broadcastId: HierarchyBroadcastId,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
});
export const HierarchyBroadcastSendResult = Schema.Struct({
  broadcastId: HierarchyBroadcastId,
  replayed: Schema.Boolean,
  skippedTotal: NonNegativeInt,
  skippedCounts: Schema.Record(Schema.String, NonNegativeInt),
  counts: Schema.Struct({
    steered: NonNegativeInt,
    queued: NonNegativeInt,
    started: NonNegativeInt,
    skipped: NonNegativeInt,
    failed: NonNegativeInt,
  }),
  outcomes: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      outcome: Schema.Literals(["steered", "queued", "started", "skipped", "failed"]),
      reason: Schema.optional(
        Schema.Union([HierarchyBroadcastSkipReason, Schema.Literal("delivery_failed")]),
      ),
    }),
  ),
});

export const HierarchyPolicyTarget = HierarchyBroadcastRoot;

export const HierarchyPolicyText = TrimmedNonEmptyString.check(
  Schema.makeFilter(
    (value: string) => utf8ByteLength(value) <= 600 || "Policy exceeds 600 UTF-8 bytes.",
  ),
);
export const HierarchyPolicy = Schema.Struct({
  target: HierarchyPolicyTarget,
  text: HierarchyPolicyText,
  revision: PositiveInt,
  updatedBy: Schema.String,
  updatedAt: IsoDateTime,
});
export const HierarchyPolicyClearInput = Schema.Struct({
  target: HierarchyPolicyTarget,
  expectedRevision: NonNegativeInt,
});
export const HierarchyPolicySetInput = Schema.Struct({
  ...HierarchyPolicyClearInput.fields,
  text: HierarchyPolicyText,
});
export const InheritedHierarchyPolicy = Schema.Struct({
  threadId: ThreadId,
  entries: Schema.Array(
    Schema.Struct({
      source: HierarchyPolicyTarget,
      sourceTitle: Schema.String,
      text: HierarchyPolicyText,
      revision: PositiveInt,
    }),
  ),
  truncated: Schema.Boolean,
  digest: Schema.String,
});

export class HierarchyRequestError extends Schema.TaggedError<HierarchyRequestError>()(
  "HierarchyRequestError",
  { message: Schema.String },
) {}

export class HierarchyPolicyRevisionConflict extends Schema.TaggedError<HierarchyPolicyRevisionConflict>()(
  "HierarchyPolicyRevisionConflict",
  { target: HierarchyPolicyTarget, expectedRevision: NonNegativeInt, message: Schema.String },
) {}
export class HierarchyBroadcastConflict extends Schema.TaggedError<HierarchyBroadcastConflict>()(
  "HierarchyBroadcastConflict",
  { broadcastId: HierarchyBroadcastId, message: Schema.String },
) {}
export class HierarchyCapabilityDenied extends Schema.TaggedError<HierarchyCapabilityDenied>()(
  "HierarchyCapabilityDenied",
  { message: Schema.String },
) {}

export function renderInheritedPolicyLines(entries: InheritedHierarchyPolicy["entries"]) {
  const lines: string[] = [];
  const included: Array<InheritedHierarchyPolicy["entries"][number]> = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = utf8ByteLength(entry.text);
    if (bytes + size > 1500) continue;
    bytes += size;
    included.push(entry);
    const line = `inherited_policy: ${entry.source.kind} ${sanitizeEnvelopeMetadata(entry.sourceTitle, 80)} (revision ${entry.revision}): ${sanitizeEnvelopeMetadata(entry.text, 4000)}`;
    lines.push(line);
  }
  return { lines, included, truncated: lines.length < entries.length };
}
export type HierarchyBroadcastId = typeof HierarchyBroadcastId.Type;
export type HierarchyBroadcastScope = typeof HierarchyBroadcastScope.Type;
export type HierarchyBroadcastDelivery = typeof HierarchyBroadcastDelivery.Type;
export type HierarchyBroadcastRoot = typeof HierarchyBroadcastRoot.Type;
export type HierarchyBroadcastSkipReason = typeof HierarchyBroadcastSkipReason.Type;
export type HierarchyBroadcastPreviewInput = typeof HierarchyBroadcastPreviewInput.Type;
export type HierarchyBroadcastPreviewResult = typeof HierarchyBroadcastPreviewResult.Type;
export type HierarchyBroadcastSendInput = typeof HierarchyBroadcastSendInput.Type;
export type HierarchyBroadcastSendResult = typeof HierarchyBroadcastSendResult.Type;
export type HierarchyPolicyTarget = typeof HierarchyPolicyTarget.Type;
export type HierarchyPolicyText = typeof HierarchyPolicyText.Type;
export type HierarchyPolicy = typeof HierarchyPolicy.Type;
export type HierarchyPolicyClearInput = typeof HierarchyPolicyClearInput.Type;
export type HierarchyPolicySetInput = typeof HierarchyPolicySetInput.Type;
export type InheritedHierarchyPolicy = typeof InheritedHierarchyPolicy.Type;
