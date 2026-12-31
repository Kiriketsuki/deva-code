import {
  isCompactionCommandMessage,
  isThreadMoveMessage,
  resolveMessageEnvelope,
  ThreadId,
  type MessageId,
  type MessageEnvelope,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2ProjectedTurnItem as ProjectedItem,
  type OrchestrationV2TurnItem as Item,
  type OrchestrationV2RemoteTaskChild,
  type RunId,
  type TurnItemId,
} from "@deva/contracts";
import { withoutNeedsYouAnswerMarks } from "@deva/shared/needsYouAnswer";
import { hasThreadLinks, parseThreadLinkHref, type ThreadLink } from "@deva/shared/threadLinks";
import {
  homeWidgetIdFromToolItem,
  htmlRenderFromToolItem,
  mcpAppFromToolItem,
  sentMessageFromToolItem,
} from "@deva/shared/toolOutput";
import { DateTime } from "effect";
import { turnItemIsWithdrawnReply } from "./state/turnItemPresentation.ts";
import { resolveUserMessagePresentation } from "./userMessage.ts";

type UserItem = Extract<Item, { type: "user_message" }>;
type CommsEnvelope = Exclude<MessageEnvelope, { origin: "human" }>;

export interface ThreadCommsWorkStep {
  readonly id: TurnItemId;
  readonly kind:
    | "command"
    | "file"
    | "search"
    | "tool"
    | "subagent"
    | "reasoning"
    | "error"
    | "other";
  readonly label: string;
  readonly detail: string | null;
  readonly status: "running" | "failed" | "completed";
  readonly childThreadId: ThreadId | null;
  readonly remoteChild?: OrchestrationV2RemoteTaskChild;
}

interface Entry {
  kind: "peer" | "system";
  messageId: MessageId;
  runId: RunId | null;
  createdAt: string;
  latestAt: string;
  text: string;
  summary: string;
  summaryNeedsTitle: boolean;
  hasChildResults: boolean;
  isBatchEvent: boolean;
  senderThreadId: ThreadId | null;
  senderLinkedInText: boolean;
  mentionedThreadIds: readonly ThreadId[];
  linkedSender: OrchestrationV2LinkedSender | null;
  senderTitle: string | null;
  isSteer: boolean;
  isRunning: boolean;
  workCount: number;
  workSteps: ThreadCommsWorkStep[];
  durationMs: number | null;
  errorText: string | null;
  internalReplyText: string | null;
  internalReplyPrefixText: string | null;
  internalReplyStreamingText: string | null;
  internalReplyItemId: TurnItemId | null;
  internalReplyStreaming: boolean;
}
export type ThreadCommsEntry = Readonly<Omit<Entry, "workSteps">> & {
  readonly workSteps: readonly ThreadCommsWorkStep[];
};
export interface ThreadCommsTrailingSummary {
  /** Comms turns that ran after the last main-chat item (or all loaded Comms if main chat is empty). */
  readonly count: number;
  /** Non-running, non-errored Comms turns after the last main-chat item. */
  readonly succeededCount: number;
  /** Currently running Comms turns after the last main-chat item. */
  readonly runningCount: number;
  /** Latest ISO timestamp among Comms activity after the last main-chat item. */
  readonly latestAt: string;
  /** Current status of the latest Comms entry after the last main-chat item. */
  readonly latestStatus: "running" | "failed" | "completed";
  /** Latest Comms message id in the trailing window. */
  readonly latestMessageId: MessageId;
  /** Summary text of the latest Comms entry after the last main-chat item. */
  readonly latestSummary: string;
  /** True when the last main-chat turn ended in a failed error item and later Comms turns ran after it. */
  readonly supersedesConversationError: boolean;
}
export interface ThreadCommsPartitionResult {
  readonly conversationItems: readonly ProjectedItem[];
  readonly commsEntries: readonly ThreadCommsEntry[];
  readonly counts: Readonly<
    Record<
      "total" | "peer" | "system" | "internalReplies" | "silent" | "running" | "errors",
      number
    >
  >;
  /** True only when the latest Comms entry itself ended in an error. */
  readonly hasLatestError: boolean;
  /** Summary of Comms activity that occurred after the last visible main-chat item, if any. */
  readonly afterConversation: ThreadCommsTrailingSummary | null;
}

