import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useMessages } from "gt-react-native";
import { use, useMemo } from "react";

import { uuidv4 } from "../../lib/uuid";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useProjects } from "../../state/entities";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  useThreadListOnScreen,
} from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import { useAdaptiveWorkspaceLayout } from "../layout/AdaptiveWorkspaceLayout";
import { openSettings } from "../settings/settings-navigation";
import { homeListFilterEnvironments } from "./home-list-filter-menu";
import { useHomeListOptions } from "./home-list-options";
import { useAtomValueWhileVisible } from "./home-route-visibility";
import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "./homeThreadList";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useThreadListActions } from "./useThreadListActions";

type ThreadParams = ReactNavigation.RootParamList["Thread"];

/**
 * What Home and a group screen share: the threads, the filters and the row actions. `listProps`
 * goes to `HomeScreen` as it is.
 */
export function useHomeThreadList(input: {
  /** Whether the list is on screen. A covered list stops its rebuilds. */
  readonly visible: boolean;
  readonly searching: boolean;
  /** A page of its own, not the list column of a split view. */
  readonly onOwnPage: boolean;
  readonly openThread: (params: ThreadParams) => void;
}) {
  const { visible, searching, openThread } = input;
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, startNewTask } = useAdaptiveWorkspaceLayout();
  const projects = useProjects();
  useThreadListOnScreen(
    visible &&
      !searching &&
      (input.onOwnPage || !layout.usesSplitView || Boolean(nativePrimaryColumn)),
  );
  const threads = useLaunchingThreads(
    useAtomValueWhileVisible(
      searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
      visible,
    ),
  );
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const navigation = useNavigation();
  const firstConnection = !catalogState.isLoadingConnections && !catalogState.hasConnections;
  const addConnection = () => {
    if (firstConnection) navigation.navigate("ConnectionsNew", { mode: "direct", entry: "home" });
    else openSettings(navigation, "SettingsEnvironmentNew");
  };
  const threadListActions = useThreadListActions();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    setThreadSettlePolicy,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    unsettleThread,
  } = threadListActions;
  const pendingTasks = usePendingNewTasks();
  const { openPendingTask, confirmDeletePendingTask } = usePendingTaskListActions(openThread);
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments, machines);
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = listOptions.selectedEnvironmentId;
  const projectScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
        },
        m,
      ),
    [listOptions.projectGroupingMode, projects, selectedEnvironmentId, m],
  );
  const selectedProjectKey =
    resolveHomeProjectFilterScope(projectScopes, projects, listOptions)?.key ?? null;

  const listProps = {
    bulkActions: threadListActions,
    catalogState,
    environments,
    onAddConnection: addConnection,
    onArchiveThread: archiveThread,
    onDeleteThread: confirmDeleteThread,
    onSettleThread: settleThread,
    onSnoozeThread: snoozeThread,
    onUnsnoozeThread: unsnoozeThread,
    onUnsettleThread: unsettleThread,
    onPinThread: pinThread,
    onUnpinThread: unpinThread,
    onSetThreadSettlePolicy: setThreadSettlePolicy,
    onMoveThread: moveThread,
    onRenameThread: renameThread,
    onRegenerateThreadTitle: regenerateThreadTitle,
    onEnvironmentChange: setSelectedEnvironmentId,
    onProjectChange: setSelectedProjectKey,
    onOpenThread: openThread,
    onSelectThread: (thread: EnvironmentThreadShell) =>
      openThread({
        environmentId: String(thread.environmentId),
        threadId: String(thread.id),
      }),
    onSelectPendingTask: openPendingTask,
    onDeletePendingTask: confirmDeletePendingTask,
    onNewThreadOnBranch: (thread: EnvironmentThreadShell) =>
      openThread({
        draft: {
          requestId: uuidv4(),
          environmentId: String(thread.environmentId),
          projectId: String(thread.projectId),
          branch: thread.branch,
          worktreePath: thread.worktreePath,
        },
      }),
    onNewThreadInProject: (project: (typeof projects)[number]) =>
      openThread({
        draft: {
          requestId: uuidv4(),
          environmentId: String(project.environmentId),
          projectId: String(project.id),
          title: project.title,
        },
      }),
    onStartNewTask: startNewTask,
    pendingTasks,
    projectGroupingMode: listOptions.projectGroupingMode,
    projects,
    projectSortOrder: listOptions.projectSortOrder,
    selectedEnvironmentId,
    selectedProjectKey,
    threads,
    visible,
  };
  return { listProps, projectScopes, firstConnection, addConnection };
}
