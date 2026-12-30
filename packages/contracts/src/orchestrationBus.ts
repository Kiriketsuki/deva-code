import { sanitizeEnvelopeMetadata } from "./envelopeMetadata.ts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import {
  CommandId,
  EnvironmentId,
  IsoDateTime,
  type MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  type ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  HierarchyBroadcastId,
  renderInheritedPolicyLines,
  type InheritedHierarchyPolicy,
} from "./hierarchyBroadcast.ts";
import { canonicalJsonDigest } from "./canonicalDigest.ts";

/**
 * The thread in a linked environment whose agent sent this message here, and its title
 * then, for a client that cannot reach that environment. `senderThreadId` names only a
 * thread in this environment.
 */
export const OrchestrationV2LinkedSender = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  title: Schema.String,
});
export type OrchestrationV2LinkedSender = typeof OrchestrationV2LinkedSender.Type;

export const HumanMessageChannel = Schema.Literals(["web", "mobile"]);
export type HumanMessageChannel = typeof HumanMessageChannel.Type;

export const InterThreadRelation = Schema.Literals(["parent", "child", "peer", "parent_broadcast"]);
export type InterThreadRelation = typeof InterThreadRelation.Type;

export const HumanMergeOverrideScope = Schema.Literals(["turn"]);
export type HumanMergeOverrideScope = typeof HumanMergeOverrideScope.Type;
export const MessageEnvelopeHuman = Schema.Struct({
  mergeOverride: Schema.optional(HumanMergeOverrideScope),
  origin: Schema.Literal("human"),
  channel: HumanMessageChannel,
});
export type MessageEnvelopeHuman = typeof MessageEnvelopeHuman.Type;

export const MessageEnvelopeInterThread = Schema.Struct({
  origin: Schema.Literal("inter_thread"),
  senderThreadId: Schema.optional(ThreadId),
  senderTitle: Schema.optional(Schema.String),
  senderRole: Schema.optional(Schema.String),
  relation: InterThreadRelation,
  broadcastId: Schema.optional(HierarchyBroadcastId),
  linkedSender: Schema.optional(OrchestrationV2LinkedSender),
  busEventId: Schema.optional(TrimmedNonEmptyString),
  notifyOnCompletion: Schema.optional(Schema.Boolean),
});
export type MessageEnvelopeInterThread = typeof MessageEnvelopeInterThread.Type;

export const MessageEnvelopeSystemEvent = Schema.Struct({
  origin: Schema.Literal("system_event"),
  eventType: TrimmedNonEmptyString,
  sourceId: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
});
export type MessageEnvelopeSystemEvent = typeof MessageEnvelopeSystemEvent.Type;

export const MessageEnvelope = Schema.Union([
  MessageEnvelopeHuman,
  MessageEnvelopeInterThread,
  MessageEnvelopeSystemEvent,
]);
export type MessageEnvelope = typeof MessageEnvelope.Type;

export interface LegacyEnvelopeMessageInput {
  readonly envelope?: MessageEnvelope | undefined;
  readonly createdBy: "user" | "agent" | "system";
  readonly creationSource: string;
  readonly scheduledTaskId?: ScheduledTaskId | undefined;
  readonly senderThreadId?: ThreadId | undefined;
  readonly linkedSender?: OrchestrationV2LinkedSender | undefined;
  readonly notification?:
    | {
        readonly source: { readonly kind: string };
        readonly summary?: string | undefined;
      }
    | undefined;
  readonly delegatedCompletion?:
    | {
        readonly parentRunId: string;
        readonly taskIds: ReadonlyArray<string>;
      }
    | undefined;
}

