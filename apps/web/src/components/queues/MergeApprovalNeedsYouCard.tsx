import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  buildMergeApprovalCardModel,
  dismissMergeApprovalClosedNotice,
  extractConflictReason,
  hasCompleteMergeApproval,
  isCoordinatorQueueNotFoundError,
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  mergeApprovalInFlightAtom,
  mergeApprovalLockKey,
  recordMergeApprovalOutcome,
  runMergeApprovalExclusive,
  setMergeApprovalClosedNotice,
  type MergeApprovalClosedOutcome,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import type {
  CoordinatorNeedsYouItem,
  CoordinatorQueueSnapshot,
  CoordinatorSteerStatus,
  EnvironmentId,
  ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ExternalLinkIcon,
  Settings2Icon,
  XIcon,
} from "lucide-react";
import { Fragment, use, useContext, useState } from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { readThreadShell } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";

export interface WebMergeApprovalFeedback {
  readonly outcome: "merged" | "declined";
  readonly steerStatus: CoordinatorSteerStatus;
  readonly prNumber: number;
  readonly baseRef: string;
}

export function showMergeApprovalResultToast(
  gt: ReturnType<typeof useGT>,
  feedback: WebMergeApprovalFeedback,
): void {
  const number = String(feedback.prNumber);
  const title =
    feedback.outcome === "merged"
      ? gt`Merged #${{ number }} into ${{ branch: feedback.baseRef }}.`
      : gt`Declined #${{ number }}.`;
  if (feedback.steerStatus === "failed") {
    toastManager.add({
      type: "error",
      title,
      description: gt`The thread did not get the message.`,
    });
    return;
  }
  toastManager.add({
    type: "success",
    title,
  });
}

export interface MergeApprovalNeedsYouCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
  readonly closedOutcome?: MergeApprovalClosedOutcome | null;
  readonly closedCause?: string | null;
  readonly dismissible?: boolean;
  readonly onDismissNotice?: () => void;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly onNavigateAway?: (() => void) | undefined;
  readonly onResult?: ((feedback: WebMergeApprovalFeedback) => void) | undefined;
  readonly switchAutonomous?: {
    readonly enabled: boolean;
    readonly onPress: () => Promise<void>;
  };
  /** Used on the chat card when connected to a server older than PR 397. */
  readonly legacyActions?: {
    readonly canApprove: boolean;
    readonly canDecline: boolean;
    readonly approve: () => Promise<void>;
    readonly decline: () => Promise<void>;
  };
  readonly trackClosedNotice?: boolean;
}

