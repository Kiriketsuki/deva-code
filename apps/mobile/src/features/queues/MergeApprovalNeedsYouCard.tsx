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
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { coordinatorQueuesEnvironment } from "../../state/coordinatorQueues";
import { useQuietThreadShell } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import type { OpenQueueThread } from "./QueueCard";

export interface MergeApprovalActionFeedback {
  readonly outcome: "merged" | "declined";
  readonly steerStatus: CoordinatorSteerStatus;
  readonly prNumber: number;
  readonly baseRef: string;
}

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

function ThreadHeaderLink(props: {
  readonly thread: ScopedThreadRef;
  readonly onOpen: OpenQueueThread;
}) {
  const gt = useGT();
  const title = useQuietThreadShell(props.thread)?.title.trim();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title ? gt`Open thread, ${{ title }}` : gt`Open thread`}
      className="min-h-[44px] flex-row items-center gap-1 active:opacity-70"
      onPress={() => props.onOpen(props.thread)}
    >
      <Text
        numberOfLines={1}
        textRole="footnote"
        className="min-w-0 shrink font-t3-medium text-primary-text"
      >
        {title || gt`Open thread`}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-primary-text" />
    </Pressable>
  );
}

export interface MergeApprovalNeedsYouCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: CoordinatorNeedsYouItem;
  readonly closedOutcome?: MergeApprovalClosedOutcome | null;
  readonly closedCause?: string | null;
  readonly dismissible?: boolean;
  readonly onDismissNotice?: () => void;
  readonly onOpenThread?: OpenQueueThread | null;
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
  readonly queues?: typeof coordinatorQueuesEnvironment;
}

export function MergeApprovalNeedsYouCard(props: MergeApprovalNeedsYouCardProps) {
  const {
    environmentId,
    item,
    closedOutcome,
    closedCause,
    dismissible,
    onDismissNotice,
    onOpenThread,
    onOpenPullRequest,
    onOpenMergeRules,
    onResult,
    switchAutonomous,
    legacyActions,
    trackClosedNotice = false,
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
  const [localErrorState, setLocalErrorState] = useState<{
    readonly text: string;
    readonly forUpdatedAt: string;
    readonly forLastError: string | null;
  } | null>(null);

  const lastAnnouncedRef = useRef<string | null>(null);

  const serverLastError = hasCompleteMergeApproval(item) ? item.mergeApproval.lastError : null;
  const localError =
    localErrorState !== null &&
    localErrorState.forUpdatedAt === item.updatedAt &&
    localErrorState.forLastError === serverLastError
      ? localErrorState.text
      : null;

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
    if (model.state === "not_merged" && model.errorText) {
      return gt`Not merged: ${{ cause: model.errorText }}`;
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
      return gt`Approval closed.`;
    }
    return null;
  })();

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Announces state transitions once to VoiceOver and TalkBack.
  useEffect(() => {
    if (announcement === null || lastAnnouncedRef.current === announcement) return;
    lastAnnouncedRef.current = announcement;
    AccessibilityInfo?.announceForAccessibility?.(announcement);
  }, [announcement]);

  if (model === null || !hasCompleteMergeApproval(item)) return null;

  const completeItem: MergeApprovalNeedsYouItem = item;
  const currentSnapshots = (): ReadonlyArray<CoordinatorQueueSnapshot> => {
    const snapshots: Array<CoordinatorQueueSnapshot> = [];
    const globalAtom = queues.globalSnapshotAtom?.(environmentId);
    if (globalAtom !== undefined) {
      const globalResult = registry.get(globalAtom);
      if (AsyncResult.isSuccess(globalResult)) snapshots.push(globalResult.value);
    }
    const threadAtom = queues.threadSnapshotAtom?.(environmentId, item.threadId);
    if (threadAtom !== undefined) {
      const threadResult = registry.get(threadAtom);
      if (AsyncResult.isSuccess(threadResult)) snapshots.push(threadResult.value);
    }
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
        errorDisplayMessage(error, m) ??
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
          forUpdatedAt: item.updatedAt,
          forLastError: serverLastError,
        });
        return { result: "failed" as const };
      }
    });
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

  return (
    <View className="mb-3 gap-2 rounded-[20px] border border-border bg-card px-3 py-3">
      {onOpenThread ? (
        <ThreadHeaderLink
          thread={scopeThreadRef(environmentId, item.threadId)}
          onOpen={onOpenThread}
        />
      ) : null}
      <Text className="font-t3-semibold text-foreground">{heading}</Text>
      {model.prTitle.trim().length > 0 ? (
        <Text textRole="footnote" className="text-foreground">
          {model.prTitle}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
        {stats !== null ? (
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
        <View className="rounded-xl bg-warning/15 px-3 py-2">
          <Text
            accessibilityLiveRegion="polite"
            textRole="footnote"
            className="font-t3-medium text-warning-foreground"
          >
            {gt`Connection lost. Deva Code checks the result.`}
          </Text>
        </View>
      ) : null}
      {model.state === "not_merged" && model.errorText ? (
        <View className="rounded-xl bg-danger/15 px-3 py-2">
          <Text
            accessibilityRole="alert"
            textRole="footnote"
            className="font-t3-medium text-danger-foreground"
          >
            {gt`Not merged: ${{ cause: model.errorText }}`}
          </Text>
        </View>
      ) : null}
      {model.state === "closed" ? (
        <View
          className={
            model.closedOutcome === "not_merged"
              ? "rounded-xl bg-danger/15 px-3 py-2"
              : model.closedOutcome === "merged"
                ? "rounded-xl bg-update px-3 py-2"
                : "rounded-xl bg-subtle-strong px-3 py-2"
          }
        >
          <Text
            accessibilityLiveRegion="polite"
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
                    : model.errorText
                      ? gt`Closed: ${{ cause: model.errorText }}`
                      : gt`Closed`}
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
            disabled={primaryDisabled}
            onPress={() => void runDecision("approve")}
          />
          {model.showOpenMergeRules && onOpenMergeRules ? (
            <Button
              label={gt`Open Merge rules`}
              size="large"
              tone="secondary"
              fullWidth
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
              onPress={() => void runSwitchAutonomous()}
            />
          ) : null}
        </View>
      ) : null}
      {model.showDecline || model.showOpenPr || model.showDismissNotice ? (
        <View
          className={
            model.primaryAction !== null
              ? "mt-2 flex-row flex-wrap items-center justify-between gap-2 border-t border-border pt-3"
              : "flex-row flex-wrap items-center justify-between gap-2 pt-1"
          }
        >
          {model.showDecline ? (
            <Button
              label={declineLabel}
              accessibilityLabel={declineA11yLabel}
              size="large"
              tone="danger"
              loading={model.declineBusy}
              disabled={declineDisabled}
              onPress={() => void runDecision("decline")}
            />
          ) : null}
          {model.showOpenPr && onOpenPullRequest ? (
            <Button
              label={gt`Open PR`}
              accessibilityLabel={openPrA11yLabel}
              size="large"
              tone="text"
              onPress={() => onOpenPullRequest(model.prUrl)}
            />
          ) : null}
          {model.showDismissNotice && onDismissNotice ? (
            <Button label={gt`Dismiss`} size="large" tone="secondary" onPress={onDismissNotice} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