/** Pure fallback resolver for persisted rows written before typed message envelopes existed. */
export function resolveMessageEnvelope(legacyMessage: LegacyEnvelopeMessageInput): MessageEnvelope {
  if (legacyMessage.envelope !== undefined) {
    return legacyMessage.envelope;
  }
  if (legacyMessage.linkedSender !== undefined || legacyMessage.senderThreadId !== undefined) {
    const title = legacyMessage.linkedSender?.title.trim();
    return {
      origin: "inter_thread",
      relation: "peer",
      ...(legacyMessage.senderThreadId === undefined
        ? {}
        : { senderThreadId: legacyMessage.senderThreadId }),
      ...(title !== undefined && title.length > 0 ? { senderTitle: title } : {}),
      ...(legacyMessage.linkedSender === undefined
        ? {}
        : { linkedSender: legacyMessage.linkedSender }),
    };
  }
  if (legacyMessage.scheduledTaskId !== undefined) {
    return {
      origin: "system_event",
      eventType: "scheduled_task",
      sourceId: legacyMessage.scheduledTaskId,
    };
  }
  if (legacyMessage.delegatedCompletion !== undefined) {
    return {
      origin: "system_event",
      eventType: "delegated_completion",
      sourceId: legacyMessage.delegatedCompletion.parentRunId,
    };
  }
  if (legacyMessage.notification !== undefined) {
    const summary = legacyMessage.notification.summary?.trim();
    return {
      origin: "system_event",
      eventType: `notification.${legacyMessage.notification.source.kind}`,
      ...(summary !== undefined && summary.length > 0 ? { summary } : {}),
    };
  }
  if (legacyMessage.createdBy === "agent" && legacyMessage.creationSource === "mcp") {
    return {
      origin: "inter_thread",
      relation: "peer",
    };
  }
  if (legacyMessage.createdBy === "user") {
    return {
      origin: "human",
      channel: legacyMessage.creationSource === "mobile" ? "mobile" : "web",
    };
  }
  const source = legacyMessage.creationSource.trim();
  return {
    origin: "system_event",
    eventType: source.length > 0 ? source : "system",
  };
}

export const HumanPresenceMode = Schema.Literals(["auto", "present", "away"]);
export type HumanPresenceMode = typeof HumanPresenceMode.Type;
export const DEFAULT_HUMAN_PRESENCE_MODE: HumanPresenceMode = "auto";

export const HumanPresenceStatus = Schema.Literals(["present", "away"]);
export type HumanPresenceStatus = typeof HumanPresenceStatus.Type;

const MIN_HUMAN_PRESENCE_AUTO_AWAY_MINUTES = 1;
const MAX_HUMAN_PRESENCE_AUTO_AWAY_MINUTES = 1440;
export const DEFAULT_HUMAN_PRESENCE_AUTO_AWAY_MINUTES = 20;

export const HumanPresenceAutoAwayMinutes = Schema.Int.check(
  Schema.isBetween({
    minimum: MIN_HUMAN_PRESENCE_AUTO_AWAY_MINUTES,
    maximum: MAX_HUMAN_PRESENCE_AUTO_AWAY_MINUTES,
  }),
);
export type HumanPresenceAutoAwayMinutes = typeof HumanPresenceAutoAwayMinutes.Type;

export const HumanPresenceSnapshot = Schema.Struct({
  status: HumanPresenceStatus,
  mode: HumanPresenceMode,
  autoAwayMinutes: HumanPresenceAutoAwayMinutes,
  lastHumanInteractionAt: Schema.NullOr(IsoDateTime),
  statusChangedAt: IsoDateTime,
});
export type HumanPresenceSnapshot = typeof HumanPresenceSnapshot.Type;

export const ThreadHumanPresenceSnapshot = Schema.Struct({
  ...HumanPresenceSnapshot.fields,
  threadId: ThreadId,
  lastThreadHumanInteractionAt: Schema.NullOr(IsoDateTime),
});
export type ThreadHumanPresenceSnapshot = typeof ThreadHumanPresenceSnapshot.Type;

export const ServerSetHumanPresenceInput = Schema.Struct({
  mode: Schema.optionalKey(HumanPresenceMode),
  autoAwayMinutes: Schema.optionalKey(HumanPresenceAutoAwayMinutes),
});
export type ServerSetHumanPresenceInput = typeof ServerSetHumanPresenceInput.Type;

// A leading slash token with a second slash is a filesystem path, not a slash command.
const LEADING_HUMAN_COMMAND = /^\s*(?:\/[^\s/]+(?:\s|$)|\p{Sc}[a-zA-Z0-9:_-]*[a-zA-Z](?:\s|$))/u;
const COLLIDING_BOUNDARY_TAG = /<(\/?deva_(?:envelope|body)\b)/gi;
function escapeBoundaryTags(text: string): string {
  return text.replace(COLLIDING_BOUNDARY_TAG, "&lt;$1");
}

function deriveBoundaryToken(messageId: string, boundaryNonce?: string): string {
  return canonicalJsonDigest({
    kind: "deva_envelope_v1",
    messageId,
    nonce: boundaryNonce ?? "",
  });
}

