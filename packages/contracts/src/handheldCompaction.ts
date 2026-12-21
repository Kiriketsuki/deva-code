import * as Schema from "effect/Schema";
import {
  NonNegativeInt,
  PositiveInt,
  ProviderThreadId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const HANDHELD_COMPACTION_MAX_ITEMS = 128;
export const HANDHELD_COMPACTION_MAX_SECTIONS = 32;
export const HANDHELD_COMPACTION_MAX_SECTION_ITEMS = 64;
export const HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS = 2_000;
export const HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS = 16_000;
export const HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS = 32_000;
export const HANDHELD_COMPACTION_MAX_ERROR_CHARS = 2_000;
export const HANDHELD_COMPACTION_MIN_THRESHOLD_RATIO = 0.5;
export const HANDHELD_COMPACTION_MAX_THRESHOLD_RATIO = 0.95;
export const DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO = 0.85;

export const HandheldCompactionId = TrimmedNonEmptyString.pipe(
  Schema.brand("HandheldCompactionId"),
);
export type HandheldCompactionId = typeof HandheldCompactionId.Type;

export const HANDHELD_COMPACTION_CHECKLIST_CATEGORIES = [
  "goal",
  "decision",
  "active_work",
  "file",
  "constraint",
  "open_question",
] as const;

export const HandheldCompactionChecklistCategory = Schema.Literals(
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
);
export type HandheldCompactionChecklistCategory = typeof HandheldCompactionChecklistCategory.Type;

export const HandheldCompactionItemSource = Schema.Literals([
  "extracted",
  "manual",
  "reseed_provider",
]);
export type HandheldCompactionItemSource = typeof HandheldCompactionItemSource.Type;

export const HandheldCompactionStatus = Schema.Literals([
  "extracting",
  "paused_for_compaction",
  "reseeding",
  "failed",
]);
export type HandheldCompactionStatus = typeof HandheldCompactionStatus.Type;

export const HandheldCompactionTriggerReason = Schema.Literals(["threshold", "manual"]);
export type HandheldCompactionTriggerReason = typeof HandheldCompactionTriggerReason.Type;

export const HandheldCompactionUsageSource = Schema.Literals([
  "provider_turn",
  "provider_thread",
  "model_window_fallback",
  "unknown",
]);
export type HandheldCompactionUsageSource = typeof HandheldCompactionUsageSource.Type;

export const HandheldCompactionChecklistItem = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  category: HandheldCompactionChecklistCategory,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS)),
  checked: Schema.Boolean,
  pinned: Schema.optionalKey(Schema.Boolean),
  source: HandheldCompactionItemSource,
  providerKey: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
  filePath: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1_024))),
  tokenEstimate: NonNegativeInt,
});
export type HandheldCompactionChecklistItem = typeof HandheldCompactionChecklistItem.Type;

export const ContextReseedSection = Schema.Struct({
  providerKey: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  priority: Schema.Int,
  markdown: Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS)),
  items: Schema.optionalKey(
    Schema.Array(HandheldCompactionChecklistItem).check(
      Schema.isMaxLength(HANDHELD_COMPACTION_MAX_SECTION_ITEMS),
    ),
  ),
  included: Schema.Boolean,
  required: Schema.optionalKey(Schema.Boolean),
  tokenEstimate: NonNegativeInt,
});
export type ContextReseedSection = typeof ContextReseedSection.Type;

export const HandheldCompactionUsageSnapshot = Schema.Struct({
  usedTokens: NonNegativeInt,
  maxTokens: Schema.NullOr(NonNegativeInt),
  autoCompactThreshold: Schema.NullOr(NonNegativeInt),
  triggerThresholdTokens: Schema.NullOr(NonNegativeInt),
  source: HandheldCompactionUsageSource,
});
export type HandheldCompactionUsageSnapshot = typeof HandheldCompactionUsageSnapshot.Type;

export const HandheldCompactionSession = Schema.Struct({
  id: HandheldCompactionId,
  threadId: ThreadId,
  providerThreadId: Schema.NullOr(ProviderThreadId),
  status: HandheldCompactionStatus,
  triggerReason: HandheldCompactionTriggerReason,
  awayModePaused: Schema.Boolean,
  usage: HandheldCompactionUsageSnapshot,
  items: Schema.Array(HandheldCompactionChecklistItem).check(
    Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ITEMS),
  ),
  sections: Schema.Array(ContextReseedSection).check(
    Schema.isMaxLength(HANDHELD_COMPACTION_MAX_SECTIONS),
  ),
  userNotes: Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
  estimatedReseedTokens: NonNegativeInt,
  extractionError: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ERROR_CHARS)),
  ),
  reseedRunId: Schema.NullOr(RunId),
  reseedError: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ERROR_CHARS)),
  ),
  createdAt: Schema.DateTimeUtcFromString,
  updatedAt: Schema.DateTimeUtcFromString,
});
export type HandheldCompactionSession = typeof HandheldCompactionSession.Type;

