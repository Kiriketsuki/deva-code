import {
  OrchestrationBusEventType,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
} from "@deva/contracts";
import { extractInlineSkillMentions } from "@deva/shared/inlineSkills";

import { isSlashCommandMessage, quoteSlashCommands } from "./ContextHandoffDelivery.ts";

const MAX_MESSAGES = 25;
// If the provider does not take the prompt, the next one brings it all as history. That holds 64,000
// bytes, also for the envelopes. So each text counts with the size that it has there.
const MAX_BYTES = 30_000;
const historyBytes = ({ text }: OrchestrationV2ConversationMessage) =>
  Buffer.byteLength(JSON.stringify(quoteSlashCommands(text)));
const BUS_EVENTS = new Set<string>([...OrchestrationBusEventType.literals, "event_bus.batch"]);

export interface WaitingMessage {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
}

export const isBusEvent = ({ creationSource, envelope }: OrchestrationV2ConversationMessage) =>
  creationSource === "server" &&
  envelope?.origin === "system_event" &&
  BUS_EVENTS.has(envelope.eventType);

/** Whether this message can start a shared turn or join one. A kind not named here never does. */
export function sharesQueuedTurn({ run, message }: WaitingMessage): boolean {
  const { envelope } = message;
  return (
    run.freshContext !== true &&
    run.outputSchema === undefined &&
    run.restartContinuationOfRunId === undefined &&
    run.usageLimitContinuationOfRunId === undefined &&
    run.manualContinuationOfRunId === undefined &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    message.attachments.length === 0 &&
    !(envelope?.origin === "inter_thread" && envelope.relation === "parent_broadcast") &&
    // Claude expands a skill or a command only in a prompt of its own.
    !isSlashCommandMessage(message) &&
    extractInlineSkillMentions(message.text).length === 0 &&
    (message.scheduledTaskId !== undefined ||
      (message.createdBy === "agent" && (message.creationSource === "mcp" || isBusEvent(message))))
  );
}

/** Unread, a message that left the queue goes back to it, also after a Stop, if no person sent it. */
export const returnsToQueue = (item: OrchestrationV2TurnItem): boolean =>
  item.type === "user_message" &&
  item.inputIntent === "promoted_queued_to_steer" &&
  (item.createdBy !== "user" || item.scheduledTaskId !== undefined);

/** The messages that go into the first prompt of the host, up to the first one that cannot. */
export function messagesThatJoin(
  host: WaitingMessage,
  queued: ReadonlyArray<OrchestrationV2Run>,
  allMessages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  sameModel: (run: OrchestrationV2Run) => boolean,
): ReadonlyArray<WaitingMessage> {
  const joined: Array<WaitingMessage> = [];
  if (!sharesQueuedTurn(host)) return joined;
  const messages = new Map(allMessages.map((message) => [message.id, message]));
  let bytes = historyBytes(host.message);
  for (const run of queued) {
    const message = messages.get(run.userMessageId);
    if (run.id === host.run.id || run.queueHeld === true || message === undefined) continue;
    bytes += historyBytes(message);
    if (joined.length + 1 === MAX_MESSAGES || bytes > MAX_BYTES) break;
    if (!sharesQueuedTurn({ run, message }) || !sameModel(run)) break;
    joined.push({ run, message });
  }
  return joined;
}
