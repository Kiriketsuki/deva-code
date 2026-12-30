import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import {
  ForwardCompatibleMergeBlockCauses,
  ForwardCompatibleNullableMergeBlockCauseCode,
} from "./mergeBlockCauses.ts";

export const CoordinatorWaitId = TrimmedNonEmptyString.pipe(Schema.brand("CoordinatorWaitId"));
export type CoordinatorWaitId = typeof CoordinatorWaitId.Type;

export const CoordinatorNeedsYouId = TrimmedNonEmptyString.pipe(
  Schema.brand("CoordinatorNeedsYouId"),
);
export type CoordinatorNeedsYouId = typeof CoordinatorNeedsYouId.Type;

export const CoordinatorDecisionId = TrimmedNonEmptyString.pipe(
  Schema.brand("CoordinatorDecisionId"),
);
export type CoordinatorDecisionId = typeof CoordinatorDecisionId.Type;

export const CoordinatorWaitKind = Schema.Literals(["thread", "pr", "external", "event"]);
export type CoordinatorWaitKind = typeof CoordinatorWaitKind.Type;

export const CoordinatorWaitStatus = Schema.Literals(["open", "resolved", "cancelled"]);
export type CoordinatorWaitStatus = typeof CoordinatorWaitStatus.Type;

export const CoordinatorNeedsYouCategory = Schema.Literals([
  "ui",
  "architecture",
  "product",
  "risk",
  "other",
]);
export type CoordinatorNeedsYouCategory = typeof CoordinatorNeedsYouCategory.Type;

export const CoordinatorNeedsYouPriority = Schema.Literals(["low", "normal", "high", "urgent"]);
export type CoordinatorNeedsYouPriority = typeof CoordinatorNeedsYouPriority.Type;

export const CoordinatorNeedsYouStatus = Schema.Literals(["open", "resolved", "dismissed"]);
export type CoordinatorNeedsYouStatus = typeof CoordinatorNeedsYouStatus.Type;

export const CoordinatorDecisionActor = Schema.Literals(["agent", "user"]);
export type CoordinatorDecisionActor = typeof CoordinatorDecisionActor.Type;

export const CoordinatorDecisionStatus = Schema.Literals(["active", "overridden"]);
export type CoordinatorDecisionStatus = typeof CoordinatorDecisionStatus.Type;

export const CoordinatorSteerStatus = Schema.Literals([
  "none",
  "pending",
  "sent",
  "skipped",
  "failed",
]);
export type CoordinatorSteerStatus = typeof CoordinatorSteerStatus.Type;

export const CoordinatorSteerDelivery = Schema.Literals([
  "started",
  "queued",
  "steered",
  "restarted",
]);
export type CoordinatorSteerDelivery = typeof CoordinatorSteerDelivery.Type;

export const COORDINATOR_VISUAL_DIFF_MAX_LENGTH = 65_536;

export const CoordinatorVisualHtmlArtifact = Schema.Struct({
  kind: Schema.Literal("html"),
  attachmentId: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  height: Schema.Number,
  heights: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.Int, Schema.Int]))),
});
export type CoordinatorVisualHtmlArtifact = typeof CoordinatorVisualHtmlArtifact.Type;

export const CoordinatorVisualImageArtifact = Schema.Struct({
  kind: Schema.Literal("image"),
  attachmentId: TrimmedNonEmptyString,
  mimeType: TrimmedNonEmptyString,
  caption: Schema.optionalKey(Schema.String),
  alt: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
});
export type CoordinatorVisualImageArtifact = typeof CoordinatorVisualImageArtifact.Type;

export const CoordinatorVisualDiffArtifact = Schema.Struct({
  kind: Schema.Literal("diff"),
  title: Schema.optionalKey(TrimmedNonEmptyString),
  filePath: Schema.optionalKey(TrimmedNonEmptyString),
  language: Schema.optionalKey(TrimmedNonEmptyString),
  beforeLabel: Schema.optionalKey(TrimmedNonEmptyString),
  afterLabel: Schema.optionalKey(TrimmedNonEmptyString),
  diff: Schema.String.check(Schema.isMaxLength(COORDINATOR_VISUAL_DIFF_MAX_LENGTH)),
});
export type CoordinatorVisualDiffArtifact = typeof CoordinatorVisualDiffArtifact.Type;

