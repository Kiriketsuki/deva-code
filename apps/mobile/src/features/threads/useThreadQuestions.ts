import { EnvironmentRpcUnavailableError } from "@deva/client-runtime/rpc";
import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import { isCoordinatorQueueConflictError } from "@deva/client-runtime/state/coordinator-queue-items";
import { openNormalThreadQuestions } from "@deva/client-runtime/state/merge-approval-card";
import {
  DISMISSED_LINE,
  queueItemDelivery,
  queueItemOutcomeLines,
  type QueueItemAction,
  type QueueItemAttempt,
} from "@deva/client-runtime/state/queue-item-command";
import {
  atomCommandFailureMessage,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorNeedsYouAnswer,
  CoordinatorNeedsYouItem,
  ScopedThreadRef,
} from "@deva/contracts";
import { useAtom, useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useEffect, useState } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { isFreshResult, type QueueSession } from "../../state/queueView";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  speak,
  useQueueItemCommand,
  useQueueItemsLocked,
  useQueueItemSign,
  useSpokenOnce,
  useRunQueueItemCommand,
} from "../queues/useQueueItemCommand";
import {
  completedItems,
  editAnswer,
  reconcileDrafts,
  type QuestionDrafts,
} from "./threadQuestions";

const isUnavailable = Schema.is(EnvironmentRpcUnavailableError);
type ItemId = CoordinatorNeedsYouItem["id"];
type Receipt = Pick<CoordinatorNeedsYouItem, "id" | "steerStatus" | "steerDelivery"> & {
  readonly at: number;
};

function deliveryReceipt({ id, steerStatus, steerDelivery }: Omit<Receipt, "at">): Receipt {
  return { id, steerStatus, steerDelivery, at: Date.now() };
}

const draftsByThread = Atom.family((_key: string) =>
  Atom.make<QuestionDrafts>(new Map()).pipe(Atom.keepAlive),
);
const deliveriesByThread = Atom.family((_key: string) =>
  Atom.make<readonly Receipt[]>([]).pipe(Atom.keepAlive),
);

/** How a command ended when no delivery receipt can say it. */
interface Notice {
  readonly at: number;
  readonly text: string;
  readonly tone: "danger" | "info";
  readonly itemIds: readonly ItemId[];
  /** The list also shows it in a toast, and the toast speaks. */
  readonly toasted: boolean;
  readonly failedConnection?: QueueSession;
}
// The result can arrive while no card is mounted.
const noticeByThread = Atom.family((_key: string) =>
  Atom.make<Notice | null>(null).pipe(Atom.keepAlive),
);
const RECEIPT_MS = 4_500;
// Hide the pending receipt while the delivery check continues.
const PENDING_RECEIPT_MS = 120_000;
const CLOSED_ITEM_NOTICE_MS = 10_000;
const NO_QUERY = Atom.make(AsyncResult.initial<never>());

