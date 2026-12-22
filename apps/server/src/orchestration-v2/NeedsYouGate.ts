import {
  CommandId,
  MessageId,
  resolveMessageEnvelope,
  type GovernanceRoleId,
  type MessageEnvelope,
  type OrchestrationV2ConversationMessage,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import { resolveT3McpToolId } from "@deva/shared/t3McpToolPresentation";

import {
  asksUser,
  type AsksUserSignal,
  type AsksUserTrigger,
} from "../decision/asksUserHeuristic.ts";

/**
 * The post-turn gate for coordinator threads. When an Owner or Orch run ends with a reply that asks
 * the user in plain text and no Needs You card, the server asks the thread once to file the card.
 * The gate never blocks or rewrites a reply. One command id for each run makes it fire once, also
 * across duplicate events and a restart, because the command receipt is stored.
 */

const MESSAGE_ID_PREFIX = "needs-you-gate:";

export const needsYouGateCommandId = (threadId: ThreadId, runId: RunId): CommandId =>
  CommandId.make(`server:needs-you-gate:${threadId}:${runId}`);

export const needsYouGateMessageId = (threadId: ThreadId, runId: RunId): MessageId =>
  MessageId.make(`${MESSAGE_ID_PREFIX}${threadId}:${runId}`);

export const NEEDS_YOU_GATE_TEXT =
  'Deva Code check: your last reply asks the user to decide, confirm, approve or act, and this run made no deva_needs_you call. Create that Needs You card now: call deva_needs_you with action "add", a title, a summary, a category and the options. Do not repeat the question in chat. If the reply asks the user nothing, or an open Needs You card already holds this ask, answer "No card needed."';

export type NeedsYouGateMessage = Pick<
  OrchestrationV2ConversationMessage,
  "id" | "role" | "text" | "createdBy" | "creationSource"
> &
  Partial<
    Pick<
      OrchestrationV2ConversationMessage,
      | "senderThreadId"
      | "linkedSender"
      | "scheduledTaskId"
      | "envelope"
      | "notification"
      | "delegatedCompletion"
    >
  >;

/** How the model sees the steer: a server event about this run, not a person typing. */
export const needsYouGateEnvelope = (runId: RunId): MessageEnvelope => ({
  origin: "system_event",
  eventType: "needs_you_gate",
  sourceId: runId,
  summary: "The last reply asked the user in plain text and made no Needs You card.",
});

/** The fields of a run's assistant_message turn item that say whether it is the turn's answer. */
export interface NeedsYouGateAssistantItem {
  readonly messageId: MessageId;
  readonly phase?: "commentary" | "partial_answer" | "final_answer" | undefined;
  readonly delivery?: "async" | undefined;
}

export interface NeedsYouGateInput {
  readonly enabled: boolean;
  /** From the thread's stored constitution, never from a model message. */
  readonly threadRole: GovernanceRoleId | undefined;
  /** The run's messages, oldest first. */
  readonly messages: ReadonlyArray<NeedsYouGateMessage>;
  /** The run's assistant_message turn items. */
  readonly assistantItems: ReadonlyArray<NeedsYouGateAssistantItem>;
  /** Tool names of the run's tool items. */
  readonly toolNames: ReadonlyArray<string | null>;
  /** The thread filed or changed a Needs You card while the run was going. */
  readonly needsYouTouched: boolean;
}

export type NeedsYouGateVerdict =
  | { readonly steer: true; readonly signal: AsksUserSignal }
  | {
      readonly steer: false;
      readonly reason: "off" | "role" | "own steer" | "needs you called" | "no reply" | "no ask";
    };

/** Who started the run, read from the envelope the model saw: a person, an agent or an event. */
export function runTrigger(messages: ReadonlyArray<NeedsYouGateMessage>): AsksUserTrigger {
  const first = messages.find((message) => message.role === "user");
  if (first === undefined) return "system";
  const origin = resolveMessageEnvelope(first).origin;
  return origin === "human" ? "human" : origin === "inter_thread" ? "agent" : "system";
}

// Codex Code Mode and older servers name the tool in other forms than the presentation table.
const isNeedsYouTool = (name: string | null): boolean =>
  name !== null &&
  (resolveT3McpToolId(name) === "deva_needs_you" || /(?:^|[._]|__)deva_needs_you$/u.test(name));

export function needsYouGateVerdict(input: NeedsYouGateInput): NeedsYouGateVerdict {
  if (!input.enabled) return { steer: false, reason: "off" };
  if (input.threadRole !== "owner" && input.threadRole !== "orch") {
    return { steer: false, reason: "role" };
  }
  if (input.messages.some((message) => message.id.startsWith(MESSAGE_ID_PREFIX))) {
    return { steer: false, reason: "own steer" };
  }
  if (input.needsYouTouched || input.toolNames.some(isNeedsYouTool)) {
    return { steer: false, reason: "needs you called" };
  }
  // Commentary, a partial answer and a mid-turn async message are not the turn's final answer.
  const notAnswer = new Set(
    input.assistantItems.flatMap((item) =>
      item.phase === "commentary" || item.phase === "partial_answer" || item.delivery === "async"
        ? [item.messageId]
        : [],
    ),
  );
  const reply = input.messages.findLast(
    (message) => message.role === "assistant" && !notAnswer.has(message.id),
  );
  if (reply === undefined || reply.text.trim().length === 0) {
    return { steer: false, reason: "no reply" };
  }
  const result = asksUser(reply.text, runTrigger(input.messages));
  return result.asks && result.signal !== null
    ? { steer: true, signal: result.signal }
    : { steer: false, reason: "no ask" };
}
