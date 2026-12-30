import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  buildMergeApprovalCardModel,
  createMergeActionTapGuard,
  executeMergeApprovalCustomAction,
  executeMergeApprovalDecision,
  hasCompleteMergeApproval,
  mergeApprovalInFlightAtom,
  mergeApprovalLockKey,
  nowForMergeGuard,
  type MergeActionTapGuard,
  type MergeApprovalClosedOutcome,
  type MergeApprovalDecisionFeedback,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import type {
  CoordinatorNeedsYouItem,
  CoordinatorQueueSnapshot,
  EnvironmentId,
  ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ExternalLinkIcon,
  Settings2Icon,
  WifiOffIcon,
  XIcon,
} from "lucide-react";
import {
  Fragment,
  use,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { observeResize } from "~/lib/observeResize";
import { useOpenPrLink } from "~/lib/openPullRequestLink";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { readThreadShell, useQuietThreadShellSelector } from "~/state/entities";
import {
  createPendingThreadConstitutionOpen,
  pendingThreadConstitutionOpenAtom,
  threadConstitutionEnvironment,
} from "~/state/threadConstitution";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

const NO_RESOLVED_SNAPSHOT_ATOM = Atom.make<
  AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
>(AsyncResult.initial());

export type WebMergeApprovalFeedback = MergeApprovalDecisionFeedback;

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
  readonly offline?: boolean;
  readonly closedOutcome?: MergeApprovalClosedOutcome | null;
  readonly closedCause?: string | null;
  readonly dismissible?: boolean;
  readonly onDismissNotice?: () => void;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly onNavigateAway?: (() => void) | undefined;
  readonly onResult?: ((feedback: WebMergeApprovalFeedback) => void) | undefined;
  /** Used on the chat card when connected to a server older than PR 397. */
  readonly legacyActions?: {
    readonly canApprove: boolean;
    readonly canDecline: boolean;
    readonly approve: () => Promise<void>;
    readonly decline: () => Promise<void>;
  };
  readonly trackClosedNotice?: boolean;
  readonly layoutGuard?: MergeActionTapGuard | undefined;
  readonly constitution?: typeof threadConstitutionEnvironment | undefined;
}

