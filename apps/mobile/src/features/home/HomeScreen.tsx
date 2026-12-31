import { QuotaNotices } from "../threads/PriorityQuota";
import { createListedThreadGroupsCache } from "@deva/client-runtime/state/thread-groups";
import { threadGroupContent } from "@deva/client-runtime/state/thread-group-rollup";
import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import { useGT, useMessages } from "gt-react-native";

import { useContentTopInset } from "../../components/ui/useBarInset";
import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { RecentSearchList } from "./RecentSearchList";
import { useActiveNewTask } from "../../state/active-new-task";
import type { ThreadMoveDestination } from "../threads/threadOrder";
import type { LegendListRef, LegendListState } from "@legendapp/list/react-native";
import { AnimatedLegendList } from "@legendapp/list/reanimated";
import { THREAD_LIST_ROW_LAYOUT } from "../threads/threadListAnimations";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@deva/client-runtime/state/shell";
import { pickableProjectGroups } from "@deva/client-runtime/state/project-grouping";
import { threadSearchMatchKey } from "@deva/client-runtime/state/thread-search";
import type { ThreadSelectionState } from "@deva/client-runtime/state/thread-selection";
import { type EnvironmentId, type SidebarProjectGroupingMode } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import {
  Platform,
  ScrollView,
  useWindowDimensions,
  View,
  type ScrollViewProps,
  type GestureResponderEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { NativeScrollViewMarker as ScrollViewMarker } from "../../native/NativeScrollViewMarker";
import { GestureDetector, useNativeGesture } from "react-native-gesture-handler";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { cn } from "../../lib/cn";
import {
  ANDROID_READING_MAX_WIDTH,
  deriveCenteredContentHorizontalPadding,
} from "../../lib/layout";
import { EmptyState } from "../../components/ui/EmptyState";
import type { WorkspaceEnvironment, WorkspaceState } from "../../state/workspaceModel";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { scopedProjectKey, scopedThreadKey } from "../../lib/scopedEntities";
import {
  NativePrimaryColumnContext,
  NativeWorkspaceTabActivityContext,
} from "../../native/v5-workspace-context";
import {
  useNativeColumnLayoutMetrics,
  useNativeLayoutMetrics,
} from "../../native/native-layout-metrics";
import { useWorkspaceListEmptyTopInset } from "../layout/workspace/workspace-list-insets";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { requestThreadMessageJump } from "../threads/threadMessageJump";
import { useThreadListSearchMatches } from "../threads/useThreadListSearchMatches";
import {
  useThreadListProjectFolders,
  useThreadList,
  useThreadListSnoozePresets,
} from "../threads/useThreadList";
import { useSidebarRowThreadKey } from "../threads/useSidebarRowThreadKey";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useSearchScrollRestoration } from "../layout/workspace/useSearchScrollRestoration";
import { useThreadJumpShortcuts } from "../keyboard/threadKeyboardShortcuts";
import { usePendingThreadOrder } from "../../state/thread-order";
import { relayEnvironmentDiscovery } from "../../state/relay";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { openItemTargets } from "../../state/coordinatorQueues";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import { showMoreOlderSettled } from "../../state/olderSettledShelf";
import { useThreadRowLayout, useThreadSwipes } from "../threads/thread-row-layout";
import { ThreadListGroupHeader } from "../threads/ThreadListGroupHeader";
import {
  renderThreadListProjectFolderRow,
  ThreadListPendingRow,
  ThreadListRow,
  ThreadListSettledShelfHeader,
  ThreadListShowMoreRow,
  ThreadListSnoozedShelfHeader,
  ThreadListWorkingShelfHeader,
} from "../threads/thread-list-items";
import { ThreadListDelegatedTaskRow } from "../threads/thread-list-delegated-tasks";
import { useDelegatedTaskExpansion } from "../threads/useDelegatedTaskExpansion";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import type { ThreadPrPresentation } from "../../state/thread-pr-presentation";
import {
  isThreadListRowItem,
  threadListRowsAreEqual,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
  type ThreadListRowItem,
} from "../threads/threadList";
import {
  insertThreadListShelfSpacer,
  ThreadListShelfSpacer,
  useThreadListShelfAnchor,
  type ThreadListShelfSpacerItem,
} from "../threads/thread-list-shelf-anchor";
import { useThreadListScrollAnchor } from "../threads/thread-list-scroll-anchor";
import { useThreadListShelfPreferences } from "../threads/use-thread-list-shelf-preferences";
import type { HomeListFilterMenuEnvironment } from "./home-list-filter-menu";
import {
  buildHomeProjectScopes,
  homeProjectIconFallbacksByKey,
  findHomeProjectScope,
  type HomeProjectSortOrder,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { createSwipeRowActivation } from "./swipe-row-activation";
import { SwipeableScrollGateProvider, useSwipeableScrollGate } from "./thread-swipe-actions";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import { holdLaunchSplashForHomeRows, settleLaunchSplashHomeRows } from "./home-launch-splash";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { ThreadListFilters } from "./ThreadListFilters";
import { HomeEmpty } from "./HomeEmpty";
import { deriveHomeEmptyState } from "./home-empty-state";
import type { OpenThread } from "./HostPressurePill";
import { ThreadUndoNotice } from "./ThreadUndoNotice";
import {
  GroupCardEnd,
  GroupCardHeader,
  GroupCardPartHeader,
  GroupCardQuietToggle,
  GroupCardRowShell,
} from "./GroupCardItems";
import { GroupScreenHeader } from "./GroupScreenHeader";
import {
  createGroupScreenItemsCache,
  groupCardIndentStep,
  groupCardInnerWidth,
  groupCardItemsAreEqual,
  homeTileColumns,
  homeTileItems,
  homeTilesItemsAreEqual,
  isGroupCardItem,
  listsOpenSettledShelf,
  type GroupCardItem,
  type HomeTilesItem,
} from "./home-group-items";
import { homeScrollOffsets, useTabScrollOffset } from "./home-scroll-offsets";
import type { ParkedShelf } from "./home-view";
import { ParkedThreadsLine } from "./ParkedThreadsLine";
import { ThreadGroupTiles } from "./ThreadGroupTiles";
import { useHomeView } from "./useHomeView";
import { useThreadGroupRollup } from "./useThreadGroupRollup";
import { BotRow } from "../bots/BotEntry";
import { HomeUpdatesLine, SidebarWorkspaceOverview, WorkspaceOverview } from "./WorkspaceOverview";
import {
  useThreadListSelection,
  type BulkThreadListHandlers,
} from "../threads/ThreadListSelectionBar";

interface HomeScreenProps {
  /** Shows the threads of one top-level group on a page of its own. A null id is "no group". */
  readonly group?: {
    readonly id: string | null;
    readonly onBack: () => void;
    readonly onOpenShelf: (shelf: ParkedShelf) => void;
  };
  readonly onOpenGroup?: (groupId: string | null) => void;
  /** Whether this list is the one on screen; see `useHomeRouteVisible`. */
  readonly visible: boolean;
  readonly selection: ThreadSelectionState;
  readonly onSelectionChange: (
    next: ThreadSelectionState | ((current: ThreadSelectionState) => ThreadSelectionState),
  ) => void;
  readonly onHasSelectableThreadsChange?: (hasSelectableThreads: boolean) => void;
  readonly bulkActions: BulkThreadListHandlers;
  readonly onOpenThread: OpenThread;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<PendingNewTask>;
  readonly catalogState: WorkspaceState;
  readonly environments: ReadonlyArray<
    HomeListFilterMenuEnvironment & Pick<WorkspaceEnvironment, "connectionState">
  >;
  readonly searchActive?: boolean;
  readonly searchQuery: string;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly selectedProjectKey: string | null;
  readonly projectSortOrder: HomeProjectSortOrder;
  readonly projectGroupingMode: SidebarProjectGroupingMode;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
  readonly onProjectChange: (projectKey: string | null) => void;
  readonly onAddConnection: () => void;
  readonly onOpenSettings: () => void;
  readonly onStartNewTask: () => void;
  readonly onSelectThread: (thread: EnvironmentThreadShell) => void;
  readonly onArchiveThread: (thread: EnvironmentThreadShell) => void;
  readonly onDeleteThread: (thread: EnvironmentThreadShell) => void;
  readonly onSettleThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSnoozeThread: (
    thread: EnvironmentThreadShell,
    snoozedUntil: string,
  ) => Promise<boolean>;
  readonly onUnsnoozeThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnsettleThread: (thread: EnvironmentThreadShell) => void;
  readonly onPinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onUnpinThread: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onMoveThread: (
    thread: EnvironmentThreadShell,
    direction: ThreadMoveDestination,
  ) => Promise<boolean>;
  readonly onRenameThread: (thread: EnvironmentThreadShell) => void;
  readonly onRegenerateThreadTitle: (thread: EnvironmentThreadShell) => Promise<boolean>;
  readonly onSelectPendingTask: (pendingTask: PendingNewTask) => void;
  readonly onDeletePendingTask: (pendingTask: PendingNewTask) => void;
  readonly onNewThreadOnBranch: (thread: EnvironmentThreadShell) => void;
  readonly onNewThreadInProject: (project: EnvironmentProject) => void;
}

const ESTIMATED_THREAD_LIST_ROW_HEIGHT = 72;

type HomeListItem = ThreadListRowItem | ThreadListShelfSpacerItem | HomeTilesItem | GroupCardItem;

const NO_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];
const NO_COLLAPSED_GROUPS: ReadonlySet<string> = new Set();
// Rows away from the viewport skip their swipe actions (see
// swipe-row-activation), so render further ahead: a fast fling then reaches
// rows that are already built instead of rows still being rebuilt.
const THREAD_LIST_DRAW_DISTANCE = 1_000;

