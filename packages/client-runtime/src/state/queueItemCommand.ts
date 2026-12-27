import {
  needsYouQuestions,
  type CoordinatorNeedsYouAnswer,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
  type CoordinatorQueuesRetrySteerInput,
  type CoordinatorSteerStatus,
} from "@deva/contracts";
import { msg, type Msg } from "gt-i18n";

import type { QuestionDraft } from "./coordinatorQueues.ts";

export type QueueItemAction = "send" | "dismiss" | "retry";

/** What one tap asked for. A lost reply is judged against it. */
export type QueueItemAttempt =
  | { readonly action: "send"; readonly items: readonly QuestionDraft[] }
  | { readonly action: "dismiss"; readonly id: CoordinatorNeedsYouItem["id"] }
  | { readonly action: "retry"; readonly target: CoordinatorQueuesRetrySteerInput };

/**
 * `running` waits for the reply. `checking` lost the reply and waits for the state of the server.
 * `unconfirmed` read an open item, which is no proof: the first request can still wait there.
 * `delivering` read that the server has the retry and that the agent did not get it yet.
 */
export type QueueItemCommandPhase = "running" | "checking" | "unconfirmed" | "delivering";

/** A new tap is safe in the other phases, because the server refuses it when an older one won. */
export const isQueueCommandLocked = (phase: QueueItemCommandPhase): boolean =>
  phase === "running" || phase === "checking";

export interface QueueItemCommand {
  readonly startedAt: number;
  readonly phase: QueueItemCommandPhase;
  /** Every tap whose result is unknown, oldest first. The last one is the current one. */
  readonly attempts: readonly [...QueueItemAttempt[], QueueItemAttempt];
}

const QUEUE_COMMAND_SLOW_MS = 5_000;

/** Time until the card explains the wait. A clock that moved back cannot make it longer. */
export function queueCommandSlowDelay(startedAt: number, now: number): number {
  return Math.min(QUEUE_COMMAND_SLOW_MS, Math.max(0, startedAt + QUEUE_COMMAND_SLOW_MS - now));
}

export const QUEUE_ACTION_BUSY_LABELS: Readonly<Record<QueueItemAction, string | Msg>> = {
  send: msg({ context: "button while an answer goes to the server" })`Sending`,
  dismiss: msg({ context: "button while a question is dismissed" })`Dismissing`,
  retry: msg({ context: "button while a delivery is retried" })`Retrying`,
};

const SLOW_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg("Your answer is not lost. This card still waits for the server to confirm it."),
  dismiss: msg("Waiting for the server. This card shows the result when it comes."),
  retry: msg("Waiting for the server. The saved text is not lost."),
};

const LOST_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg(
    "Connection lost. Your answer is not lost: this card checks with the server after it reconnects.",
  ),
  dismiss: msg("Connection lost. This card checks with the server after it reconnects."),
  retry: msg("Connection lost. This card checks with the server after it reconnects."),
};

const DELIVERING_LINE = msg("The server has your retry. The agent did not get it yet.");

const CHECKING_LINE = msg("Checking with the server.");

const UNCONFIRMED_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg(
    "Not saved yet. The server can still save it. You can send again: the server keeps only one answer.",
  ),
  dismiss: msg("Not dismissed yet. The server can still do it. You can dismiss it again."),
  retry: msg("Not delivered yet. You can retry: the agent gets it only one time."),
};

export interface QueueItemCommandView {
  readonly action: QueueItemAction;
  /** The tapped button shows that it works. */
  readonly busy: boolean;
  /** Every control of the item is off. */
  readonly locked: boolean;
  readonly line: string | null;
}

/** What a card shows for a command. It never says "saved", because only the server can. */
export function queueItemCommandView(
  command: QueueItemCommand,
  { connected, slow }: { readonly connected: boolean; readonly slow: boolean },
): QueueItemCommandView {
  const { action } = command.attempts.at(-1)!;
  if (command.phase === "unconfirmed") {
    return { action, busy: false, locked: false, line: UNCONFIRMED_LINES[action] };
  }
  if (command.phase === "delivering") {
    return { action, busy: false, locked: false, line: DELIVERING_LINE };
  }
  if (!connected) return { action, busy: false, locked: true, line: LOST_LINES[action] };
  if (command.phase === "checking") {
    return { action, busy: true, locked: true, line: CHECKING_LINE };
  }
  return { action, busy: true, locked: true, line: slow ? SLOW_LINES[action] : null };
}

