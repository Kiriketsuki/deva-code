import * as Schema from "effect/Schema";
import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  CoordinatorNeedsYouPriority,
  CoordinatorDecisionItem,
} from "./coordinatorQueues.ts";

export const AwayAlertItem = Schema.Struct({
  kind: Schema.Literals(["needs-you", "sirke-escalation", "failure"]),
  threadId: ThreadId,
  title: Schema.String,
  body: Schema.String,
  urgency: CoordinatorNeedsYouPriority,
  deepLink: Schema.Struct({
    threadId: ThreadId,
    needsYouId: Schema.optionalKey(CoordinatorNeedsYouId),
  }),
  createdAt: IsoDateTime,
});
export type AwayAlertItem = typeof AwayAlertItem.Type;
export const AwayAlertBatch = Schema.Struct({
  items: Schema.Array(AwayAlertItem),
  emittedAt: IsoDateTime,
});
export type AwayAlertBatch = typeof AwayAlertBatch.Type;

export const AwayDigestThread = Schema.Struct({
  threadId: ThreadId,
  title: Schema.String,
  updatedAt: IsoDateTime,
  reason: Schema.Literals(["open-pr", "resolved-pr", "blocked", "failed"]),
  url: Schema.optionalKey(Schema.String),
});
export type AwayDigestThread = typeof AwayDigestThread.Type;
export const AwayDigestGroup = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  needsYou: Schema.Array(
    CoordinatorNeedsYouItem.mapFields(
      ({ id, threadId, title, summary, priority, options, allowCustomAnswer, createdAt }) => ({
        id,
        threadId,
        title,
        summary,
        priority,
        options,
        allowCustomAnswer,
        createdAt,
      }),
    ),
  ),
  decisions: Schema.Array(
    CoordinatorDecisionItem.mapFields(
      ({ id, threadId, title, chosenOption, rationale, version, reversible, createdAt }) => ({
        id,
        threadId,
        title,
        chosenOption,
        rationale,
        version,
        reversible,
        createdAt,
      }),
    ),
  ),
  readyForReview: Schema.Array(AwayDigestThread),
  blockedOrFailed: Schema.Array(AwayDigestThread),
});
export type AwayDigestGroup = typeof AwayDigestGroup.Type;
export const AwayDigest = Schema.Struct({
  digestId: TrimmedNonEmptyString,
  windowStart: IsoDateTime,
  windowEnd: IsoDateTime,
  windows: Schema.optionalKey(
    Schema.Array(Schema.Struct({ start: IsoDateTime, end: IsoDateTime })),
  ),
  groups: Schema.Array(AwayDigestGroup),
  truncated: Schema.Struct({
    needsYou: Schema.Int,
    decisions: Schema.Int,
    readyForReview: Schema.Int,
    blockedOrFailed: Schema.Int,
  }),
});
export type AwayDigest = typeof AwayDigest.Type;
export const AwayDigestGetResult = Schema.Struct({ digest: Schema.NullOr(AwayDigest) });
export type AwayDigestGetResult = typeof AwayDigestGetResult.Type;
export const AwayDigestAckInput = Schema.Struct({ digestId: TrimmedNonEmptyString });
export type AwayDigestAckInput = typeof AwayDigestAckInput.Type;
export const AwayDigestAckResult = Schema.Struct({});
export type AwayDigestAckResult = typeof AwayDigestAckResult.Type;
export class AwayDigestError extends Schema.TaggedError<AwayDigestError>()("AwayDigestError", {
  cause: Schema.Defect(),
}) {
  override get message() {
    return "Could not access the welcome digest.";
  }
}
