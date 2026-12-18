import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  CheckCheckIcon,
  CornerUpLeftIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  UserIcon,
} from "lucide-react";
import { use, useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  isCoordinatorQueueConflictError,
  NEEDS_YOU_CATEGORY_LABELS,
  STEER_STATUS_LABELS,
  steerStatusPresentation,
  type ScopedCoordinatorDecisionItem,
} from "./coordinatorQueues.logic";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

function MadeDecisionCard(props: {
  readonly entry: ScopedCoordinatorDecisionItem;
  readonly showThreadLink: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}) {
  const { entry, showThreadLink, onOpenThread } = props;
  const { environmentId, item } = entry;
  const gt = useGT();
  const messages = useMessages();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const canOperate = useAtomValue(queues.overrideDecision.permissionAtom(environmentId));
  const overrideDecision = useAtomCommand(queues.overrideDecision, {
    reportFailure: false,
  });
  const retrySteer = useAtomCommand(queues.retrySteer, {
    reportFailure: false,
  });

  const [overrideOpen, setOverrideOpen] = useState(false);
  const [overrideChoice, setOverrideChoice] = useState("");
  const [overrideNote, setOverrideNote] = useState("");
  const [confirmIrreversibleOpen, setConfirmIrreversibleOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const inFlightRef = useRef(false);

  const steerInfo = steerStatusPresentation(item.steerStatus);
  const trimmedChoice = overrideChoice.trim();
  const trimmedNote = overrideNote.trim();

  const submitOverride = async () => {
    if (inFlightRef.current || !canOperate || trimmedChoice.length === 0) return;
    inFlightRef.current = true;
    setPending(true);
    setConfirmIrreversibleOpen(false);
    const result = await overrideDecision({
      environmentId,
      input: {
        id: item.id,
        expectedVersion: item.version,
        overrideChoice: trimmedChoice,
        ...(trimmedNote.length > 0 ? { overrideNote: trimmedNote } : {}),
        steerThread: true,
      },
    });
    inFlightRef.current = false;
    setPending(false);
    if (result._tag === "Success") {
      setOverrideOpen(false);
      setOverrideChoice("");
      setOverrideNote("");
      toastManager.add({ type: "success", title: gt`Decision overridden and steered` });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isCoordinatorQueueConflictError(error)) {
      toastManager.add({
        type: "info",
        title: gt`Decision changed`,
        description: gt`This decision was modified elsewhere. Review the latest version and retry.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Unable to override decision`,
      description: errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  const handleRequestOverride = () => {
    if (!canOperate || pending || trimmedChoice.length === 0) return;
    if (!item.reversible) {
      setConfirmIrreversibleOpen(true);
      return;
    }
    void submitOverride();
  };

  const handleRetrySteer = async () => {
    if (inFlightRef.current || !canOperate) return;
    inFlightRef.current = true;
    setPending(true);
    const result = await retrySteer({
      environmentId,
      input: { targetKind: "decision", id: item.id },
    });
    inFlightRef.current = false;
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Steer retried` });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Unable to retry steer`,
      description: errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  return (
    <article
      data-slot="made-decision-card"
      data-decision-id={item.id}
      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="secondary">
            {item.actor === "agent" ? (
              <>
                <BotIcon aria-hidden="true" />
                <T>Agent</T>
              </>
            ) : (
              <>
                <UserIcon aria-hidden="true" />
                <T>User</T>
              </>
            )}
          </Badge>
          <Badge size="sm" variant="outline">
            {messages(NEEDS_YOU_CATEGORY_LABELS[item.category])}
          </Badge>
          <Badge size="sm" variant={item.reversible ? "secondary" : "warning"}>
            {item.reversible ? (
              <T>Reversible</T>
            ) : (
              <>
                <ShieldAlertIcon aria-hidden="true" />
                <T>Irreversible</T>
              </>
            )}
          </Badge>
          {item.status === "overridden" ? (
            <Badge size="sm" variant="info">
              <T>Overridden</T>
            </Badge>
          ) : null}
          {showThreadLink && onOpenThread ? (
            <Button
              size="micro"
              variant="ghost-muted"
              className="ms-auto"
              onClick={() => onOpenThread(threadRef)}
            >
              <T>Open thread</T>
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        <h3 className="font-medium text-foreground text-sm leading-snug">{item.title}</h3>
      </div>

      <div className="flex flex-col gap-1.5 text-xs">
        <p className="font-medium text-foreground">
          <T>
            Chosen: <Var>{item.chosenOption}</Var>
          </T>
        </p>
        {item.rationale.trim().length > 0 ? (
          <p className="whitespace-pre-wrap text-muted-foreground leading-relaxed">
            {item.rationale}
          </p>
        ) : null}
        {item.alternatives.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1 pt-0.5">
            <span className="text-muted-foreground">
              <T>Alternatives:</T>
            </span>
            {item.alternatives.map((alternative) => (
              <Badge key={alternative} size="sm" variant="outline">
                {alternative}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      {item.overrideChoice !== null ? (
        <div className="flex flex-col gap-1 rounded-md border border-info/30 bg-info/8 px-2.5 py-2 text-xs">
          <p className="font-medium text-foreground">
            <T>
              Overridden to: <Var>{item.overrideChoice}</Var>
            </T>
          </p>
          {item.overrideNote ? (
            <p className="whitespace-pre-wrap text-muted-foreground">{item.overrideNote}</p>
          ) : null}
        </div>
      ) : null}

      {item.visualArtifact !== null ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          artifact={item.visualArtifact}
          threadRef={threadRef}
        />
      ) : null}

      {overrideOpen ? (
        <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/30 p-2.5">
          {item.alternatives.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {item.alternatives.map((alternative) => (
                <Button
                  key={alternative}
                  size="micro"
                  variant={overrideChoice === alternative ? "default" : "outline"}
                  disabled={pending}
                  onClick={() => setOverrideChoice(alternative)}
                >
                  {alternative}
                </Button>
              ))}
            </div>
          ) : null}
          <Input
            size="sm"
            value={overrideChoice}
            disabled={!canOperate || pending}
            placeholder={gt`New decision choice...`}
            aria-label={gt`New decision choice`}
            onChange={(event) => setOverrideChoice(event.target.value)}
          />
          <Textarea
            size="sm"
            rows={2}
            value={overrideNote}
            disabled={!canOperate || pending}
            placeholder={gt`Optional note explaining the override...`}
            aria-label={gt`Optional override note`}
            onChange={(event) => setOverrideNote(event.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={pending}
              onClick={() => setOverrideOpen(false)}
            >
              <T>Cancel</T>
            </Button>
            <Button
              size="xs"
              variant={item.reversible ? "default" : "warning-outline"}
              disabled={!canOperate || pending || trimmedChoice.length === 0}
              onClick={handleRequestOverride}
            >
              <CornerUpLeftIcon aria-hidden="true" />
              <T>Apply override & steer</T>
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={!canOperate || pending}
            onClick={() => {
              setOverrideChoice(item.alternatives[0] ?? "");
              setOverrideNote("");
              setOverrideOpen(true);
            }}
          >
            <CornerUpLeftIcon aria-hidden="true" />
            <T>Override & steer</T>
          </Button>
        </div>
      )}

      {steerInfo.showBadge ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={steerInfo.variant}>
              {messages(STEER_STATUS_LABELS[item.steerStatus])}
            </Badge>
            {item.steerError ? (
              <span className="truncate text-destructive-foreground text-xs">
                {item.steerError}
              </span>
            ) : null}
          </div>
          {steerInfo.canRetry ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate || pending}
              onClick={() => {
                void handleRetrySteer();
              }}
            >
              <RefreshCwIcon aria-hidden="true" />
              <T>Retry steer</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      <AlertDialog open={confirmIrreversibleOpen} onOpenChange={setConfirmIrreversibleOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              <T>Override irreversible decision?</T>
            </AlertDialogTitle>
            <AlertDialogDescription>
              <T>
                This decision is marked as irreversible. Overriding it to <Var>{trimmedChoice}</Var>{" "}
                will steer the thread to handle the change.
              </T>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <AlertDialogAction
              variant="warning-outline"
              disabled={pending}
              onClick={() => {
                void submitOverride();
              }}
            >
              <T>Confirm override</T>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </article>
  );
}

export function MadeDecisionsTab(props: {
  readonly items: ReadonlyArray<ScopedCoordinatorDecisionItem>;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}) {
  if (props.items.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCheckIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <T>No decisions recorded</T>
          </EmptyTitle>
          <EmptyDescription>
            <T>Decisions made by agents or resolved by you will appear in this ledger.</T>
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {props.items.map((entry) => (
        <MadeDecisionCard
          key={`${entry.environmentId}:${entry.item.id}`}
          entry={entry}
          showThreadLink={props.showThreadLink === true}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </div>
  );
}
