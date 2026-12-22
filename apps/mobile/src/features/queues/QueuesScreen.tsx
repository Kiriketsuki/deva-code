import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import {
  formatQueueBadgeCount,
  mergeScopedSnapshots,
  type CoordinatorQueuesTab,
  type ScopedCoordinatorDecisionItem,
  type ScopedCoordinatorNeedsYouItem,
  type ScopedCoordinatorWaitItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { AppBarAction } from "../../components/ui/AppBar.types";
import { AppText as Text } from "../../components/ui/AppText";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { NativeScrollViewMarker } from "../../native/NativeScrollViewMarker";
import {
  coordinatorQueuesEnvironment,
  coordinatorQueuesGlobal,
  failedQueueEnvironmentIdsAtom,
} from "../../state/coordinatorQueues";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { MadeDecisionCard } from "./MadeDecisionCard";
import { NeedsYouCard } from "./NeedsYouCard";
import type { OpenQueueThread } from "./QueueCard";
import { QueueCountBadge } from "./QueueControls";
import { QueueNoticeProvider } from "./queueNotice";
import {
  disconnectedQueueLabels,
  emptyQueueState,
  type EmptyQueueState,
  type QueueEnvironment,
} from "./queuesScreen.logic";
import { WaitCard } from "./WaitCard";

type QueuesRouteParams = {
  readonly section: CoordinatorQueuesTab;
  /** Both set for the queues of one thread, else every thread. */
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
};

type QueueRow =
  | { readonly kind: "needs-you"; readonly entry: ScopedCoordinatorNeedsYouItem }
  | { readonly kind: "waiting-for"; readonly entry: ScopedCoordinatorWaitItem }
  | { readonly kind: "made-decisions"; readonly entry: ScopedCoordinatorDecisionItem };

const rowKey = ({ kind, entry }: QueueRow) =>
  JSON.stringify([kind, entry.environmentId, entry.item.id]);

// Keeps the buttons under a focused card field above the keyboard.
const KEYBOARD_FIELD_CLEARANCE = 120;

function QueueScrollView(props: ComponentProps<typeof KeyboardAwareScrollView>) {
  const scrollView = <KeyboardAwareScrollView {...props} bottomOffset={KEYBOARD_FIELD_CLEARANCE} />;
  return Platform.OS === "ios" ? (
    <NativeScrollViewMarker style={{ flex: 1 }}>{scrollView}</NativeScrollViewMarker>
  ) : (
    scrollView
  );
}

export function QueuesScreen({ route }: StaticScreenProps<QueuesRouteParams>) {
  const { section, environmentId, threadId } = route.params;
  const thread = environmentId && threadId ? { environmentId, threadId } : null;
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <QueueNoticeProvider>
        {thread ? (
          <ThreadQueues
            key={JSON.stringify([section, environmentId, threadId])}
            section={section}
            thread={thread}
          />
        ) : (
          <GlobalQueues key={section} section={section} />
        )}
      </QueueNoticeProvider>
    </View>
  );
}

function GlobalQueues(props: { readonly section: CoordinatorQueuesTab }) {
  const [showResolved, setShowResolved] = useState(false);
  const snapshots = useAtomValue(
    showResolved
      ? coordinatorQueuesGlobal.globalSnapshotsWithResolvedAtom
      : coordinatorQueuesGlobal.globalSnapshotsAtom,
  );
  const failed = useAtomValue(failedQueueEnvironmentIdsAtom);
  const environments = useWorkspaceEnvironments();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  // Selecting a detail also closes this sheet.
  const openThread: OpenQueueThread = (target) =>
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      },
    });
  return (
    <Queues
      initialSection={props.section}
      snapshots={snapshots}
      environments={environments}
      failed={failed}
      showResolved={showResolved}
      onToggleResolved={() => setShowResolved(!showResolved)}
      onOpenThread={openThread}
      onOpenTarget={openThread}
      onClose={() => navigation.goBack()}
    />
  );
}

function ThreadQueues(props: {
  readonly section: CoordinatorQueuesTab;
  readonly thread: ScopedThreadRef;
}) {
  const { environmentId, threadId } = props.thread;
  const [showResolved, setShowResolved] = useState(false);
  const result = useAtomValue(
    coordinatorQueuesEnvironment.threadSnapshotAtom(
      environmentId,
      threadId,
      showResolved ? { includeResolved: true } : undefined,
    ),
  );
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const environments = useWorkspaceEnvironments().filter(
    (environment) => environment.environmentId === environmentId,
  );
  const navigation = useNavigation();
  return (
    <Queues
      initialSection={props.section}
      snapshots={snapshot === null ? [] : [{ environmentId, snapshot }]}
      environments={environments}
      failed={new Set(AsyncResult.isFailure(result) ? [environmentId] : [])}
      showResolved={showResolved}
      onToggleResolved={() => setShowResolved(!showResolved)}
      onOpenThread={null}
      // Back from the target returns to the thread under this sheet.
      onOpenTarget={(target) =>
        target.threadId === threadId
          ? navigation.goBack()
          : navigation.dispatch(
              StackActions.replace("Thread", {
                environmentId: String(target.environmentId),
                threadId: String(target.threadId),
              }),
            )
      }
      onClose={() => navigation.goBack()}
    />
  );
}

function SectionTab(props: {
  readonly label: string;
  readonly count: number;
  readonly urgent?: boolean;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const badge = formatQueueBadgeCount(props.count);
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={badge === null ? props.label : `${props.label}, ${badge}`}
      accessibilityState={{ selected: props.selected }}
      className={cn(
        "min-h-[44px] flex-row items-center gap-1.5 rounded-full px-3 active:opacity-70",
        props.selected && "bg-subtle-strong",
      )}
      onPress={props.onPress}
    >
      <Text
        textRole="footnote"
        className={props.selected ? "font-t3-semibold" : "font-t3-medium text-foreground-muted"}
      >
        {props.label}
      </Text>
      {badge !== null ? (
        <QueueCountBadge count={badge} urgent={props.urgent === true} onSelected={props.selected} />
      ) : null}
    </Pressable>
  );
}