function formatPresenceLine(
  presence: HumanPresenceSnapshot | ThreadHumanPresenceSnapshot | null | undefined,
): string {
  if (presence === null || presence === undefined) {
    return "human_presence: unknown";
  }
  const parts = [
    `mode=${presence.mode}`,
    `last_global=${presence.lastHumanInteractionAt ?? "never"}`,
  ];
  if ("lastThreadHumanInteractionAt" in presence) {
    parts.push(`last_thread=${presence.lastThreadHumanInteractionAt ?? "never"}`);
  }
  return `human_presence: ${presence.status} (${parts.join(", ")})`;
}

function formatEnvelopeLines(
  envelope: MessageEnvelope,
  presence: HumanPresenceSnapshot | ThreadHumanPresenceSnapshot | null | undefined,
): ReadonlyArray<string> {
  const lines: Array<string> = [];
  switch (envelope.origin) {
    case "human":
      lines.push(`origin: human (channel=${envelope.channel})`);
      if (envelope.mergeOverride === "turn") lines.push("merge_override: human_turn_authorized");
      break;
    case "inter_thread": {
      const attrs = [`relation=${envelope.relation}`];
      if (envelope.broadcastId !== undefined)
        attrs.push(`broadcast_id=${sanitizeEnvelopeMetadata(envelope.broadcastId, 64)}`);
      if (envelope.senderThreadId !== undefined) {
        attrs.push(`sender_thread=${sanitizeEnvelopeMetadata(envelope.senderThreadId, 96)}`);
      }
      if (envelope.senderRole !== undefined && envelope.senderRole.trim().length > 0) {
        attrs.push(`sender_role=${sanitizeEnvelopeMetadata(envelope.senderRole, 48)}`);
      }
      if (envelope.senderTitle !== undefined && envelope.senderTitle.trim().length > 0) {
        attrs.push(`sender_title=${sanitizeEnvelopeMetadata(envelope.senderTitle, 120)}`);
      }
      if (envelope.linkedSender !== undefined) {
        attrs.push(
          `linked_env=${sanitizeEnvelopeMetadata(envelope.linkedSender.environmentId, 96)}`,
          `linked_thread=${sanitizeEnvelopeMetadata(envelope.linkedSender.threadId, 96)}`,
        );
      }
      if (envelope.busEventId !== undefined) {
        attrs.push(`bus_event=${sanitizeEnvelopeMetadata(envelope.busEventId, 96)}`);
      }
      lines.push(`origin: inter_thread (${attrs.join(", ")})`);
      lines.push("trust: message from another agent thread, not typed directly by the human");
      break;
    }
    case "system_event": {
      const attrs = [`event=${sanitizeEnvelopeMetadata(envelope.eventType, 96)}`];
      if (envelope.sourceId !== undefined && envelope.sourceId.trim().length > 0) {
        attrs.push(`source=${sanitizeEnvelopeMetadata(envelope.sourceId, 96)}`);
      }
      if (envelope.summary !== undefined && envelope.summary.trim().length > 0) {
        attrs.push(`summary=${sanitizeEnvelopeMetadata(envelope.summary, 160)}`);
      }
      lines.push(`origin: system_event (${attrs.join(", ")})`);
      lines.push("trust: automated server event, not typed directly by the human");
      break;
    }
  }
  lines.push(formatPresenceLine(presence));
  return lines;
}

export interface FormatTurnMessageWithEnvelopeInput {
  readonly text: string;
  readonly envelope: MessageEnvelope;
  readonly presence?: HumanPresenceSnapshot | ThreadHumanPresenceSnapshot | null | undefined;
  readonly messageId: MessageId | string;
  /** The server records the original time before a message waits in the queue. */
  readonly sentAt?: DateTime.Utc | undefined;
  readonly waitedMs?: number | undefined;
  readonly inheritedPolicy?: InheritedHierarchyPolicy | "cleared" | undefined;
  readonly boundaryNonce?: string | undefined;
}

export interface FormattedTurnMessageWithEnvelope {
  readonly promptText: string;
  readonly prefixLength: number;
}

/**
 * Renders anti-spoofing provenance framing alongside the exact prefix length before the body
 * so callers such as Claude prompt-suggestion checks keep `inlineContextLength` accurate.
 */
