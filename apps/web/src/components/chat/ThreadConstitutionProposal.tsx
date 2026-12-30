import { scopedThreadKey } from "@deva/client-runtime/environment";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  answerConstitutionProposal,
  compareConstitutionProposal,
  constitutionDeliveryAtom,
  constitutionProposalDraft,
  constitutionProposalHeading,
  constitutionProposalResult,
  constitutionProposalVersion,
  constitutionProposalWorkAtom,
  currentConstitutionProposal,
  PROPOSAL_FOLDED_LINES,
  PROPOSAL_LINE_STEP,
  latestConstitutionProposal,
  retryConstitutionDelivery,
  type ConstitutionChangeLine,
  type ConstitutionProposalChoice,
  type ConstitutionProposalItem,
} from "@deva/client-runtime/state/constitution-proposal";
import { isQueueResultStale } from "@deva/client-runtime/state/coordinator-queues";
import { createMergeActionTapGuard } from "@deva/client-runtime/state/merge-approval-card";
import { inFlightAtom, queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import type { CoordinatorQueueSnapshot, ScopedThreadRef, ThreadId } from "@deva/contracts";
import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { use, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";

const END_TOLERANCE = 8;

const LINE_LOOK = {
  added: { sign: "+", className: "bg-success/12" },
  removed: { sign: "\u2212", className: "bg-destructive/12" },
  same: { sign: "", className: "text-muted-foreground" },
};

function ChangeLine({ line }: { readonly line: ConstitutionChangeLine }) {
  const gt = useGT();
  if (line.kind === "gap") {
    return (
      <p className="px-3 py-1 text-muted-foreground">
        {gt`${{ count: line.count }} lines without a change`}
      </p>
    );
  }
  const { kind, text } = line;
  const { sign, className } = LINE_LOOK[kind];
  return (
    <p className={cn("flex gap-2 px-3 py-0.5", className)}>
      <span className="sr-only">
        {kind === "added" ? gt`Added:` : kind === "removed" ? gt`Removed:` : gt`Not changed:`}
      </span>
      <span aria-hidden className="w-2 shrink-0 font-semibold">
        {sign}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap wrap-anywhere">
        {text || <span className="sr-only">{gt`Empty line`}</span>}
      </span>
    </p>
  );
}

/** Tells when all lines fit, and when the person scrolled to the last one. */
function ChangeBox({
  label,
  linesKey,
  onFit,
  onEnd,
  children,
}: {
  readonly label: string;
  readonly linesKey: string;
  readonly onFit: (linesKey: string | null) => void;
  readonly onEnd: (linesKey: string) => void;
  readonly children: ReactNode;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- reads the height of the box and of its lines from the DOM
  useLayoutEffect(() => {
    const box = boxRef.current!;
    return observeResize([box, box.firstElementChild!], () => {
      const below = box.scrollHeight - box.clientHeight;
      onFit(box.clientHeight > 0 && below <= END_TOLERANCE ? linesKey : null);
    });
  }, [linesKey, onFit]);
  return (
    <div
      ref={boxRef}
      role="group"
      aria-label={label}
      tabIndex={0}
      onScroll={({ currentTarget: { clientHeight, scrollHeight, scrollTop } }) => {
        if (scrollHeight - scrollTop - clientHeight <= END_TOLERANCE) onEnd(linesKey);
      }}
      className="max-h-96 min-h-24 overflow-y-auto overscroll-contain rounded-md border border-border/80 bg-background text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="py-1">{children}</div>
    </div>
  );
}

interface ThreadConstitutionProposalProps {
  readonly threadRef: ScopedThreadRef;
  readonly compact: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
}

/** The last proposal of a helper thread. It stays after the decision and shows the result. */
export function ThreadConstitutionProposal(props: ThreadConstitutionProposalProps) {
  const { environmentId, threadId } = props.threadRef;
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const result = useAtomValue(
    queues.threadSnapshotAtom(environmentId, threadId, { includeResolved: true }),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const item = snapshot && currentConstitutionProposal(snapshot.needsYou, threadId);
  return item && <ProposalCard key={item.id} {...props} listed={item} result={result} />;
}

function ProposalCard({
  threadRef,
  compact,
  onOpenThread,
  listed,
  result,
}: ThreadConstitutionProposalProps & {
  readonly listed: ConstitutionProposalItem;
  readonly result: AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const registry = use(RegistryContext);
  const { environment: queues, global } = use(CoordinatorQueuesRuntimeContext);
  const { environmentId, threadId } = threadRef;
  const connectedSince = useAtomValue(global.connectedSinceAtom(environmentId));
  const canAnswer = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const retry = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const send = useAtomCommand(queues.answerNeedsYouBatch, { reportFailure: false });
  const follow = useAtomCommand(queues.followThreadQueue, { reportFailure: false });
  const [work, setWork] = useAtom(constitutionProposalWorkAtom(scopedThreadKey(threadRef)));
  const lockKey = queueItemKey(environmentId, { targetKind: "needs_you", id: listed.id });
  const locked = useAtomValue(inFlightAtom, (held) => held.has(lockKey));

  // The reply of a decision can arrive before the list.
  const delivery = useAtomValue(constitutionDeliveryAtom(lockKey));
  const item = latestConstitutionProposal(listed, work.closed, delivery.item);
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const { draft, canSend } = constitutionProposalDraft(item, work, snapshot?.needsYou ?? []);
  const failed = item.chosenOptionId === "change" && item.steerStatus === "failed";
  const open = item.status === "open";
  const offline = isQueueResultStale(result, connectedSince);
  const { targetThreadId, targetTitle: title } = item.constitutionProposal;
  const openTarget = () => onOpenThread(targetThreadId);

  // A newer proposal waits for a click, because no page can tell if the person saw a new text.
  const [asked, setAsked] = useState(() => ({ item, ...compareConstitutionProposal(item) }));
  const { version, prompt, doc } = asked;
  const newer = open && constitutionProposalVersion(item) !== version;
  const docLines = doc?.lines ?? [];
  const promptLines = prompt?.lines ?? [];
  const both = Boolean(doc && prompt);
  const totalLines = docLines.length + promptLines.length;
  const [opened, setOpened] = useState({ version, lines: PROPOSAL_FOLDED_LINES });
  const unfolded = opened.version === version ? opened.lines : PROPOSAL_FOLDED_LINES;
  const shown = Math.min(totalLines, unfolded);
  const left = totalLines - shown;
  const step = Math.min(left, PROPOSAL_LINE_STEP);
  const linesKey = `${version}:${shown}`;
  // A card can get lower later, so only a scroll of the person stays true.
  const [fit, setFit] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const unread = left > 0 || (fit !== linesKey && end !== linesKey);

  const cardRef = useRef<HTMLElement>(null);
  // A new card, or other buttons at the same place, can come under a click.
  const [guard] = useState(() => createMergeActionTapGuard());
  const showNewer = () => {
    setAsked({ item, ...compareConstitutionProposal(item) });
    guard.bump();
    cardRef.current!.scrollTop = 0;
  };

  const { command } = work;
  const running = command?.phase === "running" && locked ? command.choice : null;
  const off = !canAnswer || offline || locked || newer;
  const decide = (choice: ConstitutionProposalChoice) => {
    if (guard.isBlocked()) return;
    void answerConstitutionProposal(registry, {
      environmentId,
      item: asked.item,
      choice,
      send: (input) => send({ environmentId, input }),
      follow: (until) => follow({ environmentId, threadId, until }),
      formatError: (error) =>
        errorDisplayMessage(error, messages) ?? gt`Could not save your decision.`,
    });
  };
  const retryDelivery = () => {
    if (!canRetry || offline || locked || !failed) return;
    void retryConstitutionDelivery(registry, {
      environmentId,
      item,
      retry: (input) => retry({ environmentId, input }),
      follow: (until) => follow({ environmentId, threadId, until }),
      formatError: (error) => errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };
  const update = (next: Partial<typeof work>) => setWork((latest) => ({ ...latest, ...next }));
  const [focusEditor, setFocusEditor] = useState(false);
  const edit = (editing: boolean) => {
    guard.bump();
    setFocusEditor(editing);
    update({ editing });
  };

  const heading = messages(constitutionProposalHeading(open ? asked.item : item));
  const closed = open ? null : constitutionProposalResult(item);
  const notes = [
    newer && gt`The helper sent a newer proposal.`,
    (prompt?.whole || doc?.whole) &&
      gt`The two texts are too long to compare. The card shows the whole old text, then the whole new text. They can be nearly the same.`,
    work.refusal?.card === version && work.refusal.text,
    command?.phase === "checking"
      ? gt`Connection lost. This card checks the result with the server.`
      : offline
        ? gt`Not connected`
        : command?.phase === "unconfirmed" &&
          gt`The server did not save your last click yet. You can click again.`,
    !canAnswer && gt`This connection is read-only. You cannot decide this proposal here.`,
  ].filter((note) => typeof note === "string");

  return (
    // In a low window only the box with the lines gets smaller, so the buttons stay in view.
    <article
      ref={cardRef}
      aria-label={heading}
      className={cn(
        "mx-auto mb-2 flex w-full max-w-[41.25rem] flex-col gap-2.5 overflow-y-auto rounded-xl border border-border bg-popover p-3.5 text-popover-foreground text-xs shadow-lg",
        compact ? "max-h-[30dvh]" : "max-h-[60dvh]",
      )}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h3 className="wrap-anywhere font-medium text-sm leading-snug">{heading}</h3>
        {!closed && !both && (doc || prompt) ? (
          <h4 className="font-medium text-muted-foreground text-xs">
            {doc ? gt`Instructions (THREAD.md)` : gt`Role prompt`}
          </h4>
        ) : null}
      </div>
      {/* It stays mounted, so a screen reader hears each new note and the result. */}
      <div role="status" className="flex flex-col items-start gap-1 wrap-anywhere empty:-mt-2.5">
        {closed ? (
          <>
            <Badge variant={item.chosenOptionId === "apply" ? "success" : "secondary"}>
              {messages(closed.result)}
            </Badge>
            <p>
              {failed && locked ? gt`Sending your words to the helper.` : messages(closed.reason)}
            </p>
            {failed && !locked && (delivery.error || item.steerError) ? (
              <p className="text-destructive-foreground">{delivery.error || item.steerError}</p>
            ) : null}
            <p className="whitespace-pre-wrap text-muted-foreground">{item.humanNote}</p>
          </>
        ) : (
          notes.map((note) => (
            <p
              key={`${constitutionProposalVersion(item)}:${note}`}
              className="font-medium text-warning-foreground"
            >
              {note}
            </p>
          ))
        )}
      </div>
      {newer ? (
        <Button className="self-start" size="sm" onClick={showNewer}>
          <T>Show the newer proposal</T>
        </Button>
      ) : null}
      {closed ? (
        <>
          {failed ? (
            <Button
              className="self-start"
              size="sm"
              disabled={!canRetry || offline || locked}
              onClick={retryDelivery}
            >
              <T>Send again</T>
            </Button>
          ) : null}
          {draft.trim() ? (
            <div className="whitespace-pre-wrap wrap-anywhere">
              <p className="font-medium">
                <T>The helper did not get your words:</T>
              </p>
              {draft.trim()}
            </div>
          ) : null}
          {closed.continues ? null : (
            <Button className="self-start" size="sm-multiline" onClick={openTarget}>
              {gt`Open ${{ title }}`}
            </Button>
          )}
        </>
      ) : (
        <>
          <ChangeBox
            key={version}
            label={heading}
            linesKey={linesKey}
            onFit={setFit}
            onEnd={setEnd}
          >
            {doc ? (
              <>
                {both ? (
                  <h4 className="px-3 py-1.5 font-medium">{gt`Instructions (THREAD.md)`}</h4>
                ) : null}
                {docLines.slice(0, Math.min(shown, docLines.length)).map((line, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- equal lines repeat, and a change never moves one
                  <ChangeLine key={`doc:${index}`} line={line} />
                ))}
              </>
            ) : null}
            {prompt && (!doc || shown > docLines.length) ? (
              <>
                {both ? <h4 className="px-3 py-1.5 font-medium">{gt`Role prompt`}</h4> : null}
                {promptLines.slice(0, shown - docLines.length).map((line, index) => (
                  // oxlint-disable-next-line react/no-array-index-key -- equal lines repeat, and a change never moves one
                  <ChangeLine key={`prompt:${index}`} line={line} />
                ))}
              </>
            ) : null}
          </ChangeBox>
          {left > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setOpened({ version, lines: shown + step })}
            >
              {left > step
                ? gt`Show ${{ step }} more of ${{ left }} lines`
                : gt`Show the other ${plural({ left }, { one: part`${{ left }} line`, other: part`${{ left }} lines` })}`}
            </Button>
          ) : null}
          {work.editing ? (
            <>
              <Textarea
                aria-label={gt`What must the helper change?`}
                placeholder={gt`What must the helper change?`}
                autoFocus={focusEditor}
                disabled={locked}
                value={draft}
                onChange={({ target }) => update({ words: target.value, wordsCard: item.id })}
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm-touch" disabled={off || !canSend} onClick={() => decide("change")}>
                  {running === "change" ? <Spinner /> : null}
                  <T>Send to the helper</T>
                </Button>
                <Button
                  size="sm-touch"
                  variant="ghost"
                  disabled={locked}
                  onClick={() => edit(false)}
                >
                  <T>Cancel</T>
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-muted-foreground">
                {newer ? (
                  <T>These are the older lines. Show the newer proposal first.</T>
                ) : unread ? (
                  <T>Read to the last line. Then you can apply it.</T>
                ) : (
                  <T>
                    Nothing changes until you click Apply. Then the helper thread closes by itself.
                  </T>
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm-touch"
                  aria-label={gt`Apply the new text to ${{ title }}`}
                  disabled={off || unread}
                  onClick={() => decide("apply")}
                >
                  {running === "apply" ? <Spinner /> : null}
                  <T>Apply</T>
                </Button>
                <Button
                  size="sm-touch"
                  variant="outline"
                  disabled={!canAnswer || locked || newer}
                  onClick={() => edit(true)}
                >
                  <T>Change it</T>
                </Button>
                <Button
                  size="sm-touch"
                  variant="ghost-destructive"
                  disabled={off}
                  onClick={() => decide("discard")}
                >
                  {running === "discard" ? <Spinner /> : null}
                  <T>Discard</T>
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </article>
  );
}