export const CoordinatorVisualArtifact = Schema.Union([
  CoordinatorVisualHtmlArtifact,
  CoordinatorVisualImageArtifact,
  CoordinatorVisualDiffArtifact,
]);
export type CoordinatorVisualArtifact = typeof CoordinatorVisualArtifact.Type;

export const CoordinatorWaitItem = Schema.Struct({
  id: CoordinatorWaitId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  label: TrimmedNonEmptyString,
  kind: CoordinatorWaitKind,
  targetKey: TrimmedNonEmptyString,
  targetThreadId: Schema.NullOr(ThreadId),
  targetUrl: Schema.NullOr(TrimmedNonEmptyString),
  summary: Schema.NullOr(Schema.String),
  status: CoordinatorWaitStatus,
  wakeOnResolve: Schema.Boolean,
  resolutionSummary: Schema.NullOr(Schema.String),
  resolvedByEventId: Schema.NullOr(TrimmedNonEmptyString),
  wakeStatus: CoordinatorSteerStatus,
  wakeError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type CoordinatorWaitItem = typeof CoordinatorWaitItem.Type;

export const CoordinatorNeedsYouOptionTone = Schema.Literals(["default", "primary", "danger"]);
export type CoordinatorNeedsYouOptionTone = typeof CoordinatorNeedsYouOptionTone.Type;

export const CoordinatorNeedsYouOption = Schema.Struct({
  image: Schema.optionalKey(CoordinatorVisualImageArtifact),
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  tone: Schema.optionalKey(CoordinatorNeedsYouOptionTone),
});
export type CoordinatorNeedsYouOption = typeof CoordinatorNeedsYouOption.Type;

const NeedsYouOptions = Schema.Array(CoordinatorNeedsYouOption).annotate({ identifier: "Options" });

export const CoordinatorNeedsYouQuestion = Schema.Struct({
  image: Schema.optionalKey(CoordinatorVisualImageArtifact),
  id: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  options: NeedsYouOptions,
  multiSelect: Schema.optionalKey(Schema.Boolean),
  allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorNeedsYouQuestion = typeof CoordinatorNeedsYouQuestion.Type;

export const CoordinatorNeedsYouAnswer = Schema.Struct({
  questionId: TrimmedNonEmptyString,
  optionIds: Schema.Array(TrimmedNonEmptyString),
  customText: Schema.optionalKey(Schema.String),
});
export type CoordinatorNeedsYouAnswer = typeof CoordinatorNeedsYouAnswer.Type;

export const CoordinatorNeedsYouMergeApproval = Schema.Struct({
  approvalId: TrimmedNonEmptyString,
  prUrl: TrimmedNonEmptyString,
  repository: TrimmedNonEmptyString,
  prNumber: NonNegativeInt,
  prTitle: Schema.String,
  baseRef: TrimmedNonEmptyString,
  headSha: TrimmedNonEmptyString,
  changedLines: Schema.optionalKey(NonNegativeInt),
  checksPassed: Schema.optionalKey(NonNegativeInt),
  checksTotal: Schema.optionalKey(NonNegativeInt),
  reasons: Schema.Array(Schema.String),
  /** Older clients drop unknown codes during decode, so never pair causes and reasons by index. */
  causes: Schema.optionalKey(ForwardCompatibleMergeBlockCauses),
  lastError: Schema.NullOr(Schema.String),
  lastErrorCode: Schema.optionalKey(ForwardCompatibleNullableMergeBlockCauseCode),
});
export type CoordinatorNeedsYouMergeApproval = typeof CoordinatorNeedsYouMergeApproval.Type;

const ConstitutionTextChange = Schema.Struct({ before: Schema.String, after: Schema.String });

/** A helper's proposal for the two texts of one thread. Only a changed text is present. */
export const CoordinatorNeedsYouConstitutionProposal = Schema.Struct({
  targetThreadId: ThreadId,
  targetTitle: Schema.String,
  baseRevision: NonNegativeInt,
  promptSnapshot: Schema.optionalKey(ConstitutionTextChange),
  threadDoc: Schema.optionalKey(ConstitutionTextChange),
});
export type CoordinatorNeedsYouConstitutionProposal =
  typeof CoordinatorNeedsYouConstitutionProposal.Type;

/** `chosenOptionId` of a proposal card. Only the server sets `outdated` and `ended`. */
export const CONSTITUTION_PROPOSAL_OPTION = {
  apply: "apply",
  change: "change",
  discard: "discard",
  outdated: "outdated",
  ended: "ended",
} as const;

export const CoordinatorCardLink = Schema.Struct({
  kind: Schema.Literals(["pr", "issue", "file", "thread"]),
  target: TrimmedNonEmptyString,
});
export type CoordinatorCardLink = typeof CoordinatorCardLink.Type;

export const MAX_CARD_LINKS = 4;

// The caller supplies only a destination. Clients show its address and supply the environment.
export function cardLinkLabel({ kind, target }: CoordinatorCardLink): string | null {
  if (!target || target.length > 256 || /[\p{Cc}\p{Cf}]/u.test(target)) return null;
  switch (kind) {
    case "thread":
      return /^[\w-][\w.:-]*$/.test(target) ? target : null;
    case "file":
      return !target.startsWith("~") &&
        target
          .split("/")
          .every((part) => part && part === part.trim() && !/[:\\%?#]|[.]$/.test(part))
        ? target
        : null;
    case "pr":
    case "issue":
      if (!/^https:\/\/[a-z0-9.-]+\/[^\s\\]+$/i.test(target)) return null;
      try {
        const url = new URL(target);
        const github = /^\/([\w.-]+\/[\w.-]+)\/(?:pull|issues)\/(\d+)\/?$/.exec(url.pathname);
        if (url.hostname === "github.com" && github) return github[1] + "#" + github[2];
        return url.hostname + url.pathname;
      } catch {
        return null;
      }
    default:
      return null;
  }
}

export const CoordinatorNeedsYouItem = Schema.Struct({
  id: CoordinatorNeedsYouId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  category: CoordinatorNeedsYouCategory,
  priority: CoordinatorNeedsYouPriority,
  options: NeedsYouOptions,
  links: Schema.optionalKey(ForwardCompatibleArray(CoordinatorCardLink)),
  questions: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouQuestion)),
  dedupeKey: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  revision: Schema.optionalKey(PositiveInt),
  answers: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouAnswer)),
  allowCustomAnswer: Schema.Boolean,
  defaultTaken: Schema.NullOr(Schema.String),
  visualArtifact: Schema.NullOr(CoordinatorVisualArtifact),
  mergeApproval: Schema.optionalKey(CoordinatorNeedsYouMergeApproval),
  /** `options` stays empty, so a client that cannot show the change offers no Apply. */
  constitutionProposal: Schema.optionalKey(CoordinatorNeedsYouConstitutionProposal),
  status: CoordinatorNeedsYouStatus,
  chosenOptionId: Schema.NullOr(TrimmedNonEmptyString),
  humanNote: Schema.NullOr(Schema.String),
  steerStatus: CoordinatorSteerStatus,
  steerDelivery: Schema.NullOr(CoordinatorSteerDelivery),
  steerRunId: Schema.NullOr(RunId),
  steerError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
export type CoordinatorNeedsYouItem = typeof CoordinatorNeedsYouItem.Type;

export function needsYouQuestions(
  item: CoordinatorNeedsYouItem,
): readonly CoordinatorNeedsYouQuestion[] {
  return (
    item.questions ?? [
      {
        id: item.id,
        prompt: item.title,
        options: item.options,
        allowCustomAnswer: item.allowCustomAnswer,
      },
    ]
  );
}

export const CoordinatorDecisionItem = Schema.Struct({
  id: CoordinatorDecisionId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  sourceNeedsYouId: Schema.NullOr(CoordinatorNeedsYouId),
  actor: CoordinatorDecisionActor,
  category: CoordinatorNeedsYouCategory,
  title: TrimmedNonEmptyString,
  chosenOption: TrimmedNonEmptyString,
  rationale: Schema.String,
  alternatives: Schema.Array(Schema.String),
  reversible: Schema.Boolean,
  visualArtifact: Schema.NullOr(CoordinatorVisualArtifact),
  status: CoordinatorDecisionStatus,
  version: PositiveInt,
  overrideChoice: Schema.NullOr(TrimmedNonEmptyString),
  overrideNote: Schema.NullOr(Schema.String),
  overriddenAt: Schema.NullOr(IsoDateTime),
  steerStatus: CoordinatorSteerStatus,
  steerDelivery: Schema.NullOr(CoordinatorSteerDelivery),
  steerRunId: Schema.NullOr(RunId),
  steerError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type CoordinatorDecisionItem = typeof CoordinatorDecisionItem.Type;

export const CoordinatorQueueCounts = Schema.Struct({
  openNeedsYou: NonNegativeInt,
  openWaits: NonNegativeInt,
  activeDecisions: NonNegativeInt,
});
export type CoordinatorQueueCounts = typeof CoordinatorQueueCounts.Type;

export const CoordinatorQueueSnapshot = Schema.Struct({
  sequence: NonNegativeInt,
  counts: CoordinatorQueueCounts,
  waits: ForwardCompatibleArray(CoordinatorWaitItem),
  needsYou: ForwardCompatibleArray(CoordinatorNeedsYouItem),
  decisions: ForwardCompatibleArray(CoordinatorDecisionItem),
});
export type CoordinatorQueueSnapshot = typeof CoordinatorQueueSnapshot.Type;

export const CoordinatorQueuesQueryInput = Schema.Struct({
  threadId: Schema.optionalKey(ThreadId),
  includeResolved: Schema.optionalKey(Schema.Boolean),
  /** Also return source cards with images or links for active decisions, without the rest of the history. */
  includeDecisionImages: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorQueuesQueryInput = typeof CoordinatorQueuesQueryInput.Type;

export const CoordinatorQueuesResolveNeedsYouInput = Schema.Struct({
  id: CoordinatorNeedsYouId,
  chosenOptionId: Schema.optionalKey(TrimmedNonEmptyString),
  humanNote: Schema.optionalKey(Schema.String),
  steerThread: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorQueuesResolveNeedsYouInput =
  typeof CoordinatorQueuesResolveNeedsYouInput.Type;

export const CoordinatorQueuesResolveNeedsYouResult = Schema.Struct({
  item: CoordinatorNeedsYouItem,
  decision: CoordinatorDecisionItem,
});
export type CoordinatorQueuesResolveNeedsYouResult =
  typeof CoordinatorQueuesResolveNeedsYouResult.Type;

export const CoordinatorQueuesAnswerNeedsYouBatchInput = Schema.Struct({
  threadId: ThreadId,
  items: Schema.Array(
    Schema.Struct({
      id: CoordinatorNeedsYouId,
      expectedRevision: Schema.optionalKey(PositiveInt),
      answers: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouAnswer)),
      chosenOptionId: Schema.optionalKey(TrimmedNonEmptyString),
      humanNote: Schema.optionalKey(Schema.String),
    }),
  ),
  steerThread: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorQueuesAnswerNeedsYouBatchInput =
  typeof CoordinatorQueuesAnswerNeedsYouBatchInput.Type;

export const CoordinatorQueuesAnswerNeedsYouBatchResult = Schema.Struct({
  items: Schema.Array(CoordinatorNeedsYouItem),
  decisions: Schema.Array(CoordinatorDecisionItem),
});
export type CoordinatorQueuesAnswerNeedsYouBatchResult =
  typeof CoordinatorQueuesAnswerNeedsYouBatchResult.Type;

export const CoordinatorQueuesDismissNeedsYouInput = Schema.Struct({
  id: CoordinatorNeedsYouId,
  humanNote: Schema.optionalKey(Schema.String),
});
export type CoordinatorQueuesDismissNeedsYouInput =
  typeof CoordinatorQueuesDismissNeedsYouInput.Type;

export const CoordinatorQueuesDismissNeedsYouResult = Schema.Struct({
  item: CoordinatorNeedsYouItem,
});
export type CoordinatorQueuesDismissNeedsYouResult =
  typeof CoordinatorQueuesDismissNeedsYouResult.Type;

export const CoordinatorQueuesOverrideDecisionInput = Schema.Struct({
  id: CoordinatorDecisionId,
  expectedVersion: Schema.optionalKey(PositiveInt),
  overrideChoice: TrimmedNonEmptyString,
  overrideNote: Schema.optionalKey(Schema.String),
  steerThread: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorQueuesOverrideDecisionInput =
  typeof CoordinatorQueuesOverrideDecisionInput.Type;

export const CoordinatorQueuesOverrideDecisionResult = Schema.Struct({
  decision: CoordinatorDecisionItem,
});
export type CoordinatorQueuesOverrideDecisionResult =
  typeof CoordinatorQueuesOverrideDecisionResult.Type;

export const CoordinatorQueuesResolveWaitInput = Schema.Struct({
  id: CoordinatorWaitId,
  status: Schema.optionalKey(Schema.Literals(["resolved", "cancelled"])),
  resolutionSummary: Schema.optionalKey(Schema.String),
  wakeOwner: Schema.optionalKey(Schema.Boolean),
});
export type CoordinatorQueuesResolveWaitInput = typeof CoordinatorQueuesResolveWaitInput.Type;

export const CoordinatorQueuesResolveWaitResult = Schema.Struct({
  wait: CoordinatorWaitItem,
});
export type CoordinatorQueuesResolveWaitResult = typeof CoordinatorQueuesResolveWaitResult.Type;

export const CoordinatorQueuesRetrySteerInput = Schema.Union([
  Schema.Struct({
    targetKind: Schema.Literal("needs_you"),
    id: CoordinatorNeedsYouId,
  }),
  Schema.Struct({
    targetKind: Schema.Literal("decision"),
    id: CoordinatorDecisionId,
  }),
  Schema.Struct({
    targetKind: Schema.Literal("wait"),
    id: CoordinatorWaitId,
  }),
]);
export type CoordinatorQueuesRetrySteerInput = typeof CoordinatorQueuesRetrySteerInput.Type;

export const CoordinatorQueuesRetrySteerResult = Schema.Union([
  Schema.Struct({
    targetKind: Schema.Literal("needs_you"),
    item: CoordinatorNeedsYouItem,
  }),
  Schema.Struct({
    targetKind: Schema.Literal("decision"),
    decision: CoordinatorDecisionItem,
  }),
  Schema.Struct({
    targetKind: Schema.Literal("wait"),
    wait: CoordinatorWaitItem,
  }),
]);
export type CoordinatorQueuesRetrySteerResult = typeof CoordinatorQueuesRetrySteerResult.Type;

export const CoordinatorExternalEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("thread.settled"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: ThreadId,
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.run_settled"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    threadId: ThreadId,
    runId: RunId,
    status: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("pr.merged"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    prKey: TrimmedNonEmptyString,
    url: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("pr.closed"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    prKey: TrimmedNonEmptyString,
    url: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("pr.checks_completed"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    prKey: TrimmedNonEmptyString,
    url: Schema.optionalKey(TrimmedNonEmptyString),
    conclusion: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("workflow.run_ended"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    workflowRunId: TrimmedNonEmptyString,
    status: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("custom.event"),
    eventId: Schema.optionalKey(TrimmedNonEmptyString),
    kind: Schema.optionalKey(CoordinatorWaitKind),
    targetKey: TrimmedNonEmptyString,
    summary: Schema.optionalKey(Schema.String),
  }),
]);
export type CoordinatorExternalEvent = typeof CoordinatorExternalEvent.Type;

export class CoordinatorQueueNotFoundError extends Schema.TaggedError<CoordinatorQueueNotFoundError>()(
  "CoordinatorQueueNotFoundError",
  {
    entity: Schema.Literals(["wait", "needs_you", "decision", "thread"]),
    id: Schema.String,
  },
) {
  override get message(): string {
    return `Coordinator ${this.entity.replace("_", " ")} '${this.id}' was not found.`;
  }
}

export class CoordinatorQueueConflictError extends Schema.TaggedError<CoordinatorQueueConflictError>()(
  "CoordinatorQueueConflictError",
  {
    entity: Schema.Literals(["wait", "needs_you", "decision"]),
    id: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return `Coordinator ${this.entity.replace("_", " ")} '${this.id}' conflict: ${this.reason}`;
  }
}

export class CoordinatorQueueValidationError extends Schema.TaggedError<CoordinatorQueueValidationError>()(
  "CoordinatorQueueValidationError",
  {
    field: Schema.optionalKey(Schema.String),
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.field === undefined ? this.reason : `${this.field}: ${this.reason}`;
  }
}

export class CoordinatorQueuePersistenceError extends Schema.TaggedError<CoordinatorQueuePersistenceError>()(
  "CoordinatorQueuePersistenceError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Coordinator queue persistence failed during ${this.operation}.`;
  }
}

export const CoordinatorQueueError = Schema.Union([
  CoordinatorQueueNotFoundError,
  CoordinatorQueueConflictError,
  CoordinatorQueueValidationError,
  CoordinatorQueuePersistenceError,
]);
export type CoordinatorQueueError = typeof CoordinatorQueueError.Type;