export const HandheldCompactionErrorCode = Schema.Literals([
  "thread_not_found",
  "session_not_found",
  "invalid_state",
  "conflict",
  "dispatch_failed",
  "persistence_error",
  "extraction_failed",
]);
export type HandheldCompactionErrorCode = typeof HandheldCompactionErrorCode.Type;

export class HandheldCompactionError extends Schema.TaggedError<HandheldCompactionError>()(
  "HandheldCompactionError",
  {
    code: HandheldCompactionErrorCode,
    threadId: ThreadId,
    status: Schema.optionalKey(HandheldCompactionStatus),
    detail: Schema.optionalKey(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.detail !== undefined && this.detail.length > 0) {
      return this.detail;
    }
    switch (this.code) {
      case "thread_not_found":
        return `Thread ${this.threadId} was not found or is not active.`;
      case "session_not_found":
        return `No active handheld compaction session exists for thread ${this.threadId}.`;
      case "invalid_state":
        return this.status === undefined
          ? `Handheld compaction action is not allowed in the current state for thread ${this.threadId}.`
          : `Handheld compaction action is not allowed while thread ${this.threadId} is in state ${this.status}.`;
      case "conflict":
        return `Handheld compaction session for thread ${this.threadId} changed concurrently. Reload and try again.`;
      case "dispatch_failed":
        return `Failed to start fresh reseed run for thread ${this.threadId}. Your curated checklist was preserved.`;
      case "persistence_error":
        return `Failed to read or save handheld compaction state for thread ${this.threadId}.`;
      case "extraction_failed":
        return `Failed to extract handoff checklist for thread ${this.threadId}.`;
    }
  }
}

export const HandheldCompactionGetInput = Schema.Struct({
  threadId: ThreadId,
});
export type HandheldCompactionGetInput = typeof HandheldCompactionGetInput.Type;

export const HandheldCompactionGetResult = Schema.NullOr(HandheldCompactionSession);
export type HandheldCompactionGetResult = typeof HandheldCompactionGetResult.Type;

export const HandheldCompactionSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type HandheldCompactionSubscribeInput = typeof HandheldCompactionSubscribeInput.Type;

export const HandheldCompactionStartInput = Schema.Struct({
  threadId: ThreadId,
  triggerReason: Schema.optionalKey(HandheldCompactionTriggerReason),
});
export type HandheldCompactionStartInput = typeof HandheldCompactionStartInput.Type;

export const HandheldCompactionRetryExtractInput = Schema.Struct({
  threadId: ThreadId,
  pauseId: Schema.optionalKey(HandheldCompactionId),
});
export type HandheldCompactionRetryExtractInput = typeof HandheldCompactionRetryExtractInput.Type;

export const HandheldCompactionMutation = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("toggleItem"),
    itemId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    checked: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("setAllChecked"),
    checked: Schema.Boolean,
    category: Schema.optionalKey(HandheldCompactionChecklistCategory),
  }),
  Schema.Struct({
    type: Schema.Literal("editItem"),
    itemId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    text: Schema.optionalKey(
      TrimmedNonEmptyString.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS)),
    ),
    category: Schema.optionalKey(HandheldCompactionChecklistCategory),
    pinned: Schema.optionalKey(Schema.Boolean),
    filePath: Schema.optionalKey(
      Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(1_024))),
    ),
  }),
  Schema.Struct({
    type: Schema.Literal("addItem"),
    category: HandheldCompactionChecklistCategory,
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS)),
    filePath: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(1_024))),
    pinned: Schema.optionalKey(Schema.Boolean),
    checked: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("removeItem"),
    itemId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    type: Schema.Literal("toggleSection"),
    providerKey: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    included: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("setUserNotes"),
    userNotes: Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
  }),
]);
export type HandheldCompactionMutation = typeof HandheldCompactionMutation.Type;

export const HandheldCompactionMutateInput = Schema.Struct({
  threadId: ThreadId,
  pauseId: Schema.optionalKey(HandheldCompactionId),
  expectedUpdatedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
  mutation: HandheldCompactionMutation,
});
export type HandheldCompactionMutateInput = typeof HandheldCompactionMutateInput.Type;

export const HandheldCompactionConfirmReseedInput = Schema.Struct({
  threadId: ThreadId,
  pauseId: Schema.optionalKey(HandheldCompactionId),
  followUpPrompt: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
  ),
  userNotes: Schema.optional(
    Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
  ),
});
export type HandheldCompactionConfirmReseedInput = typeof HandheldCompactionConfirmReseedInput.Type;