interface ListScrollTarget {
  readonly index: number;
  readonly viewOffset: number;
}

const ANDROID_LIST_TOP_SPACER_HEIGHT = 16;

/** The row at the top of the list and how far it sits from the viewport's top edge. */
function createListScrollAnchor() {
  let anchor: { readonly key: string; readonly viewOffset: number } | null = null;
  return {
    record: (state: LegendListState | undefined) => {
      const row = state?.data[state.start] as { readonly key: string } | undefined;
      if (!state || !row) return;
      // Row positions exclude the list header (the spacer below); the scroll offset includes it.
      const top = state.positionAtIndex(state.start) + ANDROID_LIST_TOP_SPACER_HEIGHT;
      anchor = { key: row.key, viewOffset: top - state.scroll };
    },
    resolve: (rows: ReadonlyArray<{ readonly key: string }>): ListScrollTarget | undefined => {
      if (!anchor) return undefined;
      const key = anchor.key;
      const index = rows.findIndex((row) => row.key === key);
      return index < 0 ? undefined : { index, viewOffset: anchor.viewOffset };
    },
  };
}

function HomeTopContentSpacer() {
  return <View style={{ height: ANDROID_LIST_TOP_SPACER_HEIGHT }} />;
}

function HomeScrollView(props: ComponentProps<typeof ScrollView>) {
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  if (Platform.OS !== "ios") return <ScrollView {...props} />;

  // Register the scroll view explicitly; layout and header siblings hide it from UIKit.
  return (
    <ScrollViewMarker style={{ flex: 1 }}>
      <ScrollView
        {...props}
        // UIKit's scroll-edge material needs the scroll view's own surface color.
        className={cn(props.className, sidebarSurface ? "bg-drawer" : "bg-screen")}
      />
    </ScrollViewMarker>
  );
}

function renderHomeScrollView(props: ScrollViewProps) {
  // The list passes its content and ref in these props; keep the marker inside the real ScrollView.
  return <HomeScrollView {...props} />;
}