export function MergeApprovalNeedsYouCard(props: MergeApprovalNeedsYouCardProps) {
  const {
    environmentId,
    item,
    closedOutcome,
    closedCause,
    dismissible,
    onDismissNotice,
    showThreadLink = false,
    onOpenThread,
    onNavigateAway,
    onResult,
    switchAutonomous,
    legacyActions,
    trackClosedNotice = false,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const openPrLink = useOpenPrLink(threadRef);

  const canResolve = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolveNeedsYou = useAtomCommand(queues.resolveNeedsYou, { reportFailure: false });
  const approvalId = hasCompleteMergeApproval(item) ? item.mergeApproval.approvalId : "";
  const lockKey = mergeApprovalLockKey(environmentId, approvalId);
  const inFlight = useAtomValue(mergeApprovalInFlightAtom(lockKey));
  const [localErrorState, setLocalErrorState] = useState<{
    readonly text: string;
    readonly prefixNotMerged: boolean;
    readonly forUpdatedAt: string;
    readonly forLastError: string | null;
  } | null>(null);

  const serverLastError = hasCompleteMergeApproval(item) ? item.mergeApproval.lastError : null;
  const activeLocalError =
    localErrorState !== null &&
    localErrorState.forUpdatedAt === item.updatedAt &&
    localErrorState.forLastError === serverLastError
      ? localErrorState
      : null;
  const localError = activeLocalError?.text ?? null;
  const prefixNotMerged =
    serverLastError !== null || activeLocalError === null || activeLocalError.prefixNotMerged;

  const canDecide = legacyActions
    ? legacyActions.canApprove || legacyActions.canDecline
    : canResolve;

  const model = buildMergeApprovalCardModel({
    item,
    inFlight,
    canDecide,
    canSwitchAutonomous: switchAutonomous ? switchAutonomous.enabled : undefined,
    localError,
    closedOutcome,
    closedCause,
    dismissible,
  });

  if (model === null || !hasCompleteMergeApproval(item)) return null;

  const completeItem: MergeApprovalNeedsYouItem = item;
  const threadTitle = showThreadLink ? readThreadShell(threadRef)?.title.trim() || null : null;

  const currentSnapshots = (): ReadonlyArray<CoordinatorQueueSnapshot> => {
    const snapshots: Array<CoordinatorQueueSnapshot> = [];
    const globalResult = registry.get(queues.globalSnapshotAtom(environmentId));
    if (AsyncResult.isSuccess(globalResult)) snapshots.push(globalResult.value);
    const threadResult = registry.get(queues.threadSnapshotAtom(environmentId, item.threadId));
    if (AsyncResult.isSuccess(threadResult)) snapshots.push(threadResult.value);
    return snapshots;
  };
  const isStillOpenInSnapshot = (): boolean => {
    const snapshots = currentSnapshots();
    if (snapshots.length === 0) return true;
    return snapshots.some((snap) =>
      snap.needsYou.some((candidate) => candidate.id === item.id && candidate.status === "open"),
    );
  };

  const runDecision = async (action: "approve" | "decline") => {
    if (legacyActions) {
      await runMergeApprovalExclusive(registry, environmentId, approvalId, action, async () => {
        setLocalErrorState(null);
        try {
          if (action === "approve") await legacyActions.approve();
          else await legacyActions.decline();
          const outcome = action === "approve" ? "merged" : "declined";
          recordMergeApprovalOutcome(registry, lockKey, { outcome, cause: null });
          dismissMergeApprovalClosedNotice(registry, lockKey);
          onResult?.({
            outcome,
            steerStatus: "none",
            prNumber: model.prNumber,
            baseRef: model.baseRef,
          });
          return { result: "ok" as const };
        } catch (cause) {
          const text =
            cause instanceof Error && cause.message.trim().length > 0
              ? cause.message.trim()
              : gt`Could not complete the merge request.`;
          setLocalErrorState({
            text,
            prefixNotMerged: true,
            forUpdatedAt: item.updatedAt,
            forLastError: serverLastError,
          });
          return { result: "failed" as const };
        }
      });
      return;
    }

    if (!canResolve) return;
    await runMergeApprovalExclusive(registry, environmentId, approvalId, action, async () => {
      setLocalErrorState(null);
      const result = await resolveNeedsYou({
        environmentId,
        input: {
          id: item.id,
          chosenOptionId:
            action === "approve"
              ? MERGE_APPROVAL_APPROVE_OPTION_ID
              : MERGE_APPROVAL_DECLINE_OPTION_ID,
          steerThread: true,
        },
      });
      if (result._tag === "Success") {
        const outcome = action === "approve" ? "merged" : "declined";
        recordMergeApprovalOutcome(registry, lockKey, { outcome, cause: null });
        dismissMergeApprovalClosedNotice(registry, lockKey);
        onResult?.({
          outcome,
          steerStatus: result.value.item.steerStatus,
          prNumber: model.prNumber,
          baseRef: model.baseRef,
        });
        return { result: "ok" as const };
      }
      if (isAtomCommandOutcomeUnknown(result) || isAtomCommandInterrupted(result)) {
        return {
          result: "connection_lost" as const,
          connectionLost: { seenSnapshots: currentSnapshots() },
        };
      }
      const error = squashAtomCommandFailure(result);
      const cause =
        extractConflictReason(error) ??
        errorDisplayMessage(error, messages) ??
        gt`Could not complete the merge request.`;
      const gone = isCoordinatorQueueNotFoundError(error) || !isStillOpenInSnapshot();
      if (gone) {
        recordMergeApprovalOutcome(registry, lockKey, { outcome: "not_merged", cause });
        if (trackClosedNotice) {
          setMergeApprovalClosedNotice(registry, {
            key: lockKey,
            environmentId,
            item: completeItem,
            cause,
          });
        }
      } else {
        setLocalErrorState({
          text: cause,
          prefixNotMerged: true,
          forUpdatedAt: item.updatedAt,
          forLastError: serverLastError,
        });
      }
      return { result: "failed" as const };
    });
  };

  const runSwitchAutonomous = async () => {
    if (!switchAutonomous || !switchAutonomous.enabled) return;
    await runMergeApprovalExclusive(registry, environmentId, approvalId, "autonomous", async () => {
      setLocalErrorState(null);
      try {
        await switchAutonomous.onPress();
        recordMergeApprovalOutcome(registry, lockKey, { outcome: "merged", cause: null });
        dismissMergeApprovalClosedNotice(registry, lockKey);
        onResult?.({
          outcome: "merged",
          steerStatus: "none",
          prNumber: model.prNumber,
          baseRef: model.baseRef,
        });
        return { result: "ok" as const };
      } catch (cause) {
        const text =
          cause instanceof Error && cause.message.trim().length > 0
            ? cause.message.trim()
            : gt`Could not complete the merge request.`;
        setLocalErrorState({
          text,
          prefixNotMerged: false,
          forUpdatedAt: item.updatedAt,
          forLastError: serverLastError,
        });
        return { result: "failed" as const };
      }
    });
  };

  const openMergeRules = () => {
    void router.navigate({ to: "/settings/threads", hash: "governance" });
    onNavigateAway?.();
  };

  const number = String(model.prNumber);
  const branch = model.baseRef;
  const repo = model.shortRepository;
  const heading = gt`Merge #${{ number }} into ${{ branch }}, ${{ repo }}`;
  const stats =
    model.changedLines !== null && model.checksPassed !== null && model.checksTotal !== null
      ? gt`${plural(
          { count: model.changedLines },
          {
            one: part`${{ count: model.changedLines }} line`,
            other: part`${{ count: model.changedLines }} lines`,
          },
        )}, ${{ passed: String(model.checksPassed) }} of ${{ total: String(model.checksTotal) }} checks`
      : model.changedLines !== null
        ? gt`${plural(
            { count: model.changedLines },
            {
              one: part`${{ count: model.changedLines }} line`,
              other: part`${{ count: model.changedLines }} lines`,
            },
          )}`
        : null;

  const primaryLabel = model.primaryBusy
    ? gt`Merging...`
    : model.primaryAction === "try_again"
      ? gt`Try again`
      : gt`Approve and merge`;
  const primaryA11yLabel = model.primaryBusy
    ? gt`Merging #${{ number }} into ${{ branch }}, ${{ repo }}`
    : model.primaryAction === "try_again"
      ? gt`Try again to merge #${{ number }} into ${{ branch }}, ${{ repo }}`
      : gt`Approve and merge #${{ number }} into ${{ branch }}, ${{ repo }}`;
  const declineLabel = model.declineBusy ? gt`Declining...` : gt`Decline`;
  const declineA11yLabel = model.declineBusy
    ? gt`Declining #${{ number }} into ${{ branch }}, ${{ repo }}`
    : gt`Decline #${{ number }} into ${{ branch }}, ${{ repo }}`;
  const openPrA11yLabel = gt`Open PR #${{ number }}, ${{ repo }}`;

  // Only announce transitions that do not already render a visible role="status" or role="alert".
  const liveAnnouncement =
    model.state === "running"
      ? model.runningAction === "decline"
        ? gt`Declining #${{ number }} into ${{ branch }}, ${{ repo }}.`
        : gt`Merging #${{ number }} into ${{ branch }}, ${{ repo }}.`
      : model.state === "closed" && !model.errorText
        ? model.closedOutcome === "merged"
          ? gt`Merged #${{ number }} into ${{ branch }}.`
          : model.closedOutcome === "declined"
            ? gt`Declined #${{ number }}.`
            : model.closedOutcome === "approved"
              ? gt`Approved #${{ number }}.`
              : gt`Approval closed.`
        : "";

  const primaryDisabled =
    model.primaryDisabled || (legacyActions !== undefined && !legacyActions.canApprove);
  const declineDisabled =
    model.declineDisabled || (legacyActions !== undefined && !legacyActions.canDecline);

  return (
    <article
      data-slot="merge-approval-card"
      data-approval-id={model.approvalId}
      data-merge-state={model.state}
      className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </span>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <PullRequestGlyph.merged
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground"
          />
          <h3 className="min-w-0 wrap-anywhere font-medium text-foreground text-sm leading-snug">
            {heading}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {showThreadLink && onOpenThread ? (
            <Button size="micro" variant="ghost-muted" onClick={() => onOpenThread(threadRef)}>
              <span className="max-w-36 truncate">{threadTitle ?? gt`Open thread`}</span>
              <ArrowUpRightIcon aria-hidden="true" />
            </Button>
          ) : null}
          {model.state === "closed" ? (
            <Badge
              size="sm"
              variant={
                model.closedOutcome === "merged"
                  ? "success"
                  : model.closedOutcome === "not_merged"
                    ? "destructive"
                    : "secondary"
              }
            >
              {model.closedOutcome === "merged" ? (
                <>
                  <CheckIcon aria-hidden="true" />
                  <T>Merged</T>
                </>
              ) : model.closedOutcome === "approved" ? (
                <T>Approved</T>
              ) : model.closedOutcome === "declined" ? (
                <>
                  <XIcon aria-hidden="true" />
                  <T>Declined</T>
                </>
              ) : model.closedOutcome === "not_merged" ? (
                <T>Not merged</T>
              ) : (
                <T>Closed</T>
              )}
            </Badge>
          ) : null}
        </div>
      </div>

      {model.prTitle.trim().length > 0 ? (
        <p className="wrap-anywhere text-foreground text-xs leading-relaxed">{model.prTitle}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
        {stats !== null ? <span>{stats}</span> : null}
        <span className="font-mono">{gt`Commit ${{ sha: model.shortSha }}`}</span>
      </div>

      {model.reasons.length > 0 && model.state !== "closed" ? (
        <p className="wrap-anywhere text-muted-foreground text-xs leading-relaxed">
          <T>Why you:</T>{" "}
          {model.reasons.map((reason, index) => (
            <Fragment key={reason}>
              {index > 0 ? " " : null}
              <span>{reason}</span>
            </Fragment>
          ))}
        </p>
      ) : null}

      {model.state === "connection_lost" ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/8 px-2.5 py-2 text-warning-foreground text-xs"
        >
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="wrap-anywhere">
            <T>Connection lost. Deva Code checks the result.</T>
          </span>
        </div>
      ) : null}

      {model.state === "not_merged" && model.errorText ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-destructive-foreground text-xs"
        >
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span className="wrap-anywhere">
            {prefixNotMerged ? gt`Not merged: ${{ cause: model.errorText }}` : model.errorText}
          </span>
        </div>
      ) : null}

      {model.state === "closed" && model.errorText ? (
        <p
          role={model.closedOutcome === "not_merged" ? "alert" : "status"}
          className={
            model.closedOutcome === "not_merged"
              ? "wrap-anywhere rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-destructive-foreground text-xs"
              : "wrap-anywhere rounded-md bg-muted/40 px-2.5 py-2 text-muted-foreground text-xs"
          }
        >
          {model.closedOutcome === "not_merged"
            ? gt`Not merged: ${{ cause: model.errorText }}`
            : gt`Closed: ${{ cause: model.errorText }}`}
        </p>
      ) : null}

      {model.readOnly ? (
        <p className="text-muted-foreground text-xs">
          <T>This connection is read-only. You cannot decide this merge here.</T>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {model.primaryAction !== null ? (
          <Button
            size="sm"
            variant="default"
            aria-label={primaryA11yLabel}
            disabled={primaryDisabled}
            onClick={() => void runDecision("approve")}
          >
            {model.primaryBusy ? <Spinner className="size-3.5" /> : null}
            {primaryLabel}
          </Button>
        ) : null}

        {model.showOpenMergeRules ? (
          <Button size="sm" variant="outline" onClick={openMergeRules}>
            <Settings2Icon aria-hidden="true" />
            <T>Open Merge rules</T>
          </Button>
        ) : null}

        {model.showSwitchAutonomous ? (
          <Button
            size="sm"
            variant="outline"
            disabled={model.switchAutonomousDisabled}
            onClick={() => void runSwitchAutonomous()}
          >
            <T>Switch to Autonomous</T>
          </Button>
        ) : null}

        {model.showDecline ? (
          <Button
            size="sm"
            variant="destructive-outline"
            className="ms-2"
            aria-label={declineA11yLabel}
            disabled={declineDisabled}
            onClick={() => void runDecision("decline")}
          >
            {model.declineBusy ? <Spinner className="size-3.5" /> : null}
            {declineLabel}
          </Button>
        ) : null}

        {model.showOpenPr ? (
          <Button
            size="sm"
            variant="ghost-muted"
            className="ms-auto"
            aria-label={openPrA11yLabel}
            onClick={(event) => {
              const handledInApp = openPrLink(event, model.prUrl, threadRef);
              if (handledInApp) onNavigateAway?.();
            }}
          >
            <T>Open PR</T>
            <ExternalLinkIcon aria-hidden="true" />
          </Button>
        ) : null}

        {model.showDismissNotice && onDismissNotice ? (
          <Button size="sm" variant="outline" onClick={onDismissNotice}>
            <T>Dismiss</T>
          </Button>
        ) : null}
      </div>
    </article>
  );
}
