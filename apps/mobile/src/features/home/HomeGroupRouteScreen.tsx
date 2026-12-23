import { IDLE_THREAD_SELECTION } from "@deva/client-runtime/state/thread-selection";
import { useAtomSet } from "@effect/atom-react";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";

import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { homeShelfRequestAtom, type ParkedShelf } from "./home-view";
import { HomeScreen } from "./HomeScreen";
import { useHomeThreadList } from "./useHomeThreadList";

const ignore = () => {};

/** The threads of one top-level group, or the threads with no group when the link has no id. */
export function HomeGroupRouteScreen({
  route,
}: StaticScreenProps<{ readonly groupId?: string } | undefined>) {
  const groupId = route.params?.groupId ?? null;
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  // A covered list stops its rebuilds, as Home does.
  const visible = useIsFocused();
  const requestShelf = useAtomSet(homeShelfRequestAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const { listProps } = useHomeThreadList({
    visible,
    searching: false,
    onOwnPage: true,
    openThread: (params) => selectDetail({ name: "Thread", params }),
  });
  const openShelf = (shelf: ParkedShelf) => {
    void savePreferences(
      shelf === "settled"
        ? { threadListSettledShelfExpanded: true }
        : { threadListSnoozedShelfExpanded: true },
    );
    requestShelf((previous) => ({ id: (previous?.id ?? 0) + 1, shelf }));
    navigation.dispatch(StackActions.popTo("Home"));
  };
  return (
    <HomeScreen
      {...listProps}
      group={{
        id: groupId,
        onBack: () =>
          navigation.canGoBack()
            ? navigation.goBack()
            : navigation.dispatch(StackActions.replace("Home")),
        onOpenShelf: openShelf,
      }}
      onOpenSettings={ignore}
      onSearchQueryChange={ignore}
      onSelectionChange={ignore}
      searchQuery=""
      selection={IDLE_THREAD_SELECTION}
    />
  );
}
