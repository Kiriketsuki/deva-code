import { use } from "react";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useNavigation } from "@react-navigation/native";
import { useMemo, useState } from "react";
import { Platform } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import { pickableProjectGroups } from "@deva/client-runtime/state/project-grouping";
import {
  enterThreadSelection,
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@deva/client-runtime/state/thread-selection";
import { useRememberThreadSearch } from "./useThreadSearchHistory";

import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { HomeScreen } from "./HomeScreen";
import { runWhenHomeCovered, useHomeRouteVisible } from "./home-route-visibility";
import { sortHomeProjectScopes } from "./homeThreadList";
import { useHomeThreadList } from "./useHomeThreadList";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { buildHomeListFilterMenuItems } from "./home-list-filter-menu";

export function HomeRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const navigation = useNavigation();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [androidSearchActive, setAndroidSearchActive] = useState(false);
  const searchQuery =
    Platform.OS === "android" ? primarySidebarSearchQuery : (threadsTab?.query ?? localSearchQuery);
  const searchActive =
    Platform.OS === "android" ? androidSearchActive : threadsTab?.searchMode === "active";
  // From the query, not its setters, which the native search bar and recents bypass. Results
  // read live rows, so the held list is off screen and catches up meanwhile.
  const searching = searchQuery.trim().length > 0;
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabControls();
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [hasSelectableThreads, setHasSelectableThreads] = useState(false);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: "threads" });
    else setLocalSearchQuery(query);
  };
  const rememberQuery = useRememberThreadSearch();
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    rememberQuery(searchQuery);
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch("threads"));
    selectDetail({ name: "Thread", params });
  };
  const { listProps, projectScopes, firstConnection, addConnection } = useHomeThreadList({
    visible,
    searching,
    onOwnPage: false,
    openThread: selectThreadRoute,
  });
  const { threads, environments, selectedEnvironmentId, selectedProjectKey } = listProps;
  const projectFilterOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: projectScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({
        key: scope.key,
        label: scope.title,
      })),
    [projectScopes, threads],
  );
  const selectionResetKey = `${selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${searchQuery.trim()}`;
  const [lastSelectionResetKey, setLastSelectionResetKey] = useState(selectionResetKey);
  const resetSelection = lastSelectionResetKey !== selectionResetKey;
  if (resetSelection) {
    setLastSelectionResetKey(selectionResetKey);
  }
  const effectiveSelection =
    (resetSelection || !visible) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <WorkspaceListEmptyDetail
        onAddConnection={firstConnection ? addConnection : undefined}
        onStartNewTask={startNewTask}
      />
    );
  }

  return (
    <>
      <WorkspaceListHeader
        accessibilityLabel={gt`Deva Code, Threads`}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          onActiveChange: setAndroidSearchActive,
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search threads`,
        }}
        filter={{
          customized: selectedEnvironmentId !== null || selectedProjectKey !== null,
          items: buildHomeListFilterMenuItems(
            {
              environments,
              projects: projectFilterOptions,
              selectedEnvironmentId,
              selectedProjectKey,
              onEnvironmentChange: listProps.onEnvironmentChange,
              onProjectChange: listProps.onProjectChange,
              ...(hasSelectableThreads && !effectiveSelection.active
                ? { onSelectThreads: () => setSelection(enterThreadSelection()) }
                : {}),
            },
            m,
          ),
        }}
      />

      <HomeScreen
        {...listProps}
        onOpenGroup={(groupId) =>
          navigation.navigate("HomeGroup", groupId === null ? undefined : { groupId })
        }
        onOpenSettings={() => selectTab("settings")}
        onSearchQueryChange={setSearchQuery}
        onSelectionChange={setSelection}
        onHasSelectableThreadsChange={setHasSelectableThreads}
        searchActive={searchActive}
        searchQuery={searchQuery}
        selection={effectiveSelection}
      />
    </>
  );
}
