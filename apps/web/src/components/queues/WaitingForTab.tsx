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
  CheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
} from "lucide-react";
import { use, useRef, useState } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { toastManager } from "~/components/ui/toast";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  isCoordinatorQueueConflictError,
  isSafeExternalUrl,
  STEER_STATUS_LABELS,
  steerStatusPresentation,
  WAIT_KIND_LABELS,
  WAIT_STATUS_LABELS,
  waitStatusVariant,
  type ScopedCoordinatorWaitItem,
} from "./coordinatorQueues.logic";

function WaitCard(props: {
  readonly entry: ScopedCoordinatorWaitItem;
  readonly panelThreadRef?: ScopedThreadRef | undefined;
  readonly showOwnerThreadLink: boolean;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const { entry, panelThreadRef, showOwnerThreadLink, onOpenThread } = props;
  const { environmentId, item } = entry;
  const gt = useGT();
  const messages = useMessages();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const openPrLink = useOpenPrLink(panelThreadRef);
  const canOperate = useAtomValue(queues.resolveWait.permissionAtom(environmentId));
  const resolveWait = useAtomCommand(queues.resolveWait, {
    reportFailure: false,
  });
  const retrySteer = useAtomCommand(queues.retrySteer, {
    reportFailure: false,
  });

  const [pending, setPending] = useState(false);
  const inFlightRef = useRef(false);

  const ownerThreadRef = scopeThreadRef(environmentId, item.threadId);
  const targetThreadRef =
    item.targetThreadId === null ? null : scopeThreadRef(environmentId, item.targetThreadId);
  const safeTargetUrl =
    item.targetUrl !== null && isSafeExternalUrl(item.targetUrl) ? item.targetUrl : null;
  const wakeInfo = steerStatusPresentation(item.wakeStatus);

  const handleResolve = async () => {
    if (inFlightRef.current || !canOperate || item.status !== "open") return;
    inFlightRef.current = true;
    setPending(true);
    const result = await resolveWait({
      environmentId,
      input: {
        id: item.id,
        status: "resolved",
        wakeOwner: item.wakeOnResolve,
      },
    });
    inFlightRef.current = false;
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Wait marked as resolved` });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    if (isCoordinatorQueueConflictError(error)) {
      toastManager.add({
        type: "info",
        title: gt`Already updated`,
        description: gt`This wait was already resolved elsewhere.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Unable to resolve wait`,
      description: errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  const handleRetryWake = async () => {
    if (inFlightRef.current || !canOperate) return;
    inFlightRef.current = true;
    setPending(true);
    const result = await retrySteer({
      environmentId,
      input: { targetKind: "wait", id: item.id },
    });
    inFlightRef.current = false;
    setPending(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Wake retried` });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Unable to retry wake`,
      description: errorDisplayMessage(error, messages) ?? gt`Please try again.`,
    });
  };

  return (
    <article
      data-slot="wait-card"
      data-wait-id={item.id}
      className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge size="sm" variant={waitStatusVariant(item.status)}>
          {messages(WAIT_STATUS_LABELS[item.status])}
        </Badge>
        <Badge size="sm" variant="outline">
          {messages(WAIT_KIND_LABELS[item.kind])}
        </Badge>
        {showOwnerThreadLink ? (
          <Button
            size="micro"
            variant="ghost-muted"
            className="ms-auto"
            onClick={() => onOpenThread(ownerThreadRef)}
          >
            <T>Owner thread</T>
            <ArrowUpRightIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div className="flex flex-col gap-1">
        <h3 className="font-medium text-foreground text-sm leading-snug">{item.label}</h3>
        {item.summary ? (
          <p className="whitespace-pre-wrap text-muted-foreground text-xs leading-relaxed">
            {item.summary}
          </p>
        ) : null}
        {item.resolutionSummary ? (
          <p className="rounded-md bg-muted/40 px-2.5 py-1.5 text-muted-foreground text-xs">
            <T>
              Resolution: <Var>{item.resolutionSummary}</Var>
            </T>
          </p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {targetThreadRef !== null ? (
          <Button size="xs" variant="outline" onClick={() => onOpenThread(targetThreadRef)}>
            <T>Open target thread</T>
            <ArrowUpRightIcon aria-hidden="true" />
          </Button>
        ) : null}
        {safeTargetUrl !== null ? (
          item.kind === "pr" ? (
            <Button
              size="xs"
              variant="outline"
              render={
                <a
                  href={safeTargetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => {
                    openPrLink(event, safeTargetUrl, ownerThreadRef);
                  }}
                />
              }
            >
              <PullRequestGlyph.pullRequest aria-hidden="true" />
              <T>Open pull request</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              render={<a href={safeTargetUrl} target="_blank" rel="noopener noreferrer" />}
            >
              <ExternalLinkIcon aria-hidden="true" />
              <T>Open link</T>
            </Button>
          )
        ) : null}
        {item.status === "open" ? (
          <Button
            size="xs"
            variant="secondary"
            className="ms-auto"
            disabled={!canOperate || pending}
            onClick={() => {
              void handleResolve();
            }}
          >
            <CheckIcon aria-hidden="true" />
            <T>Resolve</T>
          </Button>
        ) : null}
      </div>

      {wakeInfo.showBadge ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={wakeInfo.variant}>
              {messages(STEER_STATUS_LABELS[item.wakeStatus])}
            </Badge>
            {item.wakeError ? (
              <span className="truncate text-destructive-foreground text-xs">{item.wakeError}</span>
            ) : null}
          </div>
          {wakeInfo.canRetry ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canOperate || pending}
              onClick={() => {
                void handleRetryWake();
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

export function WaitingForTab(props: {
  readonly items: ReadonlyArray<ScopedCoordinatorWaitItem>;
  readonly showResolved: boolean;
  readonly panelThreadRef?: ScopedThreadRef | undefined;
  readonly showOwnerThreadLink?: boolean;
  readonly onOpenThread: (threadRef: ScopedThreadRef) => void;
}) {
  const visibleItems = props.showResolved
    ? props.items
    : props.items.filter((entry) => entry.item.status === "open");

  if (visibleItems.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ClockIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <T>Nothing waiting</T>
          </EmptyTitle>
          <EmptyDescription>
            {props.showResolved ? (
              <T>No waiting items have been recorded yet.</T>
            ) : (
              <T>No threads, pull requests, or external events are currently awaited.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {visibleItems.map((entry) => (
        <WaitCard
          key={`${entry.environmentId}:${entry.item.id}`}
          entry={entry}
          panelThreadRef={props.panelThreadRef}
          showOwnerThreadLink={props.showOwnerThreadLink === true}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </div>
  );
}
