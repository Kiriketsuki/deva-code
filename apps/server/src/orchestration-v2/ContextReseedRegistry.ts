import {
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
  HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS,
  HANDHELD_COMPACTION_MAX_SECTIONS,
  HANDHELD_COMPACTION_MAX_SECTION_ITEMS,
  HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS,
  estimateHandheldTokenCount,
  getHandheldCompactionProviderCapability,
  type ContextReseedSection,
  type HandheldCompactionChecklistCategory,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionSession,
  type HandheldCompactionTriggerReason,
  type HandheldCompactionUsageSnapshot,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ProviderThreadId,
  type ThreadId,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

export class ContextReseedProviderError extends Schema.TaggedError<ContextReseedProviderError>()(
  "ContextReseedProviderError",
  {
    providerKey: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Context reseed provider '${this.providerKey}' failed.`;
  }
}

export interface ContextReseedCollectInput {
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly visibleItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly usage: HandheldCompactionUsageSnapshot;
  readonly triggerReason: HandheldCompactionTriggerReason;
}

export interface ContextReseedProvider {
  readonly key: string;
  readonly priority: number;
  readonly collect: (
    input: ContextReseedCollectInput,
  ) => Effect.Effect<ContextReseedSection | null, ContextReseedProviderError>;
}

export class ContextReseedRegistry extends Context.Service<
  ContextReseedRegistry,
  {
    readonly register: (provider: ContextReseedProvider) => Effect.Effect<void>;
    readonly list: () => Effect.Effect<ReadonlyArray<ContextReseedProvider>>;
    readonly collectAll: (
      input: ContextReseedCollectInput,
    ) => Effect.Effect<ReadonlyArray<ContextReseedSection>>;
  }
>()("deva/orchestration-v2/ContextReseedRegistry") {}

const compareByPriorityAndKey = (
  left: { readonly priority: number; readonly key: string },
  right: { readonly priority: number; readonly key: string },
): number => left.priority - right.priority || left.key.localeCompare(right.key);

const MAX_PROVIDER_KEY_CHARS = 128;
const MAX_SECTION_TITLE_CHARS = 200;
const MAX_ITEM_ID_CHARS = 128;
const MAX_ITEM_FILE_PATH_CHARS = 1_024;

function clampString(
  value: string,
  maxChars: number,
): { readonly text: string; readonly clamped: boolean } {
  if (value.length <= maxChars) return { text: value, clamped: false };
  return { text: value.slice(0, maxChars), clamped: true };
}

function clampSection(
  section: ContextReseedSection,
  fallbackProviderKey: string,
): { readonly section: ContextReseedSection; readonly reasons: ReadonlyArray<string> } {
  const reasons: Array<string> = [];

  const rawProviderKey = section.providerKey.trim() || fallbackProviderKey.trim() || "reseed";
  const clampedKey = clampString(rawProviderKey, MAX_PROVIDER_KEY_CHARS);
  if (clampedKey.clamped) reasons.push("provider_key_truncated");

  const rawTitle = section.title.trim() || clampedKey.text;
  const clampedTitle = clampString(rawTitle, MAX_SECTION_TITLE_CHARS);
  if (clampedTitle.clamped) reasons.push("title_truncated");

  const priority = Number.isFinite(section.priority) ? Math.trunc(section.priority) : 0;
  if (priority !== section.priority) reasons.push("priority_normalized");

  const clampedMarkdown = clampString(
    section.markdown,
    HANDHELD_COMPACTION_MAX_SECTION_MARKDOWN_CHARS,
  );
  if (clampedMarkdown.clamped) reasons.push("markdown_truncated");

  let itemsChanged = false;
  let clampedItems: ReadonlyArray<HandheldCompactionChecklistItem> | undefined;
  if (section.items !== undefined) {
    if (section.items.length > HANDHELD_COMPACTION_MAX_SECTION_ITEMS) {
      reasons.push("items_capped");
      itemsChanged = true;
    }
    const nextItems: Array<HandheldCompactionChecklistItem> = [];
    for (const item of section.items.slice(0, HANDHELD_COMPACTION_MAX_SECTION_ITEMS)) {
      const trimmedText = item.text.trim();
      if (trimmedText.length === 0) {
        reasons.push("empty_item_dropped");
        itemsChanged = true;
        continue;
      }
      const clampedText = clampString(trimmedText, HANDHELD_COMPACTION_MAX_ITEM_TEXT_CHARS);
      if (clampedText.clamped) {
        reasons.push("item_text_truncated");
        itemsChanged = true;
      }
      const rawId = item.id.trim() || `${clampedKey.text}-item-${nextItems.length + 1}`;
      const clampedId = clampString(rawId, MAX_ITEM_ID_CHARS);
      if (clampedId.clamped) itemsChanged = true;

      const trimmedFilePath = item.filePath?.trim();
      const clampedFilePath =
        trimmedFilePath !== undefined && trimmedFilePath.length > 0
          ? clampString(trimmedFilePath, MAX_ITEM_FILE_PATH_CHARS).text
          : undefined;
      const trimmedItemProviderKey = item.providerKey?.trim();
      const clampedItemProviderKey =
        trimmedItemProviderKey !== undefined && trimmedItemProviderKey.length > 0
          ? clampString(trimmedItemProviderKey, MAX_PROVIDER_KEY_CHARS).text
          : undefined;

      const validItemTokens =
        !clampedText.clamped && Number.isInteger(item.tokenEstimate) && item.tokenEstimate >= 0;
      const itemTokenEstimate = validItemTokens
        ? item.tokenEstimate
        : estimateHandheldTokenCount(clampedText.text);

      nextItems.push({
        id: clampedId.text,
        category: item.category,
        text: clampedText.text,
        checked: item.checked,
        ...(item.pinned === undefined ? {} : { pinned: item.pinned }),
        source: item.source,
        ...(clampedItemProviderKey === undefined ? {} : { providerKey: clampedItemProviderKey }),
        ...(clampedFilePath === undefined ? {} : { filePath: clampedFilePath }),
        tokenEstimate: itemTokenEstimate,
      });
    }
    clampedItems = nextItems;
  }

  const contentClamped = clampedMarkdown.clamped || itemsChanged;
  const validSectionTokens =
    !contentClamped && Number.isInteger(section.tokenEstimate) && section.tokenEstimate >= 0;
  const tokenEstimate = validSectionTokens
    ? section.tokenEstimate
    : estimateHandheldTokenCount(clampedMarkdown.text) +
      (clampedItems ?? []).reduce((sum, item) => sum + item.tokenEstimate, 0);

  return {
    section: {
      providerKey: clampedKey.text,
      title: clampedTitle.text,
      priority,
      markdown: clampedMarkdown.text,
      ...(clampedItems === undefined ? {} : { items: clampedItems }),
      included: section.included,
      ...(section.required === undefined ? {} : { required: section.required }),
      tokenEstimate,
    },
    reasons,
  };
}

const make = Effect.gen(function* () {
  const providersRef = yield* Ref.make<ReadonlyMap<string, ContextReseedProvider>>(new Map());

  const register = Effect.fn("ContextReseedRegistry.register")(function* (
    provider: ContextReseedProvider,
  ) {
    yield* Ref.update(providersRef, (current) => {
      const next = new Map(current);
      next.set(provider.key, provider);
      return next;
    });
  });

  const list = Effect.fn("ContextReseedRegistry.list")(function* () {
    const providers = yield* Ref.get(providersRef);
    return [...providers.values()].toSorted(compareByPriorityAndKey);
  });

  const collectAll = Effect.fn("ContextReseedRegistry.collectAll")(function* (
    input: ContextReseedCollectInput,
  ) {
    const providers = yield* list();
    const collected = yield* Effect.forEach(providers, (provider) =>
      provider.collect(input).pipe(
        Effect.flatMap((section) => {
          if (section === null) return Effect.succeed(null);
          const clamped = clampSection(section, provider.key);
          if (clamped.reasons.length === 0) return Effect.succeed(clamped.section);
          return Effect.logWarning("context reseed section exceeded schema limits; clamped", {
            threadId: input.threadId,
            providerKey: clamped.section.providerKey,
            reasons: [...new Set(clamped.reasons)],
          }).pipe(Effect.as(clamped.section));
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("context reseed provider failed; skipping section", {
                threadId: input.threadId,
                providerKey: provider.key,
                cause: Cause.pretty(cause),
              }).pipe(Effect.as(null)),
        ),
      ),
    );
    const sorted = collected
      .filter((section): section is ContextReseedSection => section !== null)
      .toSorted(
        (left, right) =>
          left.priority - right.priority || left.providerKey.localeCompare(right.providerKey),
      );
    if (sorted.length > HANDHELD_COMPACTION_MAX_SECTIONS) {
      yield* Effect.logWarning("context reseed sections exceeded limit; dropping excess sections", {
        threadId: input.threadId,
        totalSections: sorted.length,
        maxSections: HANDHELD_COMPACTION_MAX_SECTIONS,
      });
      return sorted.slice(0, HANDHELD_COMPACTION_MAX_SECTIONS);
    }
    return sorted;
  });

  return ContextReseedRegistry.of({ register, list, collectAll });
});

export const layer = Layer.effect(ContextReseedRegistry, make);

const CATEGORY_HEADINGS: Readonly<Record<HandheldCompactionChecklistCategory, string>> = {
  goal: "Goals",
  decision: "Decisions",
  active_work: "Active Work",
  file: "Key Files",
  constraint: "Constraints",
  open_question: "Open Questions",
};

/**
 * Quotes standalone slash commands and any line-leading `/token` so ACP and Antigravity harnesses
 * treat reseed text strictly as context and never execute inline slash commands.
 */
function quoteHandheldSlashCommands(text: string): string {
  const withStandaloneQuoted = text.replace(
    /(^|[\s(])(\/[a-zA-Z][a-zA-Z0-9:_-]*)(?=$|[\s.,;:!?)])/gm,
    "$1`$2`",
  );
  return withStandaloneQuoted.replace(/^(\s*)(\/\S+)/gm, "$1`$2`");
}

function formatChecklistBullet(item: HandheldCompactionChecklistItem): string {
  const pinMarker = item.pinned === true ? "[pinned] " : "";
  const fileSuffix =
    item.filePath !== undefined && !item.text.includes(item.filePath)
      ? ` (\`${item.filePath}\`)`
      : "";
  return `- ${pinMarker}${item.text}${fileSuffix}`;
}

export interface CompileHandheldReseedPromptOptions {
  readonly driverKind?: string | undefined;
  readonly coveredRunOrdinals?: { readonly from: number; readonly to: number } | undefined;
  readonly followUpPrompt?: string | undefined;
  readonly quoteSlashCommands?: boolean | undefined;
}

/**
 * Deterministically compiles curated checklist items, user notes, included reseed sections,
 * and a `deva_thread_read` recovery pointer into a fresh-context reseed opening prompt.
 */
export function compileHandheldReseedPrompt(
  session: Pick<HandheldCompactionSession, "id" | "threadId" | "items" | "sections" | "userNotes">,
  options: CompileHandheldReseedPromptOptions = {},
): string {
  const shouldQuoteSlash =
    options.quoteSlashCommands ??
    (options.driverKind !== undefined
      ? getHandheldCompactionProviderCapability(options.driverKind).quoteSlashCommands
      : false);
  const sanitize = (value: string) =>
    shouldQuoteSlash ? quoteHandheldSlashCommands(value) : value;

  const blocks: Array<string> = [
    "# Context Reseed: Curated Handoff",
    "This session starts with a fresh context window seeded from a human-curated handoff checklist. Treat the curated items below as active working context.",
  ];

  // [1] Checked checklist items grouped deterministically across all 6 canonical categories.
  const checkedItems = session.items.filter((item) => item.checked);
  const groupedLines: Array<string> = [];
  for (const category of HANDHELD_COMPACTION_CHECKLIST_CATEGORIES) {
    const categoryItems = checkedItems.filter((item) => item.category === category);
    if (categoryItems.length === 0) continue;
    groupedLines.push(`### ${CATEGORY_HEADINGS[category]}`);
    for (const item of categoryItems) {
      groupedLines.push(sanitize(formatChecklistBullet(item)));
    }
    groupedLines.push("");
  }
  if (groupedLines.length > 0) {
    blocks.push("## Curated Checklist", groupedLines.join("\n").trimEnd());
  }

  const trimmedNotes = session.userNotes.trim();
  if (trimmedNotes.length > 0) {
    blocks.push("## Additional Notes", sanitize(trimmedNotes));
  }

  // [2] Included ContextReseedSections sorted ascending by priority then providerKey.
  const includedSections = session.sections
    .filter((section) => section.included)
    .toSorted(
      (left, right) =>
        left.priority - right.priority || left.providerKey.localeCompare(right.providerKey),
    );
  for (const section of includedSections) {
    const sectionParts: Array<string> = [`## ${sanitize(section.title)}`];
    const markdown = section.markdown.trim();
    if (markdown.length > 0) {
      sectionParts.push(sanitize(markdown));
    }
    const sectionItems = (section.items ?? []).filter((item) => item.checked);
    if (sectionItems.length > 0) {
      sectionParts.push(
        sectionItems.map((item) => sanitize(formatChecklistBullet(item))).join("\n"),
      );
    }
    blocks.push(sectionParts.join("\n\n"));
  }

  // [3] Recovery pointer with threadId, covered run range, and deva_thread_read instruction.
  const runRangeLine =
    options.coveredRunOrdinals === undefined
      ? "Prior runs remain archived in Deva Code history."
      : `Prior archived run range: ${options.coveredRunOrdinals.from}-${options.coveredRunOrdinals.to}.`;
  blocks.push(
    [
      "## Prior History Recovery",
      `Thread: ${session.threadId} (handoff ${session.id}). ${runRangeLine}`,
      `Recover earlier details only when needed via deva_thread_read({threadId:"${session.threadId}",view:"activity",maxCharsPerItem:4000}).`,
    ].join("\n"),
  );

  // [4] Optional immediate follow-up instruction from the user.
  const trimmedFollowUp = options.followUpPrompt?.trim() ?? "";
  if (trimmedFollowUp.length > 0) {
    blocks.push("## Next Instruction", sanitize(trimmedFollowUp));
  } else {
    blocks.push(
      "## Next Instruction",
      "Acknowledge the reseeded context briefly and continue from the active work above.",
    );
  }

  return blocks.join("\n\n");
}