export function formatCommsBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function isOpaqueThreadIdentifier(value: string): boolean {
  const trimmed = value.trim();
  return /^(?:mcp|thread|run):[^\s]+$/i.test(trimmed) || /^[^\s]*%3a[^\s]*$/i.test(trimmed);
}

export function readableCommsTitle(value: string | null | undefined): string | null {
  const title = value?.trim();
  return title && !isOpaqueThreadIdentifier(title) ? title : null;
}

const legacySettled = /^Child thread \S+ \((.+)\) settled at .+$/i;
const titledSettled = /^(.+) settled (?:\([^)]+\) )?at \d{4}-\d{2}-\d{2}T\S+$/;
function settledTitle(line: string) {
  return legacySettled.exec(line)?.[1] ?? titledSettled.exec(line)?.[1];
}
export function settledCommsTitle(text: string): string | null {
  const title = settledTitle(text.trim().replace(/\.?\s+\[[\w.-]+\]$/, ""));
  return title?.startsWith("Child thread ") ? null : readableCommsTitle(title);
}
export interface ThreadCommsChildResultSection {
  readonly kind: "child_result";
  readonly key: string;
  readonly heading: string;
  readonly reasons: string | null;
  readonly answer: string | null;
  readonly link: ThreadLink;
  readonly title: string | null;
  readonly status: string;
}

export interface ThreadCommsPlainSection {
  readonly kind: "plain";
  readonly key: string;
  readonly text: string;
}

export type ThreadCommsBodySection = ThreadCommsChildResultSection | ThreadCommsPlainSection;

// Matches only the server-authored heading line from `ParentRunNotice.resultText`.
const CHILD_RESULT_HEADING =
  /^(?:\[(?<label>(?:\\[^\r\n]|[^\\[\]\r\n])*)\]\((?:<(?<angleHref>[^\s<>]+)>|(?<href>[^\s<>)]+))\)|<(?<autolink>[^\s<>]+)>)\s+(?<status>(?:completed|failed|stopped|replied|is now idle|paused for quota)\.)$/;
const LEGACY_BATCH_HEADER = /^\d+\s+orchestration bus events arrived:/i;