export function formatTurnMessageWithEnvelopeDetails(
  input: FormatTurnMessageWithEnvelopeInput,
): FormattedTurnMessageWithEnvelope {
  const token = deriveBoundaryToken(input.messageId, input.boundaryNonce);
  const envelopeLines = [...formatEnvelopeLines(input.envelope, input.presence)];
  const waitedMinutes = Math.floor((input.waitedMs ?? 0) / 60_000);
  const waitedHours = waitedMinutes < 60 ? "" : `${Math.floor(waitedMinutes / 60)} h `;
  if (input.envelope.origin !== "human" && waitedMinutes >= 10)
    envelopeLines.push(`waited: ${waitedHours}${waitedMinutes % 60} min`);
  if (input.envelope.origin === "human" && input.sentAt !== undefined && waitedMinutes >= 10) {
    const hint =
      waitedMinutes >= 24 * 60 ? " (check whether this request still applies before acting)" : "";
    envelopeLines.push(`sent_at: ${DateTime.formatIso(input.sentAt)}${hint}`);
  }
  if (input.inheritedPolicy === "cleared") envelopeLines.push("inherited_policy: cleared");
  else if (input.inheritedPolicy)
    envelopeLines.push(...renderInheritedPolicyLines(input.inheritedPolicy.entries).lines);
  const envelopeBlock = `<deva_envelope id="${token}">\n${envelopeLines.join("\n")}\n</deva_envelope>`;
  const escapedBody = escapeBoundaryTags(input.text);

  // Genuine human slash/skill commands must stay at offset 0 for provider dispatch while retaining provenance.
  if (input.envelope.origin === "human" && LEADING_HUMAN_COMMAND.test(input.text)) {
    return {
      promptText: `${escapedBody}\n${envelopeBlock}`,
      prefixLength: 0,
    };
  }

  const prefix = `${envelopeBlock}\n<deva_body id="${token}">\n`;
  return {
    promptText: `${prefix}${escapedBody}\n</deva_body>`,
    prefixLength: prefix.length,
  };
}

export function formatTurnMessageWithEnvelope(input: FormatTurnMessageWithEnvelopeInput): string {
  return formatTurnMessageWithEnvelopeDetails(input).promptText;
}

export const PullRequestWatchHealth = Schema.Literals(["healthy", "conflicting", "degraded"]);
export type PullRequestWatchHealth = typeof PullRequestWatchHealth.Type;

export const PullRequestWatchChecksTally = Schema.Struct({
  passed: NonNegativeInt,
  failed: NonNegativeInt,
  pending: NonNegativeInt,
});
export type PullRequestWatchChecksTally = typeof PullRequestWatchChecksTally.Type;

export const PullRequestWatchFailingJob = Schema.Struct({
  name: TrimmedNonEmptyString,
  status: TrimmedNonEmptyString,
  url: Schema.NullOr(TrimmedNonEmptyString),
  required: Schema.optional(Schema.Boolean),
});
export type PullRequestWatchFailingJob = typeof PullRequestWatchFailingJob.Type;

export const PullRequestWatchStatusRecord = Schema.Struct({
  watchKey: TrimmedNonEmptyString,
  projectId: ProjectId,
  host: TrimmedNonEmptyString,
  repository: TrimmedNonEmptyString,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  headSha: Schema.NullOr(TrimmedNonEmptyString),
  prState: TrimmedNonEmptyString,
  mergeableState: Schema.NullOr(TrimmedNonEmptyString),
  rebaseRequired: Schema.Boolean,
  checksDigest: Schema.NullOr(TrimmedNonEmptyString),
  checksState: Schema.NullOr(TrimmedNonEmptyString),
  checksTally: PullRequestWatchChecksTally,
  reviewState: Schema.NullOr(TrimmedNonEmptyString),
  health: PullRequestWatchHealth,
  consecutiveErrors: NonNegativeInt,
  lastError: Schema.NullOr(Schema.String),
  lastErrorCode: Schema.NullOr(TrimmedNonEmptyString),
  lastCheckedAt: Schema.NullOr(IsoDateTime),
  lastWebhookAt: Schema.NullOr(IsoDateTime),
  nextPollAt: Schema.NullOr(IsoDateTime),
  nextRetryAt: Schema.NullOr(IsoDateTime),
  updatedAt: IsoDateTime,
});
export type PullRequestWatchStatusRecord = typeof PullRequestWatchStatusRecord.Type;

export const PullRequestRefreshWatchInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  host: Schema.optional(TrimmedNonEmptyString),
  repository: Schema.optional(TrimmedNonEmptyString),
  number: Schema.optional(PositiveInt),
  projectId: Schema.optional(ProjectId),
});
export type PullRequestRefreshWatchInput = typeof PullRequestRefreshWatchInput.Type;

export const PullRequestRefreshWatchResult = Schema.Struct({
  refreshed: NonNegativeInt,
  watches: Schema.Array(PullRequestWatchStatusRecord),
});
export type PullRequestRefreshWatchResult = typeof PullRequestRefreshWatchResult.Type;

export const OrchestrationBusEventType = Schema.Literals([
  "thread.run_completed",
  "thread.settled",
  "thread.blocked",
  "thread.failed",
  "thread.pr_opened",
  "pr.checks_passed",
  "pr.checks_failed",
  "pr.conflict_detected",
  "pr.head_updated",
  "pr.merged",
  "pr.review_updated",
  "pr.watch_degraded",
  "wait.resolved",
]);
export type OrchestrationBusEventType = typeof OrchestrationBusEventType.Type;

export const WaitResolutionOutcome = Schema.Literals([
  "resolved",
  "timed_out",
  "cancelled",
  "failed",
]);
export type WaitResolutionOutcome = typeof WaitResolutionOutcome.Type;

const OrchestrationBusEventBase = {
  busEventId: TrimmedNonEmptyString,
  occurredAt: IsoDateTime,
  projectId: Schema.optional(ProjectId),
};

export const OrchestrationBusEvent = Schema.Union([
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("thread.run_completed"),
    sourceThreadId: ThreadId,
    runId: RunId,
    status: Schema.Literals(["completed", "interrupted", "cancelled"]),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("thread.settled"),
    sourceThreadId: ThreadId,
    runId: Schema.optional(RunId),
    settledByThreadId: Schema.optional(ThreadId),
    title: Schema.optional(Schema.String),
    settledAt: IsoDateTime,
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("thread.blocked"),
    sourceThreadId: ThreadId,
    requestId: TrimmedNonEmptyString,
    requestKind: TrimmedNonEmptyString,
    summary: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("thread.failed"),
    sourceThreadId: ThreadId,
    runId: RunId,
    reason: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("thread.pr_opened"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    repository: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.checks_passed"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    passedCount: Schema.optional(NonNegativeInt),
    totalCount: Schema.optional(NonNegativeInt),
    requiredOnly: Schema.optional(Schema.Boolean),
    checksDigest: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.checks_failed"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    failedChecks: Schema.Array(TrimmedNonEmptyString),
    failingJobs: Schema.optional(Schema.Array(PullRequestWatchFailingJob)),
    passedCount: Schema.optional(NonNegativeInt),
    pendingCount: Schema.optional(NonNegativeInt),
    totalCount: Schema.optional(NonNegativeInt),
    checksDigest: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.conflict_detected"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    baseBranch: TrimmedNonEmptyString,
    mergeableState: Schema.Literal("conflicting"),
    rebaseRequired: Schema.Boolean,
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.head_updated"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    previousHeadSha: Schema.NullOr(TrimmedNonEmptyString),
    headSha: TrimmedNonEmptyString,
    headBranch: TrimmedNonEmptyString,
    trigger: Schema.Literals(["push", "webhook", "poll"]),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.merged"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    baseBranch: TrimmedNonEmptyString,
    mergeCommitSha: Schema.NullOr(TrimmedNonEmptyString),
    mergedBy: Schema.NullOr(TrimmedNonEmptyString),
    mergedAt: Schema.NullOr(IsoDateTime),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.review_updated"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    reviewDecision: Schema.NullOr(TrimmedNonEmptyString),
    reviewerLogin: Schema.NullOr(TrimmedNonEmptyString),
    reviewState: Schema.NullOr(TrimmedNonEmptyString),
    summary: Schema.NullOr(Schema.String),
    reviewUrl: Schema.NullOr(TrimmedNonEmptyString),
    reviewId: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("pr.watch_degraded"),
    sourceThreadId: ThreadId,
    prKey: TrimmedNonEmptyString,
    number: PositiveInt,
    url: TrimmedNonEmptyString,
    headSha: Schema.NullOr(TrimmedNonEmptyString),
    health: Schema.Literal("degraded"),
    consecutiveErrors: PositiveInt,
    errorCode: Schema.NullOr(TrimmedNonEmptyString),
    lastError: Schema.NullOr(Schema.String),
    nextRetryAt: Schema.NullOr(IsoDateTime),
  }),
  Schema.Struct({
    ...OrchestrationBusEventBase,
    type: Schema.Literal("wait.resolved"),
    sourceThreadId: Schema.optional(ThreadId),
    subscriberThreadId: Schema.optional(ThreadId),
    waitId: TrimmedNonEmptyString,
    resolution: WaitResolutionOutcome,
    summary: Schema.optional(Schema.String),
  }),
]);
export type OrchestrationBusEvent = typeof OrchestrationBusEvent.Type;