type SettledItem = CoordinatorNeedsYouItem | null;

/** `earlier`: an older tap won. `replaced`: the item closed in another way. */
export type QueueItemResult = "saved" | "earlier" | "replaced" | "open";

export type QueueItemOutcome =
  | { readonly kind: "open" }
  /** The server has a retry, and its delivery is not over. */
  | { readonly kind: "delivering" }
  | {
      readonly kind: "saved";
      readonly status: CoordinatorSteerStatus;
      /** Null for a decision or a wait. */
      readonly item: SettledItem;
    }
  | { readonly kind: "earlier"; readonly item: CoordinatorNeedsYouItem }
  | { readonly kind: "replaced" }
  /** A batch whose items did not all end as saved. */
  | {
      readonly kind: "mixed";
      readonly results: ReadonlyArray<{
        readonly result: QueueItemResult;
        readonly item: SettledItem;
      }>;
    };

const sameAnswer = (left: CoordinatorNeedsYouAnswer, right: CoordinatorNeedsYouAnswer) =>
  left.questionId === right.questionId &&
  left.optionIds.length === right.optionIds.length &&
  left.optionIds.every((id) => right.optionIds.includes(id)) &&
  (left.customText ?? "").trim() === (right.customText ?? "").trim();

const holdsAnswers = (
  item: CoordinatorNeedsYouItem | undefined,
  answers: readonly CoordinatorNeedsYouAnswer[],
) =>
  item?.status === "resolved" &&
  item.answers?.length === answers.length &&
  answers.every((answer) => item.answers!.some((saved) => sameAnswer(answer, saved)));

type Items = Pick<CoordinatorQueueSnapshot, "needsYou" | "decisions" | "waits">;

function deliveryStatus(target: CoordinatorQueuesRetrySteerInput, items: Items) {
  switch (target.targetKind) {
    case "needs_you":
      return items.needsYou.find((item) => item.id === target.id)?.steerStatus;
    case "decision":
      return items.decisions.find((item) => item.id === target.id)?.steerStatus;
    case "wait":
      return items.waits.find((item) => item.id === target.id)?.wakeStatus;
  }
}

function needsYouResult(
  id: CoordinatorNeedsYouItem["id"],
  attempts: QueueItemCommand["attempts"],
  items: Items,
): { readonly result: QueueItemResult; readonly item: SettledItem } {
  const item = items.needsYou.find((entry) => entry.id === id) ?? null;
  if (item === null) return { result: "replaced", item };
  if (item.status === "open") return { result: "open", item };
  const did = (attempt: QueueItemAttempt) => {
    if (attempt.action === "retry") return false;
    if (attempt.action === "dismiss") return attempt.id === id && item.status === "dismissed";
    return attempt.items.some((sent) => sent.id === id && holdsAnswers(item, sent.answers));
  };
  if (did(attempts.at(-1)!)) return { result: "saved", item };
  return { result: attempts.some(did) ? "earlier" : "replaced", item };
}

/**
 * Reads the result of the taps whose reply was lost. `items` must include the resolved ones.
 * `only` leaves out the items of a batch that a later tap took over.
 */
