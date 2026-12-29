import { useAtomValue } from "@effect/atom-react";
import {
  isQueueResultStale,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  groupQueueSnapshots,
  type ThreadGroupMembership,
} from "@deva/client-runtime/state/group-queues";
import type { ScopedThreadRef } from "@deva/contracts";
import { useRouter } from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { EyeIcon, EyeOffIcon } from "lucide-react";
import { use, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ScrollArea } from "~/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { resolveThreadOpenRoute } from "~/lib/sideChatPane";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { readThreadShell } from "~/state/entities";
import { buildThreadRouteParams } from "~/threadRoutes";

import {
  formatQueueBadgeCount,
  mergeScopedSnapshots,
  type CoordinatorQueuesTab,
} from "./coordinatorQueues.logic";
import {
  selectCoordinatorQueuesSection,
  setCoordinatorQueuesSection,
  useCoordinatorQueuesSectionStore,
} from "./coordinatorQueuesSectionStore";
import { MadeDecisionsTab } from "./MadeDecisionsTab";
import { NeedsYouTab } from "./NeedsYouTab";
import { WaitingForTab } from "./WaitingForTab";

// The global panel reads no thread list.
const NO_MEMBERSHIP_ATOM = Atom.make<ThreadGroupMembership>(new Map());

const QUEUE_TABS: ReadonlyArray<CoordinatorQueuesTab> = [
  "needs-you",
  "waiting-for",
  "made-decisions",
];

function CoordinatorQueuesPanelView(props: {
  readonly snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  readonly unfilteredSnapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly showResolved: boolean;
  readonly onToggleShowResolved: () => void;
  readonly onNavigateAway?: (() => void) | undefined;
  readonly activeTab: CoordinatorQueuesTab;
  readonly onActiveTabChange: (tab: CoordinatorQueuesTab) => void;
}) {
  const {
    snapshots,
    unfilteredSnapshots,
    threadRef,
    showResolved,
    onToggleShowResolved,
    onNavigateAway,
    activeTab,
  } = props;
  const gt = useGT();
  const router = useRouter();
  const view = useOwnerWindow();

  const merged = mergeScopedSnapshots(snapshots);
  const isGlobal = threadRef === undefined;

  const openThread = (targetRef: ScopedThreadRef) => {
    const routeRef = resolveThreadOpenRoute(targetRef, readThreadShell(targetRef), view !== window);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(routeRef),
    });
    onNavigateAway?.();
  };

  const needsYouBadge = formatQueueBadgeCount(merged.counts.openNeedsYou);
  const waitsBadge = formatQueueBadgeCount(merged.counts.openWaits);
  const decisionsBadge = formatQueueBadgeCount(merged.counts.activeDecisions);

  return (
    <div
      data-slot="coordinator-queues-panel"
      className="flex min-h-0 flex-1 flex-col bg-background"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
        <ToggleGroup
          className="shrink-0"
          size="segmented"
          variant="segmented"
          aria-label={gt`Coordinator queue views`}
          value={[activeTab]}
          onValueChange={(next) => {
            const candidate = next[0];
            if (QUEUE_TABS.includes(candidate as CoordinatorQueuesTab)) {
              props.onActiveTabChange(candidate as CoordinatorQueuesTab);
            }
          }}
        >
          <ToggleGroupItem value="needs-you">
            <T>Needs You</T>
            {needsYouBadge !== null ? (
              <Badge size="sm" variant="destructive">
                {needsYouBadge}
              </Badge>
            ) : null}
          </ToggleGroupItem>
          <ToggleGroupItem value="waiting-for">
            <T>Waiting For</T>
            {waitsBadge !== null ? (
              <Badge size="sm" variant="secondary">
                {waitsBadge}
              </Badge>
            ) : null}
          </ToggleGroupItem>
          <ToggleGroupItem value="made-decisions">
            <T>Made Decisions</T>
            {decisionsBadge !== null ? (
              <Badge size="sm" variant="secondary">
                {decisionsBadge}
              </Badge>
            ) : null}
          </ToggleGroupItem>
        </ToggleGroup>

        {activeTab !== "made-decisions" ? (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-pressed={showResolved}
            onClick={onToggleShowResolved}
          >
            {showResolved ? (
              <>
                <EyeOffIcon aria-hidden="true" />
                <T>Hide resolved</T>
              </>
            ) : (
              <>
                <EyeIcon aria-hidden="true" />
                <T>Show resolved</T>
              </>
            )}
          </Button>
        ) : null}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="p-3">
          {activeTab === "needs-you" ? (
            <NeedsYouTab
              items={merged.needsYou}
              snapshots={snapshots}
              unfilteredSnapshots={unfilteredSnapshots}
              threadId={threadRef?.threadId}
              showResolved={showResolved}
              showThreadLink={isGlobal}
              onOpenThread={openThread}
              onNavigateAway={onNavigateAway}
            />
          ) : activeTab === "waiting-for" ? (
            <WaitingForTab
              items={merged.waits}
              showResolved={showResolved}
              panelThreadRef={threadRef}
              showOwnerThreadLink={isGlobal}
              onOpenThread={openThread}
            />
          ) : (
            <MadeDecisionsTab
              items={merged.decisions}
              sources={merged.needsYou}
              showThreadLink={isGlobal}
              onOpenThread={openThread}
            />
          )}
        </div>
      </ScrollArea>
    </div>
  );
}

