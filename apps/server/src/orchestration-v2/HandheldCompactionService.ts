import {
  CommandId,
  DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
  HANDHELD_COMPACTION_MAX_ERROR_CHARS,
  HANDHELD_COMPACTION_MAX_ITEMS,
  HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS,
  HandheldCompactionChecklistCategory,
  HandheldCompactionError,
  HandheldCompactionId,
  MessageId,
  computeHandheldTriggerThreshold,
  estimateHandheldTokenCount,
  estimateReseedSessionTokens,
  isCompactionCommandMessage,
  resolveEffectiveAutoCompactThreshold,
  type HandheldCompactionCancelInput,
  type HandheldCompactionCancelResult,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionConfirmReseedInput,
  type HandheldCompactionMutateInput,
  type HandheldCompactionRetryExtractInput,
  type HandheldCompactionSession,
  type HandheldCompactionStartInput,
  type HandheldCompactionTriggerReason,
  type HandheldCompactionUsageSnapshot,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderDriverKind,
  type ProviderThreadId,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import {
  DEFAULT_HANDOFF_TOKEN_CAP,
  handoffByteCap,
  handoffCoverage,
  historicalMessage,
  limitCommandOutput,
  selectHistory,
} from "@deva/provider-core/server/handoffBudget";
import * as KeyedLock from "@deva/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ModelManifest from "../provider/ModelManifest.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";
import { BackgroundCompactions } from "./BackgroundCompactionService.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import { ContextReseedRegistry, compileHandheldReseedPrompt } from "./ContextReseedRegistry.ts";
import * as EventSink from "./EventSink.ts";
import * as HandheldCompactionStore from "./HandheldCompactionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import { turnItemsSinceContextBoundary } from "./contextBoundary.ts";

export interface HandheldCompactionExtractionInput {
  readonly threadId: ThreadId;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly visibleItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly transcript: string;
}

export interface HandheldCompactionExtractedItemDraft {
  readonly category: HandheldCompactionChecklistCategory;
  readonly text: string;
  readonly filePath?: string | undefined;
  readonly pinned?: boolean | undefined;
}

/** Optional pluggable checklist extractor (defaults to configured TextGenerators + deterministic fallback). */
export class HandheldCompactionExtractor extends Context.Service<
  HandheldCompactionExtractor,
  {
    readonly extract: (
      input: HandheldCompactionExtractionInput,
    ) => Effect.Effect<
      ReadonlyArray<HandheldCompactionExtractedItemDraft>,
      HandheldCompactionError
    >;
  }
>()("deva/orchestration-v2/HandheldCompactionService/HandheldCompactionExtractor") {}

type ReseedInput = HandheldCompactionConfirmReseedInput & {
  readonly maker:
    | { readonly kind: "user" }
    | { readonly kind: "agent"; readonly threadId?: ThreadId | undefined };
};

export class HandheldCompactionService extends Context.Service<
  HandheldCompactionService,
  {
    readonly get: (
      threadId: ThreadId,
    ) => Effect.Effect<HandheldCompactionSession | null, HandheldCompactionError>;
    readonly subscribe: (
      threadId: ThreadId,
    ) => Stream.Stream<HandheldCompactionSession | null, HandheldCompactionError>;
    readonly start: (
      input: HandheldCompactionStartInput,
    ) => Effect.Effect<HandheldCompactionSession, HandheldCompactionError>;
    readonly retryExtract: (
      input: HandheldCompactionRetryExtractInput,
    ) => Effect.Effect<HandheldCompactionSession, HandheldCompactionError>;
    readonly mutate: (
      input: HandheldCompactionMutateInput,
    ) => Effect.Effect<HandheldCompactionSession, HandheldCompactionError>;
    readonly confirmReseed: (
      input: ReseedInput,
    ) => Effect.Effect<HandheldCompactionSession, HandheldCompactionError>;
    readonly cancel: (
      input: HandheldCompactionCancelInput,
    ) => Effect.Effect<HandheldCompactionCancelResult, HandheldCompactionError>;
    readonly reconcileOnStartup: () => Effect.Effect<void>;
    readonly startWatcher: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("deva/orchestration-v2/HandheldCompactionService") {}

const ACTIVE_RUN_STATUSES = new Set(["preparing", "starting", "running", "waiting"]);
const TERMINAL_FAILED_RUN_STATUSES = new Set(["failed", "interrupted", "cancelled", "rolled_back"]);

const ExtractedChecklistJsonSchema = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      category: HandheldCompactionChecklistCategory,
      text: Schema.String,
      filePath: Schema.optionalKey(Schema.String),
      pinned: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

interface SessionUpdateEvent {
  readonly threadId: ThreadId;
  readonly session: HandheldCompactionSession | null;
}

interface PendingThresholdState {
  readonly providerThreadId: ProviderThreadId | null;
  readonly usage: HandheldCompactionUsageSnapshot;
}

function clampText(text: string, maxLength: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 3)).trimEnd()}...`;
}

function clampError(text: string): string {
  return clampText(text, HANDHELD_COMPACTION_MAX_ERROR_CHARS);
}

function nextUpdatedAt(previous: DateTime.Utc | undefined, now: DateTime.Utc): DateTime.Utc {
  if (previous === undefined || DateTime.toEpochMillis(now) > DateTime.toEpochMillis(previous)) {
    return now;
  }
  return DateTime.add(previous, { milliseconds: 1 });
}

function buildHeuristicChecklistItems(
  visibleItems: ReadonlyArray<OrchestrationV2TurnItem>,
): ReadonlyArray<HandheldCompactionExtractedItemDraft> {
  const drafts: Array<HandheldCompactionExtractedItemDraft> = [];
  const seenKeys = new Set<string>();
  const pushDraft = (draft: HandheldCompactionExtractedItemDraft) => {
    const text = clampText(draft.text, HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS);
    if (text.length === 0) return;
    const dedupeKey = `${draft.category}:${draft.filePath ?? ""}:${text.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    drafts.push({
      category: draft.category,
      text,
      ...(draft.filePath === undefined ? {} : { filePath: draft.filePath }),
      ...(draft.pinned === undefined ? {} : { pinned: draft.pinned }),
    });
  };

  const userMessages = visibleItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "user_message" }> =>
      item.type === "user_message" &&
      !isCompactionCommandMessage({ ...item, role: "user" }) &&
      item.text.trim().length > 0,
  );
  const firstUser = userMessages.at(0);
  const latestUser = userMessages.at(-1);
  if (firstUser !== undefined) {
    pushDraft({ category: "goal", text: clampText(firstUser.text, 400), pinned: true });
  }
  if (latestUser !== undefined && latestUser.id !== firstUser?.id) {
    pushDraft({ category: "goal", text: clampText(latestUser.text, 400) });
  }

  for (const user of userMessages.slice(-4)) {
    for (const line of user.text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (
        trimmed.length >= 12 &&
        /\b(must|do not|don't|never|constraint|requirement|only)\b/i.test(trimmed)
      ) {
        pushDraft({ category: "constraint", text: clampText(trimmed, 300) });
      }
    }
  }

  const plans = visibleItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "proposed_plan" }> =>
      item.type === "proposed_plan" && item.markdown.trim().length > 0,
  );
  for (const plan of plans.slice(-3)) {
    const firstLine = plan.markdown
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find((line) => line.length > 0);
    if (firstLine !== undefined) {
      pushDraft({ category: "decision", text: `Plan: ${clampText(firstLine, 350)}` });
    }
  }

  const assistantMessages = visibleItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "assistant_message" }> =>
      item.type === "assistant_message" && item.text.trim().length > 0,
  );
  const latestAssistant = assistantMessages.at(-1);
  if (latestAssistant !== undefined) {
    pushDraft({ category: "active_work", text: clampText(latestAssistant.text, 400) });
    for (const line of latestAssistant.text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.length >= 12 && trimmed.endsWith("?")) {
        pushDraft({ category: "open_question", text: clampText(trimmed, 300) });
      }
    }
  }

  const commands = visibleItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "command_execution" }> =>
      item.type === "command_execution",
  );
  const latestCommand = commands.at(-1);
  if (latestCommand !== undefined) {
    pushDraft({
      category: "active_work",
      text: `Last command (${latestCommand.exitCode === undefined ? latestCommand.status : `exit ${latestCommand.exitCode}`}): ${clampText(latestCommand.input, 220)}`,
    });
  }

  const filePaths = new Set<string>();
  for (const item of visibleItems) {
    if (item.type !== "file_change") continue;
    const paths = item.changes?.length
      ? item.changes.map((change) => change.path)
      : [item.fileName];
    for (const rawPath of paths) {
      const trimmed = rawPath.trim();
      if (trimmed.length > 0 && !filePaths.has(trimmed)) {
        filePaths.add(trimmed);
        pushDraft({
          category: "file",
          text: `Modified ${trimmed}`,
          filePath: trimmed,
        });
      }
    }
  }

  const errors = visibleItems.filter(
    (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "error" }> =>
      item.type === "error",
  );
  for (const errorItem of errors.slice(-3)) {
    pushDraft({
      category: "open_question",
      text: `Unresolved error: ${clampText(errorItem.failure.message, 320)}`,
    });
  }

  return drafts.slice(0, HANDHELD_COMPACTION_MAX_ITEMS);
}