function fastLabelText(label: string): string {
  return label.replace(/\\([!-/:-@[-`{-~])|&#(\d+);/g, (match, escaped?: string, code?: string) => {
    if (escaped !== undefined) return escaped;
    const point = Number(code);
    return Number.isInteger(point) && point > 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : match;
  });
}

interface ParsedChildResultHeading {
  readonly link: ThreadLink;
  readonly title: string | null;
  readonly status: string;
}

function parseChildResultHeading(line: string): ParsedChildResultHeading | null {
  if (!hasThreadLinks(line)) return null;
  const match = CHILD_RESULT_HEADING.exec(line.trim());
  if (!match) return null;
  const href = match.groups?.angleHref ?? match.groups?.href ?? match.groups?.autolink;
  const link = href ? parseThreadLinkHref(href) : null;
  if (!link) return null;
  const rawLabel = match.groups?.label;
  const decoded = rawLabel === undefined ? "" : fastLabelText(rawLabel).trim();
  const title =
    decoded && parseThreadLinkHref(decoded) === null ? readableCommsTitle(decoded) : null;
  return { link, title, status: match.groups!.status! };
}

function formatHeadingSummary(parsed: ParsedChildResultHeading): string {
  return parsed.title ? `${parsed.title} ${parsed.status}` : parsed.status;
}

/**
 * Splits a child-result entry into per-child sections with separate headings and answers so each
 * child heading stays navigable even when its answer exceeds the single-card parser limits.
 */
export function parseCommsBodySections(
  text: string,
  isBatch: boolean,
): readonly ThreadCommsBodySection[] {
  if (!hasThreadLinks(text) || (isBatch && LEGACY_BATCH_HEADER.test(text.trimStart()))) {
    return [{ kind: "plain", key: "0", text }];
  }
  const lines = text.split(/\r?\n/);
  if (!isBatch) {
    const firstNonEmpty = lines.findIndex((line) => line.trim() !== "");
    if (firstNonEmpty < 0) return [{ kind: "plain", key: "0", text }];
    const parsed = parseChildResultHeading(lines[firstNonEmpty]!);
    if (!parsed) return [{ kind: "plain", key: "0", text }];
    const blankAfter = lines.findIndex((line, idx) => idx > firstNonEmpty && line.trim() === "");
    const reasons =
      blankAfter === -1
        ? lines
            .slice(firstNonEmpty + 1)
            .join("\n")
            .trim()
        : lines
            .slice(firstNonEmpty + 1, blankAfter)
            .join("\n")
            .trim();
    const answer =
      blankAfter === -1
        ? ""
        : lines
            .slice(blankAfter + 1)
            .join("\n")
            .trim();
    return [
      {
        kind: "child_result",
        key: `${firstNonEmpty}:${parsed.link.threadId}`,
        heading: lines[firstNonEmpty]!.trim(),
        reasons: reasons || null,
        answer: answer || null,
        link: parsed.link,
        title: parsed.title,
        status: parsed.status,
      },
    ];
  }

  const sections: ThreadCommsBodySection[] = [];
  let index = 0;
  while (index < lines.length) {
    while (index < lines.length && lines[index]!.trim() === "") index += 1;
    if (index >= lines.length) break;
    const startLine = index;
    const parsed = parseChildResultHeading(lines[index]!);
    if (parsed) {
      const heading = lines[index]!.trim();
      index += 1;
      const reasonLines: string[] = [];
      while (index < lines.length && lines[index]!.trim() !== "" && !/^\s*>/.test(lines[index]!)) {
        reasonLines.push(lines[index]!);
        index += 1;
      }
      // Consume blank lines before a blockquoted answer belonging to this child.
      let probe = index;
      while (probe < lines.length && lines[probe]!.trim() === "") probe += 1;
      const answerLines: string[] = [];
      if (probe < lines.length && /^\s*>/.test(lines[probe]!)) {
        index = probe;
        while (index < lines.length) {
          if (/^\s*>/.test(lines[index]!)) {
            answerLines.push(lines[index]!);
            index += 1;
            continue;
          }
          if (lines[index]!.trim() === "") {
            let next = index + 1;
            while (next < lines.length && lines[next]!.trim() === "") next += 1;
            if (next < lines.length && /^\s*>/.test(lines[next]!)) {
              answerLines.push("");
              index = next;
              continue;
            }
            index = next;
            break;
          }
          break;
        }
      }
      sections.push({
        kind: "child_result",
        key: `${startLine}:${parsed.link.threadId}`,
        heading,
        reasons: reasonLines.join("\n").trim() || null,
        answer: answerLines.join("\n").trim() || null,
        link: parsed.link,
        title: parsed.title,
        status: parsed.status,
      });
    } else {
      const plainLines: string[] = [];
      while (index < lines.length) {
        if (lines[index]!.trim() === "") {
          let next = index + 1;
          while (next < lines.length && lines[next]!.trim() === "") next += 1;
          if (
            next >= lines.length ||
            parseChildResultHeading(lines[next]!) !== null ||
            !/^\s*>/.test(lines[next]!)
          ) {
            index = next;
            break;
          }
        }
        plainLines.push(lines[index]!);
        index += 1;
      }
      const plainText = plainLines.join("\n").trim();
      if (plainText) {
        sections.push({
          kind: "plain",
          key: `${startLine}:${plainText.slice(0, 24)}`,
          text: plainText,
        });
      }
    }
  }
  return sections.length > 0 ? sections : [{ kind: "plain", key: "0", text }];
}

function summarizeLegacyCommsText(text: string): string {
  const firstLine = text.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const line = firstLine.replace(/\s+\[[a-z0-9_.-]+\]$/i, "").trim();
  const title = settledTitle(line);
  return title ? title.trim() + " settled" : line || firstLine;
}

export function summarizeCommsText(text: string): string {
  const firstLine = text.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const parsed = parseChildResultHeading(firstLine);
  if (parsed) return formatHeadingSummary(parsed);
  return summarizeLegacyCommsText(text);
}

function systemSource(
  envelope: Extract<CommsEnvelope, { origin: "system_event" }>,
  text: string,
  current?: ThreadId | null,
) {
  const inlineIds = new Set<ThreadId>();
  const inlineTitles = new Map<ThreadId, string>();
  const inlineHeadings: string[] = [];
  const legacyIds = new Set<ThreadId>();
  function validLegacyId(value?: string): ThreadId | null {
    if (
      !value ||
      value === current ||
      /^(?:run|wait|bus|event|notification):/i.test(value) ||
      !/^[\w.:%-]+$/.test(value)
    )
      return null;
    return ThreadId.make(value);
  }
  function addInline(parsed: ParsedChildResultHeading) {
    if (parsed.link.threadId === current) return;
    inlineIds.add(parsed.link.threadId);
    if (parsed.title && !inlineTitles.has(parsed.link.threadId)) {
      inlineTitles.set(parsed.link.threadId, parsed.title);
    }
  }
  function addLegacy(value?: string) {
    const id = validLegacyId(value);
    if (id) legacyIds.add(id);
  }
  function scanLegacyLines(raw: string) {
    for (const line of raw.split(/\r?\n/)) {
      const settled = /\bsettled \(([\w.:%-]+)\)/i.exec(line);
      const thread = /\bThread ([\w.:%-]+)/i.exec(line);
      const reference = /\(((?:mcp:|thread:|[a-f0-9]{8}-)[\w.:%-]+)\)/i.exec(line);
      addLegacy(settled?.[1] ?? thread?.[1] ?? reference?.[1]);
    }
  }
  const isBatch = envelope.eventType === "event_bus.batch";
  const sections = parseCommsBodySections(text, isBatch);
  const firstChild = !isBatch && sections[0]?.kind === "child_result" ? sections[0] : null;
  if (firstChild) {
    // Only the server-authored heading line belongs to the notice; never scrape child answer prose.
    addInline(firstChild);
    if (inlineIds.size === 0) addLegacy(envelope.sourceId);
  } else {
    // Other wake sources include parent runs, notification keys and wait IDs.
    if (
      /^(?:thread\.|pr\.|event_bus\.batch$)/.test(envelope.eventType) ||
      /^(?:mcp:|thread:|[a-f0-9]{8}-)/i.test(envelope.sourceId ?? "")
    )
      addLegacy(envelope.sourceId);
    for (const section of sections) {
      if (isBatch && section.kind === "child_result") {
        addInline(section);
        inlineHeadings.push(formatHeadingSummary(section));
        continue;
      }
      if (section.kind === "plain") {
        scanLegacyLines(section.text);
      }
    }
  }
  for (const id of inlineIds) legacyIds.delete(id);
  if (inlineIds.size > 0) {
    if (inlineIds.size + legacyIds.size > 1) {
      return {
        hasChildResults: true,
        isBatchEvent: isBatch,
        summaryNeedsTitle: false,
        senderThreadId: null,
        senderLinkedInText: false,
        mentionedThreadIds: [...legacyIds],
        linkedSender: null,
        senderTitle: null,
        batchSummary: inlineHeadings.length > 1 ? inlineHeadings.join(" · ") : null,
      };
    }
    const [onlyId = null] = inlineIds;
    const inlineTitle = onlyId ? (inlineTitles.get(onlyId) ?? null) : null;
    return {
      hasChildResults: true,
      isBatchEvent: isBatch,
      summaryNeedsTitle: Boolean(firstChild && firstChild.title === null),
      senderThreadId: onlyId,
      senderLinkedInText: onlyId !== null,
      mentionedThreadIds: [],
      linkedSender: null,
      senderTitle: inlineTitle ?? settledCommsTitle(text),
      batchSummary: null,
    };
  }
  const [senderThreadId = null, ...mentionedThreadIds] = legacyIds;
  return {
    hasChildResults: false,
    isBatchEvent: isBatch,
    summaryNeedsTitle: false,
    senderThreadId,
    senderLinkedInText: false,
    mentionedThreadIds,
    linkedSender: null,
    senderTitle: settledCommsTitle(text),
    batchSummary: null,
  };
}

function activeStatus(status: string) {
  return status === "running" || status === "in_progress" || status === "pending";
}

function makeEntry(
  item: UserItem,
  envelope: CommsEnvelope,
  isSteer: boolean,
  current?: ThreadId | null,
): Entry {
  const text = withoutNeedsYouAnswerMarks({ ...item, id: item.messageId });
  const linkedSender =
    envelope.origin === "inter_thread"
      ? (envelope.linkedSender ?? item.linkedSender ?? null)
      : null;
  const source =
    envelope.origin === "system_event"
      ? systemSource(envelope, item.text, current)
      : {
          hasChildResults: false,
          isBatchEvent: false,
          summaryNeedsTitle: false,
          senderThreadId: envelope.senderThreadId ?? item.senderThreadId ?? null,
          senderLinkedInText: false,
          mentionedThreadIds: [],
          linkedSender,
          senderTitle:
            readableCommsTitle(envelope.senderTitle) ?? readableCommsTitle(linkedSender?.title),
          batchSummary: null,
        };
  const createdAt = DateTime.formatIso(item.startedAt ?? item.updatedAt);
  return {
    kind: envelope.origin === "inter_thread" ? "peer" : "system",
    messageId: item.messageId,
    runId: item.runId,
    createdAt,
    latestAt: DateTime.formatIso(item.completedAt ?? item.updatedAt),
    text,
    summary:
      source.batchSummary ??
      (source.hasChildResults ? summarizeCommsText(text) : summarizeLegacyCommsText(text)),
    summaryNeedsTitle: source.summaryNeedsTitle,
    hasChildResults: source.hasChildResults,
    isBatchEvent: source.isBatchEvent,
    isSteer,
    senderThreadId: source.senderThreadId,
    senderLinkedInText: source.senderLinkedInText,
    mentionedThreadIds: source.mentionedThreadIds,
    linkedSender: source.linkedSender,
    senderTitle: source.senderTitle,
    isRunning: activeStatus(item.status),
    workCount: 0,
    workSteps: [],
    durationMs: null,
    errorText: null,
    internalReplyText: null,
    internalReplyPrefixText: null,
    internalReplyStreamingText: null,
    internalReplyItemId: null,
    internalReplyStreaming: false,
  };
}

function staysVisible(item: Item) {
  switch (item.type) {
    case "approval_request":
    case "user_input_request":
    case "secret_request":
    case "link_request":
    case "handoff_request":
    case "proposed_plan":
    case "compaction":
    case "fork":
    case "thread_created":
    case "handoff":
      return true;
    case "dynamic_tool":
      return (
        sentMessageFromToolItem(item) !== undefined ||
        htmlRenderFromToolItem(item) !== undefined ||
        mcpAppFromToolItem(item) !== undefined ||
        homeWidgetIdFromToolItem(item) !== undefined
      );
    default:
      return false;
  }
}

function capped(value: string, limit = 4000) {
  return value.length > limit ? value.slice(0, limit - 1).trimEnd() + "…" : value;
}

function preview(value: unknown): string | undefined {
  if (typeof value === "string") return capped(value);
  try {
    const json = JSON.stringify(value);
    return json && capped(json);
  } catch {
    return undefined;
  }
}

function workStep(item: Item): ThreadCommsWorkStep {
  let kind: ThreadCommsWorkStep["kind"] = "other";
  let label = item.title?.trim() || item.type.replaceAll("_", " ");
  let detail: string | undefined;
  let failed =
    item.status === "failed" || item.status === "cancelled" || item.status === "interrupted";
  switch (item.type) {
    case "command_execution":
      kind = "command";
      label = item.input.trim() || label;
      failed ||=
        !!item.outputIndicatesFailure || (item.exitCode !== undefined && item.exitCode !== 0);
      detail = [item.exitCode !== undefined ? "exitCode: " + item.exitCode : null, item.output]
        .filter(Boolean)
        .join("\n");
      break;
    case "file_change": {
      kind = "file";
      label = item.changes?.map((change) => change.path).join(", ") || item.fileName;
      detail =
        item.diffStr ||
        [
          item.changes?.map((change) => change.operation + " " + change.path).join("\n"),
          item.oldStr !== undefined ? "- " + item.oldStr : null,
          item.newStr !== undefined ? "+ " + item.newStr : null,
        ]
          .filter(Boolean)
          .join("\n") ||
        item.fileName;
      break;
    }
    case "web_search":
    case "file_search":
      kind = "search";
      label = (item.type === "file_search" ? item.pattern : item.patterns?.join(", ")) || label;
      detail = preview(item.results);
      break;
    case "dynamic_tool":
      kind = "tool";
      label = item.toolName ?? label;
      detail = [preview(item.input), preview(item.output)].filter(Boolean).join("\n");
      break;
    case "subagent":
      kind = "subagent";
      label = item.title?.trim() || item.remoteChild?.title || item.prompt.trim() || label;
      detail = [item.prompt, item.progress, item.result].filter(Boolean).join("\n\n");
      break;
    case "reasoning":
      kind = "reasoning";
      label = item.text.trim() || label;
      detail = item.text;
      break;
    case "error":
      kind = "error";
      failed = true;
      label = item.failure.message;
      detail = [item.failure.class, item.failure.code, item.failure.message]
        .filter(Boolean)
        .join("\n");
      break;
    case "notification":
      label = item.summary;
      detail = item.detail;
      break;
    case "system_notice":
    case "run_interrupt_request":
    case "run_interrupt_result":
      label = item.title?.trim() || item.message;
      detail = item.message;
      break;
    case "checkpoint":
      detail = preview(item.files);
      break;
    case "todo_list":
      label = item.explanation || label;
      detail = item.steps.map((step) => step.status + " " + step.text).join("\n");
      break;
  }
  const shortLabel = capped(label.split(/\r?\n/, 1)[0] || label, 120);
  if (label !== shortLabel && detail !== label)
    detail = [label, detail].filter(Boolean).join("\n\n");
  return {
    id: item.id,
    kind,
    label: shortLabel,
    detail: detail ? capped(detail) : null,
    status: failed ? "failed" : activeStatus(item.status) ? "running" : "completed",
    childThreadId:
      item.type === "subagent" ? (item.remoteChild?.threadId ?? item.childThreadId) : null,
    ...(item.type === "subagent" && item.remoteChild ? { remoteChild: item.remoteChild } : {}),
  };
}

function absorb(entry: Entry, item: Item) {
  if (turnItemIsWithdrawnReply(item)) return;
  if (item.type === "assistant_message") {
    const text = item.text.trim();
    entry.internalReplyPrefixText = item.streaming ? entry.internalReplyText : null;
    entry.internalReplyStreamingText = item.streaming ? text : null;
    entry.internalReplyStreaming = item.streaming;
    entry.internalReplyItemId = item.id;
    if (text) {
      entry.internalReplyText = entry.internalReplyText
        ? `${entry.internalReplyText}\n\n${text}`
        : text;
    }
  } else {
    entry.workCount = entry.workSteps.push(workStep(item));
    if (item.type === "error") entry.errorText = item.failure.message;
  }
  const itemAtMs = DateTime.toEpochMillis(item.completedAt ?? item.updatedAt);
  if (itemAtMs > Date.parse(entry.latestAt)) {
    entry.latestAt = DateTime.formatIso(item.completedAt ?? item.updatedAt);
  }
  entry.isRunning ||= activeStatus(item.status) || entry.internalReplyStreaming;
  if (!entry.isRunning) {
    entry.durationMs = Math.max(entry.durationMs ?? 0, itemAtMs - Date.parse(entry.createdAt));
  } else entry.durationMs = null;
}

export function commsReplyText(entry: ThreadCommsEntry, live: string | null | undefined) {
  return entry.internalReplyStreaming
    ? [entry.internalReplyPrefixText, live ?? entry.internalReplyStreamingText]
        .filter(Boolean)
        .join("\n\n")
    : entry.internalReplyText;
}

const seenCommsByThreadKey = new Map<string, MessageId | null>();
const listeners = new Set<() => void>();

export function markThreadCommsSeen(key: string, latest: MessageId | null) {
  if (seenCommsByThreadKey.get(key) === latest) return;
  seenCommsByThreadKey.set(key, latest);
  for (const notify of listeners) notify();
}

export function threadCommsReadState(key: string, hydrated: boolean, latest: MessageId | null) {
  function markSeen() {
    markThreadCommsSeen(key, latest);
  }
  return {
    getSnapshot: () => seenCommsByThreadKey.get(key),
    subscribe(notify: () => void) {
      // Seed on the first committed, hydrated view. A null cursor records an empty history.
      if (hydrated && !seenCommsByThreadKey.has(key)) markSeen();
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    markSeen,
  };
}

const partitions = new WeakMap<readonly ProjectedItem[], Map<string, ThreadCommsPartitionResult>>();

export function partitionThreadCommsTurnItems(
  visibleTurnItems: readonly ProjectedItem[],
  options?: {
    readonly currentThreadId?: ThreadId | null;
    readonly workflowOpeningMessageId?: MessageId | null;
    readonly hasMoreHistory?: boolean;
  },
): ThreadCommsPartitionResult {
  const key = `${options?.currentThreadId ?? ""}\0${options?.workflowOpeningMessageId ?? ""}\0${options?.hasMoreHistory ? "1" : "0"}`;
  const cache = partitions.get(visibleTurnItems) ?? new Map<string, ThreadCommsPartitionResult>();
  const cached = cache.get(key);
  if (cached) return cached;
  const conversationItems: ProjectedItem[] = [];
  const commsEntries: Entry[] = [];
  const runLane = new Map<RunId, Entry | "conversation">();
  const entryLastIndex = new Map<Entry, number>();
  const conversationErrorRunIds = new Set<RunId>();
  let lastConversationIndex = -1;
  let lastConversationRunId: RunId | null = null;
  let lastConversationItemIsFailedError = false;
  let first = options?.hasMoreHistory !== true;
  for (let index = 0; index < visibleTurnItems.length; index++) {
    const projected = visibleTurnItems[index]!;
    const { item } = projected;
    const lane = item.runId === null ? undefined : runLane.get(item.runId);
    const pushConversationItem = () => {
      conversationItems.push(projected);
      lastConversationIndex = index;
      if (item.runId !== null) lastConversationRunId = item.runId;
      if (item.type === "error" && item.status === "failed") {
        if (item.runId !== null) conversationErrorRunIds.add(item.runId);
        lastConversationItemIsFailedError = true;
      } else if (item.type === "user_message" || item.type === "assistant_message") {
        lastConversationItemIsFailedError = false;
      }
    };
    if (item.type === "user_message") {
      const envelope = resolveMessageEnvelope(item);
      const message = { ...item, role: "user", id: item.messageId };
      const lifecycleMarker =
        item.idleCompaction !== undefined ||
        item.messageId === options?.workflowOpeningMessageId ||
        isCompactionCommandMessage(message) ||
        isThreadMoveMessage(message);
      const automation =
        item.scheduledTaskId !== undefined ||
        resolveUserMessagePresentation(message).attribution === "automation";
      // Launches without a local caller arrive as peers, including linked environments.
      const brief = first && envelope.origin === "inter_thread";
      if (!lifecycleMarker) first = false;
      if (lifecycleMarker || automation || brief || envelope.origin === "human") {
        if (item.runId !== null) runLane.set(item.runId, "conversation");
        pushConversationItem();
      } else {
        const steer =
          lane === "conversation" &&
          (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");
        const entry = makeEntry(item, envelope, steer, options?.currentThreadId);
        commsEntries.push(entry);
        entryLastIndex.set(entry, index);
        if (!steer && item.runId !== null) runLane.set(item.runId, entry);
      }
    } else if (lane === undefined || lane === "conversation" || staysVisible(item)) {
      pushConversationItem();
    } else {
      absorb(lane, item);
      entryLastIndex.set(lane, index);
    }
  }
  const counts = {
    total: commsEntries.length,
    peer: 0,
    system: 0,
    internalReplies: 0,
    silent: 0,
    running: 0,
    errors: 0,
  };
  for (const entry of commsEntries) {
    counts[entry.kind]++;
    if (entry.isRunning) counts.running++;
    if (entry.errorText !== null) counts.errors++;
    if (entry.internalReplyText || entry.internalReplyStreaming) counts.internalReplies++;
    else if (!entry.isRunning && !entry.isSteer && !entry.errorText) counts.silent++;
  }
  const latestEntry = commsEntries.at(-1);
  const hasLatestError = latestEntry !== undefined && latestEntry.errorText !== null;
  let afterConversation: ThreadCommsTrailingSummary | null = null;
  const trailing = commsEntries.filter(
    (entry) => (entryLastIndex.get(entry) ?? -1) > lastConversationIndex,
  );
  if (trailing.length > 0) {
    const latestTrailing = trailing.at(-1)!;
    let succeededCount = 0;
    let runningCount = 0;
    let latestAt = latestTrailing.latestAt;
    let latestAtMs = Date.parse(latestAt);
    for (const entry of trailing) {
      if (entry.isRunning) runningCount++;
      else if (entry.errorText === null) succeededCount++;
      const entryMs = Date.parse(entry.latestAt);
      if (entryMs > latestAtMs) {
        latestAt = entry.latestAt;
        latestAtMs = entryMs;
      }
    }
    const latestStatus = latestTrailing.isRunning
      ? "running"
      : latestTrailing.errorText !== null
        ? "failed"
        : "completed";
    const supersedesConversationError =
      lastConversationIndex >= 0 &&
      (lastConversationItemIsFailedError ||
        (lastConversationRunId !== null && conversationErrorRunIds.has(lastConversationRunId)));
    afterConversation = {
      count: trailing.length,
      succeededCount,
      runningCount,
      latestAt,
      latestStatus,
      latestMessageId: latestTrailing.messageId,
      latestSummary: latestTrailing.summary,
      supersedesConversationError,
    };
  }
  const result = {
    conversationItems: commsEntries.length ? conversationItems : visibleTurnItems,
    commsEntries,
    counts,
    hasLatestError,
    afterConversation,
  };
  cache.set(key, result);
  partitions.set(visibleTurnItems, cache);
  return result;
}