export const EventSubscriptionStatus = Schema.Literals(["active", "fired", "cancelled", "expired"]);
export type EventSubscriptionStatus = typeof EventSubscriptionStatus.Type;

export const EventDeliveryStatus = Schema.Literals([
  "pending",
  "dispatched",
  "suppressed",
  "failed",
]);
export type EventDeliveryStatus = typeof EventDeliveryStatus.Type;

export const EventDeliverySuppressionReason = Schema.Literals([
  "broadcast_echo",
  "max_chain_depth",
  "ping_pong_loop",
  "subscriber_unavailable",
  "expired",
]);
export type EventDeliverySuppressionReason = typeof EventDeliverySuppressionReason.Type;

export const EventSubscriptionRecord = Schema.Struct({
  subscriptionId: TrimmedNonEmptyString,
  subscriberThreadId: ThreadId,
  sourceThreadId: Schema.NullOr(ThreadId),
  sourceProjectId: Schema.NullOr(ProjectId),
  eventTypes: Schema.Array(OrchestrationBusEventType),
  oneShot: Schema.Boolean,
  coalesceWindowMs: NonNegativeInt,
  status: EventSubscriptionStatus,
  createdBy: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  expiresAt: Schema.NullOr(IsoDateTime),
});
export type EventSubscriptionRecord = typeof EventSubscriptionRecord.Type;

export const EventDeliveryRecord = Schema.Struct({
  deliveryId: TrimmedNonEmptyString,
  dedupeKey: TrimmedNonEmptyString,
  subscriptionId: Schema.NullOr(TrimmedNonEmptyString),
  subscriberThreadId: ThreadId,
  sourceThreadId: Schema.NullOr(ThreadId),
  eventType: OrchestrationBusEventType,
  busEventId: TrimmedNonEmptyString,
  eventSequence: Schema.NullOr(NonNegativeInt),
  payloadJson: Schema.String,
  status: EventDeliveryStatus,
  batchCommandId: Schema.NullOr(CommandId),
  suppressionReason: Schema.NullOr(EventDeliverySuppressionReason),
  chainDepth: PositiveInt,
  availableAt: IsoDateTime,
  createdAt: IsoDateTime,
  dispatchedAt: Schema.NullOr(IsoDateTime),
});
export type EventDeliveryRecord = typeof EventDeliveryRecord.Type;

export const EventSubscribeInput = Schema.Struct({
  subscriberThreadId: ThreadId,
  sourceThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  sourceProjectId: Schema.optional(Schema.NullOr(ProjectId)),
  eventTypes: Schema.Array(OrchestrationBusEventType).check(Schema.isMinLength(1)),
  oneShot: Schema.optional(Schema.Boolean),
  coalesceWindowMs: Schema.optional(NonNegativeInt),
  createdBy: Schema.optional(TrimmedNonEmptyString),
  expiresAt: Schema.optional(Schema.NullOr(IsoDateTime)),
});
export type EventSubscribeInput = typeof EventSubscribeInput.Type;

export const EventListInput = Schema.Struct({
  subscriberThreadId: Schema.optional(ThreadId),
  sourceThreadId: Schema.optional(ThreadId),
  sourceProjectId: Schema.optional(ProjectId),
  status: Schema.optional(EventSubscriptionStatus),
});
export type EventListInput = typeof EventListInput.Type;

export const EventUnsubscribeInput = Schema.Struct({
  subscriptionId: TrimmedNonEmptyString,
  subscriberThreadId: Schema.optional(ThreadId),
});
export type EventUnsubscribeInput = typeof EventUnsubscribeInput.Type;