function normalizeDraftItems(
  drafts: ReadonlyArray<HandheldCompactionExtractedItemDraft>,
  source: HandheldCompactionChecklistItem["source"],
): ReadonlyArray<HandheldCompactionChecklistItem> {
  const result: Array<HandheldCompactionChecklistItem> = [];
  const seen = new Set<string>();
  for (const draft of drafts) {
    if (result.length >= HANDHELD_COMPACTION_MAX_ITEMS) break;
    const text = clampText(draft.text, HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS);
    if (text.length === 0) continue;
    const filePath =
      draft.filePath !== undefined && draft.filePath.trim().length > 0
        ? draft.filePath.trim().slice(0, 1_024)
        : undefined;
    const key = `${draft.category}:${filePath ?? ""}:${text.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({
      id: `hc-item-${result.length + 1}`,
      category: draft.category,
      text,
      checked: true,
      ...(draft.pinned === true ? { pinned: true } : {}),
      source,
      ...(filePath === undefined ? {} : { filePath }),
      tokenEstimate: estimateHandheldTokenCount(text),
    });
  }
  return result;
}

function buildBoundedTranscript(
  threadId: ThreadId,
  projection: OrchestrationV2ThreadProjection,
  visibleItems: ReadonlyArray<OrchestrationV2TurnItem>,
): string {
  const coveredRunOrdinals = ContextHandoffService.visibleDeltaRunOrdinals(
    projection,
    visibleItems,
  );
  const coverage = handoffCoverage({
    threadId,
    coveredRunOrdinals,
    items: visibleItems,
  });
  const messages = visibleItems.flatMap((item) => {
    const message = historicalMessage(limitCommandOutput(item));
    return message === null ? [] : [message];
  });
  const selected = selectHistory({
    messages,
    coverage,
    budget: handoffByteCap(DEFAULT_HANDOFF_TOKEN_CAP),
  });
  return selected.messages.map((message) => `[${message.kind}] ${message.text}`).join("\n\n");
}

function resolveDriverKind(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "providerThreads">,
  providerInstances: Readonly<Record<string, { readonly driver: string }>>,
): string {
  const activeProviderThread = projection.providerThreads.find(
    (candidate) => candidate.id === projection.thread.activeProviderThreadId,
  );
  if (activeProviderThread !== undefined) {
    return activeProviderThread.driver;
  }
  const instance = Object.hasOwn(providerInstances, projection.thread.providerInstanceId)
    ? providerInstances[projection.thread.providerInstanceId]
    : undefined;
  return instance?.driver ?? projection.thread.providerInstanceId;
}

const make = Effect.gen(function* () {
  const store = yield* HandheldCompactionStore.HandheldCompactionStore;
  const registry = yield* ContextReseedRegistry;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const threadViewers = yield* ThreadViewers.ThreadViewers;
  const random = yield* SecureRandom.SecureRandom;
  const providerSessions = yield* Effect.serviceOption(
    ProviderSessionManager.ProviderSessionManagerV2,
  );
  const eventSink = yield* Effect.serviceOption(EventSink.EventSinkV2);
  const idAllocator = yield* Effect.serviceOption(IdAllocator.IdAllocatorV2);
  const customExtractor = yield* Effect.serviceOption(HandheldCompactionExtractor);
  const textGenerators = yield* Effect.serviceOption(TextGenerators.TextGenerators);
  const backgroundCompactions = yield* Effect.serviceOption(BackgroundCompactions);
  const modelManifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);

  const threadLocks = yield* KeyedLock.make<ThreadId>();
  const updates = yield* PubSub.unbounded<SessionUpdateEvent>();
  const pendingThresholds = new Map<ThreadId, PendingThresholdState>();

  const publish = (threadId: ThreadId, session: HandheldCompactionSession | null) =>
    PubSub.publish(updates, { threadId, session }).pipe(Effect.asVoid);

  const clearPreparedBackgroundCompaction = Effect.fnUntraced(function* (threadId: ThreadId) {
    if (Option.isNone(backgroundCompactions)) return;
    const dropped = yield* backgroundCompactions.value.dropWhere(
      (source) => source.appThreadId === threadId,
    );
    for (const entry of dropped) {
      if (entry.state === "ready" && entry.owner.discardPreparedCompaction !== undefined) {
        yield* entry.owner.discardPreparedCompaction(entry.prepared).pipe(Effect.ignore);
      }
    }
  });

  const readSettings = settingsService.getSettings.pipe(
    Effect.orElseSucceed(() => ({
      handheldCompactionEnabled: false,
      handheldCompactionThresholdRatio: DEFAULT_HANDHELD_COMPACTION_THRESHOLD_RATIO,
      providerInstances: {},
      textGenerationModelSelection: undefined,
    })),
  );

  const querySessionThreshold = Effect.fnUntraced(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "providerThreads">,
    providerThreadId: ProviderThreadId | null,
  ) {
    if (providerThreadId === null || Option.isNone(providerSessions)) return undefined;
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === providerThreadId,
    );
    const nativeThreadId = providerThread?.nativeThreadRef?.nativeId;
    if (providerThread?.providerSessionId == null || nativeThreadId == null) return undefined;
    const session = yield* providerSessions.value
      .get(providerThread.providerSessionId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(session) || session.value.compactionThreshold === undefined) {
      return undefined;
    }
    return yield* session.value
      .compactionThreshold(nativeThreadId)
      .pipe(Effect.orElseSucceed(() => undefined));
  });

  // Tier 1 is what the provider reported. Tiers 2 and 3 are the manifest policy and the driver
  // fallback, so the user ratio always applies to where the provider really compacts.
  const resolveAutoCompactThreshold = Effect.fnUntraced(function* (
    projection: Pick<OrchestrationV2ThreadProjection, "thread" | "providerThreads">,
    input: {
      readonly reported: number | null;
      readonly maxTokens: number | null;
    },
  ) {
    const { providerInstances } = yield* readSettings;
    const driverKind = resolveDriverKind(projection, providerInstances);
    const policy = Option.isNone(modelManifest)
      ? undefined
      : ModelManifest.resolveAutoCompactPolicy(
          yield* modelManifest.value.current,
          driverKind as ProviderDriverKind,
          projection.thread.modelSelection.model,
        );
    return resolveEffectiveAutoCompactThreshold({
      driverKind,
      maxTokens: input.maxTokens,
      reportedAutoCompactThreshold: input.reported,
      policy,
    });
  });

  const resolveUsageFromProjection = Effect.fnUntraced(function* (
    projection: OrchestrationV2ThreadProjection,
    ratio: number,
  ): Effect.fn.Return<HandheldCompactionUsageSnapshot> {
    const providerThreadId = projection.thread.activeProviderThreadId;
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === providerThreadId,
    );
    const latestTurnUsage = projection.providerTurns
      .filter(
        (turn) =>
          (providerThreadId === null || turn.providerThreadId === providerThreadId) &&
          turn.tokenUsage !== undefined,
      )
      .map((turn) => turn.tokenUsage!)
      .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .at(0);

    const threadContextUsage = providerThread?.contextUsage ?? null;
    const sessionThreshold = yield* querySessionThreshold(projection, providerThreadId);

    if (latestTurnUsage !== undefined) {
      const maxTokens = latestTurnUsage.maxTokens ?? threadContextUsage?.maxTokens ?? null;
      const autoCompactThreshold = yield* resolveAutoCompactThreshold(projection, {
        reported: latestTurnUsage.autoCompactThreshold ?? sessionThreshold ?? null,
        maxTokens,
      });
      return {
        usedTokens: latestTurnUsage.usedTokens,
        maxTokens,
        autoCompactThreshold,
        triggerThresholdTokens: computeHandheldTriggerThreshold(
          { autoCompactThreshold, maxTokens },
          ratio,
        ),
        source: "provider_turn",
      };
    }

    if (threadContextUsage !== null) {
      const maxTokens = threadContextUsage.maxTokens ?? null;
      const autoCompactThreshold = yield* resolveAutoCompactThreshold(projection, {
        reported: threadContextUsage.autoCompactThreshold ?? sessionThreshold ?? null,
        maxTokens,
      });
      return {
        usedTokens: threadContextUsage.usedTokens,
        maxTokens,
        autoCompactThreshold,
        triggerThresholdTokens: computeHandheldTriggerThreshold(
          { autoCompactThreshold, maxTokens },
          ratio,
        ),
        source: "provider_thread",
      };
    }

    const autoCompactThreshold = yield* resolveAutoCompactThreshold(projection, {
      reported: sessionThreshold ?? null,
      maxTokens: null,
    });
    return {
      usedTokens: 0,
      maxTokens: null,
      autoCompactThreshold,
      triggerThresholdTokens: computeHandheldTriggerThreshold(
        { autoCompactThreshold, maxTokens: null },
        ratio,
      ),
      source: "unknown",
    };
  });

  const requireOrdinary = (threadId: ThreadId) =>
    projections.botAuthority
      .ordinary(threadId)
      .pipe(
        Effect.mapError(
          (cause) => new HandheldCompactionError({ code: "invalid_state", threadId, cause }),
        ),
      );
  const loadProjection = (threadId: ThreadId) =>
    projections
      .getThreadProjection(threadId)
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "ProjectionStoreThreadNotFoundError"
            ? new HandheldCompactionError({ code: "thread_not_found", threadId, cause })
            : new HandheldCompactionError({ code: "persistence_error", threadId, cause }),
        ),
      );

  const extractChecklist = Effect.fn("HandheldCompactionService.extractChecklist")(function* (
    input: HandheldCompactionExtractionInput,
  ) {
    if (Option.isSome(customExtractor)) {
      const extracted = yield* customExtractor.value.extract(input);
      return normalizeDraftItems(extracted, "extracted");
    }

    const currentSettings = yield* readSettings;
    const selection = currentSettings.textGenerationModelSelection;
    if (Option.isSome(textGenerators) && selection !== undefined && input.transcript.length > 0) {
      const runner = yield* textGenerators.value.runner(selection.instanceId);
      if (runner !== undefined) {
        const prompt = [
          "Extract a concise handoff checklist for reseeding this coding thread into a fresh context window.",
          'Return JSON: {"items":[{"category":"goal|decision|active_work|file|constraint|open_question","text":"...","filePath":"optional","pinned":false}]}',
          "",
          input.transcript,
        ].join("\n");
        const llmResult = yield* runner({
          operation: "generateThreadTitle",
          cwd: input.projection.thread.worktreePath ?? process.cwd(),
          prompt,
          outputSchema: ExtractedChecklistJsonSchema,
          modelSelection: selection,
          responseTimeout: "20 seconds",
        }).pipe(
          Effect.map((decoded) => normalizeDraftItems(decoded.items, "extracted")),
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning(
                "handheld compaction LLM extraction failed; falling back to heuristic extraction",
                { threadId: input.threadId, cause: Cause.pretty(cause) },
              ).pipe(Effect.as(null)),
          ),
        );
        if (llmResult !== null && llmResult.length > 0) {
          return llmResult;
        }
      }
    }

    return normalizeDraftItems(buildHeuristicChecklistItems(input.visibleItems), "extracted");
  });

  const stripFailedCompactionSummaries = Effect.fn(
    "HandheldCompactionService.stripFailedCompactionSummaries",
  )(function* (threadId: ThreadId, runId: RunId) {
    if (Option.isNone(eventSink) || Option.isNone(idAllocator)) return;
    const records = yield* projections
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemRunIds: [runId],
        turnItemTypes: ["compaction"],
      })
      .pipe(
        Effect.orElseSucceed(() => ({ turnItems: [] as ReadonlyArray<OrchestrationV2TurnItem> })),
      );
    const failedWithSummary = records.turnItems.filter(
      (item): item is Extract<OrchestrationV2TurnItem, { readonly type: "compaction" }> =>
        item.type === "compaction" && item.status === "failed" && item.summary !== undefined,
    );
    if (failedWithSummary.length === 0) return;
    const occurredAt = yield* DateTime.now;
    const events = yield* Effect.forEach(failedWithSummary, (item) =>
      idAllocator.value.allocate.event({ threadId }).pipe(
        Effect.map((eventId) => {
          const { summary: _discarded, ...cleaned } = item;
          return {
            id: eventId,
            type: "turn-item.updated" as const,
            threadId,
            ...(item.runId === null ? {} : { runId: item.runId }),
            ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
            occurredAt,
            payload: { ...cleaned, updatedAt: occurredAt },
          };
        }),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to allocate events for draft compaction summary stripping", {
          threadId,
          runId,
          cause: Cause.pretty(cause),
        }).pipe(Effect.as([] as ReadonlyArray<OrchestrationV2DomainEvent>)),
      ),
    );
    if (events.length === 0) return;
    yield* eventSink.value.writeWithEffects({ events, effects: [] }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to strip draft compaction summary", {
          threadId,
          runId,
          cause: Cause.pretty(cause),
        }),
      ),
    );
  });

  const resumeHeldQueue = Effect.fn("HandheldCompactionService.resumeHeldQueue")(function* (
    threadId: ThreadId,
  ) {
    const records = yield* projections
      .getThreadRecords(threadId, ["runs"], { runStatuses: ["queued"] })
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null || records.runs.length === 0) return false;
    const commandId = CommandId.make(
      `server:handheld-resume:${threadId}:${yield* random.uuidV4()}`,
    );
    const dispatched = yield* orchestrator
      .dispatch({
        type: "queue.resume",
        commandId,
        threadId,
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("failed to resume held queue after handheld compaction", {
            threadId,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(false)),
        ),
      );
    return dispatched;
  });

  const runExtractionIntoSession = Effect.fn("HandheldCompactionService.runExtractionIntoSession")(
    function* (
      extractingSession: HandheldCompactionSession,
      projection: OrchestrationV2ThreadProjection,
      preserveManualItems: ReadonlyArray<HandheldCompactionChecklistItem>,
      preserveUserNotes: string,
    ): Effect.fn.Return<HandheldCompactionSession, HandheldCompactionError> {
      yield* requireOrdinary(extractingSession.threadId);
      const bounded = turnItemsSinceContextBoundary({
        runs: projection.runs,
        turnItems: projection.turnItems,
      });
      const visibleItems = ContextHandoffService.visibleConversationItems(
        projection,
        bounded.turnItems,
      );
      const transcript = buildBoundedTranscript(
        extractingSession.threadId,
        projection,
        visibleItems,
      );

      const sections = yield* registry.collectAll({
        threadId: extractingSession.threadId,
        providerThreadId: extractingSession.providerThreadId,
        projection,
        visibleItems,
        usage: extractingSession.usage,
        triggerReason: extractingSession.triggerReason,
      });

      const extractionExit = yield* Effect.exit(
        extractChecklist({
          threadId: extractingSession.threadId,
          projection,
          visibleItems,
          transcript,
        }),
      );

      if (extractionExit._tag === "Failure" && Cause.hasInterruptsOnly(extractionExit.cause)) {
        return yield* Effect.interrupt;
      }

      return yield* threadLocks.withLock(
        extractingSession.threadId,
        Effect.gen(function* () {
          const current = yield* store.get(extractingSession.threadId);
          if (
            current === null ||
            current.id !== extractingSession.id ||
            current.status !== "extracting"
          ) {
            return yield* new HandheldCompactionError({
              code: "conflict",
              threadId: extractingSession.threadId,
              ...(current === null ? {} : { status: current.status }),
              detail: "Handheld compaction session changed or was cancelled during extraction.",
            });
          }

          const now = nextUpdatedAt(current.updatedAt, yield* DateTime.now);
          if (extractionExit._tag === "Failure") {
            const failedSession: HandheldCompactionSession = {
              ...current,
              status: "failed",
              sections,
              items: preserveManualItems,
              userNotes: preserveUserNotes,
              estimatedReseedTokens: estimateReseedSessionTokens(
                preserveManualItems,
                sections,
                preserveUserNotes,
              ),
              extractionError: clampError(
                "Checklist extraction failed. Retry extraction or cancel.",
              ),
              updatedAt: now,
            };
            yield* store.upsert(failedSession);
            yield* publish(failedSession.threadId, failedSession);
            return failedSession;
          }

          const mergedItems = [...extractionExit.value, ...preserveManualItems].slice(
            0,
            HANDHELD_COMPACTION_MAX_ITEMS,
          );
          const pausedSession: HandheldCompactionSession = {
            ...current,
            status: "paused_for_compaction",
            items: mergedItems,
            sections,
            userNotes: preserveUserNotes,
            estimatedReseedTokens: estimateReseedSessionTokens(
              mergedItems,
              sections,
              preserveUserNotes,
            ),
            extractionError: null,
            reseedError: null,
            updatedAt: now,
          };
          yield* store.upsert(pausedSession);
          yield* publish(pausedSession.threadId, pausedSession);
          return pausedSession;
        }),
      );
    },
  );

  const startInternal = Effect.fn("HandheldCompactionService.startInternal")(function* (input: {
    readonly threadId: ThreadId;
    readonly triggerReason: HandheldCompactionTriggerReason;
    readonly usageOverride?: HandheldCompactionUsageSnapshot | undefined;
    readonly providerThreadIdOverride?: ProviderThreadId | null | undefined;
  }): Effect.fn.Return<HandheldCompactionSession, HandheldCompactionError> {
    yield* requireOrdinary(input.threadId);
    const prepared = yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const existing = yield* store.get(input.threadId);
        if (existing !== null) {
          if (existing.status === "reseeding") {
            return yield* new HandheldCompactionError({
              code: "invalid_state",
              threadId: input.threadId,
              status: existing.status,
            });
          }
          if (existing.status === "paused_for_compaction" || existing.status === "extracting") {
            return { kind: "existing" as const, session: existing };
          }
        }

        const projection = yield* loadProjection(input.threadId);
        if (projection.thread.deletedAt !== null || projection.thread.archivedAt !== null) {
          return yield* new HandheldCompactionError({
            code: "thread_not_found",
            threadId: input.threadId,
          });
        }

        const currentSettings = yield* readSettings;
        const usage =
          input.usageOverride ??
          (yield* resolveUsageFromProjection(
            projection,
            currentSettings.handheldCompactionThresholdRatio,
          ));
        const now = nextUpdatedAt(existing?.updatedAt, yield* DateTime.now);
        const pauseId = existing?.id ?? HandheldCompactionId.make(`hc:${yield* random.uuidV4()}`);
        const manualItems = existing?.items.filter((item) => item.source === "manual") ?? [];
        const userNotes = existing?.userNotes ?? "";
        const extractingSession: HandheldCompactionSession = {
          id: pauseId,
          threadId: input.threadId,
          providerThreadId:
            input.providerThreadIdOverride !== undefined
              ? input.providerThreadIdOverride
              : projection.thread.activeProviderThreadId,
          status: "extracting",
          triggerReason: input.triggerReason,
          awayModePaused:
            input.triggerReason === "threshold" && !threadViewers.isViewed(input.threadId),
          usage,
          items: manualItems,
          sections: [],
          userNotes,
          estimatedReseedTokens: 0,
          extractionError: null,
          reseedRunId: null,
          reseedError: null,
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };

        pendingThresholds.delete(input.threadId);
        yield* store.upsert(extractingSession);
        yield* clearPreparedBackgroundCompaction(input.threadId);
        yield* publish(input.threadId, extractingSession);

        return {
          kind: "extract" as const,
          extractingSession,
          projection,
          preserveManualItems: manualItems,
          preserveUserNotes: userNotes,
        };
      }),
    );

    if (prepared.kind === "existing") {
      return prepared.session;
    }

    return yield* runExtractionIntoSession(
      prepared.extractingSession,
      prepared.projection,
      prepared.preserveManualItems,
      prepared.preserveUserNotes,
    );
  });

  const get = Effect.fn("HandheldCompactionService.get")((threadId: ThreadId) =>
    store.get(threadId),
  );

  const subscribe: HandheldCompactionService["Service"]["subscribe"] = (threadId) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(updates);
        return Stream.concat(
          Stream.fromEffect(store.get(threadId)),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.threadId === threadId),
            Stream.map((event) => event.session),
          ),
        );
      }),
    );

  const start = Effect.fn("HandheldCompactionService.start")(
    (input: HandheldCompactionStartInput) =>
      startInternal({
        threadId: input.threadId,
        triggerReason: input.triggerReason ?? "manual",
      }),
  );

  const retryExtract = Effect.fn("HandheldCompactionService.retryExtract")(function* (
    input: HandheldCompactionRetryExtractInput,
  ) {
    yield* requireOrdinary(input.threadId);
    const prepared = yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const existing = yield* store.get(input.threadId);
        if (existing === null) {
          return yield* new HandheldCompactionError({
            code: "session_not_found",
            threadId: input.threadId,
          });
        }
        if (input.pauseId !== undefined && existing.id !== input.pauseId) {
          return yield* new HandheldCompactionError({
            code: "conflict",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        if (existing.status === "reseeding" || existing.status === "extracting") {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        const projection = yield* loadProjection(input.threadId);
        const manualItems = existing.items.filter((item) => item.source === "manual");
        const now = nextUpdatedAt(existing.updatedAt, yield* DateTime.now);
        const extractingSession: HandheldCompactionSession = {
          ...existing,
          status: "extracting",
          extractionError: null,
          updatedAt: now,
        };
        yield* store.upsert(extractingSession);
        yield* clearPreparedBackgroundCompaction(input.threadId);
        yield* publish(input.threadId, extractingSession);
        return {
          extractingSession,
          projection,
          preserveManualItems: manualItems,
          preserveUserNotes: existing.userNotes,
        };
      }),
    );

    return yield* runExtractionIntoSession(
      prepared.extractingSession,
      prepared.projection,
      prepared.preserveManualItems,
      prepared.preserveUserNotes,
    );
  });

  const mutate = Effect.fn("HandheldCompactionService.mutate")(function* (
    input: HandheldCompactionMutateInput,
  ) {
    return yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const existing = yield* store.get(input.threadId);
        if (existing === null) {
          return yield* new HandheldCompactionError({
            code: "session_not_found",
            threadId: input.threadId,
          });
        }
        if (input.pauseId !== undefined && existing.id !== input.pauseId) {
          return yield* new HandheldCompactionError({
            code: "conflict",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        if (existing.status !== "paused_for_compaction") {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        if (
          input.expectedUpdatedAt !== undefined &&
          DateTime.toEpochMillis(existing.updatedAt) !==
            DateTime.toEpochMillis(input.expectedUpdatedAt)
        ) {
          return yield* new HandheldCompactionError({
            code: "conflict",
            threadId: input.threadId,
            status: existing.status,
          });
        }

        let items = existing.items;
        let sections = existing.sections;
        let userNotes = existing.userNotes;

        switch (input.mutation.type) {
          case "toggleItem": {
            const { itemId, checked } = input.mutation;
            items = items.map((item) => (item.id === itemId ? { ...item, checked } : item));
            break;
          }
          case "setAllChecked": {
            const { checked, category } = input.mutation;
            items = items.map((item) => {
              if (category !== undefined && item.category !== category) return item;
              if (!checked && item.pinned === true) return item;
              return { ...item, checked };
            });
            break;
          }
          case "editItem": {
            const { itemId, text, category, pinned, filePath } = input.mutation;
            items = items.map((item) => {
              if (item.id !== itemId) return item;
              const nextText = text ?? item.text;
              const nextFilePath =
                filePath === undefined ? item.filePath : filePath === null ? undefined : filePath;
              const { filePath: _prevPath, pinned: _prevPinned, ...rest } = item;
              const nextPinned = pinned ?? item.pinned;
              return {
                ...rest,
                text: nextText,
                category: category ?? item.category,
                ...(nextPinned === undefined ? {} : { pinned: nextPinned }),
                ...(nextFilePath === undefined ? {} : { filePath: nextFilePath }),
                tokenEstimate: estimateHandheldTokenCount(nextText),
              };
            });
            break;
          }
          case "addItem": {
            if (items.length >= HANDHELD_COMPACTION_MAX_ITEMS) {
              return yield* new HandheldCompactionError({
                code: "invalid_state",
                threadId: input.threadId,
                status: existing.status,
              });
            }
            const newId = `hc-manual-${yield* random.uuidV4()}`;
            const newItem: HandheldCompactionChecklistItem = {
              id: newId,
              category: input.mutation.category,
              text: input.mutation.text,
              checked: input.mutation.checked ?? true,
              ...(input.mutation.pinned === undefined ? {} : { pinned: input.mutation.pinned }),
              source: "manual",
              ...(input.mutation.filePath === undefined
                ? {}
                : { filePath: input.mutation.filePath }),
              tokenEstimate: estimateHandheldTokenCount(input.mutation.text),
            };
            items = [...items, newItem];
            break;
          }
          case "removeItem": {
            const { itemId } = input.mutation;
            items = items.filter((item) => item.id !== itemId);
            break;
          }
          case "toggleSection": {
            const { providerKey, included } = input.mutation;
            sections = sections.map((section) => {
              if (section.providerKey !== providerKey) return section;
              if (!included && section.required === true) return section;
              return { ...section, included };
            });
            break;
          }
          case "setUserNotes": {
            userNotes = input.mutation.userNotes;
            break;
          }
        }

        const now = nextUpdatedAt(existing.updatedAt, yield* DateTime.now);
        const updated: HandheldCompactionSession = {
          ...existing,
          items,
          sections,
          userNotes,
          estimatedReseedTokens: estimateReseedSessionTokens(items, sections, userNotes),
          updatedAt: now,
        };
        yield* store.upsert(updated);
        yield* publish(input.threadId, updated);
        return updated;
      }),
    );
  });

  const confirmReseed = Effect.fn("HandheldCompactionService.confirmReseed")(function* (
    input: ReseedInput,
  ) {
    yield* requireOrdinary(input.threadId);
    return yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const existing = yield* store.get(input.threadId);
        if (existing === null) {
          return yield* new HandheldCompactionError({
            code: "session_not_found",
            threadId: input.threadId,
          });
        }
        if (input.pauseId !== undefined && existing.id !== input.pauseId) {
          return yield* new HandheldCompactionError({
            code: "conflict",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        if (existing.status !== "paused_for_compaction") {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
          });
        }

        const projection = yield* loadProjection(input.threadId);
        if (projection.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status))) {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
            detail: "Cannot clear and reseed while a run is active on this thread.",
          });
        }

        const baseSession: HandheldCompactionSession =
          input.userNotes !== undefined
            ? {
                ...existing,
                userNotes: input.userNotes,
                estimatedReseedTokens: estimateReseedSessionTokens(
                  existing.items,
                  existing.sections,
                  input.userNotes,
                ),
              }
            : existing;

        const hasReseedContent =
          baseSession.items.some((item) => item.checked) ||
          baseSession.userNotes.trim().length > 0 ||
          baseSession.sections.some((section) => section.included && section.required !== true) ||
          (input.followUpPrompt?.trim().length ?? 0) > 0;
        if (!hasReseedContent) {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
            detail: "Select at least one checklist item or add handoff notes before reseeding.",
          });
        }

        const currentSettings = yield* readSettings;
        const driverKind = resolveDriverKind(projection, currentSettings.providerInstances);
        const bounded = turnItemsSinceContextBoundary({
          runs: projection.runs,
          turnItems: projection.turnItems,
        });
        const visibleItems = ContextHandoffService.visibleConversationItems(
          projection,
          bounded.turnItems,
        );
        const coveredRunOrdinals =
          visibleItems.length > 0
            ? ContextHandoffService.visibleDeltaRunOrdinals(projection, visibleItems)
            : undefined;

        const reseedingAt = nextUpdatedAt(baseSession.updatedAt, yield* DateTime.now);
        const reseedingSession: HandheldCompactionSession = {
          ...baseSession,
          status: "reseeding",
          reseedRunId: null,
          reseedError: null,
          updatedAt: reseedingAt,
        };
        yield* store.upsert(reseedingSession);
        yield* publish(input.threadId, reseedingSession);

        const compiledPrompt = compileHandheldReseedPrompt(reseedingSession, {
          driverKind,
          coveredRunOrdinals,
          followUpPrompt: input.followUpPrompt,
        });

        const attemptStamp = DateTime.toEpochMillis(existing.updatedAt);
        const commandId = CommandId.make(
          `server:handheld-reseed:${input.threadId}:${existing.id}:${attemptStamp}`,
        );
        const messageId = MessageId.make(
          `handheld-reseed:${input.threadId}:${existing.id}:${attemptStamp}`,
        );

        const dispatchExit = yield* Effect.exit(
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId,
            threadId: input.threadId,
            messageId,
            text:
              input.maker.kind === "user"
                ? compiledPrompt
                : `Reseed by ${input.maker.threadId === undefined ? "an automated client" : `agent thread ${input.maker.threadId}`}.\n${compiledPrompt}`,
            attachments: [],
            createdBy: input.maker.kind === "user" ? "user" : "system",
            creationSource: "server",
            freshContext: true,
            bypassCompactionPause: true,
            dispatchMode: { type: "start_immediately" },
          }),
        );

        if (dispatchExit._tag === "Failure") {
          if (Cause.hasInterruptsOnly(dispatchExit.cause)) {
            return yield* Effect.interrupt;
          }
          const rollbackAt = nextUpdatedAt(reseedingSession.updatedAt, yield* DateTime.now);
          const reverted: HandheldCompactionSession = {
            ...baseSession,
            status: "paused_for_compaction",
            reseedRunId: null,
            reseedError: clampError(
              "Failed to start fresh reseed run. Your curated checklist was preserved.",
            ),
            updatedAt: rollbackAt,
          };
          yield* store.upsert(reverted);
          yield* publish(input.threadId, reverted);
          return yield* new HandheldCompactionError({
            code: "dispatch_failed",
            threadId: input.threadId,
            status: "paused_for_compaction",
            cause: Cause.squash(dispatchExit.cause),
          });
        }

        const createdRunEvent = dispatchExit.value.storedEvents.find(
          (
            stored,
          ): stored is (typeof dispatchExit.value.storedEvents)[number] & {
            readonly event: Extract<OrchestrationV2DomainEvent, { readonly type: "run.created" }>;
          } => stored.event.type === "run.created",
        );
        const reseedRunId = createdRunEvent?.event.payload.id ?? null;

        const withRunId: HandheldCompactionSession = {
          ...reseedingSession,
          reseedRunId,
          updatedAt: nextUpdatedAt(reseedingSession.updatedAt, yield* DateTime.now),
        };
        yield* store.upsert(withRunId);
        yield* publish(input.threadId, withRunId);
        return withRunId;
      }),
    );
  });

  const cancel = Effect.fn("HandheldCompactionService.cancel")(function* (
    input: HandheldCompactionCancelInput,
  ): Effect.fn.Return<HandheldCompactionCancelResult, HandheldCompactionError> {
    const cancelled = yield* threadLocks.withLock(
      input.threadId,
      Effect.gen(function* () {
        const existing = yield* store.get(input.threadId);
        if (existing === null) {
          const hadPending = pendingThresholds.delete(input.threadId);
          yield* store.clearPendingPause(input.threadId);
          return hadPending;
        }
        if (input.pauseId !== undefined && existing.id !== input.pauseId) {
          return yield* new HandheldCompactionError({
            code: "conflict",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        if (existing.status === "reseeding") {
          return yield* new HandheldCompactionError({
            code: "invalid_state",
            threadId: input.threadId,
            status: existing.status,
          });
        }
        pendingThresholds.delete(input.threadId);
        const deleted = yield* store.delete(input.threadId);
        yield* publish(input.threadId, null);
        return deleted;
      }),
    );

    const resumedQueuedRuns =
      cancelled && input.resumeQueuedRuns !== false
        ? yield* resumeHeldQueue(input.threadId)
        : false;
    return {
      threadId: input.threadId,
      cancelled,
      resumedQueuedRuns,
    };
  });

  const handleUsageObservation = Effect.fnUntraced(function* (input: {
    readonly threadId: ThreadId;
    readonly providerThreadId: ProviderThreadId | null;
    readonly usedTokens: number;
    readonly maxTokens: number | null;
    readonly autoCompactThreshold: number | null;
    readonly source: "provider_turn" | "provider_thread";
  }) {
    const currentSettings = yield* readSettings;
    if (!currentSettings.handheldCompactionEnabled) return;
    if ((yield* store.get(input.threadId).pipe(Effect.orElseSucceed(() => null))) !== null) {
      return;
    }

    const records = yield* projections
      .getThreadRecords(input.threadId, ["runs", "providerThreads"], {
        runStatuses: ["preparing", "starting", "running", "waiting"],
        ...(input.providerThreadId === null ? {} : { providerThreadIds: [input.providerThreadId] }),
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (
      records === null ||
      records.thread.deletedAt !== null ||
      records.thread.archivedAt !== null
    ) {
      return;
    }
    if (
      records.thread.activeProviderThreadId === null ||
      input.providerThreadId !== records.thread.activeProviderThreadId
    ) {
      return;
    }

    const sessionThreshold =
      input.autoCompactThreshold === null
        ? yield* querySessionThreshold(records, input.providerThreadId)
        : undefined;
    const autoCompactThreshold = yield* resolveAutoCompactThreshold(records, {
      reported: input.autoCompactThreshold ?? sessionThreshold ?? null,
      maxTokens: input.maxTokens,
    });
    const triggerThresholdTokens = computeHandheldTriggerThreshold(
      { autoCompactThreshold, maxTokens: input.maxTokens },
      currentSettings.handheldCompactionThresholdRatio,
    );
    if (triggerThresholdTokens === null || input.usedTokens < triggerThresholdTokens) {
      return;
    }

    const usage: HandheldCompactionUsageSnapshot = {
      usedTokens: input.usedTokens,
      maxTokens: input.maxTokens,
      autoCompactThreshold,
      triggerThresholdTokens,
      source: input.source,
    };

    const hasActiveRun = records.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status));
    if (hasActiveRun) {
      pendingThresholds.set(input.threadId, {
        providerThreadId: input.providerThreadId,
        usage,
      });
      yield* store.markPendingPause(input.threadId);
      return;
    }

    yield* startInternal({
      threadId: input.threadId,
      triggerReason: "threshold",
      usageOverride: usage,
      providerThreadIdOverride: input.providerThreadId,
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("handheld compaction threshold pause failed", {
          threadId: input.threadId,
          cause: Cause.pretty(cause),
        }),
      ),
    );
  });

  const handleReseedRunUpdated = Effect.fn("HandheldCompactionService.handleReseedRunUpdated")(
    function* (threadId: ThreadId, runId: RunId, status: string) {
      const result = yield* threadLocks.withLock(
        threadId,
        Effect.gen(function* () {
          const existing = yield* store.get(threadId).pipe(Effect.orElseSucceed(() => null));
          if (
            existing === null ||
            existing.status !== "reseeding" ||
            existing.reseedRunId !== runId
          ) {
            return "ignored" as const;
          }
          if (status === "completed") {
            yield* store.delete(threadId).pipe(Effect.orElseSucceed(() => false));
            yield* publish(threadId, null);
            return "completed" as const;
          }
          if (TERMINAL_FAILED_RUN_STATUSES.has(status)) {
            yield* stripFailedCompactionSummaries(threadId, runId);
            const reverted: HandheldCompactionSession = {
              ...existing,
              status: "paused_for_compaction",
              reseedRunId: null,
              reseedError: clampError(
                `Fresh reseed run ${status}. Your curated checklist was preserved.`,
              ),
              updatedAt: nextUpdatedAt(existing.updatedAt, yield* DateTime.now),
            };
            yield* store.upsert(reverted).pipe(Effect.orElseSucceed(() => undefined));
            yield* publish(threadId, reverted);
            return "reverted" as const;
          }
          return "ignored" as const;
        }),
      );
      if (result === "completed") {
        yield* resumeHeldQueue(threadId);
      }
    },
  );

  const onDomainEvent = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    switch (event.type) {
      case "provider-turn.updated": {
        const usage = event.payload.tokenUsage;
        if (usage === undefined) return;
        yield* handleUsageObservation({
          threadId: event.threadId,
          providerThreadId: event.payload.providerThreadId,
          usedTokens: usage.usedTokens,
          maxTokens: usage.maxTokens ?? null,
          autoCompactThreshold: usage.autoCompactThreshold ?? null,
          source: "provider_turn",
        });
        return;
      }
      case "provider-thread.updated": {
        const contextUsage = event.payload.contextUsage;
        if (contextUsage == null) return;
        yield* handleUsageObservation({
          threadId: event.threadId,
          providerThreadId: event.payload.id,
          usedTokens: contextUsage.usedTokens,
          maxTokens: contextUsage.maxTokens ?? null,
          autoCompactThreshold: contextUsage.autoCompactThreshold ?? null,
          source: "provider_thread",
        });
        return;
      }
      case "run.updated": {
        yield* handleReseedRunUpdated(event.threadId, event.payload.id, event.payload.status);
        if (event.payload.status === "completed") {
          const pending = pendingThresholds.get(event.threadId);
          if (pending === undefined) return;
          pendingThresholds.delete(event.threadId);
          const currentSettings = yield* readSettings;
          if (!currentSettings.handheldCompactionEnabled) {
            yield* store.clearPendingPause(event.threadId);
            return;
          }
          yield* startInternal({
            threadId: event.threadId,
            triggerReason: "threshold",
            usageOverride: pending.usage,
            providerThreadIdOverride: pending.providerThreadId,
          }).pipe(
            Effect.catchCause((cause) =>
              store.clearPendingPause(event.threadId).pipe(
                Effect.andThen(
                  Effect.logWarning("handheld compaction turn-end pause failed", {
                    threadId: event.threadId,
                    cause: Cause.pretty(cause),
                  }),
                ),
              ),
            ),
          );
        } else if (TERMINAL_FAILED_RUN_STATUSES.has(event.payload.status)) {
          const activeRecords = yield* projections
            .getThreadRecords(event.threadId, ["runs"], {
              runStatuses: ["preparing", "starting", "running", "waiting"],
            })
            .pipe(Effect.orElseSucceed(() => null));
          const hasActiveRun =
            activeRecords?.runs.some((run) => ACTIVE_RUN_STATUSES.has(run.status)) ?? false;
          if (!hasActiveRun) {
            pendingThresholds.delete(event.threadId);
            yield* store.clearPendingPause(event.threadId);
          }
        }
        return;
      }
      case "thread.deleted":
      case "thread.archived": {
        pendingThresholds.delete(event.threadId);
        const deleted = yield* store.delete(event.threadId).pipe(Effect.orElseSucceed(() => false));
        if (deleted) {
          yield* publish(event.threadId, null);
        }
        return;
      }
      default:
        return;
    }
  });

  const reconcileOnStartup = Effect.fn("HandheldCompactionService.reconcileOnStartup")(
    function* () {
      const activeSessions = yield* store.listActive().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("handheld compaction startup reconciliation read failed", {
            cause: Cause.pretty(cause),
          }).pipe(Effect.as([] as ReadonlyArray<HandheldCompactionSession>)),
        ),
      );

      for (const session of activeSessions) {
        if (session.status === "extracting") {
          const failed: HandheldCompactionSession = {
            ...session,
            status: "failed",
            items: session.items.filter((item) => item.source === "manual"),
            extractionError: clampError(
              "Checklist extraction was interrupted by a server restart. Retry extraction or cancel.",
            ),
            updatedAt: nextUpdatedAt(session.updatedAt, yield* DateTime.now),
          };
          yield* store.upsert(failed).pipe(Effect.ignore);
          yield* publish(session.threadId, failed);
          continue;
        }
        if (session.status === "reseeding") {
          const run =
            session.reseedRunId === null
              ? undefined
              : yield* projections
                  .getRun(session.threadId, session.reseedRunId)
                  .pipe(Effect.orElseSucceed(() => undefined));
          if (run?.status === "completed") {
            yield* store.delete(session.threadId).pipe(Effect.ignore);
            yield* publish(session.threadId, null);
            yield* resumeHeldQueue(session.threadId);
            continue;
          }
          if (
            run === undefined ||
            run.status === "queued" ||
            TERMINAL_FAILED_RUN_STATUSES.has(run.status)
          ) {
            if (run !== undefined && TERMINAL_FAILED_RUN_STATUSES.has(run.status)) {
              yield* stripFailedCompactionSummaries(session.threadId, run.id);
            }
            const reverted: HandheldCompactionSession = {
              ...session,
              status: "paused_for_compaction",
              reseedRunId: null,
              reseedError: clampError(
                "Fresh reseed did not finish before restart. Your curated checklist was preserved.",
              ),
              updatedAt: nextUpdatedAt(session.updatedAt, yield* DateTime.now),
            };
            yield* store.upsert(reverted).pipe(Effect.ignore);
            yield* publish(session.threadId, reverted);
          }
        }
      }
    },
  );

  const startWatcher = Effect.fn("HandheldCompactionService.startWatcher")(function* () {
    yield* reconcileOnStartup();
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, onDomainEvent));
  });

  return HandheldCompactionService.of({
    get,
    subscribe,
    start,
    retryExtract,
    mutate,
    confirmReseed,
    cancel,
    reconcileOnStartup,
    startWatcher,
  });
});

export const layer = Layer.effect(HandheldCompactionService, make);