export const HandheldCompactionCancelInput = Schema.Struct({
  threadId: ThreadId,
  pauseId: Schema.optionalKey(HandheldCompactionId),
  resumeQueuedRuns: Schema.optionalKey(Schema.Boolean),
});
export type HandheldCompactionCancelInput = typeof HandheldCompactionCancelInput.Type;

export const HandheldCompactionCancelResult = Schema.Struct({
  threadId: ThreadId,
  cancelled: Schema.Boolean,
  resumedQueuedRuns: Schema.Boolean,
});
export type HandheldCompactionCancelResult = typeof HandheldCompactionCancelResult.Type;

export interface HandheldCompactionProviderCapability {
  readonly usageEventChannel: "provider_turn" | "provider_thread";
  readonly reportsNativeThreshold: boolean;
  readonly clearStrategy: "fresh_context";
  readonly reseedStrategy: "opening_prompt" | "inject_history_or_opening_prompt";
  readonly quoteSlashCommands: boolean;
  readonly supportsManualTrigger: boolean;
  readonly supportsAutoThresholdTrigger: boolean;
}

export const HANDHELD_COMPACTION_PROVIDER_CAPABILITIES = {
  claudeAgent: {
    usageEventChannel: "provider_turn",
    reportsNativeThreshold: true,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: false,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  codex: {
    usageEventChannel: "provider_turn",
    reportsNativeThreshold: true,
    clearStrategy: "fresh_context",
    reseedStrategy: "inject_history_or_opening_prompt",
    quoteSlashCommands: false,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  antigravity: {
    usageEventChannel: "provider_thread",
    reportsNativeThreshold: true,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: true,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  opencode: {
    usageEventChannel: "provider_turn",
    reportsNativeThreshold: true,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: false,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  pi: {
    usageEventChannel: "provider_turn",
    reportsNativeThreshold: true,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: false,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  deepseekHarness: {
    usageEventChannel: "provider_thread",
    reportsNativeThreshold: false,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: true,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
  acpRegistry: {
    usageEventChannel: "provider_thread",
    reportsNativeThreshold: false,
    clearStrategy: "fresh_context",
    reseedStrategy: "opening_prompt",
    quoteSlashCommands: true,
    supportsManualTrigger: true,
    supportsAutoThresholdTrigger: true,
  },
} as const satisfies Readonly<Record<string, HandheldCompactionProviderCapability>>;

const DEFAULT_PROVIDER_CAPABILITY: HandheldCompactionProviderCapability = {
  usageEventChannel: "provider_turn",
  reportsNativeThreshold: false,
  clearStrategy: "fresh_context",
  reseedStrategy: "opening_prompt",
  quoteSlashCommands: true,
  supportsManualTrigger: true,
  supportsAutoThresholdTrigger: false,
};

export function getHandheldCompactionProviderCapability(
  driverKind: string,
): HandheldCompactionProviderCapability {
  return Object.hasOwn(HANDHELD_COMPACTION_PROVIDER_CAPABILITIES, driverKind)
    ? HANDHELD_COMPACTION_PROVIDER_CAPABILITIES[
        driverKind as keyof typeof HANDHELD_COMPACTION_PROVIDER_CAPABILITIES
      ]
    : DEFAULT_PROVIDER_CAPABILITY;
}

/** Portable UTF-8 byte count so contracts stay free of Node-only `Buffer` globals. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Estimates token count as ceil(UTF-8 bytes / 4). */
export function estimateHandheldTokenCount(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(utf8ByteLength(text) / 4);
}

/** Sums token estimates for checked checklist items, included reseed sections, and non-empty user notes. */
export function estimateReseedSessionTokens(
  items: ReadonlyArray<Pick<HandheldCompactionChecklistItem, "checked" | "tokenEstimate">>,
  sections: ReadonlyArray<Pick<ContextReseedSection, "included" | "tokenEstimate">>,
  userNotes: string,
): number {
  let total = 0;
  for (const item of items) {
    if (item.checked) total += item.tokenEstimate;
  }
  for (const section of sections) {
    if (section.included) total += section.tokenEstimate;
  }
  if (userNotes.trim().length > 0) {
    total += estimateHandheldTokenCount(userNotes);
  }
  return total;
}

/**
 * Where a provider compacts by itself, as `model-manifest.json` declares it per driver or model.
 * Fields combine in this order: `thresholdTokens`, then `ratio` or `blockingRatio`, then
 * `reserveTokens` with `highWindowCapTokens`.
 */
export const HandheldCompactionAutoCompactPolicy = Schema.Struct({
  thresholdTokens: Schema.optionalKey(PositiveInt),
  ratio: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  blockingRatio: Schema.optionalKey(
    Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  ),
  reserveTokens: Schema.optionalKey(NonNegativeInt),
  highWindowCapTokens: Schema.optionalKey(PositiveInt),
});
export type HandheldCompactionAutoCompactPolicy = typeof HandheldCompactionAutoCompactPolicy.Type;

/** Used only when neither the provider nor the manifest names a threshold for the driver. */
const DRIVER_FALLBACK_POLICIES: Readonly<Record<string, HandheldCompactionAutoCompactPolicy>> = {
  codex: { ratio: 0.65, blockingRatio: 0.9 },
  antigravity: { thresholdTokens: 256_000 },
  claudeAgent: { reserveTokens: 33_000, highWindowCapTokens: 400_000 },
  opencode: { reserveTokens: 20_000 },
  deepseekHarness: { ratio: 0.8 },
  pi: { reserveTokens: 16_384 },
};

const isPositiveFinite = (value: number | null | undefined): value is number =>
  value != null && Number.isFinite(value) && value > 0;

const clampToWindow = (tokens: number, maxTokens: number | null | undefined): number =>
  isPositiveFinite(maxTokens) ? Math.min(tokens, maxTokens) : tokens;

function applyAutoCompactPolicy(
  policy: HandheldCompactionAutoCompactPolicy,
  maxTokens: number | null | undefined,
  asyncCompaction: boolean,
): number | null {
  if (policy.thresholdTokens !== undefined) {
    return Math.max(1, Math.floor(clampToWindow(policy.thresholdTokens, maxTokens)));
  }
  if (!isPositiveFinite(maxTokens)) return null;
  const ratio = asyncCompaction
    ? (policy.ratio ?? policy.blockingRatio)
    : (policy.blockingRatio ?? policy.ratio);
  if (ratio !== undefined) return Math.max(1, Math.floor(maxTokens * ratio));
  if (policy.reserveTokens !== undefined) {
    const window =
      policy.highWindowCapTokens === undefined
        ? maxTokens
        : Math.min(maxTokens, policy.highWindowCapTokens);
    return Math.max(1, Math.floor(window - policy.reserveTokens));
  }
  return null;
}

/**
 * Tier 1 is a live provider threshold, tier 2 the manifest policy, tier 3 a driver fallback.
 * Returns null when no tier names a threshold, so callers use the raw window.
 */
export function resolveEffectiveAutoCompactThreshold(input: {
  readonly driverKind: string;
  readonly maxTokens?: number | null | undefined;
  readonly reportedAutoCompactThreshold?: number | null | undefined;
  readonly policy?: HandheldCompactionAutoCompactPolicy | undefined;
  /**
   * Codex only. Defaults to false because handheld compaction runs Codex with blocking
   * compaction (`features.async_compaction` off). Pass true only when async compaction is on.
   */
  readonly asyncCompaction?: boolean | undefined;
}): number | null {
  if (isPositiveFinite(input.reportedAutoCompactThreshold)) {
    return Math.max(
      1,
      Math.floor(clampToWindow(input.reportedAutoCompactThreshold, input.maxTokens)),
    );
  }
  const asyncCompaction = input.asyncCompaction ?? false;
  if (input.policy !== undefined) {
    const fromPolicy = applyAutoCompactPolicy(input.policy, input.maxTokens, asyncCompaction);
    if (fromPolicy !== null) return fromPolicy;
  }
  if (input.driverKind === "acpRegistry") {
    return isPositiveFinite(input.maxTokens) ? Math.floor(input.maxTokens) : null;
  }
  const fallback = Object.hasOwn(DRIVER_FALLBACK_POLICIES, input.driverKind)
    ? DRIVER_FALLBACK_POLICIES[input.driverKind]
    : undefined;
  return fallback === undefined
    ? null
    : applyAutoCompactPolicy(fallback, input.maxTokens, asyncCompaction);
}

/** Computes the pre-compaction trigger threshold from `autoCompactThreshold` when known, else `maxTokens`. */
export function computeHandheldTriggerThreshold(
  usage: {
    readonly autoCompactThreshold?: number | null | undefined;
    readonly maxTokens?: number | null | undefined;
  },
  ratio: number,
): number | null {
  if (!Number.isFinite(ratio) || ratio <= 0) return null;
  const base =
    usage.autoCompactThreshold != null &&
    Number.isFinite(usage.autoCompactThreshold) &&
    usage.autoCompactThreshold > 0
      ? usage.autoCompactThreshold
      : usage.maxTokens != null && Number.isFinite(usage.maxTokens) && usage.maxTokens > 0
        ? usage.maxTokens
        : null;
  if (base === null) return null;
  return Math.max(1, Math.round(base * ratio));
}
