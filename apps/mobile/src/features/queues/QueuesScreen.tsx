import {
  formatQueueBadgeCount,
  mergeScopedSnapshots,
  sortNeedsYouItems,
  type CoordinatorQueuesTab,
  type ScopedCoordinatorDecisionItem,
  type ScopedCoordinatorNeedsYouItem,
  type ScopedCoordinatorWaitItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { EnvironmentId, ScopedThreadRef, ThreadGroup, ThreadId } from "@deva/contracts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { LegendList, type OnViewableItemsChangedInfo } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { Atom } from "effect/reactivity";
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
import { useNavigateToPullRequest } from "../../native/useOpenPullRequest";
import { queueViewAtom, threadGroupNameAtom } from "../../state/coordinatorQueues";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { queueItemCommandsAtom } from "../../state/queueItemCommands";
import { queueItemKey } from "../../state/queueItemsInFlight";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { MadeDecisionCard, type OverrideDraft } from "./MadeDecisionCard";
import { NeedsYouCard } from "./NeedsYouCard";
import type { OpenQueueThread } from "./QueueCard";
import { QueueCountBadge } from "./QueueControls";
import { QueueNoticeProvider } from "./queueNotice";
import {
  disconnectedQueueLabels,
  emptyGroupQueueState,
  emptyQueueState,
  failedQueueLabels,
  settleDraft,
  type DecisionDrafts,
  type EmptyQueueState,
} from "./queuesScreen.logic";
import { VisualLoadingContext } from "./visualLoading";
import { WaitCard } from "./WaitCard";

type QueuesRouteParams = {
  readonly section: CoordinatorQueuesTab;
  /** Both set for the queues of one thread, else every thread. */
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
  /** Set for the queues of one thread group and its subgroups. Only a live row supplies the subtitle. */
  readonly group?: Pick<ThreadGroup, "id" | "name">;
};

type QueueRow =
  | { readonly kind: "needs-you"; readonly entry: ScopedCoordinatorNeedsYouItem }
  | { readonly kind: "waiting-for"; readonly entry: ScopedCoordinatorWaitItem }
  | {
      readonly kind: "made-decisions";
      readonly entry: ScopedCoordinatorDecisionItem;
      readonly draft: OverrideDraft | null;
    };

const rowKey = ({ kind, entry }: QueueRow) =>
  JSON.stringify([kind, entry.environmentId, entry.item.id]);

const decisionKey = ({ environmentId, item }: ScopedCoordinatorDecisionItem) =>
  JSON.stringify([environmentId, item.id]);

const NO_GROUP_NAME_ATOM = Atom.make<string | null>(null);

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

type RowKeysAtom = Atom.Writable<ReadonlyArray<string>>;

/** The list keeps the cards near the screen mounted. Only a card on the screen loads its visual. */
function QueueRowVisuals(props: {
  readonly rowKey: string;
  readonly onScreenAtom: RowKeysAtom;
  readonly children: ReactNode;
}) {
  const onScreen = useAtomValue(props.onScreenAtom, (keys) => keys.includes(props.rowKey));
  return (
    <VisualLoadingContext value={onScreen ? "visible" : "hidden"}>
      {props.children}
    </VisualLoadingContext>
  );
}

const needsYouKey = ({ environmentId, item }: ScopedCoordinatorNeedsYouItem) =>
  queueItemKey(environmentId, { targetKind: "needs_you", id: item.id });

/** Keeps an item that leaves the list while its command still runs, so its card gives the result. */
function useWorkingItems(
  listed: ReadonlyArray<ScopedCoordinatorNeedsYouItem>,
): ReadonlyArray<ScopedCoordinatorNeedsYouItem> {
  const commands = useAtomValue(queueItemCommandsAtom);
  const [seen, setSeen] = useState<ReadonlyArray<ScopedCoordinatorNeedsYouItem>>([]);
  const listedKeys = new Set(listed.map(needsYouKey));
  const gone = seen.filter(
    (entry) => !listedKeys.has(needsYouKey(entry)) && commands.has(needsYouKey(entry)),
  );
  const next = [...listed.filter((entry) => commands.has(needsYouKey(entry))), ...gone];
  if (
    next.length !== seen.length ||
    next.some((entry, index) => entry.item !== seen[index]?.item)
  ) {
    setSeen(next);
  }
  return gone.length === 0 ? listed : sortNeedsYouItems([...listed, ...gone]);
}

export function QueuesScreen({ route }: StaticScreenProps<QueuesRouteParams>) {
  const { section, environmentId, threadId, group } = route.params;
  const thread = environmentId && threadId ? { environmentId, threadId } : null;
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <QueueNoticeProvider>
        <Queues
          key={JSON.stringify([section, environmentId, threadId, group?.id])}
          initialSection={section}
          thread={thread}
          group={group ?? null}
        />
      </QueueNoticeProvider>
    </View>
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
      accessibilityLabel={badge === null ? props.label : `${props.label}, ${props.count}`}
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
  readonly state: EmptyQueueState | "not-listed";
  readonly onShowAll: () => void;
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
  if (props.state === "not-listed") {
    return (
      <EmptyState
        variant="plain"
        title={gt`This group is not in your thread list now`}
        detail={gt`Items of its threads can still be open. The list of all items shows them.`}
        actionLabel={gt`Show all items`}
        onAction={props.onShowAll}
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
  readonly thread: ScopedThreadRef | null;
  readonly group: Pick<ThreadGroup, "id" | "name"> | null;
}) {
  const { thread } = props;
  // "Show all items" clears this in place, so the section, the drafts and the history switch stay.
  const [group, setGroup] = useState(props.group);
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openPullRequest = useNavigateToPullRequest({ replace: true });
  const [section, setSection] = useState(props.initialSection);
  const [showResolved, setShowResolved] = useState(false);
  const [drafts, setDrafts] = useState<DecisionDrafts>(() => new Map());
  const [onScreenAtom] = useState<RowKeysAtom>(() => Atom.make<ReadonlyArray<string>>([]));
  const setOnScreen = useAtomSet(onScreenAtom);
  const { snapshots, unfilteredSnapshots, listed, loaded, failed } = useAtomValue(
    queueViewAtom(thread, showResolved, group?.id ?? null),
  );
  const environments = useWorkspaceEnvironments().filter(
    (environment) => thread === null || environment.environmentId === thread.environmentId,
  );
  const { counts, needsYou: listedNeedsYou, waits, decisions } = mergeScopedSnapshots(snapshots);
  const needsYou = useWorkingItems(listedNeedsYou);
  // A decision that only left the group is still active, so drafts read the unfiltered items.
  const knownDecisions = unfilteredSnapshots.flatMap(({ environmentId, snapshot }) =>
    snapshot.decisions.map((item) => ({ environmentId, item })),
  );
  const decisionKeys = new Set(knownDecisions.map(decisionKey));
  const groupName = useAtomValue(group ? threadGroupNameAtom(group.id) : NO_GROUP_NAME_ATOM);
  const hostState = emptyQueueState(environments, loaded, failed);
  const emptyState = group
    ? emptyGroupQueueState({ state: hostState, listed, loaded, groupName })
    : hostState;

  // An override from elsewhere moves the decision out of the open list. The user still edits it,
  // so show it with its new choice.
  if (
    !showResolved &&
    section === "made-decisions" &&
    [...drafts].some(
      ([key, { environmentId, draft }]) =>
        !draft.applying && loaded.has(environmentId) && !decisionKeys.has(key),
    )
  ) {
    setShowResolved(true);
  }

  const setDraft = (entry: ScopedCoordinatorDecisionItem, draft: OverrideDraft | null) =>
    setDrafts((current) => {
      const next = new Map(current);
      if (draft) next.set(decisionKey(entry), { environmentId: entry.environmentId, draft });
      else next.delete(decisionKey(entry));
      return next;
    });
  const toggleResolved = () => {
    if (showResolved) {
      // Hiding an overridden decision also closes its draft. Otherwise the draft shows it again.
      const active = new Set(
        knownDecisions.filter(({ item }) => item.status === "active").map(decisionKey),
      );
      // An offline machine can leave the queue list while it stays in the workspace.
      setDrafts(
        (current) =>
          new Map(
            [...current].filter(([key, { environmentId }]) =>
              loaded.has(environmentId)
                ? active.has(key)
                : environments.some((host) => host.environmentId === environmentId),
            ),
          ),
      );
    }
    setShowResolved(!showResolved);
  };
  const onUndelivered = () => setShowResolved(true);
  const onClose = () => navigation.goBack();
  // Selecting a detail also closes this sheet.
  const selectThread: OpenQueueThread = (target) =>
    selectDetail({
      name: "Thread",
      params: {
        environmentId: String(target.environmentId),
        threadId: String(target.threadId),
      },
    });
  // In one thread every item is from that thread, so only a target thread can open.
  const onOpenThread = thread ? null : selectThread;
  const onOpenTarget: OpenQueueThread = (target) => {
    if (!thread) selectThread(target);
    else if (target.threadId === thread.threadId) navigation.goBack();
    // Back from the target returns to the thread under this sheet.
    else
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(target.environmentId),
          threadId: String(target.threadId),
        }),
      );
  };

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
        : decisions.map((entry) => ({
            kind: "made-decisions",
            entry,
            draft: drafts.get(decisionKey(entry))?.draft ?? null,
          }));
  const disconnected = disconnectedQueueLabels(environments);
  const unread = failedQueueLabels(environments, failed);

  const actions: ReadonlyArray<AppBarAction> = [
    {
      accessibilityLabel: showResolved ? gt`Hide resolved` : gt`Show resolved`,
      icon: showResolved ? "eye.slash" : "eye",
      selected: showResolved,
      onPress: toggleResolved,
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
      {disconnected.length > 0 && snapshots.length > 0 ? (
        <Notice
          icon="wifi.slash"
          message={gt`Not connected to ${{ environments: disconnected.join(", ") }}. Some items can be missing or out of date.`}
        />
      ) : null}
      {unread.length > 0 && rows.length > 0 ? (
        <Notice
          icon="exclamationmark.triangle"
          message={gt`Could not load every item from ${{ environments: unread.join(", ") }}.`}
        />
      ) : null}
    </View>
  );

  return (
    <>
      <SheetHeader
        title={gt`Coordinator queues`}
        {...(groupName !== null ? { subtitle: groupName } : {})}
        actions={actions}
        onClose={onClose}
      />
      <ScreenContent>
        <LegendList
          key={section}
          renderScrollComponent={QueueScrollView}
          data={rows}
          keyExtractor={rowKey}
          estimatedItemSize={240}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          onViewableItemsChanged={({ viewableItems }: OnViewableItemsChangedInfo<QueueRow>) =>
            setOnScreen(viewableItems.map(({ item }) => rowKey(item)))
          }
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: 12,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, 16) + 72,
          }}
          ListHeaderComponent={header}
          renderItem={({ item: row }) => (
            <QueueRowVisuals rowKey={rowKey(row)} onScreenAtom={onScreenAtom}>
              {row.kind === "needs-you" ? (
                <NeedsYouCard
                  entry={row.entry}
                  onOpenThread={onOpenThread}
                  onUndelivered={onUndelivered}
                />
              ) : row.kind === "waiting-for" ? (
                <WaitCard
                  entry={row.entry}
                  onOpenThread={onOpenThread}
                  onOpenTarget={onOpenTarget}
                  openPullRequest={openPullRequest}
                  onUndelivered={onUndelivered}
                />
              ) : (
                <MadeDecisionCard
                  entry={row.entry}
                  onOpenThread={onOpenThread}
                  draft={row.draft}
                  onDraftChange={(draft) => setDraft(row.entry, draft)}
                  onDraftSettled={(sent, saved) =>
                    setDrafts((current) =>
                      settleDraft(current, decisionKey(row.entry), sent, saved),
                    )
                  }
                  onUndelivered={onUndelivered}
                />
              )}
            </QueueRowVisuals>
          )}
          ListEmptyComponent={
            <EmptyQueue
              state={emptyState}
              section={section}
              showResolved={showResolved}
              onShowAll={() => setGroup(null)}
            />
          }
        />
      </ScreenContent>
    </>
  );
}
