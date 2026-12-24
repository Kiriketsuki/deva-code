import type {
  CoordinatorNeedsYouAnswer,
  CoordinatorNeedsYouItem,
  CoordinatorQueueSnapshot,
  CoordinatorQueuesRetrySteerInput,
  CoordinatorSteerStatus,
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
 */
export type QueueItemCommandPhase = "running" | "checking" | "unconfirmed";

export interface QueueItemCommand {
  readonly startedAt: number;
  readonly phase: QueueItemCommandPhase;
  /** Every tap whose result is unknown, oldest first. The last one is the current one. */
  readonly attempts: readonly [...QueueItemAttempt[], QueueItemAttempt];
}

export const QUEUE_COMMAND_SLOW_MS = 5_000;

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
  send: msg(
    "Waiting for the server. Your answer is not lost: this card keeps it until the server confirms it.",
  ),
  dismiss: msg("Waiting for the server. This card shows the result when it comes."),
  retry: msg("Waiting for the server. The saved text is not lost."),
};

const LOST_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg(
    "Connection lost. This card keeps your answer and checks with the server after it reconnects.",
  ),
  dismiss: msg("Connection lost. This card checks with the server after it reconnects."),
  retry: msg("Connection lost. This card checks with the server after it reconnects."),
};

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
  if (!connected) return { action, busy: false, locked: true, line: LOST_LINES[action] };
  if (command.phase === "checking") {
    return { action, busy: true, locked: true, line: CHECKING_LINE };
  }
  return { action, busy: true, locked: true, line: slow ? SLOW_LINES[action] : null };
}

type AttemptResult = "saved" | "open" | "partial" | "replaced";

export type QueueItemOutcome =
  | { readonly kind: "open" }
  | {
      readonly kind: "saved";
      readonly status: CoordinatorSteerStatus;
      /** Null for a decision or a wait. */
      readonly item: CoordinatorNeedsYouItem | null;
    }
  /** `earlier`: an older tap won. `replaced`: the item closed in another way. */
  | { readonly kind: "earlier" | "partial" | "replaced" };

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

function attemptResult(attempt: QueueItemAttempt, items: Items): AttemptResult {
  const byId = (id: CoordinatorNeedsYouItem["id"]) => items.needsYou.find((item) => item.id === id);
  if (attempt.action === "retry") {
    const status = deliveryStatus(attempt.target, items);
    if (status === undefined) return "replaced";
    return status === "failed" ? "open" : "saved";
  }
  if (attempt.action === "dismiss") {
    const status = byId(attempt.id)?.status;
    if (status === "open") return "open";
    return status === "dismissed" ? "saved" : "replaced";
  }
  // The server saves a batch in one transaction, so one other closed item refuses all of it.
  const saved = attempt.items.filter(({ id, answers }) => holdsAnswers(byId(id), answers)).length;
  if (saved === attempt.items.length) return "saved";
  if (saved > 0) return "partial";
  return attempt.items.every(({ id }) => byId(id)?.status === "open") ? "open" : "replaced";
}

/** Reads the result of the taps whose reply was lost. `items` must include the resolved ones. */
export function queueItemOutcome(
  attempts: QueueItemCommand["attempts"],
  items: Items,
): QueueItemOutcome {
  const current = attempts.at(-1)!;
  const result = attemptResult(current, items);
  if (result === "open" || result === "partial") return { kind: result };
  if (result === "replaced") {
    return {
      kind: attempts.slice(0, -1).some((attempt) => attemptResult(attempt, items) === "saved")
        ? "earlier"
        : "replaced",
    };
  }
  if (current.action === "retry") {
    return {
      kind: "saved",
      status: deliveryStatus(current.target, items)!,
      item:
        current.target.targetKind === "needs_you"
          ? (items.needsYou.find((item) => item.id === current.target.id) ?? null)
          : null,
    };
  }
  const id = current.action === "send" ? current.items[0]?.id : current.id;
  const item = items.needsYou.find((entry) => entry.id === id) ?? null;
  return { kind: "saved", status: item?.steerStatus ?? "none", item };
}

const REPLACED_LINES: Readonly<Record<QueueItemAction, string>> = {
  send: msg("Not saved. This question was already closed in another way."),
  dismiss: msg("Not dismissed. This question was already answered."),
  retry: msg("Not delivered. The server does not have this item now."),
};

export const DISMISSED_LINE: string = msg("Question dismissed.");

export function queueItemOutcomeLine(
  kind: "earlier" | "partial" | "replaced",
  action: QueueItemAction,
): string {
  if (kind === "earlier") return msg("The server saved what you sent before, not the last change.");
  if (kind === "partial") {
    return msg("The server saved a part of your answers. The other questions are still open.");
  }
  return REPLACED_LINES[action];
}
