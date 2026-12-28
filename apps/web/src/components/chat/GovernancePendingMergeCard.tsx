import { isQueueResultStale } from "@deva/client-runtime/state/coordinator-queues";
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
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import {
  actOnMainMerge,
  mainMergeRequestsAtom,
  type MainMergeAction,
} from "@deva/client-runtime/state/thread-governance";
import {
  IsoDateTime,
  type CoordinatorQueueSnapshot,
  type EnvironmentId,
  type GovernanceMergeApproval,
  type GovernanceRoleId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { useGT } from "gt-react";
import { use, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  MergeApprovalNeedsYouCard,
  showMergeApprovalResultToast,
} from "~/components/queues/MergeApprovalNeedsYouCard";
import {
  CoordinatorQueuesRuntimeContext,
  type CoordinatorQueuesRuntimeValue,
} from "~/state/coordinatorQueues";
import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";

const EMPTY_APPROVALS_ATOM = Atom.make<ReadonlyArray<GovernanceMergeApproval>>([]);
const NO_RESOLVED_SNAPSHOT_ATOM = Atom.make<
  AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
>(AsyncResult.initial());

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

export function GovernancePendingMergeCard({
  environmentId,
  threadId,
  threadRole,
  governance = threadGovernanceEnvironment,
  constitution = threadConstitutionEnvironment,
  queues: queuesOverride,
}: ScopedThreadRef & {
  threadRole?: GovernanceRoleId | null | undefined;
  governance?: typeof threadGovernanceEnvironment;
  constitution?: typeof threadConstitutionEnvironment;
  queues?: CoordinatorQueuesRuntimeValue["environment"];
}) {
  const registry = useContext(RegistryContext);
  const gt = useGT();
  const queuesContext = use(CoordinatorQueuesRuntimeContext);
  const queues = queuesOverride ?? queuesContext.environment;

  const canList = useAtomValue(governance.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(governance.decideApproval.permissionAtom(environmentId));
  const canMerge = useAtomValue(governance.executeMerge.permissionAtom(environmentId));
  const canEdit = useAtomValue(constitution.update.permissionAtom(environmentId));
  const owner = useAtomValue(constitution.cachedAtom({ environmentId, threadId }));
  const mayBeOwner =
    threadRole === undefined || threadRole === "owner" || owner?.threadRole === "owner";

  const snapshotResult = useAtomValue(queues.threadSnapshotAtom(environmentId, threadId));
  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const connectedSince = useAtomValue(queuesContext.global.connectedSinceAtom(environmentId));
  const offline = isQueueResultStale(snapshotResult, connectedSince);
  const closedNotices = useAtomValue(mergeApprovalClosedNoticesAtom);
  const legacyApproved = useAtomValue(legacyApprovedUnmergedAtom);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const inFlightMap = useAtomValue(mergeApprovalsInFlightAtom);
  const [listGuard] = useState(() =>
    createMergeActionTapGuard(nowForMergeGuard() - MERGE_ACTION_SETTLE_MS),
  );

  const [legacyAtom] = useState(() =>
    mayBeOwner
      ? mainMergeRequestsAtom(environmentId, threadId, governance, constitution)
      : EMPTY_APPROVALS_ATOM,
  );
  const legacyRequests = useAtomValue(legacyAtom);
  const [seenQueueIds, setSeenQueueIds] = useState<ReadonlySet<string>>(() => new Set());
  const [retainedOpen, setRetainedOpen] = useState<ReadonlyArray<MergeApprovalNeedsYouItem>>([]);
  const prevOpenItemsRef = useRef<ReadonlyMap<string, MergeApprovalNeedsYouItem>>(new Map());

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs fresh snapshots into lock release, outcome cleanup, and refused-card notices.
  useEffect(() => {
    if (snapshot === null) return;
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
  }, [registry, environmentId, threadId, snapshot]);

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
  const openQueueItems = [...snapshotOpenItems, ...retainedInFlight].toSorted((left, right) =>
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
    if (!mayBeOwner || owner !== null || openQueueItems.length === 0) return;
    void runAtomCommand(
      registry,
      constitution.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    );
  }, [
    mayBeOwner,
    owner,
    openQueueItems.length,
    registry,
    constitution.get,
    environmentId,
    threadId,
  ]);

  const openApprovalIds = new Set(openQueueItems.map((item) => item.mergeApproval.approvalId));

  // Fallback for servers older than PR 397: wait until the first queue snapshot has loaded.
  const legacyItems =
    mayBeOwner && canList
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
    hasThreadNotices
      ? queues.threadSnapshotAtom(environmentId, threadId, { includeResolved: true })
      : NO_RESOLVED_SNAPSHOT_ATOM,
  );
  const resolvedSnapshot =
    hasThreadNotices && AsyncResult.isSuccess(resolvedSnapshotResult)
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

  const showAutonomous =
    owner?.threadRole === "owner" && owner.mainMergeGrant?.preset !== "autonomous";

  if (
    openQueueItems.length === 0 &&
    legacyItems.length === 0 &&
    visibleThreadNotices.length === 0
  ) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 p-2">
      {openQueueItems.map((item) => (
        <MergeApprovalNeedsYouCard
          key={item.mergeApproval.approvalId}
          environmentId={environmentId}
          item={item}
          offline={offline}
          trackClosedNotice
          layoutGuard={listGuard}
          onResult={(feedback) => showMergeApprovalResultToast(gt, feedback)}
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
          offline={offline}
          layoutGuard={listGuard}
          onResult={(feedback) => showMergeApprovalResultToast(gt, feedback)}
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
          closedOutcome="not_merged"
          closedCause={entry.cause}
          dismissible
          onDismissNotice={() => dismissMergeApprovalClosedNotice(registry, entry.key)}
        />
      ))}
    </div>
  );
}
