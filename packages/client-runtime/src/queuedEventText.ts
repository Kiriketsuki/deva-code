import type { MessageEnvelope, OrchestrationBusEventType } from "@deva/contracts";
import { ThreadId } from "@deva/contracts";
import { graphemeCutIndex } from "@deva/shared/String";
import { msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

import { readableCommsTitle, settledCommsTitle } from "./threadComms.ts";

interface QueuedEvent {
  readonly text: string;
  readonly envelope?: MessageEnvelope | undefined;
}

type Copy = string | Msg;
type ThreadCopy = (title: string | null) => Copy;
type PullRequestCopy = (number: string) => Copy;

const endedItsTurn: ThreadCopy = (title) =>
  title === null ? msg("A thread ended its turn") : msg`${{ title }} ended its turn`;

const THREAD_EVENTS = {
  "thread.run_completed": endedItsTurn,
  "thread.launch_completed": endedItsTurn,
  "thread.settled": (title) =>
    title === null ? msg("A thread settled") : msg`${{ title }} settled`,
  "thread.blocked": (title) =>
    title === null ? msg("A thread waits for an answer") : msg`${{ title }} waits for an answer`,
  "thread.failed": (title) => (title === null ? msg("A thread failed") : msg`${{ title }} failed`),
  "thread.pr_opened": (title) =>
    title === null
      ? msg("A thread opened a pull request")
      : msg`${{ title }} opened a pull request`,
} satisfies Record<
  Extract<OrchestrationBusEventType, `thread.${string}`> | "thread.launch_completed",
  ThreadCopy
>;

const PULL_REQUEST_EVENTS = {
  "pr.checks_passed": (number) => msg`Checks passed on pull request #${{ number }}`,
  "pr.checks_failed": (number) => msg`Checks failed on pull request #${{ number }}`,
  "pr.conflict_detected": (number) => msg`Pull request #${{ number }} has conflicts`,
  "pr.head_updated": (number) => msg`Pull request #${{ number }} has new commits`,
  "pr.merged": (number) => msg`Pull request #${{ number }} was merged`,
  "pr.review_updated": (number) => msg`Pull request #${{ number }} has a new review`,
  "pr.watch_degraded": (number) => msg`Pull request #${{ number }} could not be checked`,
} satisfies Record<Extract<OrchestrationBusEventType, `pr.${string}`>, PullRequestCopy>;

/** Their text is a prompt that somebody wrote, so it stays as it is. */
const WRITTEN_MESSAGES = new Set(["scheduled_task", "session_message", "workflow_step"]);

const threadCopy = (type: string): ThreadCopy | undefined =>
  Object.hasOwn(THREAD_EVENTS, type)
    ? THREAD_EVENTS[type as keyof typeof THREAD_EVENTS]
    : undefined;
const pullRequestCopy = (type: string): PullRequestCopy | undefined =>
  Object.hasOwn(PULL_REQUEST_EVENTS, type)
    ? PULL_REQUEST_EVENTS[type as keyof typeof PULL_REQUEST_EVENTS]
    : undefined;

/** False for a message that somebody wrote: its own text shows. */
export function isQueuedEvent({ envelope }: Pick<QueuedEvent, "envelope">): boolean {
  return envelope?.origin === "system_event" && !WRITTEN_MESSAGES.has(envelope.eventType);
}

/** The thread whose title `queuedEventText` needs, or null when the text names no thread. */
export function queuedEventThreadId({ envelope }: QueuedEvent): ThreadId | null {
  return envelope?.origin === "system_event" && envelope.sourceId && threadCopy(envelope.eventType)
    ? ThreadId.make(envelope.sourceId)
    : null;
}

/** One line of a thread title. It cuts a long one, so that the end of the sentence still tells what happened. */
function shortTitle(title: string | null, limit: number): string | null {
  if (title === null) return null;
  const letters = [...title.replace(/\s+/g, " ").trim()];
  if (letters.length <= limit) return letters.join("");
  const end = graphemeCutIndex(letters, limit - 1);
  return `${letters.slice(0, end).join("").trimEnd()}…`;
}

/**
 * What a waiting event says, never with an ID, also for an event type this client does not know.
 * Null for a message that somebody wrote: show its own text.
 */
export function queuedEventText(
  message: QueuedEvent,
  threadTitle: string | null | undefined,
  resolve: M,
  titleLimit = Infinity,
): string | null {
  const { envelope, text } = message;
  if (envelope?.origin !== "system_event" || !isQueuedEvent(message)) return null;
  const { eventType } = envelope;
  // A settled thread can be gone from the client, but its event carries the title.
  const title = () => readableCommsTitle(threadTitle) ?? settledCommsTitle(text);
  const thread = threadCopy(eventType)?.(shortTitle(title(), titleLimit));
  if (thread !== undefined) return resolve(thread);
  const number = /#(\d+)/.exec(text)?.[1];
  const pullRequest = pullRequestCopy(eventType);
  if (pullRequest !== undefined)
    return resolve(number === undefined ? msg("A pull request changed") : pullRequest(number));
  switch (eventType) {
    case "event_bus.batch": {
      const count = /^\d+/.exec(envelope.summary ?? "")?.[0];
      return resolve(
        count === undefined ? msg("Several events arrived") : msg`${{ count }} events arrived`,
      );
    }
    case "wait.resolved":
      return resolve(msg("A wait ended"));
    case "governance_merge_result":
      return resolve(
        number === undefined
          ? msg("A merge request has a result")
          : msg`The merge of pull request #${{ number }} has a result`,
      );
    default:
      return resolve(msg("An event arrived"));
  }
}