export function useThreadQuestions({
  environmentId,
  threadId,
  requestId: request,
  item: given,
  offline: sourceOffline,
  onAnswered,
  onClosed,
}: ScopedThreadRef & {
  requestId?: CoordinatorNeedsYouItem["id"];
  item?: CoordinatorNeedsYouItem;
  offline?: boolean;
  onAnswered?: (item: CoordinatorNeedsYouItem) => void;
  onClosed?: (message: string, tone?: "danger") => void;
}) {
  const m = useMessages();
  const requestId = given?.id ?? request;
  const threadKey = scopedThreadKey(environmentId, threadId);
  const key = requestId ? JSON.stringify([threadKey, requestId]) : threadKey;
  const snapshot = useAtomValue(given ? NO_QUERY : queues.globalSnapshotAtom(environmentId));
  const session = useAtomValue(queues.currentSessionAtom(environmentId));
  const offline =
    sourceOffline === true || (given ? session === null : !isFreshResult(snapshot, session));
  const needsYou = given
    ? [given]
    : AsyncResult.isSuccess(snapshot)
      ? snapshot.value.needsYou
      : null;
  const visible = needsYou?.filter((item) => !item.id.startsWith("bot-decision:"));
  const items = visible
    ? requestId
      ? openThreadQuestions(visible, threadId).filter((item) => item.id === requestId)
      : openNormalThreadQuestions(visible, threadId)
    : null;
  const [previous, setDrafts] = useAtom(draftsByThread(key));
  const drafts = items ? reconcileDrafts(items, previous) : previous;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Commit server revisions and prune closed items, preserving drafts while the subscription reconnects.
  useEffect(() => {
    if (items) setDrafts((current) => reconcileDrafts(items, current));
  }, [items, setDrafts]);

  const [deliveries, setDeliveries] = useAtom(deliveriesByThread(key));
  const receipt = deliveries[0];
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Keep failed deliveries available for retry after the server removes the open items.
  useEffect(() => {
    if (!receipt || receipt.steerStatus === "failed") return;
    const timer = setTimeout(
      () => setDeliveries((all) => all.filter((r) => r !== receipt)),
      receipt.steerStatus === "pending" ? PENDING_RECEIPT_MS : RECEIPT_MS,
    );
    return () => clearTimeout(timer);
  }, [receipt, setDeliveries]);

  const [cursor, setCursor] = useState<string | null>(null);
  const pages = (items ?? []).flatMap((item) =>
    item.questions.map((question, i) => ({
      key: JSON.stringify([item.id, question.id]),
      item,
      question,
      answer: drafts.get(item.id)!.answers[i]!,
      updated: drafts.get(item.id)!.updated,
    })),
  );
  const itemKey = (id: ItemId) => queueItemKey(environmentId, { targetKind: "needs_you", id });
  const ready = completedItems(drafts);
  const position = pages.findIndex((page) => page.key === cursor);
  const readyKeys = ready.map(({ id }) => itemKey(id));
  const shownId = pages[Math.max(position, 0)]?.item.id;
  // The form key finds the command after the server closed its items and before it replied.
  const command = useQueueItemCommand([
    ...(receipt ? [itemKey(receipt.id)] : []),
    ...(shownId ? [itemKey(shownId)] : []),
    key,
    ...readyKeys,
  ]);
  const pageCommand = useQueueItemCommand(shownId ? [itemKey(shownId)] : []);
  const sign = useQueueItemSign(environmentId, command);
  // A card that mounts again during a send opens at the button that the user tapped.
  const lastKey = pages.at(-1)?.key;
  if (position < 0 && sign?.action === "send" && lastKey) setCursor(lastKey);
  const index = Math.max(position, 0);
  const page = pages[index];
  const pageKeys = [...(page ? [itemKey(page.item.id)] : []), ...(given ? [] : [key])];
  const pageLocked = useQueueItemsLocked(pageKeys);
  const sendLocked = useQueueItemsLocked(readyKeys);
  const retryLocked = useQueueItemsLocked(receipt ? [itemKey(receipt.id)] : []);
  const locked = pageLocked || sign?.locked === true;
  const canSend = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canDismiss = useAtomValue(queues.dismissNeedsYou.permissionAtom(environmentId));
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const send = useAtomCommand(queues.answerNeedsYouBatch);
  const dismiss = useAtomCommand(queues.dismissNeedsYou);
  const retry = useAtomCommand(queues.retrySteer);

  const run = useRunQueueItemCommand(environmentId, threadId);
  const [storedNotice, setNotice] = useAtom(noticeByThread(key));
  const notice =
    storedNotice?.failedConnection !== undefined &&
    (offline || storedNotice.failedConnection !== session)
      ? null
      : storedNotice;
  const noticeOnPage = notice?.itemIds.some((id) => pages.some(({ item }) => item.id === id));
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- expires on a timer the result of an item that left the card
  useEffect(() => {
    if (!notice || (noticeOnPage && notice.tone === "danger")) return;
    const timer = setTimeout(
      () => setNotice((current) => (current === notice ? null : current)),
      notice.tone === "info" ? RECEIPT_MS : CLOSED_ITEM_NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [notice, noticeOnPage, setNotice]);
  useSpokenOnce(notice && !notice.toasted ? notice.at : null, notice?.text ?? null);

  const tell = (
    text: string,
    tone: Notice["tone"],
    itemIds: readonly ItemId[],
    /** The item can leave the list, so the list must say it too. */
    closed: boolean,
    failedConnection?: QueueSession,
  ) => {
    const toasted = closed && onClosed !== undefined;
    setNotice({
      at: Date.now(),
      text,
      tone,
      itemIds,
      toasted,
      ...(failedConnection !== undefined && { failedConnection }),
    });
    if (toasted) onClosed(text, ...(tone === "danger" ? [tone] : []));
  };
  const fail = (
    result: Extract<AtomCommandResult<unknown, unknown>, { _tag: "Failure" }>,
    itemIds: readonly ItemId[],
  ) => {
    const error = squashAtomCommandFailure(result);
    tell(
      atomCommandFailureMessage(result, m),
      "danger",
      itemIds,
      isCoordinatorQueueConflictError(error),
      isUnavailable(error) ? session : undefined,
    );
  };
  /** Shows the delivery to the agent. A newer state of an item takes the place of the old one. */
  const showDelivery = (item: CoordinatorNeedsYouItem) => {
    if (onAnswered) return onAnswered(item);
    const next = deliveryReceipt(item);
    setDeliveries((all) =>
      all.some(({ id }) => id === item.id)
        ? all.map((entry) => (entry.id === item.id ? next : entry))
        : [...all, next],
    );
  };
  /** Runs one command and returns the saved item, or null when it said why there is none. */
  const perform = async <A, E>(
    itemIds: readonly ItemId[],
    attempt: QueueItemAttempt,
    execute: () => Promise<AtomCommandResult<A, E>>,
    savedItem: (value: A) => CoordinatorNeedsYouItem | null,
  ): Promise<CoordinatorNeedsYouItem | null> => {
    const end = await run({
      items: itemIds.map((id) => ({ id, key: itemKey(id) })),
      ...(given ? {} : { formKey: key }),
      attempt,
      execute: () => {
        setNotice(null);
        return execute();
      },
      onDelivery: showDelivery,
      onUnconfirmed: (failure) => {
        if (failure._tag === "Failure" && !isAtomCommandOutcomeUnknown(failure)) {
          fail(failure, itemIds);
        }
      },
    });
    if (end === null) return null;
    if (end.kind === "reply") {
      if (end.result._tag === "Success") return savedItem(end.result.value);
      fail(end.result, itemIds);
      return null;
    }
    if (end.outcome.kind !== "saved") {
      const lines = queueItemOutcomeLines(end.outcome, attempt.action).map((line) => m(line));
      tell(lines.join("\n"), "danger", itemIds, true);
      // A failed delivery also needs its Retry in the list.
      const item = queueItemDelivery(end.outcome);
      return item && (!onAnswered || item.steerStatus === "failed") ? item : null;
    }
    if (attempt.action === "dismiss") tell(m(DISMISSED_LINE), "info", itemIds, true);
    return queueItemDelivery(end.outcome);
  };

  const submit = async (action: QueueItemAction) => {
    if (offline) return;
    if (action === "dismiss" && page && canDismiss) {
      const { id } = page.item;
      const answered = await perform(
        [id],
        { action, id },
        () => dismiss({ environmentId, input: { id } }),
        () => {
          // The item leaves the card, and nothing on the screen says why.
          if (onClosed) onClosed(m(DISMISSED_LINE));
          else speak(m(DISMISSED_LINE));
          return null;
        },
      );
      if (answered) showDelivery(answered);
    } else if (action === "send" && ready.length && canSend) {
      // One steer delivers the whole batch. Retrying any one item retries all of them.
      const first = await perform(
        ready.map(({ id }) => id),
        { action, items: ready },
        () => send({ environmentId, input: { threadId, items: ready } }),
        ({ items: [item] }) => item ?? null,
      );
      if (first) showDelivery(first);
    } else if (action === "retry" && receipt && canRetry) {
      const target = { targetKind: "needs_you", id: receipt.id } as const;
      const item = await perform(
        [receipt.id],
        { action, target },
        () => retry({ environmentId, input: target }),
        (value) => (value.targetKind === "needs_you" ? value.item : null),
      );
      if (item) showDelivery(item);
    }
  };

  return {
    page,
    index,
    count: pages.length,
    go: (to: number) => setCursor(pages[to]?.key ?? null),
    change: (answer: CoordinatorNeedsYouAnswer) => {
      if (page) setDrafts(editAnswer(drafts, page.item.id, answer));
    },
    submit,
    notice,
    sign,
    /** The command runs for the question on screen, so its own button shows it. */
    signOnPage: page !== undefined && command !== null && command === pageCommand,
    receipt,
    offline,
    editable: canSend && !locked,
    canSend: !offline && canSend && !locked && !sendLocked && ready.length > 0 && items !== null,
    canDismiss: !offline && canDismiss && !locked,
    canRetry: !offline && canRetry && !locked && !retryLocked,
  };
}
