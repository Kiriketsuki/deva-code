import {
  createMergeActionTapGuard,
  MERGE_ACTION_SETTLE_MS,
  mergeApprovalOutcomesAtom,
  mergeApprovalsInFlightAtom,
  nowForMergeGuard,
  reconcileMergeCardList,
  splitNeedsYouListItems,
  syncMergeApprovalsWithSnapshot,
  type MergeCardListEntry,
} from "@deva/client-runtime/state/merge-approval-card";
import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { ScopedThreadRef, ThreadId } from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";

import type { ScopedCoordinatorNeedsYouItem } from "./coordinatorQueues.logic";
import { DecisionCard } from "./DecisionCard";
import {
  MergeApprovalNeedsYouCard,
  showMergeApprovalResultToast,
} from "./MergeApprovalNeedsYouCard";

function mergeEntriesEqual(
  left: ReadonlyArray<MergeCardListEntry>,
  right: ReadonlyArray<MergeCardListEntry>,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.key !== b.key ||
      a.item !== b.item ||
      a.live !== b.live ||
      a.offline !== b.offline ||
      a.closedOutcome !== b.closedOutcome ||
      a.closedCause !== b.closedCause
    ) {
      return false;
    }
  }
  return true;
}

export function NeedsYouTab(props: {
  readonly items: ReadonlyArray<ScopedCoordinatorNeedsYouItem>;
  readonly snapshots?: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> | undefined;
  readonly unfilteredSnapshots?: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly showResolved: boolean;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
  readonly onNavigateAway?: (() => void) | undefined;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const outcomes = useAtomValue(mergeApprovalOutcomesAtom);
  const inFlight = useAtomValue(mergeApprovalsInFlightAtom);
  const [mergeEntries, setMergeEntries] = useState<ReadonlyArray<MergeCardListEntry>>([]);
  const [listGuard] = useState(() =>
    createMergeActionTapGuard(nowForMergeGuard() - MERGE_ACTION_SETTLE_MS),
  );
  const prevMergeKeysRef = useRef<string | null>(null);
  const unfiltered = props.unfilteredSnapshots ?? props.snapshots ?? [];

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Syncs fresh server snapshots into the registry lock and outcome stores.
  useEffect(() => {
    for (const { environmentId, snapshot } of unfiltered) {
      syncMergeApprovalsWithSnapshot(
        registry,
        environmentId,
        snapshot,
        props.threadId ? { threadId: props.threadId } : undefined,
      );
    }
  }, [registry, unfiltered, props.threadId]);

  const nextMergeEntries = reconcileMergeCardList({
    previous: mergeEntries,
    items: props.items,
    unfilteredSnapshots: unfiltered,
    outcomes,
    inFlight,
  });
  if (!mergeEntriesEqual(mergeEntries, nextMergeEntries)) {
    setMergeEntries(nextMergeEntries);
  }

  const { merges, openMergeCount, others } = splitNeedsYouListItems(
    props.items,
    nextMergeEntries,
    props.showResolved,
  );
  const mergeKeysSignature = merges.map((entry) => entry.key).join("\n");

  // Bump the shared settle window whenever a merge card appears or leaves the list.
  useLayoutEffect(() => {
    if (prevMergeKeysRef.current !== null && prevMergeKeysRef.current !== mergeKeysSignature) {
      listGuard.bump();
    }
    prevMergeKeysRef.current = mergeKeysSignature;
  }, [listGuard, mergeKeysSignature]);

  if (merges.length === 0 && others.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircle2Icon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <T>All clear</T>
          </EmptyTitle>
          <EmptyDescription>
            {props.showResolved ? (
              <T>No decision requests have been recorded yet.</T>
            ) : (
              <T>No decisions are waiting for your input right now.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {merges.length > 0 ? (
        <section className="flex flex-col gap-3" aria-label={gt`Merges`}>
          <h2 className="font-semibold text-muted-foreground text-xs uppercase tracking-wide">
            {gt`Merges (${{ count: String(openMergeCount) }})`}
          </h2>
          {merges.map((entry) => (
            <MergeApprovalNeedsYouCard
              key={entry.key}
              environmentId={entry.environmentId}
              item={entry.item}
              offline={entry.offline}
              closedOutcome={entry.closedOutcome}
              closedCause={entry.closedCause}
              dismissible={false}
              layoutGuard={listGuard}
              showThreadLink={props.showThreadLink === true}
              onOpenThread={props.onOpenThread}
              onNavigateAway={props.onNavigateAway}
              onResult={(feedback) => {
                if (feedback.steerStatus === "failed") {
                  showMergeApprovalResultToast(gt, feedback);
                }
              }}
            />
          ))}
        </section>
      ) : null}

      {others.length > 0 ? (
        <section className="flex flex-col gap-3" aria-label={gt`Questions`}>
          {merges.length > 0 ? (
            <h2 className="font-semibold text-muted-foreground text-xs uppercase tracking-wide">
              {gt`Questions (${{ count: String(others.length) }})`}
            </h2>
          ) : null}
          {others.map((entry) => (
            <DecisionCard
              key={`${entry.environmentId}:${entry.item.id}`}
              environmentId={entry.environmentId}
              item={entry.item}
              showThreadLink={props.showThreadLink === true}
              onOpenThread={props.onOpenThread}
              onNavigateAway={props.onNavigateAway}
            />
          ))}
        </section>
      ) : null}
    </div>
  );
}
