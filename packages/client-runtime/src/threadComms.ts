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
  text: string;
  summary: string;
  senderThreadId: ThreadId | null;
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
export interface ThreadCommsPartitionResult {
  readonly conversationItems: readonly ProjectedItem[];
  readonly commsEntries: readonly ThreadCommsEntry[];
  readonly counts: Readonly<
    Record<
      "total" | "peer" | "system" | "internalReplies" | "silent" | "running" | "errors",
      number
    >
  >;
}

export function formatCommsBadgeCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

function isOpaqueThreadIdentifier(value: string): boolean {
  return /^(?:mcp|thread|run):|%3a/i.test(value.trim());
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
export function summarizeCommsText(text: string): string {
  const firstLine = text.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const line = firstLine.replace(/\s+\[[a-z0-9_.-]+\]$/i, "").trim();
  const title = settledTitle(line);
  return title ? title.trim() + " settled" : line || firstLine;
}

function systemSource(
  envelope: Extract<CommsEnvelope, { origin: "system_event" }>,
  text: string,
  current?: ThreadId | null,
) {
  const ids = new Set<ThreadId>();
  function add(value?: string) {
    if (
      !value ||
      value === current ||
      /^(?:run|wait|bus|event|notification):/i.test(value) ||
      !/^[\w.:%-]+$/.test(value)
    )
      return;
    ids.add(ThreadId.make(value));
  }
  // Other wake sources include parent runs, notification keys and wait IDs.
  if (
    /^(?:thread\.|pr\.|event_bus\.batch$)/.test(envelope.eventType) ||
    /^(?:mcp:|thread:|[a-f0-9]{8}-)/i.test(envelope.sourceId ?? "")
  )
    add(envelope.sourceId);
  for (const line of text.split(/\r?\n/)) {
    const settled = /\bsettled \(([\w.:%-]+)\)/i.exec(line);
    const thread = /\bThread ([\w.:%-]+)/i.exec(line);
    const reference = /\(((?:mcp:|thread:|[a-f0-9]{8}-)[\w.:%-]+)\)/i.exec(line);
    add(settled?.[1] ?? thread?.[1] ?? reference?.[1]);
  }
  const [senderThreadId = null, ...mentionedThreadIds] = ids;
  return {
    senderThreadId,
    mentionedThreadIds,
    linkedSender: null,
    senderTitle: settledCommsTitle(text),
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
  return {
    kind: envelope.origin === "inter_thread" ? "peer" : "system",
    messageId: item.messageId,
    runId: item.runId,
    createdAt: DateTime.formatIso(item.startedAt ?? item.updatedAt),
    text,
    summary: summarizeCommsText(text),
    isSteer,
    ...(envelope.origin === "system_event"
      ? systemSource(envelope, item.text, current)
      : {
          senderThreadId: envelope.senderThreadId ?? item.senderThreadId ?? null,
          mentionedThreadIds: [],
          linkedSender,
          senderTitle:
            readableCommsTitle(envelope.senderTitle) ?? readableCommsTitle(linkedSender?.title),
        }),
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
  entry.isRunning ||= activeStatus(item.status) || entry.internalReplyStreaming;
  if (!entry.isRunning) {
    entry.durationMs = Math.max(
      entry.durationMs ?? 0,
      DateTime.toEpochMillis(item.completedAt ?? item.updatedAt) - Date.parse(entry.createdAt),
    );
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

export function threadCommsReadState(key: string, hydrated: boolean, latest: MessageId | null) {
  function markSeen() {
    if (seenCommsByThreadKey.get(key) === latest) return;
    seenCommsByThreadKey.set(key, latest);
    for (const notify of listeners) notify();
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
  let first = options?.hasMoreHistory !== true;
  for (const projected of visibleTurnItems) {
    const { item } = projected;
    const lane = item.runId === null ? undefined : runLane.get(item.runId);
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
        conversationItems.push(projected);
      } else {
        const steer =
          lane === "conversation" &&
          (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");
        const entry = makeEntry(item, envelope, steer, options?.currentThreadId);
        commsEntries.push(entry);
        if (!steer && item.runId !== null) runLane.set(item.runId, entry);
      }
    } else if (lane === undefined || lane === "conversation" || staysVisible(item)) {
      conversationItems.push(projected);
    } else absorb(lane, item);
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
  const result = {
    conversationItems: commsEntries.length ? conversationItems : visibleTurnItems,
    commsEntries,
    counts,
  };
  cache.set(key, result);
  partitions.set(visibleTurnItems, cache);
  return result;
}
