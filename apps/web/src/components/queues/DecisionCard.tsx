import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorNeedsYouItem,
  CoordinatorNeedsYouOption,
  EnvironmentId,
  ScopedThreadRef,
} from "@deva/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  RefreshCwIcon,
  SendIcon,
  XIcon,
} from "lucide-react";
import { use, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button, type ButtonVariant } from "~/components/ui/button";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  isCoordinatorQueueConflictError,
  NEEDS_YOU_CATEGORY_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  needsYouPriorityVariant,
  STEER_STATUS_LABELS,
  steerStatusPresentation,
} from "./coordinatorQueues.logic";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

function optionButtonVariant(option: CoordinatorNeedsYouOption): ButtonVariant {
  if (option.tone === "danger") return "destructive-outline";
  if (option.tone === "primary" || option.recommended === true) return "default";
  return "outline";
}

export function DecisionCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}) {
  const { environmentId, item, showThreadLink = false, onOpenThread } = props;
  const gt = useGT();
  const messages = useMessages();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const canOperate = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolveNeedsYou = useAtomCommand(queues.resolveNeedsYou, {
    reportFailure: false,
  });
  const dismissNeedsYou = useAtomCommand(queues.dismissNeedsYou, {
    reportFailure: false,
  });
  const retrySteer = useAtomCommand(queues.retrySteer, {
    reportFailure: false,
  });

  const [note, setNote] = useState("");
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  const isBusy = pendingAction !== null;
  const steerInfo = steerStatusPresentation(item.steerStatus);
  const trimmedNote = note.trim();

  const handleResult = (
    result: AtomCommandResult<unknown, unknown>,
    successTitle: string,
    failureTitle: string,
  ) => {
    if (result._tag === "Success") {
      setNote("");
      toastManager.add({ type: "success", title: successTitle });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isCoordinatorQueueConflictError(error)) {
      toastManager.add({
        type: "info",
        title: gt`Already updated`,
        description: gt`This decision was already resolved elsewhere.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: failureTitle,
      description: errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  const handleChooseOption = async (optionId: string) => {
    if (inFlightRef.current || !canOperate || item.status !== "open") return;
    inFlightRef.current = true;
    setPendingAction(`option:${optionId}`);
    const result = await resolveNeedsYou({
      environmentId,
      input: {
        id: item.id,
        chosenOptionId: optionId,
        ...(trimmedNote.length > 0 ? { humanNote: trimmedNote } : {}),
        steerThread: true,
      },
    });
    inFlightRef.current = false;
    setPendingAction(null);
    handleResult(result, gt`Decision recorded and steered`, gt`Unable to record decision`);
  };

  const handleSubmitCustomAnswer = async () => {
    if (inFlightRef.current || !canOperate || item.status !== "open" || trimmedNote.length === 0) {
      return;
    }
    inFlightRef.current = true;
    setPendingAction("custom");
    const result = await resolveNeedsYou({
      environmentId,
      input: {
        id: item.id,
        humanNote: trimmedNote,
        steerThread: true,
      },
    });
    inFlightRef.current = false;
    setPendingAction(null);
    handleResult(result, gt`Reply sent and steered`, gt`Unable to send reply`);
  };

  const handleDismiss = async () => {
    if (inFlightRef.current || !canOperate || item.status !== "open") return;
    inFlightRef.current = true;
    setPendingAction("dismiss");
    const result = await dismissNeedsYou({
      environmentId,
      input: {
        id: item.id,
        ...(trimmedNote.length > 0 ? { humanNote: trimmedNote } : {}),
      },
    });
    inFlightRef.current = false;
    setPendingAction(null);
    handleResult(result, gt`Item dismissed`, gt`Unable to dismiss item`);
  };

  const handleRetrySteer = async () => {
    if (inFlightRef.current || !canOperate) return;
    inFlightRef.current = true;
    setPendingAction("retry-steer");
    const result = await retrySteer({
      environmentId,
      input: { targetKind: "needs_you", id: item.id },
    });
    inFlightRef.current = false;
    setPendingAction(null);
    handleResult(result, gt`Steer retried`, gt`Unable to retry steer`);
  };

  const chosenOptionLabel =
    item.chosenOptionId === null
      ? null
      : (item.options.find((option) => option.id === item.chosenOptionId)?.label ??
        item.chosenOptionId);

  return (
    <article
      data-slot="decision-card"
      data-decision-id={item.id}
      className="flex flex-col gap-3 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant={needsYouPriorityVariant(item.priority)}>
            {messages(NEEDS_YOU_PRIORITY_LABELS[item.priority])}
          </Badge>
          <Badge size="sm" variant="outline">
            {messages(NEEDS_YOU_CATEGORY_LABELS[item.category])}
          </Badge>
          {item.status === "resolved" ? (
            <Badge size="sm" variant="success">
              <CheckIcon aria-hidden="true" />
              <T>Resolved</T>
            </Badge>
          ) : item.status === "dismissed" ? (
            <Badge size="sm" variant="secondary">
              <XIcon aria-hidden="true" />
              <T>Dismissed</T>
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
        {item.summary.trim().length > 0 ? (
          <p className="whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed">
            {item.summary}
          </p>
        ) : null}
      </div>

      {item.defaultTaken !== null ? (
        <div className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/8 px-2.5 py-2 text-warning-foreground text-xs">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>
            <T>
              Default already taken: <Var>{item.defaultTaken}</Var>
            </T>
          </span>
        </div>
      ) : null}

      {item.visualArtifact !== null ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          artifact={item.visualArtifact}
          threadRef={threadRef}
        />
      ) : null}

      {item.status === "open" ? (
        <div className="flex flex-col gap-2.5">
          {item.options.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              {item.options.map((option) => (
                <div key={option.id} className="flex flex-col gap-1">
                  <Button
                    size="sm-multiline"
                    variant={optionButtonVariant(option)}
                    className="w-full justify-between"
                    disabled={!canOperate || isBusy}
                    onClick={() => {
                      void handleChooseOption(option.id);
                    }}
                  >
                    <span className="min-w-0 text-left">{option.label}</span>
                    {option.recommended === true ? (
                      <Badge size="sm" variant="secondary">
                        <T>Recommended</T>
                      </Badge>
                    ) : null}
                  </Button>
                  {option.description ? (
                    <p className="px-1 text-muted-foreground text-xs">{option.description}</p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <Textarea
              size="sm"
              rows={2}
              value={note}
              disabled={!canOperate || isBusy}
              placeholder={
                item.allowCustomAnswer
                  ? gt`Type a custom reply or optional note...`
                  : gt`Optional note for the agent...`
              }
              aria-label={
                item.allowCustomAnswer ? gt`Custom reply or note` : gt`Optional note for the agent`
              }
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                size="xs"
                variant="ghost-muted"
                disabled={!canOperate || isBusy}
                onClick={() => {
                  void handleDismiss();
                }}
              >
                <XIcon aria-hidden="true" />
                <T>Dismiss</T>
              </Button>
              {item.allowCustomAnswer ? (
                <Button
                  size="xs"
                  variant={item.options.length === 0 ? "default" : "outline"}
                  disabled={!canOperate || isBusy || trimmedNote.length === 0}
                  onClick={() => {
                    void handleSubmitCustomAnswer();
                  }}
                >
                  <SendIcon aria-hidden="true" />
                  <T>Send reply</T>
                </Button>
              ) : null}
            </div>
          </div>

          {!canOperate ? (
            <p className="text-muted-foreground text-xs">
              <T>Read-only connection: operating permissions are required to respond.</T>
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-1 rounded-md bg-muted/40 px-2.5 py-2 text-xs">
          {chosenOptionLabel !== null ? (
            <p className="font-medium text-foreground">
              <T>
                Chosen: <Var>{chosenOptionLabel}</Var>
              </T>
            </p>
          ) : null}
          {item.humanNote ? (
            <p className="whitespace-pre-wrap text-muted-foreground">{item.humanNote}</p>
          ) : null}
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
              disabled={!canOperate || isBusy}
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
    </article>
  );
}
