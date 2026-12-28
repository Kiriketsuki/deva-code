import type { MessageEnvelope } from "@deva/contracts";
import { ThreadId } from "@deva/contracts";
import { msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

import { readableCommsTitle, settledCommsTitle } from "./threadComms.ts";

interface QueuedEvent {
  readonly text: string;
  readonly envelope?: MessageEnvelope | undefined;
}

const THREAD_EVENTS: Readonly<
  Record<string, { readonly named: (title: string) => string | Msg; readonly unnamed: string }>
> = {
  "thread.run_completed": {
    named: (title) => msg`${{ title }} ended its turn`,
    unnamed: msg("A thread ended its turn"),
  },
  "thread.settled": {
    named: (title) => msg`${{ title }} settled`,
    unnamed: msg("A thread settled"),
  },
  "thread.blocked": {
    named: (title) => msg`${{ title }} waits for an answer`,
    unnamed: msg("A thread waits for an answer"),
  },
  "thread.failed": {
    named: (title) => msg`${{ title }} failed`,
    unnamed: msg("A thread failed"),
  },
  "thread.pr_opened": {
    named: (title) => msg`${{ title }} opened a pull request`,
    unnamed: msg("A thread opened a pull request"),
  },
};

const PULL_REQUEST_EVENTS: Readonly<Record<string, (number: string) => string | Msg>> = {
  "pr.checks_passed": (number) => msg`Checks passed on pull request #${{ number }}`,
  "pr.checks_failed": (number) => msg`Checks failed on pull request #${{ number }}`,
  "pr.conflict_detected": (number) => msg`Pull request #${{ number }} has conflicts`,
  "pr.head_updated": (number) => msg`Pull request #${{ number }} has new commits`,
  "pr.merged": (number) => msg`Pull request #${{ number }} was merged`,
  "pr.review_updated": (number) => msg`Pull request #${{ number }} has a new review`,
  "pr.watch_degraded": (number) => msg`Pull request #${{ number }} could not be checked`,
};

/** The thread whose title `queuedEventText` needs, or null when the text names no thread. */
export function queuedEventThreadId({ envelope }: QueuedEvent): ThreadId | null {
  return envelope?.origin === "system_event" &&
    envelope.sourceId &&
    Object.hasOwn(THREAD_EVENTS, envelope.eventType)
    ? ThreadId.make(envelope.sourceId)
    : null;
}

/** What a waiting event says, without IDs. Null for a message that is not a known event. */
export function queuedEventText(
  message: QueuedEvent,
  threadTitle: string | null | undefined,
  resolve: M,
): string | null {
  const { envelope } = message;
  if (envelope?.origin !== "system_event") return null;
  const { eventType } = envelope;
  if (Object.hasOwn(THREAD_EVENTS, eventType)) {
    const event = THREAD_EVENTS[eventType]!;
    // A settled thread can be gone from the client, but its event carries the title.
    const title = readableCommsTitle(threadTitle) ?? settledCommsTitle(message.text);
    return resolve(title === null ? event.unnamed : event.named(title));
  }
  if (Object.hasOwn(PULL_REQUEST_EVENTS, eventType)) {
    const number = /#(\d+)/.exec(message.text)?.[1];
    return number === undefined
      ? resolve(msg("A pull request changed"))
      : resolve(PULL_REQUEST_EVENTS[eventType]!(number));
  }
  if (eventType === "event_bus.batch") {
    const count = /^\d+/.exec(envelope.summary ?? "")?.[0];
    return count === undefined
      ? resolve(msg("Several events arrived"))
      : resolve(msg`${{ count }} events arrived`);
  }
  return eventType === "wait.resolved" ? resolve(msg("A wait ended")) : null;
}
