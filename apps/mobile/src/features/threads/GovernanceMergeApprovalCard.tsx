import {
  clearLegacyApprovedUnmerged,
  compareMergeApprovalOrder,
  createMergeActionTapGuard,
  dismissMergeApprovalClosedNotice,
  extractMergeApprovalErrorCause,
  hasCompleteMergeApproval,
  isLegacyApprovalClosedError,
  legacyApprovedUnmergedAtom,
  MERGE_ACTION_SETTLE_MS,
  mergeApprovalClosedNoticesAtom,
  mergeApprovalLockKey,
  mergeApprovalOutcomesAtom,
  mergeApprovalsInFlightAtom,
  nowForMergeGuard,
  recordLegacyApprovedUnmerged,
  resolvedItemWinsOverRefusal,
  selectLegacyMergeCards,
  setMergeApprovalClosedNotice,
  syncMergeApprovalsWithSnapshot,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import { isFreshResult } from "../../state/queueView";
import {
  actOnMainMerge,
  mainMergeRequestsAtom,
  type MainMergeAction,
} from "@deva/client-runtime/state/thread-governance";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import {
  IsoDateTime,
  type CoordinatorQueueSnapshot,
  type EnvironmentId,
  type GovernanceMergeApproval,
  type GovernanceRoleId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { View } from "react-native";

import { Toast } from "../../components/ui/Toast";
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { coordinatorQueuesEnvironment } from "../../state/coordinatorQueues";
import { readThreadShell } from "../../state/entities";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { threadGovernanceEnvironment } from "../../state/threadGovernance";
import {
  formatMergeApprovalFeedback,
  MergeApprovalNeedsYouCard,
  type MergeApprovalActionFeedback,
} from "../queues/MergeApprovalNeedsYouCard";

const EMPTY_APPROVALS_ATOM = Atom.make<ReadonlyArray<GovernanceMergeApproval>>([]);
const NO_RESOLVED_SNAPSHOT_ATOM = Atom.make<
  AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
>(AsyncResult.initial());
const NOTICE_MS = 4500;

async function runLegacyMergeAction(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  approval: GovernanceMergeApproval,
  action: MainMergeAction,
  governance: typeof threadGovernanceEnvironment,
  constitution: typeof threadConstitutionEnvironment,
  legacyAtom: Atom.Atom<ReadonlyArray<GovernanceMergeApproval>>,
): Promise<void> {
  const key = mergeApprovalLockKey(environmentId, approval.id);
  let approvedInSession: GovernanceMergeApproval | null =
    approval.status === "approved" ? approval : null;
  try {
    await actOnMainMerge(registry, environmentId, approval, action, governance, constitution, {
      onApproved: (approved) => {
        approvedInSession = approved;
      },
    });
    clearLegacyApprovedUnmerged(registry, key);
  } catch (error) {
    if (isLegacyApprovalClosedError(error)) {
      clearLegacyApprovedUnmerged(registry, key);
    } else if ((action === "approve" || action === "autonomous") && approvedInSession !== null) {
      const cause = extractMergeApprovalErrorCause(error);
      recordLegacyApprovedUnmerged(registry, environmentId, approvedInSession, cause);
    }
    throw error;
  } finally {
    registry.refresh(legacyAtom);
  }
}

function toAutonomousApproval(item: MergeApprovalNeedsYouItem): GovernanceMergeApproval {
  const details = item.mergeApproval;
  return {
    id: details.approvalId,
    threadId: item.threadId,
    prUrl: details.prUrl,
    headSha: details.headSha,
    baseRef: details.baseRef,
    cappingOwnerThreadIds: [],
    ownerDecisions: {},
    status: "pending",
    decidedByActor: null,
    decisionNote: null,
    createdAt: IsoDateTime.make(item.createdAt),
    decidedAt: null,
  };
}

export function GovernanceMergeApprovalCard({
  environmentId,
  threadId,
  threadRole,
  governance = threadGovernanceEnvironment,
  constitution = threadConstitutionEnvironment,
  queues = coordinatorQueuesEnvironment,
  onOpenPullRequest,
  onOpenMergeRules,
}: ScopedThreadRef & {
  threadRole?: GovernanceRoleId | null | undefined;
  governance?: typeof threadGovernanceEnvironment;
  constitution?: typeof threadConstitutionEnvironment;
  queues?: typeof coordinatorQueuesEnvironment;
  onOpenPullRequest?: (url: string) => void;
  onOpenMergeRules?: () => void;
}) {
  const registry = useContext(RegistryContext);
  const gt = useGT();
  const navigation = useNavigation();
  const navigateToPullRequest = useNavigateToPullRequest();

  const canList = useAtomValue(governance.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(governance.decideApproval.permissionAtom(environmentId));
  const canMerge = useAtomValue(governance.executeMerge.permissionAtom(environmentId));
  const canEdit = useAtomValue(constitution.update.permissionAtom(environmentId));
  const owner = useAtomValue(constitution.cachedAtom({ environmentId, threadId }));
  const isOwner =
    threadRole === undefined || threadRole === "owner" || owner?.threadRole === "owner";

  const snapshotResult = useAtomValue(queues.threadSnapshotAtom(environmentId, threadId));
  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const session = useAtomValue(queues.currentSessionAtom(environmentId));
  const offline = !isFreshResult(snapshotResult, session);
  const closedNotices = useAtomValue(mergeApprovalClosedNoticesAtom);
  const legacyApproved = useAtomValue(legacyApprovedUnmergedAtom);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const inFlightMap = useAtomValue(mergeApprovalsInFlightAtom);
  const [listGuard] = useState(() =>
    createMergeActionTapGuard(nowForMergeGuard() - MERGE_ACTION_SETTLE_MS),
  );

  const [legacyAtom] = useState(() =>
    isOwner
      ? mainMergeRequestsAtom(
          environmentId,
          threadId,
          governance,
          constitution,
          queues.currentSessionAtom(environmentId),
        )
      : EMPTY_APPROVALS_ATOM,
  );
  const legacyRequests = useAtomValue(legacyAtom);
  const [seenQueueIds, setSeenQueueIds] = useState<ReadonlySet<string>>(() => new Set());
  const [retainedOpen, setRetainedOpen] = useState<ReadonlyArray<MergeApprovalNeedsYouItem>>([]);
  const prevOpenItemsRef = useRef<ReadonlyMap<string, MergeApprovalNeedsYouItem>>(new Map());
  const [notice, setNotice] = useState<{
    readonly message: string;
    readonly description?: string;
    readonly tone?: "danger";
  } | null>(null);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Expires the result toast timer outside React.
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs fresh snapshots into lock release, outcome cleanup, and refused-card notices.
  useEffect(() => {
    if (offline || snapshot === null) return;
    syncMergeApprovalsWithSnapshot(registry, environmentId, snapshot, { threadId });
    const currentOutcomes = registry.get(mergeApprovalOutcomesAtom);

    const openNow = new Map<string, MergeApprovalNeedsYouItem>();
    const closedByKey = new Map<string, (typeof snapshot.needsYou)[number]>();
    for (const item of snapshot.needsYou) {
      if (item.threadId !== threadId || !hasCompleteMergeApproval(item)) continue;
      const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
      if (item.status === "open") {
        openNow.set(key, item);
      } else {
        closedByKey.set(key, item);
      }
    }

    for (const [key, priorItem] of prevOpenItemsRef.current) {
      if (openNow.has(key)) continue;
      if (resolvedItemWinsOverRefusal(closedByKey.get(key))) continue;
      const recorded = currentOutcomes.get(key);
      if (recorded?.outcome === "not_merged" && recorded.cause !== null) {
        setMergeApprovalClosedNotice(registry, {
          key,
          environmentId,
          item: priorItem,
          cause: recorded.cause,
        });
      }
    }
    prevOpenItemsRef.current = openNow;
  }, [registry, environmentId, threadId, snapshot, offline]);

  const snapshotOpenItems: ReadonlyArray<MergeApprovalNeedsYouItem> =
    snapshot === null
      ? []
      : snapshot.needsYou.filter((item): item is MergeApprovalNeedsYouItem => {
          if (
            item.threadId !== threadId ||
            item.status !== "open" ||
            !hasCompleteMergeApproval(item)
          ) {
            return false;
          }
          const key = mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId);
          if (inFlightMap.has(key)) return true;
          const recorded = outcomes.get(key);
          // A confirmed merge or decline removes the chat card right away even if the reply beats the push.
          return recorded?.outcome !== "merged" && recorded?.outcome !== "declined";
        });
  const snapshotOpenIds = new Set(snapshotOpenItems.map((item) => item.mergeApproval.approvalId));
  // Keep cards mounted while their approval lock is held so a snapshot arriving before the RPC reply does not drop them.
  const retainedInFlight = retainedOpen.filter(
    (item) =>
      !snapshotOpenIds.has(item.mergeApproval.approvalId) &&
      inFlightMap.has(mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId)),
  );
  const openQueueItems = [...snapshotOpenItems, ...retainedInFlight].sort((left, right) =>
    compareMergeApprovalOrder({ environmentId, item: left }, { environmentId, item: right }),
  );
  if (
    openQueueItems.length !== retainedOpen.length ||
    openQueueItems.some((item, index) => item !== retainedOpen[index])
  ) {
    setRetainedOpen(openQueueItems);
  }

  const unseenQueueIds = openQueueItems
    .map((item) => item.mergeApproval.approvalId)
    .filter((id) => !seenQueueIds.has(id));
  if (unseenQueueIds.length > 0) {
    const next = new Set(seenQueueIds);
    for (const id of unseenQueueIds) next.add(id);
    setSeenQueueIds(next);
  }

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Loads Owner constitution once so "Switch to Autonomous" reflects the live preset.
  useEffect(() => {
    if (!isOwner || owner !== null || openQueueItems.length === 0) return;
    void runAtomCommand(
      registry,
      constitution.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
  }, [isOwner, owner, openQueueItems.length, registry, constitution.get, environmentId, threadId]);

  const openApprovalIds = new Set(openQueueItems.map((item) => item.mergeApproval.approvalId));

  // Fallback for servers older than PR 397: wait until the first queue snapshot has loaded.
  const legacyItems =
    isOwner && canList
      ? selectLegacyMergeCards({
          environmentId,
          threadId,
          snapshot,
          legacyRequests,
          legacyApproved,
          openApprovalIds,
          seenQueueIds,
          outcomes,
          inFlightMap,
        })
      : [];

  const threadNotices = [...closedNotices.values()].filter(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.item.threadId === threadId &&
      !openApprovalIds.has(entry.item.mergeApproval.approvalId),
  );

  // When a refusal closes a chat card, check resolved items so a PR merged on another device never shows "Not merged".
  const hasThreadNotices = threadNotices.length > 0;
  const resolvedSnapshotResult = useAtomValue(
    hasThreadNotices && queues.threadSnapshotAtom
      ? queues.threadSnapshotAtom(environmentId, threadId, { includeResolved: true })
      : NO_RESOLVED_SNAPSHOT_ATOM,
  );
  const resolvedSnapshot =
    hasThreadNotices &&
    AsyncResult.isSuccess(resolvedSnapshotResult) &&
    session?.has(resolvedSnapshotResult.value)
      ? resolvedSnapshotResult.value
      : null;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs resolved lookup snapshot to clear closed notices for approvals merged elsewhere.
  useEffect(() => {
    if (resolvedSnapshot === null) return;
    syncMergeApprovalsWithSnapshot(registry, environmentId, resolvedSnapshot, { threadId });
  }, [registry, environmentId, threadId, resolvedSnapshot]);

  const resolvedItemByKey = new Map<string, CoordinatorQueueSnapshot["needsYou"][number]>();
  if (resolvedSnapshot !== null) {
    for (const item of resolvedSnapshot.needsYou) {
      if (item.threadId !== threadId || !hasCompleteMergeApproval(item) || item.status === "open") {
        continue;
      }
      resolvedItemByKey.set(
        mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId),
        item,
      );
    }
  }
  const visibleThreadNotices = threadNotices.filter(
    (entry) => !resolvedItemWinsOverRefusal(resolvedItemByKey.get(entry.key)),
  );

  const cardKeysSignature = [
    ...openQueueItems.map((item) => `q:${item.mergeApproval.approvalId}`),
    ...legacyItems.map(({ approval }) => `l:${approval.id}`),
    ...visibleThreadNotices.map((entry) => `n:${entry.key}`),
  ].join("\n");

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Updates the imperative tap-guard timer when the rendered merge card list changes.
  useLayoutEffect(() => {
    listGuard.syncKeys(cardKeysSignature);
  }, [listGuard, cardKeysSignature]);

  const openPr = (url: string, projectId: string | null) => {
    if (onOpenPullRequest) {
      onOpenPullRequest(url);
      return;
    }
    const resolvedProjectId =
      projectId ?? readThreadShell({ environmentId, threadId })?.projectId ?? null;
    void navigateToPullRequest(
      url,
      resolvedProjectId === null
        ? null
        : { environmentId: String(environmentId), projectId: String(resolvedProjectId) },
    );
  };
  const openMergeRules = () => {
    if (onOpenMergeRules) {
      onOpenMergeRules();
      return;
    }
    navigation.navigate("SettingsGovernance", { environmentId });
  };
  const showResult = (feedback: MergeApprovalActionFeedback) => {
    setNotice(formatMergeApprovalFeedback(gt, feedback));
  };

  const showAutonomous =
    owner?.threadRole === "owner" && owner.mainMergeGrant?.preset !== "autonomous";

  if (
    openQueueItems.length === 0 &&
    legacyItems.length === 0 &&
    visibleThreadNotices.length === 0 &&
    notice === null
  ) {
    return null;
  }

  return (
    <View className="mx-3 gap-2">
      {notice ? (
        <Toast
          message={notice.message}
          {...(notice.description === undefined ? {} : { description: notice.description })}
          tone={notice.tone ?? "success"}
          onDismiss={() => setNotice(null)}
        />
      ) : null}
      {openQueueItems.map((item) => (
        <MergeApprovalNeedsYouCard
          key={item.mergeApproval.approvalId}
          environmentId={environmentId}
          item={item}
          offline={offline}
          queues={queues}
          trackClosedNotice
          layoutGuard={listGuard}
          onOpenPullRequest={(url) => openPr(url, item.projectId)}
          onOpenMergeRules={openMergeRules}
          onResult={showResult}
          {...(showAutonomous
            ? {
                switchAutonomous: {
                  enabled: canEdit && canMerge,
                  onPress: async () => {
                    await actOnMainMerge(
                      registry,
                      environmentId,
                      toAutonomousApproval(item),
                      "autonomous",
                      governance,
                      constitution,
                    );
                  },
                },
              }
            : {})}
        />
      ))}
      {legacyItems.map(({ item, approval }) => (
        <MergeApprovalNeedsYouCard
          key={approval.id}
          environmentId={environmentId}
          item={item}
          offline={offline || !session?.has(legacyRequests)}
          queues={queues}
          layoutGuard={listGuard}
          onOpenPullRequest={(url) => openPr(url, item.projectId)}
          onOpenMergeRules={openMergeRules}
          onResult={showResult}
          legacyActions={{
            canApprove: (approval.status === "approved" || canDecide) && canMerge,
            canDecline: canDecide && approval.status === "pending",
            approve: () =>
              runLegacyMergeAction(
                registry,
                environmentId,
                approval,
                "approve",
                governance,
                constitution,
                legacyAtom,
              ),
            decline: () =>
              runLegacyMergeAction(
                registry,
                environmentId,
                approval,
                "decline",
                governance,
                constitution,
                legacyAtom,
              ),
          }}
          {...(showAutonomous
            ? {
                switchAutonomous: {
                  enabled: canEdit && canMerge,
                  onPress: () =>
                    runLegacyMergeAction(
                      registry,
                      environmentId,
                      approval,
                      "autonomous",
                      governance,
                      constitution,
                      legacyAtom,
                    ),
                },
              }
            : {})}
        />
      ))}
      {visibleThreadNotices.map((entry) => (
        <MergeApprovalNeedsYouCard
          key={`notice:${entry.key}`}
          environmentId={environmentId}
          item={entry.item}
          queues={queues}
          closedOutcome="not_merged"
          closedCause={entry.cause}
          dismissible
          onDismissNotice={() => dismissMergeApprovalClosedNotice(registry, entry.key)}
          onOpenPullRequest={(url) => openPr(url, entry.item.projectId)}
        />
      ))}
    </View>
  );
}
