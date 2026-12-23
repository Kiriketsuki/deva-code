import type { ThreadGroupContent } from "@deva/client-runtime/state/thread-group-rollup";
import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { Platform, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { appBarMenuItemsFromActions } from "../../components/ui/menuActionItems";
import { Toolbar } from "../../components/ui/Toolbar";
import { groupQueueCountsAtom } from "../../state/coordinatorQueues";
import { GroupQueueControls } from "../queues/QueueControls";
import { useThreadGroupMenu } from "../threads/ThreadListGroupHeader";

function KnownGroupHeader(props: {
  readonly heading: ThreadListGroupHeading;
  readonly canEdit: boolean;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { group } = props.heading;
  const counts = useAtomValue(groupQueueCountsAtom(group.id));
  const menu = useThreadGroupMenu(props.heading, props.canEdit);
  const hasCounts = counts.openNeedsYou > 0 || counts.openWaits > 0;
  const controls = hasCounts ? (
    <View className="flex-row items-center">
      <GroupQueueControls
        groupName={group.name}
        counts={counts}
        tintColorClassName="accent-header-foreground"
        onOpen={(section) =>
          navigation.navigate("CoordinatorQueues", {
            section,
            group: { id: group.id, name: group.name },
          })
        }
      />
    </View>
  ) : null;
  return (
    <AppBar
      title={group.name}
      onBack={props.onBack}
      menus={[
        {
          title: gt`Group actions for ${{ name: group.name }}`,
          icon: "ellipsis",
          items: appBarMenuItemsFromActions(menu.actions, menu.select),
        },
      ]}
      // The native iOS bar takes only toolbar items. The Android bar takes any view.
      trailing={
        controls && Platform.OS === "ios" ? <Toolbar.Custom>{controls}</Toolbar.Custom> : controls
      }
    />
  );
}

/** The bar of a group screen: the name, the open queue counts and the menu of the group. */
export function GroupScreenHeader(props: {
  readonly groupId: string | null;
  readonly content: ThreadGroupContent;
  readonly canEdit: (heading: ThreadListGroupHeading) => boolean;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  const { heading } = props.content;
  if (heading) {
    return (
      <KnownGroupHeader heading={heading} canEdit={props.canEdit(heading)} onBack={props.onBack} />
    );
  }
  return (
    <AppBar
      title={
        props.groupId === null
          ? gt({ context: "tile of threads in no group" })`No group`
          : gt({ context: "title of a screen for one thread group" })`Group`
      }
      onBack={props.onBack}
    />
  );
}