export function HomeScreen(props: HomeScreenProps) {
  const gt = useGT();
  const threadSwipes = useThreadSwipes();
  const m = useMessages();
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const { group } = props;
  // A group screen is a page of its own: the tab's search, filters and offset belong to Home.
  const tabControls = useWorkspaceTabControls();
  const workspace = group ? null : tabControls;
  const homeTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const threadsTab = group ? undefined : homeTab;
  const [scrollAnchor] = useState(createListScrollAnchor);
  const primaryColumn = use(NativePrimaryColumnContext);
  const sidebarSurface = usePaneRole() === "sidebar" && primaryColumn !== null;
  const rowLayout = useThreadRowLayout(sidebarSurface ? "sidebar" : "phone");
  const contentBackground = sidebarSurface ? "bg-drawer" : "bg-screen";
  const containerClassName = cn(
    "flex-1",
    Platform.OS === "android" ? "bg-header" : contentBackground,
  );
  const columnMetrics = useNativeColumnLayoutMetrics();
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const activeNewTask = useActiveNewTask();
  const sidebarRowThreadKey = useSidebarRowThreadKey(primaryColumn?.selectedThreadKey ?? null);
  const selectedThreadKey = activeNewTask ? null : sidebarRowThreadKey;
  // A task has no list row of its own, so the open thread itself, not its row, picks the row to open.
  const openThreadKey = activeNewTask ? null : (primaryColumn?.selectedThreadKey ?? null);
  const fullSwipeWidth = primaryColumn && columnMetrics ? columnMetrics.width - 20 : undefined;
  const queuedThreadKeys = useQueuedThreadKeys();
  const openItemRows = useAtomValue(openItemTargets.rows);
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const homeScrollGesture = useNativeGesture();
  const insets = useSafeAreaInsets();
  const contentTopInset = useContentTopInset();
  const emptyTopInset = useWorkspaceListEmptyTopInset();
  const floatingTabsEnabled = useAndroidFloatingTabs();
  const screenMetrics = useNativeLayoutMetrics();
  const contentSideInsets = usesNativeWorkspaceColumns
    ? (columnMetrics ?? screenMetrics)?.safeArea
    : undefined;
  // Wide Android lists need reading-width gutters to clear edges and camera cutouts.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const androidListGutter =
    Platform.OS === "android"
      ? deriveCenteredContentHorizontalPadding({
          viewportWidth: windowWidth,
          maxContentWidth: ANDROID_READING_MAX_WIDTH,
          minimumPadding: 0,
        })
      : 0;
  const listWidth =
    primaryColumn && columnMetrics ? columnMetrics.width : windowWidth - 2 * androidListGutter;
  const iosBottomClearance = Math.max(
    columnMetrics?.safeArea.bottom ?? insets.bottom,
    24,
    workspace?.bottomClearance ?? 0,
  );
  const searchEnvironmentIds =
    props.selectedEnvironmentId === null
      ? props.environments
          .filter((environment) => environment.connectionState === "connected")
          .map((environment) => environment.environmentId)
      : props.environments.some(
            (environment) =>
              environment.environmentId === props.selectedEnvironmentId &&
              environment.connectionState === "connected",
          )
        ? [props.selectedEnvironmentId]
        : [];
  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };

  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) {
      openSwipeableRef.current = null;
    }
  };

  const handleScrollBeginDrag = () => {
    openSwipeableRef.current?.close();
  };
  const openThreadPullRequests = useOpenThreadPullRequests();
  const handleOpenThreadPullRequests = (
    thread: EnvironmentThreadShell,
    pr: ThreadPrPresentation,
  ) => {
    openSwipeableRef.current?.close();
    openThreadPullRequests(thread, pr);
  };
  const listRef = useRef<LegendListRef>(null);
  const searchMode = threadsTab?.searchMode;
  const restoredOffset = threadsTab?.scrollOffset;
  useSearchScrollRestoration(searchMode, () => {
    if (restoredOffset === undefined) return;
    void listRef.current?.scrollToOffset({
      offset: restoredOffset - contentTopInset,
      animated: false,
    });
  });
  const swipeRowActivation = createSwipeRowActivation();
  const activateVisibleRows = (rows: ReadonlyArray<HomeListItem>) => {
    const state = listRef.current?.getState();
    if (state === undefined || !(state.end >= 0)) return;
    swipeRowActivation.activate(
      rows.slice(Math.max(0, state.start - 2), state.end + 3).map((row) => row.key),
    );
  };
  // Status-bar, accessibility and programmatic scrolls bypass the gate; activate visible rows after settling.
  const activationTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- clears the row activation timer on unmount
  useEffect(() => () => clearTimeout(activationTimerRef.current), []);
  const hasSearchQuery = props.searchQuery.trim().length > 0;
  const handleListScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    // A shrinking result list clamps the offset; keep the pre-search position for the list's remount.
    if (!hasSearchQuery) {
      const offset = Math.max(0, event.nativeEvent.contentOffset.y + contentTopInset);
      workspace?.recordScrollOffset("threads", offset);
      if (!group) homeScrollOffsets.record(view, offset);
      if (Platform.OS === "android") scrollAnchor.record(listRef.current?.getState());
    }
    clearTimeout(activationTimerRef.current);
    activationTimerRef.current = setTimeout(
      () => activateVisibleRows(listRef.current?.getState().data ?? []),
      200,
    );
  };
  const trackListTouches = (event: GestureResponderEvent, started: boolean) => {
    const { changedTouches, touches } = event.nativeEvent;
    swipeRowActivation.trackTouches(
      started ? changedTouches.map((touch) => String(touch.identifier)) : [],
      touches.map((touch) => String(touch.identifier)),
    );
  };
  const { swipeEnabled, scrollGateHandlers } = useSwipeableScrollGate({
    onScroll: handleListScroll,
    onScrollBeginDrag: handleScrollBeginDrag,
  });

  const { projects, selectedEnvironmentId, projectGroupingMode } = props;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode,
        },
        m,
      ),
    [projects, selectedEnvironmentId, projectGroupingMode, m],
  );
  const projectIconFallbacksByKey = useMemo(
    () => homeProjectIconFallbacksByKey(projectScopes),
    [projectScopes],
  );
  const projectByKey = (() => {
    const map = new Map<string, EnvironmentProject>();
    for (const project of props.projects) {
      map.set(scopedProjectKey(project.environmentId, project.id), project);
    }
    return map;
  })();

  const projectScopeKey = props.selectedProjectKey;
  // An archived project's filter reads as all projects, matching the filter menu.
  const scopedProjectGroup = findHomeProjectScope(
    pickableProjectGroups(projectScopes),
    projectScopeKey,
  );
  const projectTitleByProjectKey = useMemo(
    () =>
      new Map(
        projectScopes.flatMap((scope) =>
          scope.projectRefs.map(
            (projectRef) =>
              [
                scopedProjectKey(projectRef.environmentId, projectRef.projectId),
                scope.title,
              ] as const,
          ),
        ),
      ),
    [projectScopes],
  );
  const environmentLabelsById = useSavedEnvironmentLabels();
  const {
    search: threadSearch,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    environmentLabelById: searchEnvironmentLabelById,
  } = useThreadListSearchMatches({
    threads: props.threads,
    projects: props.projects,
    environmentLabelsById,
    environmentIds: searchEnvironmentIds,
    projectRefs: scopedProjectGroup?.projectRefs ?? null,
    query: props.searchQuery,
  });
  const handleSettleThread = props.onSettleThread;
  const handleSnoozeThread = props.onSnoozeThread;
  const handleUnsnoozeThread = props.onUnsnoozeThread;
  const handlePinThread = props.onPinThread;
  const handleMoveThread = props.onMoveThread;
  const handleUnpinThread = props.onUnpinThread;
  const handleRegenerateThreadTitle = props.onRegenerateThreadTitle;
  const handleRenameThread = props.onRenameThread;
  const handleDeleteThread = props.onDeleteThread;
  const handleUnsettleThread = props.onUnsettleThread;
  const [noticeClearance, setNoticeClearance] = useState(0);
  const [settledVisibleCount, setSettledVisibleCount] = useState(THREAD_LIST_SETTLED_INITIAL_COUNT);
  const settledResetKey = `${props.selectedEnvironmentId ?? "all"}:${projectScopeKey ?? "all"}:${props.searchQuery.trim()}`;
  const [lastSettledResetKey, setLastSettledResetKey] = useState(settledResetKey);
  if (lastSettledResetKey !== settledResetKey) {
    setLastSettledResetKey(settledResetKey);
    setSettledVisibleCount(THREAD_LIST_SETTLED_INITIAL_COUNT);
  }
  const showMoreSettled = () =>
    setSettledVisibleCount((count) => count + THREAD_LIST_SETTLED_PAGE_COUNT);
  const {
    loaded: shelfPreferencesLoaded,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    boringSidebarEnabled,
    collapsedProjectFolderKeys,
    toggledGroupKeys,
    toggleThreadGroup,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
    toggleProjectFolder,
  } = useThreadListShelfPreferences();
  const [readListedThreadGroups] = useState(createListedThreadGroupsCache);
  const listedThreadGroups = readListedThreadGroups(props.threads);
  const {
    projectFolders: listProjectFolders,
    scopeByKey: folderScopeByKey,
    preferredProjectKey: preferredFolderProjectKey,
    toggleShowAll: toggleProjectFolderShowAll,
    resolveNewThreadProject,
  } = useThreadListProjectFolders({
    enabled: boringSidebarEnabled,
    projectScopes,
    threads: props.threads,
    filterScope: scopedProjectGroup,
    collapsedKeys: collapsedProjectFolderKeys,
    selectedThreadKey,
  });
  // A group screen lists every open thread, so no closed shelf, folder or group may hide one.
  const projectFolders = group ? null : listProjectFolders;
  const now = useThreadListNow(props.threads);
  const listEnvironments = useAtomValue(threadListEnvironmentsAtom);
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    snoozePresetsByEnvironmentId,
    pinningEnvironmentIds,
    settlePolicyEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = listEnvironments;
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const { locale: snoozeMenuLocale, presetsByEnvironment: resolvedSnoozePresets } =
    useThreadListSnoozePresets(snoozePresetsByEnvironmentId, now);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const pendingOrder = usePendingThreadOrder();
  const {
    tasksByParentKey: delegatedTasksByParentKey,
    expandedKeys: expandedDelegatedTaskKeys,
    toggle: toggleDelegatedTasks,
  } = useDelegatedTaskExpansion(openThreadKey);
  const {
    layout: threadListLayout,
    items: threadListItems,
    contentOnlyThreadKeys,
    olderSettledShelf,
    olderSettledFailed,
  } = useThreadList({
    openItemRows,
    delegatedTasks: {
      tasksByParentKey: delegatedTasksByParentKey,
      expandedKeys: expandedDelegatedTaskKeys,
    },
    threads: props.threads,
    pendingTasks: props.pendingTasks,
    environmentId: props.selectedEnvironmentId,
    projectRefs: scopedProjectGroup === null ? null : scopedProjectGroup.projectRefs,
    searchQuery: props.searchQuery,
    searchMatches: threadSearchMatchByKey,
    projectTitleByKey: searchProjectTitleByKey,
    ...(searchEnvironmentLabelById === undefined
      ? {}
      : { environmentLabelById: searchEnvironmentLabelById }),
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinReorderEnvironmentIds,
    activeReorderEnvironmentIds,
    queuedThreadKeys,
    settledLimit: settledVisibleCount,
    now,
    pendingOrder,
    shelfPreferencesLoaded,
    workingShelfEnabled,
    workingShelfExpanded: group ? true : workingShelfExpanded,
    projectFolders,
    snoozedShelfExpanded: group ? false : snoozedShelfExpanded,
    settledShelfExpanded: group ? false : settledShelfExpanded,
    selectedThreadKey,
    toggledGroupKeys: group ? NO_COLLAPSED_GROUPS : toggledGroupKeys,
  });
  const homeView = useHomeView({
    // The tablet sidebar keeps its list. Project folders hide the groups, so no tile can show them.
    offersGroups: !sidebarSurface && !group && projectFolders === null,
    searching: hasSearchQuery,
    layout: threadListLayout,
  });
  // The sidebar and a group screen hold one list, whatever view the phone's Home shows.
  const phoneHome = !group && !sidebarSurface;
  const view = phoneHome ? (homeView.view ?? "threads") : "threads";
  const awaitsView = phoneHome && homeView.view === null;
  const shelfRequest = group ? null : homeView.shelfRequest;
  const showsTiles = view === "groups" && !hasSearchQuery;
  const rollup = useThreadGroupRollup({
    enabled: group !== undefined || showsTiles,
    threads: props.threads,
    layout: threadListLayout,
  });
  const groupContent = group && rollup ? threadGroupContent(rollup, group.id) : null;
  const [collapsedSectionIds, setCollapsedSectionIds] = useState(NO_COLLAPSED_GROUPS);
  const [expandedQuietCardIds, setExpandedQuietCardIds] = useState(NO_COLLAPSED_GROUPS);
  const currentGroupId = group ? (group.id ?? "") : null;
  const [lastGroupId, setLastGroupId] = useState(currentGroupId);
  if (lastGroupId !== currentGroupId) {
    setLastGroupId(currentGroupId);
    setCollapsedSectionIds(NO_COLLAPSED_GROUPS);
    setExpandedQuietCardIds(NO_COLLAPSED_GROUPS);
  }
  const toggleSection = ({ group: { id } }: ThreadListGroupHeading) =>
    setCollapsedSectionIds((current) =>
      current.has(id)
        ? new Set([...current].filter((other) => other !== id))
        : new Set([...current, id]),
    );
  const toggleQuietCard = (cardId: string) =>
    setExpandedQuietCardIds((current) =>
      current.has(cardId)
        ? new Set([...current].filter((other) => other !== cardId))
        : new Set([...current, cardId]),
    );
  const [readGroupScreenItems] = useState(createGroupScreenItemsCache);
  const tileColumns = homeTileColumns({ width: windowWidth, fontScale });
  const cardIndentStep = groupCardIndentStep({ width: listWidth, fontScale });
  const shownItems = useMemo<ReadonlyArray<Exclude<HomeListItem, ThreadListShelfSpacerItem>>>(
    () =>
      groupContent && rollup
        ? readGroupScreenItems({
            rows: threadListItems,
            content: groupContent,
            stateByThreadKey: rollup.stateByThreadKey,
            collapsedGroupIds: collapsedSectionIds,
            expandedQuietCardIds,
          })
        : showsTiles && rollup
          ? homeTileItems(threadListItems, rollup.tiles, tileColumns)
          : threadListItems,
    [
      groupContent,
      rollup,
      readGroupScreenItems,
      threadListItems,
      collapsedSectionIds,
      expandedQuietCardIds,
      showsTiles,
      tileColumns,
    ],
  );
  // Called as `props.onSelectThread(...)`, the compiler would cache this handler on the whole
  // props object, which is new on every render of Home's parent.
  const { onSelectThread, onNewThreadInProject, onOpenGroup } = props;
  const openGroup = (groupId: string | null) => onOpenGroup?.(groupId);
  // A row listed for a message match opens the thread at that message, by
  // tap or by shortcut.
  const selectThread = (thread: EnvironmentThreadShell) => {
    const key = threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id });
    const messageId = contentOnlyThreadKeys.has(key)
      ? threadSearchMatchByKey.get(key)?.messageId
      : undefined;
    if (messageId) {
      requestThreadMessageJump(scopedThreadKey(thread.environmentId, thread.id), messageId);
    }
    onSelectThread(thread);
  };
  // Selection is only in the list of threads.
  const canSelect = !group && (sidebarSurface || view === "threads");
  const visibleThreads = canSelect
    ? threadListItems.flatMap((item) => (item.type === "list-thread" ? [item.item.thread] : []))
    : [];
  const hasVisibleThreads = visibleThreads.length > 0;
  const { onHasSelectableThreadsChange } = props;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- mirrors filtered visible thread availability up to HomeRouteScreen's Android header filter menu
  useEffect(() => {
    onHasSelectableThreadsChange?.(hasVisibleThreads);
  }, [hasVisibleThreads, onHasSelectableThreadsChange]);
  const {
    selectionMode,
    selectedThreadKeys,
    startSelection,
    toggleSelection,
    cancelSelection,
    selectionBar,
  } = useThreadListSelection({
    selection: props.selection,
    onSelectionChange: props.onSelectionChange,
    visibleThreads,
    active: props.visible,
    now,
    listEnvironments,
    rowPermissionsByEnvironmentId,
    resolvedSnoozePresets,
    queuedThreadKeys,
    actions: props.bulkActions,
    onBeforeEnterSelection: () => openSwipeableRef.current?.close(),
  });
  const homeListItems: ReadonlyArray<HomeListItem> = insertThreadListShelfSpacer(shownItems);
  const hasAnyThreads =
    props.threads.some((thread) => thread.archivedAt === null) ||
    props.pendingTasks.length > 0 ||
    threadListLayout.settledCount > 0 ||
    (boringSidebarEnabled &&
      (props.projects.some((project) => project.pinnedAt != null && project.archivedAt == null) ||
        scopedProjectGroup !== null ||
        (threadListLayout.projectFolders?.length ?? 0) > 0));
  const listPaddingBottom = Math.max(
    noticeClearance,
    Platform.OS === "ios"
      ? iosBottomClearance
      : floatingTabsEnabled && workspace
        ? workspace.bottomClearance
        : Math.max(insets.bottom, 16),
  );
  const listMounted =
    !awaitsView &&
    (hasAnyThreads || group !== undefined) &&
    (Platform.OS !== "android" || shownItems.length > 0);
  // Android unmounts the list for an empty search. A remount measures rows afresh, so a pixel
  // offset drifts; anchor on the row that was at the top when returning to the unfiltered list.
  const [lastListMounted, setLastListMounted] = useState(listMounted);
  const [remountScrollIndex, setRemountScrollIndex] = useState<ListScrollTarget | undefined>();
  if (lastListMounted !== listMounted) {
    setLastListMounted(listMounted);
    setRemountScrollIndex(
      listMounted && Platform.OS === "android" && !hasSearchQuery
        ? scrollAnchor.resolve(homeListItems)
        : undefined,
    );
  }
  // Each view is a list of its own. A shelf request opens the list at the heading of that shelf.
  const listKey = `${view}:${shelfRequest?.id ?? 0}`;
  const [lastListKey, setLastListKey] = useState(listKey);
  const [initialScrollOffset, setInitialScrollOffset] = useState(() =>
    group ? 0 : homeScrollOffsets.get(view),
  );
  if (lastListKey !== listKey) {
    setLastListKey(listKey);
    const shelfKey = shelfRequest && `list-${shelfRequest.shelf}-shelf`;
    const index = homeListItems.findIndex((item) => item.key === shelfKey);
    setRemountScrollIndex(index < 0 ? undefined : { index, viewOffset: 0 });
    setInitialScrollOffset(homeScrollOffsets.get(view));
  }
  useTabScrollOffset(view, workspace?.recordScrollOffset ?? null);
  const shelfAnchor = useThreadListShelfAnchor({
    listRef,
    listMounted,
    estimatedItemSize: ESTIMATED_THREAD_LIST_ROW_HEIGHT,
    nativeTopInset: Platform.OS === "ios" ? contentTopInset : 0,
    paddingBottom: listPaddingBottom,
    hasShelves: homeListItems !== shownItems,
  });
  const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
    homeListItems,
    props.visible &&
      !hasSearchQuery &&
      !showsTiles &&
      (searchMode === undefined || searchMode === "resting") &&
      pendingOrder === null &&
      activeNewTask === null &&
      shelfPreferencesLoaded,
    props.selectedEnvironmentId,
    group ? `group:${group.id ?? ""}` : (scopedProjectGroup?.key ?? null),
    () => listRef.current?.getState(),
  );
  useThreadJumpShortcuts(
    group
      ? shownItems.flatMap((item) =>
          item.type === "group-card-thread" ? [item.row] : isThreadListRowItem(item) ? [item] : [],
        )
      : threadListItems,
    selectThread,
    props.onSelectPendingTask,
  );
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- reads the list's visible range after commit to enable swipe gestures on those rows
  useEffect(() => {
    if (swipeEnabled) activateVisibleRows(homeListItems);
  }, [activateVisibleRows, homeListItems, swipeEnabled]);

  const homeItemsAreEqual = (previous: HomeListItem, item: HomeListItem): boolean => {
    if (previous.type === "list-shelf-spacer" && item.type === "list-shelf-spacer") {
      return true;
    }
    if (previous.type === "home-tiles" && item.type === "home-tiles") {
      return homeTilesItemsAreEqual(previous, item);
    }
    if (isGroupCardItem(previous) && isGroupCardItem(item)) {
      return groupCardItemsAreEqual(previous, item);
    }
    if (isThreadListRowItem(previous) && isThreadListRowItem(item)) {
      return threadListRowsAreEqual(previous, item);
    }
    return false;
  };

  const canEditGroup = (heading: ThreadListGroupHeading) =>
    heading.environmentIds.every(
      (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread === true,
    );

  const renderItem = ({ item }: { readonly item: HomeListItem }) => {
    if (item.type === "list-shelf-spacer") {
      return <ThreadListShelfSpacer store={shelfAnchor.store} />;
    }
    if (item.type === "home-tiles") {
      return <ThreadGroupTiles item={item} onOpen={openGroup} />;
    }
    if (item.type === "group-card-header") {
      return (
        <GroupCardHeader
          item={item}
          canEdit={canEditGroup(item.heading)}
          indentStep={cardIndentStep}
          onToggle={toggleSection}
        />
      );
    }
    if (item.type === "group-card-part-header") {
      return <GroupCardPartHeader item={item} indentStep={cardIndentStep} />;
    }
    if (item.type === "group-card-quiet-toggle") {
      return (
        <GroupCardQuietToggle item={item} indentStep={cardIndentStep} onToggle={toggleQuietCard} />
      );
    }
    if (item.type === "group-card-end") {
      return <GroupCardEnd item={item} indentStep={cardIndentStep} />;
    }
    if (item.type === "group-card-delegated-task") {
      return (
        <GroupCardRowShell rail={item.rail} indentStep={cardIndentStep}>
          <ThreadListDelegatedTaskRow
            item={item.row.item}
            depth={item.row.depth}
            subTasks={item.row.subTasks}
            selected={item.row.item.threadKey === openThreadKey}
            pane="screen"
            inGroupCard
            showTrailingDivider={false}
            onOpen={selectThread}
            onToggleSubTasks={toggleDelegatedTasks}
          />
        </GroupCardRowShell>
      );
    }
    if (item.type === "list-pending") {
      const pendingScopeKey = scopedProjectKey(
        item.pendingTask.environmentId,
        item.pendingTask.projectId,
      );
      return (
        <ThreadListPendingRow
          pane={sidebarSurface ? "sidebar" : "screen"}
          pendingTask={item.pendingTask}
          rowLayout={rowLayout}
          selected={
            activeNewTask?.pendingKey === item.pendingTask.key ||
            (item.pendingTask.kind === "pending" &&
              scopedThreadKey(item.pendingTask.environmentId, item.pendingTask.message.threadId) ===
                selectedThreadKey)
          }
          project={projectByKey.get(pendingScopeKey) ?? null}
          projectIconFallbacks={projectIconFallbacksByKey.get(pendingScopeKey)}
          environmentLabel={
            environmentLabelsById.size > 1
              ? (environmentLabelsById.get(item.pendingTask.environmentId) ?? null)
              : null
          }
          environmentMachine={machineByEnvironmentId.get(item.pendingTask.environmentId)}
          showPendingDivider={item.showPendingDivider}
          showTrailingDivider={item.showTrailingDivider}
          onSelectPendingTask={props.onSelectPendingTask}
          onDeletePendingTask={props.onDeletePendingTask}
          fullSwipeWidth={fullSwipeWidth}
          onSwipeableClose={handleSwipeableClose}
          onSwipeableWillOpen={handleSwipeableWillOpen}
          simultaneousSwipeGesture={homeScrollGesture}
          activationKey={item.key}
        />
      );
    }
    if (item.type === "list-group") {
      return (
        <ThreadListGroupHeader
          heading={item.heading}
          sharedWakeLabelText={item.sharedWakeLabelText}
          canEdit={canEditGroup(item.heading)}
          onToggle={group ? toggleSection : toggleThreadGroup}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-project-folder" || item.type === "list-project-folder-more") {
      return renderThreadListProjectFolderRow({
        item,
        scopeByKey: folderScopeByKey,
        resolveNewThreadProject: (scope) =>
          resolveNewThreadProject(
            scope,
            (id) => rowPermissionsByEnvironmentId.get(id)?.canOperateThread ?? false,
          ),
        onNewThreadInProject,
        onToggle: toggleProjectFolder,
        onToggleShowAll: toggleProjectFolderShowAll,
        pane: sidebarSurface ? "sidebar" : "screen",
      });
    }
    if (item.type === "list-working-shelf") {
      return (
        <ThreadListWorkingShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleWorkingShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-snoozed-shelf") {
      return (
        <ThreadListSnoozedShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSnoozedShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-settled-shelf") {
      return (
        <ThreadListSettledShelfHeader
          count={item.count}
          disabled={item.disabled}
          expanded={item.expanded}
          onToggle={toggleSettledShelf}
          pane={sidebarSurface ? "sidebar" : "screen"}
        />
      );
    }
    if (item.type === "list-delegated-task") {
      return (
        <ThreadListDelegatedTaskRow
          item={item.item}
          depth={item.depth}
          subTasks={item.subTasks}
          selected={item.item.threadKey === openThreadKey}
          pane={sidebarSurface ? "sidebar" : "screen"}
          showTrailingDivider={item.showTrailingDivider}
          onOpen={selectThread}
          onToggleSubTasks={toggleDelegatedTasks}
        />
      );
    }
    const groupCardItem = item.type === "group-card-thread" ? item : null;
    const threadRowItem = item.type === "group-card-thread" ? item.row : item;
    const thread = threadRowItem.item.thread;
    const threadKey = scopedThreadKey(thread.environmentId, thread.id);
    const rowPermissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    const rowPaneWidth = groupCardItem
      ? groupCardInnerWidth(listWidth, groupCardItem.rail.depth, cardIndentStep)
      : listWidth;
    const threadRowElement = (
      <ThreadListRow
        delegatedTasks={threadRowItem.delegatedTasks}
        onToggleDelegatedTasks={toggleDelegatedTasks}
        threadSwipes={threadSwipes}
        rowLayout={rowLayout}
        pane={sidebarSurface ? "sidebar" : "screen"}
        paneWidth={rowPaneWidth}
        groupCardPart={groupCardItem?.part}
        groupCardState={groupCardItem?.state}
        groupCardHideMachine={groupCardItem?.hideMachine}
        selected={threadKey === selectedThreadKey}
        selectionMode={selectionMode}
        multiSelected={selectedThreadKeys.has(threadKey)}
        onStartMultiSelect={canSelect ? startSelection : undefined}
        onToggleMultiSelect={toggleSelection}
        fullSwipeWidth={groupCardItem ? rowPaneWidth : fullSwipeWidth}
        onNewThreadOnBranch={props.onNewThreadOnBranch}
        thread={thread}
        variant={threadRowItem.item.variant}
        outline={threadRowItem.item.outline}
        groupEnd={threadRowItem.item.groupEnd}
        groupActive={threadRowItem.item.groupActive}
        coordination={threadRowItem.item.coordination}
        canGroupThreads={rowPermissions.canGroupThreads}
        threadGroups={listedThreadGroups}
        hasQueuedMessages={threadRowItem.hasQueuedMessages}
        snoozed={threadRowItem.item.snoozed}
        pinned={threadRowItem.item.pinned}
        wokeAt={threadRowItem.item.wokeAt}
        snoozePresetMinute={threadRowItem.snoozePresetMinute}
        resolvedSnoozePresets={
          threadRowItem.snoozePresetMinute === undefined
            ? undefined
            : resolvedSnoozePresets.get(thread.environmentId)
        }
        snoozeWakeLabelText={threadRowItem.snoozeWakeLabelText}
        timeLabel={threadRowItem.timeLabel}
        showTrailingDivider={threadRowItem.showTrailingDivider}
        project={projectByKey.get(scopedProjectKey(thread.environmentId, thread.projectId)) ?? null}
        projectIconFallbacks={projectIconFallbacksByKey.get(
          scopedProjectKey(thread.environmentId, thread.projectId),
        )}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={
          environmentLabelsById.size > 1
            ? (environmentLabelsById.get(thread.environmentId) ?? null)
            : null
        }
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        searchMatch={
          // Only rows listed for their messages show one and open at it.
          contentOnlyThreadKeys.has(
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
          )
            ? threadSearchMatchByKey.get(
                threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
              )
            : undefined
        }
        searchQuery={threadSearch.query}
        onSelectThread={selectThread}
        onOpenThreadPullRequests={handleOpenThreadPullRequests}
        onDeleteThread={handleDeleteThread}
        onArchiveThread={props.onArchiveThread}
        onRenameThread={handleRenameThread}
        onRegenerateThreadTitle={handleRegenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        canOperateThread={rowPermissions.canOperateThread}
        triageOnly={rowPermissions.triageOnly}
        canMoveThreads={rowPermissions.canMoveThreads}
        settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
        onSettleThread={handleSettleThread}
        snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        settlePolicySupported={settlePolicyEnvironmentIds.has(thread.environmentId)}
        reorderSupported={threadRowItem.reorderSupported}
        canMoveUp={threadRowItem.canMoveUp}
        canMoveDown={threadRowItem.canMoveDown}
        onSnoozeThread={handleSnoozeThread}
        onUnsnoozeThread={handleUnsnoozeThread}
        onUnsettleThread={handleUnsettleThread}
        onPinThread={handlePinThread}
        onUnpinThread={handleUnpinThread}
        onMoveThread={handleMoveThread}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        simultaneousSwipeGesture={homeScrollGesture}
        activationKey={threadRowItem.key}
      />
    );
    return groupCardItem ? (
      <GroupCardRowShell
        rail={groupCardItem.rail}
        indentStep={cardIndentStep}
        isCardTop={groupCardItem.isCardTop}
      >
        {threadRowElement}
      </GroupCardRowShell>
    ) : (
      threadRowElement
    );
  };
  const keyExtractor = (item: HomeListItem) => item.key;

  // extraData changes invalidate every visible row; put reorder support and the minute clock on items to limit updates.
  const extraData = {
    canSelect,
    listedThreadGroups,
    snoozeMenuLocale,
    activeNewTask,
    projectByKey,
    projectIconFallbacksByKey,
    projectTitleByProjectKey: projectTitleByProjectKey,
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    pinningEnvironmentIds,
    settlePolicyEnvironmentIds,
    titleRegenerationEnvironmentIds,
    snoozePresetsByEnvironmentId,
    rowPermissionsByEnvironmentId,
    environmentLabelsById,
    searchQuery: props.searchQuery,
    selectedThreadKey,
    openThreadKey,
    selectionMode,
    selectedThreadKeys,
    preferredFolderProjectKey,
    folderScopeByKey,
    threadSearchMatchByKey,
    rowLayout,
    threadSwipes,
    groupCardIndentStep: group ? cardIndentStep : 0,
    groupCardListWidth: group ? listWidth : 0,
  };

  // A hidden list gets no layout, so it never reports its rows as laid out.
  const hasRowsToLayOut = props.visible && hasAnyThreads && shownItems.length > 0;
  // Until the sidebar column measures itself, Home lays out with the screen's insets (the unfolded
  // Duo's bar edge), then jumps. The column reports presented only after that, so check the tab.
  const awaitsColumnInsets =
    sidebarSurface && tabActive && usesNativeWorkspaceColumns && columnMetrics === null;
  const holdsLaunchSplash = hasRowsToLayOut || awaitsColumnInsets;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- holds the native launch splash, which is outside React, until the rows are gone or this list unmounts; a layout effect runs before the splash hides in this commit
  useLayoutEffect(() => {
    return holdsLaunchSplash ? holdLaunchSplashForHomeRows() : undefined;
  }, [holdsLaunchSplash]);
  const selectedEnvironmentLabel =
    props.selectedEnvironmentId === null
      ? null
      : (environmentLabelsById.get(props.selectedEnvironmentId) ?? "this environment");
  const discovering = useAtomValue(
    relayEnvironmentDiscovery.stateValueAtom,
    (state) => !props.catalogState.hasConnections && state.refreshing,
  );
  const emptyState = deriveHomeEmptyState(
    discovering ? { ...props.catalogState, isLoadingConnections: true } : props.catalogState,
    props.projects.length,
    m,
  );
  const bottomNotice = (
    <ThreadUndoNotice
      visible={props.visible}
      onOpenThread={props.onOpenThread}
      onClearanceChange={setNoticeClearance}
      selectionBar={selectionBar}
    />
  );

  const recentSearchesOverlay = (
    <RecentSearchList
      active={Boolean(props.searchActive) && !hasSearchQuery}
      onSelect={props.onSearchQueryChange}
      surface={sidebarSurface ? "drawer" : "screen"}
      contentInsetAdjustmentBehavior="never"
      contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
      contentContainerStyle={{
        paddingTop: 8,
        paddingBottom: listPaddingBottom,
        paddingLeft: contentSideInsets?.left ?? 0,
        paddingRight: contentSideInsets?.right ?? 0,
      }}
    />
  );

  const groupHeader =
    group && groupContent ? (
      <GroupScreenHeader
        groupId={group.id}
        content={groupContent}
        canEdit={canEditGroup}
        onBack={group.onBack}
      />
    ) : null;

  // The launch splash covers this. The list mounts once, in the view that the user left.
  if (awaitsView) return <View className={containerClassName} />;
  const botRows =
    props.visible && !group && !props.searchActive && !hasSearchQuery && !selectionMode
      ? props.environments
          .filter(
            (e) => !props.selectedEnvironmentId || e.environmentId === props.selectedEnvironmentId,
          )
          .map((e) => (
            <BotRow key={e.environmentId} environmentId={e.environmentId} label={e.label} />
          ))
      : null;
  if (!hasAnyThreads && !group) {
    return (
      <View className={containerClassName}>
        <ScreenContent surface={sidebarSurface ? "drawer" : "screen"}>
          <View className="flex-1">
            <HomeEmpty
              entries={botRows}
              state={emptyState}
              hasConnections={props.catalogState.hasConnections}
              showsQueueControls={workspace !== null}
              className={Platform.OS === "android" ? undefined : contentBackground}
              insets={{
                top: emptyTopInset,
                bottom: Platform.OS === "ios" ? iosBottomClearance : Math.max(insets.bottom, 24),
                left: contentSideInsets?.left ?? 0,
                right: contentSideInsets?.right ?? 0,
              }}
              onAddConnection={props.onAddConnection}
            />
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  const topSpacer = Platform.OS === "ios" ? undefined : <HomeTopContentSpacer />;

  const overviewProps = {
    sections: threadListLayout.workspaceSections,
    onOpen: onSelectThread,
    onCreate: props.onStartNewTask,
  };
  const listHeader = (
    <>
      {topSpacer}
      {botRows}
      {sidebarSurface ? <QuotaNotices placement="sidebar" /> : null}
      {Platform.OS === "ios" && workspace ? (
        <ThreadListFilters
          gutter={sidebarSurface ? 8 : 0}
          environments={props.environments}
          projects={pickableProjectGroups(
            sortHomeProjectScopes({
              scopes: projectScopes,
              threads: props.threads,
              pendingTasks: [],
              projectSortOrder: "updated_at",
            }),
          ).map((scope) => ({
            key: scope.key,
            label: scope.title,
          }))}
          selectedEnvironmentId={props.selectedEnvironmentId}
          selectedProjectKey={props.selectedProjectKey}
          onEnvironmentChange={props.onEnvironmentChange}
          onProjectChange={props.onProjectChange}
          selectionActive={selectionMode}
          onToggleSelectionMode={
            visibleThreads.length > 0 || selectionMode
              ? () => (selectionMode ? cancelSelection() : startSelection())
              : undefined
          }
        />
      ) : null}
      {group || props.searchActive || hasSearchQuery || selectionMode ? null : sidebarSurface ? (
        <SidebarWorkspaceOverview {...overviewProps} />
      ) : (
        <WorkspaceOverview
          {...overviewProps}
          view={view}
          showsGroups={homeView.showsGroups}
          needsYou={rollup?.needsYou ?? NO_THREADS}
          onSelectView={homeView.select}
        />
      )}
    </>
  );

  const lastLine = group ? (
    <ParkedThreadsLine
      settled={groupContent?.settled ?? 0}
      snoozed={groupContent?.snoozed ?? 0}
      moreSettled={threadListLayout.settledCount > threadListLayout.parkedThreads.settled.length}
      onOpen={group.onOpenShelf}
    />
  ) : sidebarSurface || props.searchActive || hasSearchQuery || selectionMode ? null : (
    <HomeUpdatesLine
      sections={threadListLayout.workspaceSections}
      onOpen={onSelectThread}
      onExpanded={() =>
        // The opened rows need a layout pass before the end of the list includes them.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => void listRef.current?.scrollToEnd({ animated: true })),
        )
      }
    />
  );

  const listEmpty = group ? (
    <EmptyState
      title={gt`No open threads`}
      detail={gt`Settled and snoozed threads stay in Threads.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : hasSearchQuery && threadSearch.isPending ? (
    <EmptyState
      title={gt`Searching thread messages…`}
      detail={gt`Looking for "${{ query: props.searchQuery }}" in messages.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : hasSearchQuery && threadSearch.failed ? (
    <EmptyState
      title={gt`Search failed`}
      detail={gt`Couldn't search messages for "${{ query: props.searchQuery }}". Change the search to try again.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : hasSearchQuery ? (
    <EmptyState
      title={gt`No results`}
      detail={gt`No threads matching "${{ query: props.searchQuery }}".`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : scopedProjectGroup !== null ? (
    <EmptyState
      title={gt`No threads in ${{ name: scopedProjectGroup.title }}`}
      detail={gt`Choose another project or create a new task.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : selectedEnvironmentLabel ? (
    <EmptyState
      title={gt`No threads in ${{ name: selectedEnvironmentLabel }}`}
      detail={gt`Choose another environment or create a new task.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  ) : (
    <EmptyState
      title={gt`No threads yet`}
      detail={gt`Create a task to start a new coding session.`}
      variant={Platform.OS === "android" ? "plain" : undefined}
    />
  );

  if (Platform.OS === "android" && shownItems.length === 0) {
    return (
      <View className={containerClassName}>
        {groupHeader}
        <ScreenContent surface="screen">
          <View className="flex-1">
            <View
              className="flex-1 items-center justify-center px-4"
              style={{ paddingBottom: insets.bottom }}
            >
              {botRows}
              {listEmpty}
              {lastLine}
            </View>
            {recentSearchesOverlay}
          </View>
        </ScreenContent>
        {bottomNotice}
      </View>
    );
  }

  return (
    <View className={containerClassName}>
      {groupHeader}
      <ScreenContent surface="screen">
        <View
          ref={bindContainer}
          className={cn("flex-1", Platform.OS !== "android" && contentBackground)}
        >
          <SwipeableScrollGateProvider enabled={swipeEnabled} activation={swipeRowActivation}>
            <GestureDetector gesture={homeScrollGesture}>
              <AnimatedLegendList
                key={listKey}
                itemLayoutAnimation={THREAD_LIST_ROW_LAYOUT}
                ref={listRef}
                onLayout={shelfAnchor.sync}
                onLoad={() => {
                  settleLaunchSplashHomeRows();
                  shelfAnchor.sync();
                  activateVisibleRows(homeListItems);
                }}
                onTouchStart={(event) => trackListTouches(event, true)}
                onTouchEnd={(event) => trackListTouches(event, false)}
                onTouchCancel={(event) => trackListTouches(event, false)}
                renderScrollComponent={Platform.OS === "ios" ? renderHomeScrollView : undefined}
                data={homeListItems}
                renderItem={renderItem}
                keyExtractor={keyExtractor}
                getItemType={(item) =>
                  item.type === "list-thread" ? `list-thread:${item.item.variant}` : item.type
                }
                itemsAreEqual={homeItemsAreEqual}
                estimatedItemSize={ESTIMATED_THREAD_LIST_ROW_HEIGHT}
                drawDistance={THREAD_LIST_DRAW_DISTANCE}
                maintainVisibleContentPosition={maintainVisibleContentPosition}
                recycleItems
                extraData={extraData}
                ListHeaderComponent={listHeader}
                // Lifted above the rows so an iOS filter menu's dismissal morph is not covered.
                ListHeaderComponentStyle={{ zIndex: 1 }}
                ListFooterComponent={
                  <>
                    {listsOpenSettledShelf(shownItems) &&
                    threadListLayout.hiddenSettledCount > 0 ? (
                      <ThreadListShowMoreRow
                        pane={sidebarSurface ? "sidebar" : "screen"}
                        hiddenCount={threadListLayout.hiddenSettledCount}
                        {...(olderSettledShelf.loading
                          ? { state: "loading" as const }
                          : olderSettledFailed
                            ? { state: "failed" as const }
                            : {})}
                        onPress={() =>
                          showMoreOlderSettled(
                            olderSettledShelf,
                            olderSettledFailed,
                            showMoreSettled,
                          )
                        }
                      />
                    ) : null}
                    {lastLine}
                  </>
                }
                ListEmptyComponent={listEmpty}
                style={{ flex: 1 }}
                automaticallyAdjustsScrollIndicatorInsets={Platform.OS === "ios"}
                contentInsetAdjustmentBehavior="never"
                contentInset={Platform.OS === "ios" ? { top: contentTopInset } : undefined}
                initialScrollIndex={remountScrollIndex}
                initialScrollOffset={
                  remountScrollIndex === undefined && initialScrollOffset > 0
                    ? initialScrollOffset - contentTopInset
                    : undefined
                }
                showsVerticalScrollIndicator={false}
                keyboardDismissMode="on-drag"
                keyboardShouldPersistTaps="handled"
                {...scrollGateHandlers}
                scrollEventThrottle={16}
                contentContainerStyle={{
                  paddingLeft:
                    (contentSideInsets?.left ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingRight:
                    (contentSideInsets?.right ?? 0) + (sidebarSurface ? 8 : 0) + androidListGutter,
                  paddingBottom: listPaddingBottom,
                }}
              />
            </GestureDetector>
          </SwipeableScrollGateProvider>
          {recentSearchesOverlay}
        </View>
      </ScreenContent>
      {bottomNotice}
    </View>
  );
}
