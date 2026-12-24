import { useAtom, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  extractConflictReason,
  isAnyMergeApprovalId,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  reconcileQuestionDraft,
  type QuestionDraft,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { InboxIcon } from "lucide-react";
import { use, useEffect, useState } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";
import { isCoordinatorQueueConflictError } from "./coordinatorQueues.logic";
import { QuestionFields } from "./QuestionFields";
import { completedDrafts, type OpenQuestionItem } from "./ThreadQuestionsDock.logic";
import { useQuestionDelivery } from "./useQuestionDelivery";

const draftsByThread = Atom.family((key: string) =>
  Atom.make<ReadonlyMap<QuestionDraft["id"], QuestionDraft>>(new Map()).pipe(
    Atom.keepAlive,
    Atom.withLabel(`question-drafts:${key}`),
  ),
);

export function QuestionForm({
  threadRef,
  items,
  openInbox,
  collapsed,
  onComplete,
}: {
  threadRef: ScopedThreadRef;
  items: readonly OpenQuestionItem[];
  openInbox?: () => void;
  collapsed?: boolean;
  onComplete?: (action: "answered" | "dismissed") => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, threadId } = threadRef;
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const canSend = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canDismiss = useAtomValue(queues.dismissNeedsYou.permissionAtom(environmentId));
  const send = useAtomCommand(queues.answerNeedsYouBatch, { reportFailure: false });
  const dismiss = useAtomCommand(queues.dismissNeedsYou, { reportFailure: false });
  const { receipt } = useQuestionDelivery(environmentId);
  const [saved, setSaved] = useAtom(draftsByThread(scopedThreadKey(threadRef)));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Sync the shared draft registry with server revisions so a restored option ID stays unselected.
  useEffect(() => {
    setSaved((current) => {
      const next = new Map(current);
      for (const item of items) {
        const previous = current.get(item.id);
        if (previous && previous.expectedRevision < item.revision) {
          next.set(item.id, reconcileQuestionDraft(item, previous));
        }
      }
      return items.some((item) => current.get(item.id) !== next.get(item.id)) ? next : current;
    });
  }, [items, setSaved]);

  const drafts = items.map((item) => reconcileQuestionDraft(item, saved.get(item.id)));
  const complete = completedDrafts(drafts);
  const stale = items.some((item) => (saved.get(item.id)?.expectedRevision ?? 0) > item.revision);
  const disabled = pending || stale;

  function finish(
    result: AtomCommandResult<unknown, unknown>,
    ids: readonly QuestionDraft["id"][],
  ) {
    setPending(false);
    if (result._tag === "Success") {
      setSaved((current) => {
        const next = new Map(current);
        for (const id of ids) next.delete(id);
        return next;
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const cause = squashAtomCommandFailure(result);
      const mergeConflictReason = ids.some(isAnyMergeApprovalId)
        ? extractConflictReason(cause)
        : null;
      setError(
        mergeConflictReason ??
          (isCoordinatorQueueConflictError(cause)
            ? gt`Questions changed. Review your answers and try again.`
            : (errorDisplayMessage(cause, messages) ?? gt`Please try again.`)),
      );
    }
  }

  async function sendAnswers() {
    if (disabled || !canSend || !complete.length) return;
    setPending(true);
    setError(null);
    const result = await send({
      environmentId,
      input: { threadId, items: complete, steerThread: true },
    });
    finish(
      result,
      complete.map((draft) => draft.id),
    );
    if (result._tag === "Success") {
      if (result.value.items[0]) receipt(result.value.items[0]);
      onComplete?.("answered");
    }
  }

  async function skip(item: OpenQuestionItem) {
    if (disabled || !canDismiss) return;
    setPending(true);
    setError(null);
    const result = await dismiss({ environmentId, input: { id: item.id } });
    finish(result, [item.id]);
    if (result._tag === "Success") onComplete?.("dismissed");
  }

  const dismissButton = (item: OpenQuestionItem) => (
    <Button
      size="xs"
      variant="ghost-muted"
      disabled={disabled || !canDismiss}
      onClick={() => void skip(item)}
    >
      <T>Dismiss</T>
    </Button>
  );

  if (collapsed) return null;
  return (
    <>
      <div
        className={
          openInbox
            ? "flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain px-4 py-3"
            : "flex flex-col gap-3"
        }
      >
        {items.map((item, index) => {
          const draft = drafts[index]!;
          return (
            <div key={item.id} className="flex flex-col gap-3">
              {item.questions.map((question, i) => (
                <QuestionFields
                  key={question.id}
                  question={question}
                  actions={
                    i === 0 && (
                      <>
                        {item.revision > 1 && (
                          <Badge variant="info" size="sm">
                            <T>Updated</T>
                          </Badge>
                        )}
                        {items.length > 1 && <span className="ms-auto">{dismissButton(item)}</span>}
                      </>
                    )
                  }
                  answer={draft.answers[i]!}
                  hidePrompt={
                    !openInbox &&
                    item.revision === 1 &&
                    item.questions.length === 1 &&
                    question.prompt === item.title &&
                    !question.multiSelect
                  }
                  disabled={disabled || !canSend}
                  onChange={(answer) =>
                    setSaved((current) =>
                      new Map(current).set(item.id, {
                        ...draft,
                        answers: draft.answers.map((prior, n) => (n === i ? answer : prior)),
                      }),
                    )
                  }
                />
              ))}
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="px-3 text-destructive-foreground text-xs">
          {error}
        </p>
      )}
      {!canSend && (
        <p className="text-muted-foreground text-xs">
          <T>Read-only connection: operating permissions are required to respond.</T>
        </p>
      )}
      <div
        className={
          openInbox
            ? "flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2"
            : "flex flex-wrap items-center justify-between gap-2"
        }
      >
        {openInbox && (
          <Button variant="ghost" size="xs" onClick={openInbox}>
            <InboxIcon />
            <T>Needs you</T>
          </Button>
        )}
        {items.length === 1 && dismissButton(items[0]!)}
        <Button
          size="sm-pill"
          disabled={disabled || !canSend || !complete.length}
          onClick={() => void sendAnswers()}
        >
          <T>Send answers</T>
        </Button>
      </div>
    </>
  );
}
