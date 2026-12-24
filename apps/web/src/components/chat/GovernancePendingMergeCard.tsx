import {
  compareMergeApprovalOrder,
  dismissMergeApprovalClosedNotice,
  hasCompleteMergeApproval,
  mergeApprovalClosedNoticesAtom,
  mergeApprovalFromLegacy,
  mergeApprovalLockKey,
  mergeApprovalOutcomesAtom,
  mergeApprovalsInFlightAtom,
  setMergeApprovalClosedNotice,
  syncMergeApprovalsWithSnapshot,
  type MergeApprovalNeedsYouItem,
} from "@deva/client-runtime/state/merge-approval-card";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import {
  actOnMainMerge,
  mainMergeRequestsAtom,
} from "@deva/client-runtime/state/thread-governance";
import {
  IsoDateTime,
  type GovernanceMergeApproval,
  type GovernanceRoleId,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react";
import { use, useContext, useEffect, useRef, useState } from "react";

import {
  MergeApprovalNeedsYouCard,
  showMergeApprovalResultToast,
} from "~/components/queues/MergeApprovalNeedsYouCard";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { threadConstitutionEnvironment } from "~/state/threadConstitution";
import { threadGovernanceEnvironment } from "~/state/threadGovernance";

const EMPTY_APPROVALS_ATOM = Atom.make<ReadonlyArray<GovernanceMergeApproval>>([]);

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
}: ScopedThreadRef & {
  threadRole?: GovernanceRoleId | null | undefined;
  governance?: typeof threadGovernanceEnvironment;
  constitution?: typeof threadConstitutionEnvironment;
}) {
  const registry = useContext(RegistryContext);
  const gt = useGT();
  const { environment: queues } = use(CoordinatorQueuesRuntimeContext);

  const canList = useAtomValue(governance.listApprovals.permissionAtom(environmentId));
  const canDecide = useAtomValue(governance.decideApproval.permissionAtom(environmentId));
  const canMerge = useAtomValue(governance.executeMerge.permissionAtom(environmentId));
  const canEdit = useAtomValue(constitution.update.permissionAtom(environmentId));
  const owner = useAtomValue(constitution.cachedAtom({ environmentId, threadId }));
  const mayBeOwner =
    threadRole === undefined || threadRole === "owner" || owner?.threadRole === "owner";

  const snapshotResult = useAtomValue(queues.threadSnapshotAtom(environmentId, threadId));
  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const closedNotices = useAtomValue(mergeApprovalClosedNoticesAtom);
  const inFlightMap = useAtomValue(mergeApprovalsInFlightAtom);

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
    for (const item of snapshot.needsYou) {
      if (item.threadId !== threadId || item.status !== "open" || !hasCompleteMergeApproval(item)) {
        continue;
      }
      openNow.set(mergeApprovalLockKey(environmentId, item.mergeApproval.approvalId), item);
    }

    for (const [key, priorItem] of prevOpenItemsRef.current) {
      if (openNow.has(key)) continue;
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
      : snapshot.needsYou.filter(
          (item): item is MergeApprovalNeedsYouItem =>
            item.threadId === threadId && item.status === "open" && hasCompleteMergeApproval(item),
        );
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

  // Fallback for servers older than PR 397: show legacy Owner requests absent from the queue.
  const legacyItems: ReadonlyArray<{
    readonly item: MergeApprovalNeedsYouItem;
    readonly approval: GovernanceMergeApproval;
  }> =
    mayBeOwner && canList
      ? legacyRequests.flatMap((approval) => {
          if (
            approval.threadId !== threadId ||
            openApprovalIds.has(approval.id) ||
            seenQueueIds.has(approval.id)
          ) {
            return [];
          }
          const adapted = mergeApprovalFromLegacy(approval);
          return adapted === null ? [] : [{ item: adapted, approval }];
        })
      : [];

  const threadNotices = [...closedNotices.values()].filter(
    (entry) =>
      entry.environmentId === environmentId &&
      entry.item.threadId === threadId &&
      !openApprovalIds.has(entry.item.mergeApproval.approvalId),
  );

  const showAutonomous =
    owner?.threadRole === "owner" && owner.mainMergeGrant?.preset !== "autonomous";

  if (openQueueItems.length === 0 && legacyItems.length === 0 && threadNotices.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-col gap-2 p-2">
      {openQueueItems.map((item) => (
        <MergeApprovalNeedsYouCard
          key={item.mergeApproval.approvalId}
          environmentId={environmentId}
          item={item}
          trackClosedNotice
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
          onResult={(feedback) => showMergeApprovalResultToast(gt, feedback)}
          legacyActions={{
            canApprove: canDecide && canMerge,
            canDecline: canDecide,
            approve: async () => {
              await actOnMainMerge(
                registry,
                environmentId,
                approval,
                "approve",
                governance,
                constitution,
              );
              registry.refresh(legacyAtom);
            },
            decline: async () => {
              await actOnMainMerge(
                registry,
                environmentId,
                approval,
                "decline",
                governance,
                constitution,
              );
              registry.refresh(legacyAtom);
            },
          }}
          {...(showAutonomous
            ? {
                switchAutonomous: {
                  enabled: canEdit && canMerge,
                  onPress: async () => {
                    await actOnMainMerge(
                      registry,
                      environmentId,
                      approval,
                      "autonomous",
                      governance,
                      constitution,
                    );
                    registry.refresh(legacyAtom);
                  },
                },
              }
            : {})}
        />
      ))}
      {threadNotices.map((entry) => (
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