function EmptyQueue(props: {
  readonly state: EmptyQueueState;
  readonly section: CoordinatorQueuesTab;
  readonly showResolved: boolean;
}) {
  const gt = useGT();
  if (props.state === "loading") {
    return (
      <View
        accessible
        accessibilityLabel={gt`Loading coordinator queues`}
        className="items-center py-12"
      >
        <AppActivityIndicator colorClassName="accent-icon-muted" />
      </View>
    );
  }
  if (props.state === "failed") {
    return (
      <EmptyState
        variant="plain"
        title={gt`Could not load the queues`}
        detail={gt`The environment did not return its items. Close this screen and try again.`}
      />
    );
  }
  if (props.state === "offline") {
    return (
      <EmptyState
        variant="plain"
        title={gt`Not connected`}
        detail={gt`Items appear here when an environment connects.`}
      />
    );
  }
  if (props.section === "needs-you") {
    return (
      <EmptyState
        variant="plain"
        title={gt`All clear`}
        detail={
          props.showResolved
            ? gt`No decision requests have been recorded yet.`
            : gt`No decisions are waiting for your input right now.`
        }
      />
    );
  }
  if (props.section === "waiting-for") {
    return (
      <EmptyState
        variant="plain"
        title={gt`Nothing waiting`}
        detail={
          props.showResolved
            ? gt`No waiting items have been recorded yet.`
            : gt`No threads, pull requests, or external events are currently awaited.`
        }
      />
    );
  }
  return (
    <EmptyState
      variant="plain"
      title={gt`No decisions recorded`}
      detail={gt`Decisions made by agents or resolved by you will appear in this ledger.`}
    />
  );
}

function Queues(props: {
  readonly initialSection: CoordinatorQueuesTab;
  readonly snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  readonly environments: ReadonlyArray<QueueEnvironment>;
  readonly failed: ReadonlySet<EnvironmentId>;
  readonly showResolved: boolean;
  readonly onToggleResolved: () => void;
  readonly onOpenThread: OpenQueueThread | null;
  readonly onOpenTarget: OpenQueueThread;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { showResolved, onOpenThread, onOpenTarget } = props;
  const [section, setSection] = useState(props.initialSection);
  const { counts, needsYou, waits, decisions } = mergeScopedSnapshots(props.snapshots);
  const shown = (status: string) => showResolved || status === "open";
  const rows: QueueRow[] =
    section === "needs-you"
      ? needsYou
          .filter((entry) => shown(entry.item.status))
          .map((entry) => ({ kind: "needs-you", entry }))
      : section === "waiting-for"
        ? waits
            .filter((entry) => shown(entry.item.status))
            .map((entry) => ({ kind: "waiting-for", entry }))
        : decisions.map((entry) => ({ kind: "made-decisions", entry }));
  const loaded = new Set(props.snapshots.map((entry) => entry.environmentId));
  const disconnected = disconnectedQueueLabels(props.environments);

  const actions: ReadonlyArray<AppBarAction> =
    section === "made-decisions"
      ? []
      : [
          {
            accessibilityLabel: showResolved ? gt`Hide resolved` : gt`Show resolved`,
            icon: showResolved ? "eye.slash" : "eye",
            selected: showResolved,
            onPress: props.onToggleResolved,
          },
        ];
  const header: ReactNode = (
    <View className="gap-3 pb-3">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        accessibilityRole="tablist"
      >
        <SectionTab
          label={gt({ context: "coordinator queue section" })`Needs You`}
          count={counts.openNeedsYou}
          urgent
          selected={section === "needs-you"}
          onPress={() => setSection("needs-you")}
        />
        <SectionTab
          label={gt({ context: "coordinator queue section" })`Waiting For`}
          count={counts.openWaits}
          selected={section === "waiting-for"}
          onPress={() => setSection("waiting-for")}
        />
        <SectionTab
          label={gt({ context: "coordinator queue section" })`Made Decisions`}
          count={counts.activeDecisions}
          selected={section === "made-decisions"}
          onPress={() => setSection("made-decisions")}
        />
      </ScrollView>
      {disconnected.length > 0 && loaded.size > 0 ? (
        <Notice
          icon="wifi.slash"
          message={gt`Not connected to ${{ environments: disconnected.join(", ") }}. Some items can be missing or out of date.`}
        />
      ) : null}
    </View>
  );

  return (
    <>
      <SheetHeader title={gt`Coordinator queues`} actions={actions} onClose={props.onClose} />
      <ScreenContent>
        <LegendList
          key={section}
          renderScrollComponent={QueueScrollView}
          data={rows}
          keyExtractor={rowKey}
          estimatedItemSize={240}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, 16) + 72,
          }}
          ListHeaderComponent={header}
          renderItem={({ item: row }) =>
            row.kind === "needs-you" ? (
              <NeedsYouCard entry={row.entry} onOpenThread={onOpenThread} />
            ) : row.kind === "waiting-for" ? (
              <WaitCard entry={row.entry} onOpenThread={onOpenThread} onOpenTarget={onOpenTarget} />
            ) : (
              <MadeDecisionCard entry={row.entry} onOpenThread={onOpenThread} />
            )
          }
          ListEmptyComponent={
            <EmptyQueue
              state={emptyQueueState(props.environments, loaded, props.failed)}
              section={section}
              showResolved={showResolved}
            />
          }
        />
      </ScreenContent>
    </>
  );
}
