import { errorDisplayMessage } from "@deva/client-runtime/errors";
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
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useContext, useRef, useState, type ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { coordinatorQueuesEnvironment } from "../../state/coordinatorQueues";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSpokenOnce } from "./useQueueItemCommand";

const NO_RESOLVED_SNAPSHOT_ATOM = Atom.make<
  AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
>(AsyncResult.initial());

export type MergeApprovalActionFeedback = MergeApprovalDecisionFeedback;

export function formatMergeApprovalFeedback(
  gt: ReturnType<typeof useGT>,
  feedback: MergeApprovalActionFeedback,
): { readonly message: string; readonly description?: string; readonly tone?: "danger" } {
  const number = String(feedback.prNumber);
  const message =
    feedback.outcome === "merged"
      ? gt`Merged #${{ number }} into ${{ branch: feedback.baseRef }}.`
      : gt`Declined #${{ number }}.`;
  if (feedback.steerStatus === "failed") {
    return {
      message,
      description: gt`The thread did not get the message.`,
      tone: "danger",
    };
  }
  return { message };
}

export interface MergeApprovalNeedsYouCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
  readonly offline?: boolean;
  readonly closedOutcome?: MergeApprovalClosedOutcome | null;
  readonly closedCause?: string | null;
  readonly dismissible?: boolean;
  readonly onDismissNotice?: () => void;
  readonly threadHeader?: ReactNode;
  readonly onOpenPullRequest?: (url: string) => void;
  readonly onOpenMergeRules?: () => void;
  readonly onResult?: (feedback: MergeApprovalActionFeedback) => void;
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
  readonly layoutGuard?: MergeActionTapGuard | undefined;
  readonly queues?: typeof coordinatorQueuesEnvironment;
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
    threadHeader,
    onOpenPullRequest,
    onOpenMergeRules,
    onResult,
    switchAutonomous,
    legacyActions,
    trackClosedNotice = false,
    layoutGuard,
    queues = coordinatorQueuesEnvironment,
  } = props;
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const canResolve = useAtomValue(queues.resolveNeedsYou.permissionAtom(environmentId));
  const resolveNeedsYou = useAtomCommand(queues.resolveNeedsYou, { reportFailure: false });
  const approvalId = hasCompleteMergeApproval(item) ? item.mergeApproval.approvalId : "";
  const lockKey = mergeApprovalLockKey(environmentId, approvalId);
  const inFlight = useAtomValue(mergeApprovalInFlightAtom(lockKey));
  const [cardGuard] = useState(() => createMergeActionTapGuard());
  const sessionAtom = queues.currentSessionAtom(environmentId);
  const session = useAtomValue(sessionAtom);
  const pressed = useRef<{ session: typeof session; version: string } | null>(null);
  const lastGeometryRef = useRef<{ readonly height: number; readonly y: number | null } | null>(
    null,
  );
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
    needsResolvedLookup && queues.threadSnapshotAtom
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
    canSwitchAutonomous: switchAutonomous ? switchAutonomous.enabled : undefined,
    offline,
    localError,
    closedOutcome,
    closedCause,
    dismissible,
  });

  const announcement = (() => {
    if (model === null) return null;
    const number = String(model.prNumber);
    const branch = model.baseRef;
    const repo = model.shortRepository;
    if (model.state === "running") {
      return model.runningAction === "decline"
        ? gt`Declining #${{ number }} into ${{ branch }}, ${{ repo }}.`
        : gt`Merging #${{ number }} into ${{ branch }}, ${{ repo }}.`;
    }
    if (model.state === "connection_lost") {
      return gt`Connection lost. Deva Code checks the result.`;
    }
    if (model.state === "offline") {
      return gt`Not connected`;
    }
    if (model.state === "not_merged" && model.errorText) {
      return prefixNotMerged ? gt`Not merged: ${{ cause: model.errorText }}` : model.errorText;
    }
    if (model.state === "closed") {
      if (model.closedOutcome === "merged") {
        return gt`Merged #${{ number }} into ${{ branch }}.`;
      }
      if (model.closedOutcome === "declined") {
        return gt`Declined #${{ number }}.`;
      }
      if (model.closedOutcome === "approved") {
        return gt`Approved #${{ number }}.`;
      }
      if (model.closedOutcome === "not_merged" && model.errorText) {
        return gt`Not merged: ${{ cause: model.errorText }}`;
      }
      if (model.errorText) return model.errorText;
      return gt`Closed. Open the PR to see its state.`;
    }
    return null;
  })();

  useSpokenOnce(
    model === null || announcement === null
      ? null
      : `${lockKey}:${effectiveItem.updatedAt}:${model.state}`,
    announcement,
  );

  if (model === null || !hasCompleteMergeApproval(effectiveItem)) return null;

  const completeItem: MergeApprovalNeedsYouItem = effectiveItem;
  const currentSnapshots = (): ReadonlyArray<CoordinatorQueueSnapshot> => {
    const snapshots: Array<CoordinatorQueueSnapshot> = [];
    const globalAtom = queues.globalSnapshotAtom?.(environmentId);
    if (globalAtom !== undefined) {
      const globalResult = registry.get(globalAtom);
      if (AsyncResult.isSuccess(globalResult)) snapshots.push(globalResult.value);
    }
    const threadAtom = queues.threadSnapshotAtom?.(environmentId, effectiveItem.threadId);
    if (threadAtom !== undefined) {
      const threadResult = registry.get(threadAtom);
      if (AsyncResult.isSuccess(threadResult)) snapshots.push(threadResult.value);
    }
    return snapshots;
  };

  const beginActionPress = () => {
    pressed.current = { session, version: completeItem.updatedAt };
    const now = nowForMergeGuard();
    cardGuard.beginPress(now, layoutGuard?.isBlocked(now) ?? false);
  };

  const cancelActionPress = () => {
    pressed.current = null;
    cardGuard.cancelPress();
  };

  const allowActionPress = () => {
    const now = nowForMergeGuard();
    // A finger can stay down across a reconnect, even when the new card has the same size.
    const start = pressed.current;
    pressed.current = null;
    return (
      cardGuard.allowPressAction(now, layoutGuard?.isBlocked(now) ?? false) &&
      !offline &&
      session !== null &&
      registry.get(sessionAtom) === session &&
      (!start || (start.session === session && start.version === completeItem.updatedAt))
    );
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
        errorDisplayMessage(error, m) ?? gt`Could not complete the merge request.`,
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

  const runSwitchAutonomous = async () => {
    if (!switchAutonomous || !switchAutonomous.enabled) return;
    if (!allowActionPress()) return;
    setLocalErrorState(null);
    const outcome = await executeMergeApprovalCustomAction({
      registry,
      environmentId,
      item: completeItem,
      action: "autonomous",
      execute: switchAutonomous.onPress,
      fallbackError: gt`Could not complete the merge request.`,
    });
    if (outcome.kind === "succeeded") {
      onResult?.(outcome.feedback);
    } else if (outcome.kind === "failed") {
      setLocalErrorState({
        text: outcome.cause,
        prefixNotMerged: false,
        forUpdatedAt: effectiveItem.updatedAt,
        forLastError: serverLastError,
      });
    }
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
  const primaryDisabled =
    model.primaryDisabled || (legacyActions !== undefined && !legacyActions.canApprove);
  const declineDisabled =
    model.declineDisabled || (legacyActions !== undefined && !legacyActions.canDecline);
  const lockHeight = model.state !== "ready" && model.state !== "not_merged";
  const showOpenPrButton = model.showOpenPr && onOpenPullRequest !== undefined;
  const showDismissButton = model.showDismissNotice && onDismissNotice !== undefined;

  return (
    <View
      onLayout={(event) => {
        const rawWidth = event.nativeEvent.layout.width;
        const rawY = event.nativeEvent.layout.y;
        const width =
          typeof rawWidth === "number" && Number.isFinite(rawWidth) ? Math.round(rawWidth) : 0;
        const y = typeof rawY === "number" && Number.isFinite(rawY) ? Math.round(rawY) : null;
        const height = Math.ceil(event.nativeEvent.layout.height);
        if (height <= 0) return;
        const previousGeometry = lastGeometryRef.current;
        if (
          previousGeometry !== null &&
          (Math.abs(previousGeometry.height - height) > 1 ||
            (y !== null && previousGeometry.y !== null && Math.abs(previousGeometry.y - y) > 1))
        ) {
          cardGuard.bump();
          layoutGuard?.bump();
        }
        lastGeometryRef.current = { height, y };
        setRememberedSize((current) => {
          if (!lockHeight) {
            const nextWidth = width > 0 ? width : current.width;
            return current.width === nextWidth && current.height === height
              ? current
              : { width: nextWidth, height };
          }
          if (width > 0 && current.width > 0 && Math.abs(current.width - width) > 1) {
            return { width, height: 0 };
          }
          return current;
        });
      }}
      style={
        lockHeight && rememberedSize.height > 0 ? { minHeight: rememberedSize.height } : undefined
      }
      className="mb-3 gap-2 rounded-[20px] border border-border bg-card px-3 py-3"
    >
      {threadHeader ?? null}
      <Text className="font-t3-semibold text-foreground">{heading}</Text>
      {model.prTitle.trim().length > 0 ? (
        <Text textRole="footnote" className="text-foreground">
          {model.prTitle}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
        {/* In the place of the counts, so a short loss moves nothing. */}
        {model.state === "offline" ? (
          <Text textRole="footnote" className="font-t3-medium text-foreground">
            {gt`Not connected`}
          </Text>
        ) : stats !== null ? (
          <Text textRole="footnote" className="text-foreground-secondary">
            {stats}
          </Text>
        ) : null}
        <Text textRole="footnote" className="font-mono text-foreground-muted">
          {gt`Commit ${{ sha: model.shortSha }}`}
        </Text>
      </View>
      {model.reasons.length > 0 && model.state !== "closed" ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {gt`Why you: ${{ reasons: model.reasons.join(" ") }}`}
        </Text>
      ) : null}
      {model.state === "connection_lost" ? (
        <View className="rounded-xl border border-warning-border bg-warning px-3 py-2">
          <Text textRole="footnote" className="font-t3-medium text-warning-foreground">
            {gt`Connection lost. Deva Code checks the result.`}
          </Text>
        </View>
      ) : null}
      {(model.state === "not_merged" || model.state === "offline") && model.errorText ? (
        <View className="rounded-xl border border-danger-border bg-danger px-3 py-2">
          <Text textRole="footnote" className="font-t3-medium text-danger-foreground">
            {prefixNotMerged ? gt`Not merged: ${{ cause: model.errorText }}` : model.errorText}
          </Text>
        </View>
      ) : null}
      {model.state === "closed" ? (
        <View
          className={
            model.closedOutcome === "not_merged"
              ? "rounded-xl border border-danger-border bg-danger px-3 py-2"
              : model.closedOutcome === "merged"
                ? "rounded-xl bg-update px-3 py-2"
                : "rounded-xl bg-subtle-strong px-3 py-2"
          }
        >
          <Text
            textRole="footnote"
            className={
              model.closedOutcome === "not_merged"
                ? "font-t3-medium text-danger-foreground"
                : model.closedOutcome === "merged"
                  ? "font-t3-medium text-update-foreground"
                  : "font-t3-medium text-foreground-secondary"
            }
          >
            {model.closedOutcome === "merged"
              ? gt`Merged`
              : model.closedOutcome === "approved"
                ? gt`Approved`
                : model.closedOutcome === "declined"
                  ? gt`Declined`
                  : model.closedOutcome === "not_merged"
                    ? model.errorText
                      ? gt`Not merged: ${{ cause: model.errorText }}`
                      : gt`Not merged`
                    : (model.errorText ?? gt`Closed. Open the PR to see its state.`)}
          </Text>
        </View>
      ) : null}
      {model.readOnly ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`This connection is read-only. You cannot decide this merge here.`}
        </Text>
      ) : null}
      {model.primaryAction !== null ? (
        <View className="gap-2 pt-1">
          <Button
            label={primaryLabel}
            accessibilityLabel={primaryA11yLabel}
            size="large"
            tone="primary"
            fullWidth
            loading={model.primaryBusy}
            busyAppearance="active"
            disabled={primaryDisabled}
            onPressIn={beginActionPress}
            onPressCancel={cancelActionPress}
            onPress={() => void runDecision("approve")}
          />
          {model.showOpenMergeRules && onOpenMergeRules ? (
            <Button
              label={gt`Open Merge rules`}
              size="large"
              tone="secondary"
              fullWidth
              disabled={model.openMergeRulesDisabled}
              onPress={onOpenMergeRules}
            />
          ) : null}
          {model.showSwitchAutonomous ? (
            <Button
              label={gt`Switch to Autonomous`}
              size="large"
              tone="secondary"
              fullWidth
              disabled={model.switchAutonomousDisabled}
              onPressIn={beginActionPress}
              onPressCancel={cancelActionPress}
              onPress={() => void runSwitchAutonomous()}
            />
          ) : null}
        </View>
      ) : null}
      {model.showDecline || showOpenPrButton || showDismissButton ? (
        <View
          className={
            model.primaryAction !== null
              ? model.showDecline
                ? "mt-2 flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
                : "mt-2 flex-row flex-wrap items-center justify-end gap-2 border-t border-border pt-3"
              : model.showDecline
                ? "flex-row flex-wrap items-center justify-between gap-2 pt-1"
                : "flex-row flex-wrap items-center justify-end gap-2 pt-1"
          }
        >
          {model.showDecline ? (
            <Button
              label={declineLabel}
              accessibilityLabel={declineA11yLabel}
              size="large"
              tone="danger"
              loading={model.declineBusy}
              busyAppearance="active"
              disabled={declineDisabled}
              onPressIn={beginActionPress}
              onPressCancel={cancelActionPress}
              onPress={() => void runDecision("decline")}
            />
          ) : null}
          {showOpenPrButton || showDismissButton ? (
            <View className="ml-auto flex-row flex-wrap items-center justify-end gap-2">
              {showOpenPrButton ? (
                <Button
                  label={gt`Open PR`}
                  accessibilityLabel={openPrA11yLabel}
                  size="large"
                  tone="text"
                  onPress={() => onOpenPullRequest(model.prUrl)}
                />
              ) : null}
              {showDismissButton ? (
                <Button
                  label={gt`Dismiss`}
                  size="large"
                  tone="secondary"
                  onPress={onDismissNotice}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
