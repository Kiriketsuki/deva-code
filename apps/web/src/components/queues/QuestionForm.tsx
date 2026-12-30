import { CardLinks } from "./CardLinks";
import { VisualArtifactPreview } from "./VisualArtifactPreview";
import { useAtom, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@deva/client-runtime/environment";
import {
  reconcileQuestionDraft,
  type QuestionDraft,
} from "@deva/client-runtime/state/coordinator-queues";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import { mapAtomCommandResult } from "@deva/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@deva/contracts";
import { Atom } from "effect/reactivity";
import { T } from "gt-react";
import { InboxIcon } from "lucide-react";
import { use, useEffect } from "react";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";
import { QuestionFields } from "./QuestionFields";
import { BusyLabel, QueueItemStatus } from "./QueueItemStatus";
import { completedDrafts, type OpenQuestionItem } from "./ThreadQuestionsDock.logic";
import { savedQuestion, useQuestionDelivery } from "./useQuestionDelivery";
import { useQueueItemSign } from "./useQueueItemSign";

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
  const { environmentId, threadId } = threadRef;
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const canSend = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canDismiss = useAtomValue(queues.dismissNeedsYou.permissionAtom(environmentId));
  const send = useAtomCommand(queues.answerNeedsYouBatch, { reportFailure: false });
  const dismiss = useAtomCommand(queues.dismissNeedsYou, { reportFailure: false });
  const { run } = useQuestionDelivery(threadRef);
  const itemKeys = items.map(({ id }) =>
    queueItemKey(environmentId, { targetKind: "needs_you", id }),
  );
  const sign = useQueueItemSign(environmentId, itemKeys);
  const [saved, setSaved] = useAtom(draftsByThread(scopedThreadKey(threadRef)));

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
  const disabled = sign?.locked === true || stale;

  async function sendAnswers() {
    if (disabled || !canSend || !complete.length) return;
    const closed = await run({ action: "send", items: complete }, async () =>
      mapAtomCommandResult(
        await send({ environmentId, input: { threadId, items: complete, steerThread: true } }),
        (saved) => savedQuestion(saved.items[0]),
      ),
    );
    if (closed) close(complete, closed);
  }

  async function skip(item: OpenQuestionItem) {
    if (disabled || !canDismiss) return;
    const closed = await run({ action: "dismiss", id: item.id }, async () =>
      mapAtomCommandResult(await dismiss({ environmentId, input: { id: item.id } }), (reply) =>
        savedQuestion(reply.item),
      ),
    );
    if (closed) close([item], closed);
  }

  function close(closed: readonly Pick<QuestionDraft, "id">[], action: "answered" | "dismissed") {
    setSaved((all) => new Map([...all].filter(([id]) => !closed.some((item) => item.id === id))));
    onComplete?.(action);
  }

  const dismissButton = (item: OpenQuestionItem) => (
    <Button
      size="xs"
      variant="ghost-muted"
      disabled={disabled || !canDismiss}
      onClick={() => void skip(item)}
    >
      <BusyLabel
        action="dismiss"
        busy={
          sign?.busy === true && sign.attempt.action === "dismiss" && sign.attempt.id === item.id
        }
      >
        <T>Dismiss</T>
      </BusyLabel>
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
              {openInbox && item.visualArtifact ? (
                <VisualArtifactPreview
                  environmentId={environmentId}
                  threadRef={threadRef}
                  artifact={item.visualArtifact}
                />
              ) : null}
              {openInbox && item.links?.length ? (
                <CardLinks links={item.links} threadRef={threadRef} />
              ) : null}
              {item.questions.map((question, i) => (
                <QuestionFields
                  environmentId={environmentId}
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
      {!canSend && (
        <p className="text-muted-foreground text-xs">
          <T>Read-only connection: operating permissions are required to respond.</T>
        </p>
      )}
      {/* The dock grows up and a card grows down, so the text never moves the buttons. */}
      <div className={openInbox ? "flex shrink-0 flex-col-reverse" : "flex flex-col"}>
        <div
          className={
            openInbox
              ? "flex flex-wrap items-center justify-between gap-x-1 gap-y-2 border-t border-border/60 px-3 py-2"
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
            <BusyLabel action="send" busy={sign?.busy === true && sign.action === "send"}>
              <T>Send answers</T>
            </BusyLabel>
          </Button>
        </div>
        <QueueItemStatus
          itemKeys={itemKeys}
          sign={sign}
          className={openInbox ? "px-4 pb-2" : "pt-2"}
        />
      </div>
    </>
  );
}
