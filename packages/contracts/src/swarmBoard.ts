import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

export const SwarmBoardMemberState = Schema.Literals(["working", "waiting", "killed"]);
export type SwarmBoardMemberState = typeof SwarmBoardMemberState.Type;

export const SwarmBoardActivityKind = Schema.Literals(["tool", "thinking", ""]);
export type SwarmBoardActivityKind = typeof SwarmBoardActivityKind.Type;

export const SwarmBoardFailureKind = Schema.Literals(["error", "quota"]);
export type SwarmBoardFailureKind = typeof SwarmBoardFailureKind.Type;

export const SwarmBoardGoal = Schema.Struct({
  title: Schema.String,
  line: Schema.String,
});
export type SwarmBoardGoal = typeof SwarmBoardGoal.Type;

export const SwarmBoardPlanThread = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  goal: Schema.String,
  tasks: Schema.Array(Schema.String),
});
export type SwarmBoardPlanThread = typeof SwarmBoardPlanThread.Type;

export const SwarmBoardMember = Schema.Struct({
  name: Schema.String,
  model: Schema.String,
  role: Schema.String,
  state: SwarmBoardMemberState,
  wakeMode: Schema.String,
  waitSince: Schema.Number,
  lastReadSeq: Schema.Number,
  unreadCount: Schema.Number,
  activity: Schema.String,
  activityKind: SwarmBoardActivityKind,
  conversationId: Schema.String,
  stepCount: Schema.Number,
  lastStepFailed: Schema.Boolean,
  failureKind: Schema.NullOr(SwarmBoardFailureKind),
  failureText: Schema.String,
  postCount: Schema.Number,
  lastPostSeq: Schema.Number,
  lastPostTime: Schema.String,
  isRoleWorker: Schema.Boolean,
  taskSummary: Schema.NullOr(Schema.String),
});
export type SwarmBoardMember = typeof SwarmBoardMember.Type;

export const SwarmBoardScreenshot = Schema.Struct({
  id: Schema.String,
  seq: Schema.Number,
  agent: Schema.String,
  caption: Schema.String,
  fileName: Schema.String,
  relativeUrl: Schema.String,
  time: Schema.String,
});
export type SwarmBoardScreenshot = typeof SwarmBoardScreenshot.Type;

export const SwarmBoardMessage = Schema.Struct({
  seq: Schema.Number,
  agent: Schema.String,
  text: Schema.String,
  time: Schema.String,
  timestampMs: Schema.NullOr(Schema.Number),
  mentions: Schema.Array(Schema.String),
  mentionsAll: Schema.Boolean,
  screenshots: Schema.Array(SwarmBoardScreenshot),
});
export type SwarmBoardMessage = typeof SwarmBoardMessage.Type;

export const SwarmBoardMentionEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  count: Schema.Number,
  direct: Schema.Number,
  viaAll: Schema.Number,
});
export type SwarmBoardMentionEdge = typeof SwarmBoardMentionEdge.Type;

export const SwarmBoardSnapshot = Schema.Struct({
  swarmId: Schema.String,
  providerDriver: Schema.String,
  title: Schema.String,
  currentMember: Schema.NullOr(Schema.String),
  headSeq: Schema.Number,
  goal: Schema.NullOr(SwarmBoardGoal),
  planThreads: Schema.Array(SwarmBoardPlanThread),
  members: Schema.Array(SwarmBoardMember),
  messages: Schema.Array(SwarmBoardMessage),
  totalMessages: Schema.Number,
  edges: Schema.Array(SwarmBoardMentionEdge),
  screenshots: Schema.Array(SwarmBoardScreenshot),
  etag: Schema.String,
  updatedAt: Schema.String,
});
export type SwarmBoardSnapshot = typeof SwarmBoardSnapshot.Type;

export const SwarmBoardGetInput = Schema.Struct({ threadId: ThreadId });
export type SwarmBoardGetInput = typeof SwarmBoardGetInput.Type;

export const SwarmBoardGetResult = Schema.Struct({ snapshot: Schema.NullOr(SwarmBoardSnapshot) });
export type SwarmBoardGetResult = typeof SwarmBoardGetResult.Type;

export const SwarmBoardSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type SwarmBoardSubscribeInput = typeof SwarmBoardSubscribeInput.Type;

export const SwarmBoardStreamEvent = Schema.Struct({
  snapshot: Schema.NullOr(SwarmBoardSnapshot),
});
export type SwarmBoardStreamEvent = typeof SwarmBoardStreamEvent.Type;

export class SwarmBoardError extends Schema.TaggedError<SwarmBoardError>()("SwarmBoardError", {
  threadId: ThreadId,
  reason: Schema.Literals(["read_failed"]),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return `Swarm board read failed for thread '${this.threadId}'.`;
  }
}