export function queueItemOutcome(
  attempts: QueueItemCommand["attempts"],
  items: Items,
  only?: ReadonlySet<string>,
  retryWasPending = false,
): QueueItemOutcome {
  const current = attempts.at(-1)!;
  if (current.action === "retry") {
    const { target } = current;
    const status = deliveryStatus(target, items);
    if (status === undefined) return { kind: "replaced" };
    // Until we see the retry pending, a failure can still belong to the previous delivery.
    if (status === "failed" && !retryWasPending) return { kind: "open" };
    if (status === "pending") return { kind: "delivering" };
    const item =
      target.targetKind === "needs_you"
        ? (items.needsYou.find((entry) => entry.id === target.id) ?? null)
        : null;
    return { kind: "saved", status, item };
  }
  const ids = (current.action === "send" ? current.items.map(({ id }) => id) : [current.id]).filter(
    (id) => only?.has(id) ?? true,
  );
  const results = ids.map((id) => needsYouResult(id, attempts, items));
  if (results.every(({ result }) => result === "open")) {
    // The server saves a batch in one transaction, so one closed item refuses all of it.
    const isOpen = (id: string) =>
      items.needsYou.some((item) => item.id === id && item.status === "open");
    const canStillWin = (attempt: QueueItemAttempt) => {
      if (attempt.action === "retry") return false;
      const own = attempt.action === "send" ? attempt.items.map(({ id }) => id) : [attempt.id];
      return own.some((id) => ids.includes(id)) && own.every(isOpen);
    };
    return attempts.some(canStillWin) ? { kind: "open" } : { kind: "mixed", results };
  }
  const first = results[0]!;
  if (results.every(({ result }) => result === "saved")) {
    return { kind: "saved", status: first.item?.steerStatus ?? "none", item: first.item };
  }
  if (results.length > 1) return { kind: "mixed", results };
  return first.result === "earlier" && first.item
    ? { kind: "earlier", item: first.item }
    : { kind: "replaced" };
}

/** The answered item whose delivery to the agent the card must still show. */
export function queueItemDelivery(outcome: QueueItemOutcome): SettledItem {
  const answered = (item: SettledItem) => (item?.status === "resolved" ? item : null);
  if (outcome.kind === "saved" || outcome.kind === "earlier") return answered(outcome.item);
  if (outcome.kind !== "mixed") return null;
  return (
    outcome.results
      .filter(({ result }) => result === "saved" || result === "earlier")
      .map(({ item }) => answered(item))
      .find((item) => item !== null) ?? null
  );
}

const REPLACED_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg("Not saved. This question was already closed in another way."),
  dismiss: msg("Not dismissed. This question was already answered."),
  retry: msg("Not delivered. The server does not have this item now."),
};

export const DISMISSED_LINE: string = msg("Question dismissed.");

function answerText(item: CoordinatorNeedsYouItem): string {
  const questions = needsYouQuestions(item);
  return (item.answers ?? [])
    .flatMap(({ questionId, optionIds, customText }) => {
      const options = questions.find(({ id }) => id === questionId)?.options ?? [];
      const labels = optionIds.map((id) => options.find((option) => option.id === id)?.label ?? id);
      return customText?.trim() ? [...labels, customText.trim()] : labels;
    })
    .join(", ");
}

function mixedLine(result: QueueItemResult, item: SettledItem, action: QueueItemAction) {
  if (item === null) return REPLACED_LINES[action];
  const { title } = item;
  if (result === "saved") return msg`${{ title }}: saved.`;
  if (result === "open") return msg`${{ title }}: not saved, still open.`;
  if (result === "replaced") return msg`${{ title }}: not saved, closed in another way.`;
  return item.status === "dismissed"
    ? msg`${{ title }}: dismissed before.`
    : msg`${{ title }}: your earlier answer is saved: ${{ answer: answerText(item) }}`;
}

/** Says why the last tap is not saved as it was sent. One line for each item of a batch. */
export function queueItemOutcomeLines(
  outcome: Extract<QueueItemOutcome, { readonly kind: "earlier" | "replaced" | "mixed" }>,
  action: QueueItemAction,
): ReadonlyArray<string | Msg> {
  if (outcome.kind === "mixed") {
    return outcome.results.map(({ result, item }) => mixedLine(result, item, action));
  }
  if (outcome.kind === "replaced") return [REPLACED_LINES[action]];
  return [
    outcome.item.status === "dismissed"
      ? msg("Not saved. An earlier tap dismissed this question.")
      : msg`Your earlier answer is saved: ${{ answer: answerText(outcome.item) }}. The last tap changed nothing.`,
  ];
}