export function MergeApprovalNeedsYouCard(props: MergeApprovalNeedsYouCardProps) {
  const {
    environmentId,
    item,
    offline = false,
    closedOutcome,
    closedCause,
    dismissible,
    onDismissNotice,
    showThreadLink = false,
    onOpenThread,
    onNavigateAway,
    onResult,
    legacyActions,
    trackClosedNotice = false,
    layoutGuard,
    constitution = threadConstitutionEnvironment,
  } = props;
  const gt = useGT();
  const messages = useMessages();
  const router = useRouter();
  const registry = useContext(RegistryContext);
  const setPendingConstitutionOpen = useAtomSet(pendingThreadConstitutionOpenAtom);
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const openPrLink = useOpenPrLink(threadRef);
  const cachedConstitution = useAtomValue(constitution.cachedAtom(threadRef));
  const constitutionSummary = useQuietThreadShellSelector(
    threadRef,
    (shell) => shell?.constitutionSummary ?? null,
  );

  const canResolve = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolveNeedsYou = useAtomCommand(queues.resolveNeedsYou, { reportFailure: false });
  const approvalId = hasCompleteMergeApproval(item) ? item.mergeApproval.approvalId : "";
  const lockKey = mergeApprovalLockKey(environmentId, approvalId);
  const inFlight = useAtomValue(mergeApprovalInFlightAtom(lockKey));
  const cardRef = useRef<HTMLElement | null>(null);
  const [cardGuard] = useState(() => createMergeActionTapGuard());
  const lastGeometryRef = useRef<{ readonly height: number; readonly top: number } | null>(null);
  const [rememberedSize, setRememberedSize] = useState<{
    readonly width: number;
    readonly height: number;
  }>({ width: 0, height: 0 });
  const [localErrorState, setLocalErrorState] = useState<{
    readonly text: string;
    readonly prefixNotMerged: boolean;
    readonly forUpdatedAt: string;
    readonly forLastError: string | null;
  } | null>(null);

  // When a card closes with no recorded result or note (e.g. after reconnect), read the resolved item for humanNote.
  const needsResolvedLookup =
    inFlight === null &&
    (closedOutcome === "closed" || (closedOutcome == null && item.status !== "open")) &&
    !closedCause?.trim() &&
    !item.humanNote?.trim() &&
    legacyActions === undefined;
  const resolvedSnapshotResult = useAtomValue(
    needsResolvedLookup
      ? queues.threadSnapshotAtom(environmentId, item.threadId, { includeResolved: true })
      : NO_RESOLVED_SNAPSHOT_ATOM,
  );
  const resolvedItem =
    needsResolvedLookup && AsyncResult.isSuccess(resolvedSnapshotResult)
      ? (resolvedSnapshotResult.value.needsYou.find((candidate) => candidate.id === item.id) ??
        null)
      : null;
  const effectiveItem = resolvedItem ?? item;

  const serverLastError = hasCompleteMergeApproval(effectiveItem)
    ? effectiveItem.mergeApproval.lastError
    : null;
  const activeLocalError =
    localErrorState !== null &&
    localErrorState.forUpdatedAt === effectiveItem.updatedAt &&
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
    item: effectiveItem,
    inFlight,
    canDecide,
    constitution: cachedConstitution,
    constitutionSummary,
    offline,
    localError,
    closedOutcome,
    closedCause,
    dismissible,
  });

  const lockHeight = model !== null && model.state !== "ready" && model.state !== "not_merged";

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Tracks natural open height per width via observeResize and holds it as minHeight only while running, disconnected, offline, or closed.
  useLayoutEffect(() => {
    const node = cardRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.ceil(rect.height);
      const top = Math.round(rect.top);
      if (width <= 0 || height <= 0) return;
      const previousGeometry = lastGeometryRef.current;
      if (
        previousGeometry !== null &&
        (Math.abs(previousGeometry.height - height) > 1 || Math.abs(previousGeometry.top - top) > 1)
      ) {
        cardGuard.bump();
        layoutGuard?.bump();
      }
      lastGeometryRef.current = { height, top };
      setRememberedSize((current) => {
        if (!lockHeight) {
          return current.width === width && current.height === height ? current : { width, height };
        }
        if (current.width > 0 && Math.abs(current.width - width) > 1) {
          return { width, height: 0 };
        }
        return current;
      });
    };
    measure();
    return observeResize(node, measure);
  }, [lockHeight, cardGuard, layoutGuard]);

  if (model === null || !hasCompleteMergeApproval(effectiveItem)) return null;

  const completeItem: MergeApprovalNeedsYouItem = effectiveItem;
  const threadTitle = showThreadLink ? readThreadShell(threadRef)?.title.trim() || null : null;

  const currentSnapshots = (): ReadonlyArray<CoordinatorQueueSnapshot> => {
    const snapshots: Array<CoordinatorQueueSnapshot> = [];
    const globalResult = registry.get(queues.globalSnapshotAtom(environmentId));
    if (AsyncResult.isSuccess(globalResult)) snapshots.push(globalResult.value);
    const threadResult = registry.get(
      queues.threadSnapshotAtom(environmentId, effectiveItem.threadId),
    );
    if (AsyncResult.isSuccess(threadResult)) snapshots.push(threadResult.value);
    return snapshots;
  };

  const beginActionPress = () => {
    const now = nowForMergeGuard();
    cardGuard.beginPress(now, layoutGuard?.isBlocked(now) ?? false);
  };

  const cancelActionPress = () => {
    cardGuard.cancelPress();
  };

  const allowActionPress = () => {
    const now = nowForMergeGuard();
    return cardGuard.allowPressAction(now, layoutGuard?.isBlocked(now) ?? false);
  };

  const handleActionKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      beginActionPress();
    }
  };

  const runDecision = async (action: "approve" | "decline") => {
    if (!allowActionPress()) return;
    if (legacyActions) {
      setLocalErrorState(null);
      const outcome = await executeMergeApprovalCustomAction({
        registry,
        environmentId,
        item: completeItem,
        action,
        execute: action === "approve" ? legacyActions.approve : legacyActions.decline,
        fallbackError: gt`Could not complete the merge request.`,
      });
      if (outcome.kind === "succeeded") {
        onResult?.(outcome.feedback);
      } else if (outcome.kind === "failed") {
        setLocalErrorState({
          text: outcome.cause,
          prefixNotMerged: true,
          forUpdatedAt: effectiveItem.updatedAt,
          forLastError: serverLastError,
        });
      }
      return;
    }

    if (!canResolve) return;
    setLocalErrorState(null);
    const outcome = await executeMergeApprovalDecision({
      registry,
      environmentId,
      item: completeItem,
      action,
      resolveNeedsYou,
      getCurrentSnapshots: currentSnapshots,
      formatError: (error) =>
        errorDisplayMessage(error, messages) ?? gt`Could not complete the merge request.`,
      trackClosedNotice,
    });
    if (outcome.kind === "succeeded") {
      onResult?.(outcome.feedback);
    } else if (outcome.kind === "refused_open") {
      setLocalErrorState({
        text: outcome.cause,
        prefixNotMerged: true,
        forUpdatedAt: effectiveItem.updatedAt,
        forLastError: serverLastError,
      });
    }
  };

  const openMergeRules = () => {
    void router.navigate({
      to: "/settings/threads",
      hash: "governance",
      search: { machine: environmentId },
    });
    onNavigateAway?.();
  };

  const viewMergeRules = () => {
    setPendingConstitutionOpen(createPendingThreadConstitutionOpen(threadRef, "main-merges"));
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
    });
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
      : model.state === "closed" && model.closedOutcome !== "closed" && !model.errorText
        ? model.closedOutcome === "merged"
          ? gt`Merged #${{ number }} into ${{ branch }}.`
          : model.closedOutcome === "declined"
            ? gt`Declined #${{ number }}.`
            : gt`Approved #${{ number }}.`
        : "";

  const primaryDisabled =
    model.primaryDisabled || (legacyActions !== undefined && !legacyActions.canApprove);
  const declineDisabled =
    model.declineDisabled || (legacyActions !== undefined && !legacyActions.canDecline);

  return (
    <article
      ref={cardRef}
      style={
        lockHeight && rememberedSize.height > 0 ? { minHeight: rememberedSize.height } : undefined
      }
      data-slot="merge-approval-card"
      data-approval-id={model.approvalId}
      data-merge-state={model.state}
      className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card p-3.5 shadow-xs"
    >
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </span>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-1.5">
          <PullRequestGlyph.merged
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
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
        {/* In the place of the counts, so a short loss moves nothing. */}
        {model.state === "offline" ? (
          <span
            role="status"
            className="inline-flex items-center gap-1 font-medium text-foreground"
          >
            <WifiOffIcon className="size-3.5 shrink-0" aria-hidden="true" />
            <T>Not connected</T>
          </span>
        ) : stats !== null ? (
          <span>{stats}</span>
        ) : null}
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

      {(model.state === "not_merged" || model.state === "offline") && model.errorText ? (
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

      {model.state === "closed" &&
      (model.errorText !== null || model.closedOutcome === "closed") ? (
        <p
          role={model.closedOutcome === "not_merged" ? "alert" : "status"}
          className={
            model.closedOutcome === "not_merged"
              ? "wrap-anywhere rounded-md border border-destructive/30 bg-destructive/8 px-2.5 py-2 text-destructive-foreground text-xs"
              : "wrap-anywhere rounded-md bg-muted/40 px-2.5 py-2 text-muted-foreground text-xs"
          }
        >
          {model.closedOutcome === "not_merged"
            ? gt`Not merged: ${{ cause: model.errorText ?? "" }}`
            : (model.errorText ?? gt`Closed. Open the PR to see its state.`)}
        </p>
      ) : null}

      {model.readOnly ? (
        <p className="text-muted-foreground text-xs">
          <T>This connection is read-only. You cannot decide this merge here.</T>
        </p>
      ) : null}

      <div className="flex flex-col gap-3 pt-1 sm:pointer-fine:flex-row sm:pointer-fine:flex-wrap sm:pointer-fine:items-center sm:pointer-fine:gap-2 sm:pointer-fine:pt-0.5">
        {model.primaryAction !== null || model.showDecline ? (
          <div className="flex flex-col gap-4 sm:pointer-fine:flex-row sm:pointer-fine:flex-wrap sm:pointer-fine:items-center sm:pointer-fine:gap-2">
            {model.primaryAction !== null ? (
              <Button
                size="touch-lg"
                variant="default"
                aria-label={primaryA11yLabel}
                disabled={primaryDisabled}
                onPointerDown={beginActionPress}
                onPointerCancel={cancelActionPress}
                onBlur={cancelActionPress}
                onKeyDown={handleActionKeyDown}
                onClick={() => void runDecision("approve")}
              >
                {model.primaryBusy ? <Spinner className="size-3.5" /> : null}
                {primaryLabel}
              </Button>
            ) : null}

            {model.showDecline ? (
              <Button
                size="touch-lg"
                variant="destructive-outline"
                aria-label={declineA11yLabel}
                disabled={declineDisabled}
                onPointerDown={beginActionPress}
                onPointerCancel={cancelActionPress}
                onBlur={cancelActionPress}
                onKeyDown={handleActionKeyDown}
                onClick={() => void runDecision("decline")}
              >
                {model.declineBusy ? <Spinner className="size-3.5" /> : null}
                {declineLabel}
              </Button>
            ) : null}
          </div>
        ) : null}

        {model.showOpenMergeRules ||
        model.showViewMergeRules ||
        model.showOpenPr ||
        (model.showDismissNotice && onDismissNotice) ? (
          <div
            className={
              model.primaryAction !== null || model.showDecline
                ? "flex flex-wrap items-center justify-end gap-1 border-t border-border/70 pt-2 sm:pointer-fine:ms-auto sm:pointer-fine:border-t-0 sm:pointer-fine:pt-0"
                : "ms-auto flex flex-wrap items-center justify-end gap-1"
            }
          >
            {model.showOpenMergeRules ? (
              <Button
                size="touch-lg"
                variant="ghost-muted"
                disabled={model.openMergeRulesDisabled}
                onClick={openMergeRules}
              >
                <Settings2Icon aria-hidden="true" />
                <T>Open computer settings</T>
              </Button>
            ) : null}

            {model.showViewMergeRules ? (
              <Button
                size="touch-lg"
                variant="ghost-muted"
                disabled={model.viewMergeRulesDisabled}
                onClick={viewMergeRules}
              >
                <T>View merge rules</T>
              </Button>
            ) : null}

            {model.showOpenPr ? (
              <Button
                size="touch-lg"
                variant="ghost-muted"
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
              <Button size="touch-lg" variant="outline" onClick={onDismissNotice}>
                <T>Dismiss</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
