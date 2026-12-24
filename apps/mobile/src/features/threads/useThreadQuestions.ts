import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import { openNormalThreadQuestions } from "@deva/client-runtime/state/merge-approval-card";
import { atomCommandFailureMessage } from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorNeedsYouAnswer,
  CoordinatorNeedsYouItem,
  ScopedThreadRef,
} from "@deva/contracts";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useEffect, useState } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { queueItemKey, useExclusiveCommand } from "../../state/queueItemsInFlight";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  completedItems,
  editAnswer,
  reconcileDrafts,
  type QuestionDrafts,
} from "./threadQuestions";

type Receipt = Pick<CoordinatorNeedsYouItem, "id" | "steerStatus" | "steerDelivery">;

function deliveryReceipt({ id, steerStatus, steerDelivery }: Receipt): Receipt {
  return { id, steerStatus, steerDelivery };
}

const draftsByThread = Atom.family((_key: string) =>
  Atom.make<QuestionDrafts>(new Map()).pipe(Atom.keepAlive),
);
const deliveriesByThread = Atom.family((_key: string) =>
  Atom.make<readonly Receipt[]>([]).pipe(Atom.keepAlive),
);

let lastFormId = 0;
const nextFormKey = () => `question-form:${++lastFormId}`;
const NO_QUERY = Atom.make(AsyncResult.initial<never>());

export function useThreadQuestions({
  environmentId,
  threadId,
  requestId: request,
  item: given,
  onAnswered,
}: ScopedThreadRef & {
  requestId?: CoordinatorNeedsYouItem["id"];
  item?: CoordinatorNeedsYouItem;
  onAnswered?: (item: CoordinatorNeedsYouItem) => void;
}) {
  const m = useMessages();
  const requestId = given?.id ?? request;
  const threadKey = scopedThreadKey(environmentId, threadId);
  const key = requestId ? JSON.stringify([threadKey, requestId]) : threadKey;
  const snapshot = useAtomValue(given ? NO_QUERY : queues.globalSnapshotAtom(environmentId));
  const needsYou = given
    ? [given]
    : AsyncResult.isSuccess(snapshot)
      ? snapshot.value.needsYou
      : null;
  const items = needsYou
    ? requestId
      ? openThreadQuestions(needsYou, threadId).filter((item) => item.id === requestId)
      : openNormalThreadQuestions(needsYou, threadId)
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
    const timer = setTimeout(() => setDeliveries((all) => all.filter((r) => r !== receipt)), 4500);
    return () => clearTimeout(timer);
  }, [receipt, setDeliveries]);

  // A queue card shares the guard of its item. Every other form guards only itself.
  const [formKey] = useState(nextFormKey);
  const { pending: busy, exclusive } = useExclusiveCommand(
    given ? queueItemKey(environmentId, { targetKind: "needs_you", id: given.id }) : formKey,
  );
  const [error, setError] = useState<string | null>(null);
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
  const position = pages.findIndex((page) => page.key === cursor);
  const index = position < 0 ? 0 : position;
  const page = pages[index];
  const ready = completedItems(drafts);
  const canSend = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canDismiss = useAtomValue(queues.dismissNeedsYou.permissionAtom(environmentId));
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const send = useAtomCommand(queues.answerNeedsYouBatch);
  const dismiss = useAtomCommand(queues.dismissNeedsYou);
  const retry = useAtomCommand(queues.retrySteer);

  const perform = async (action: "send" | "dismiss" | "retry") => {
    setError(null);
    if (action === "dismiss" && page && canDismiss) {
      const result = await dismiss({ environmentId, input: { id: page.item.id } });
      if (result._tag === "Failure") setError(atomCommandFailureMessage(result, m));
    } else if (action === "send" && ready.length && canSend) {
      const result = await send({ environmentId, input: { threadId, items: ready } });
      if (result._tag === "Failure") {
        setError(atomCommandFailureMessage(result, m));
      } else {
        // One steer delivers the whole batch. Retrying any one item retries all of them.
        const first = result.value.items[0];
        if (first && onAnswered) onAnswered(first);
        else if (first) setDeliveries((all) => [...all, deliveryReceipt(first)]);
      }
    } else if (action === "retry" && receipt && canRetry) {
      const result = await retry({
        environmentId,
        input: { targetKind: "needs_you", id: receipt.id },
      });
      if (result._tag === "Failure") {
        setError(atomCommandFailureMessage(result, m));
      } else if (result.value.targetKind === "needs_you") {
        const { item } = result.value;
        setDeliveries((all) => all.map((r) => (r === receipt ? deliveryReceipt(item) : r)));
      }
    }
  };
  const submit = (action: Parameters<typeof perform>[0]) => exclusive(() => perform(action));

  return {
    page,
    index,
    count: pages.length,
    go: (to: number) => setCursor(pages[to]?.key ?? null),
    change: (answer: CoordinatorNeedsYouAnswer) => {
      if (page) setDrafts(editAnswer(drafts, page.item.id, answer));
    },
    submit,
    error,
    receipt,
    editable: canSend && !busy,
    canSend: canSend && !busy && ready.length > 0 && items !== null,
    canDismiss: canDismiss && !busy,
    canRetry: canRetry && !busy,
  };
}