function ThreadCoordinatorQueuesPanel(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onNavigateAway?: (() => void) | undefined;
}) {
  const { environment: queues, global: queuesGlobal } = use(CoordinatorQueuesRuntimeContext);
  const [showResolved, setShowResolved] = useState(false);
  const activeTab = useCoordinatorQueuesSectionStore((sections) =>
    selectCoordinatorQueuesSection(sections, props.threadRef),
  );
  const result = useAtomValue(
    queues.threadSnapshotAtom(
      props.threadRef.environmentId,
      props.threadRef.threadId,
      showResolved
        ? { includeResolved: true }
        : activeTab === "made-decisions"
          ? { includeDecisionImages: true }
          : undefined,
    ),
  );
  const { environmentId } = props.threadRef;
  const connectedSince = useAtomValue(queuesGlobal.connectedSinceAtom(environmentId));
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> =
    snapshot === null
      ? []
      : [{ environmentId, snapshot, stale: isQueueResultStale(result, connectedSince) }];

  return (
    <CoordinatorQueuesPanelView
      snapshots={snapshots}
      unfilteredSnapshots={snapshots}
      threadRef={props.threadRef}
      showResolved={showResolved}
      onToggleShowResolved={() => setShowResolved((current) => !current)}
      onNavigateAway={props.onNavigateAway}
      activeTab={activeTab}
      onActiveTabChange={(tab) => setCoordinatorQueuesSection(props.threadRef, tab)}
    />
  );
}

function GlobalCoordinatorQueuesPanel(props: {
  readonly onNavigateAway?: (() => void) | undefined;
  readonly initialTab?: CoordinatorQueuesTab | undefined;
  readonly groupId?: string | undefined;
}) {
  const { global: queuesGlobal, groups } = use(CoordinatorQueuesRuntimeContext);
  const [showResolved, setShowResolved] = useState(false);
  const [activeTab, setActiveTab] = useState<CoordinatorQueuesTab>(props.initialTab ?? "needs-you");
  const snapshots = useAtomValue(
    showResolved
      ? queuesGlobal.globalSnapshotsWithResolvedAtom
      : activeTab === "made-decisions"
        ? queuesGlobal.globalDecisionSnapshotsAtom
        : queuesGlobal.globalSnapshotsAtom,
  );
  // The heading counts read this membership too, so the sheet lists exactly what they count.
  const membership = useAtomValue(
    props.groupId === undefined ? NO_MEMBERSHIP_ATOM : groups.membershipAtom,
  );

  return (
    <CoordinatorQueuesPanelView
      snapshots={
        props.groupId === undefined
          ? snapshots
          : groupQueueSnapshots(snapshots, membership, props.groupId)
      }
      unfilteredSnapshots={snapshots}
      showResolved={showResolved}
      onToggleShowResolved={() => setShowResolved((current) => !current)}
      onNavigateAway={props.onNavigateAway}
      activeTab={activeTab}
      onActiveTabChange={setActiveTab}
    />
  );
}

export function CoordinatorQueuesPanel(props: {
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onNavigateAway?: (() => void) | undefined;
  /** The global sheet's first section. A thread panel keeps its section in the section store. */
  readonly initialTab?: CoordinatorQueuesTab | undefined;
  /** Limits the global panel to one thread group and its sub-groups. */
  readonly groupId?: string | undefined;
}) {
  if (props.threadRef !== undefined) {
    return (
      <ThreadCoordinatorQueuesPanel
        threadRef={props.threadRef}
        onNavigateAway={props.onNavigateAway}
      />
    );
  }
  return (
    <GlobalCoordinatorQueuesPanel
      onNavigateAway={props.onNavigateAway}
      initialTab={props.initialTab}
      groupId={props.groupId}
    />
  );
}
