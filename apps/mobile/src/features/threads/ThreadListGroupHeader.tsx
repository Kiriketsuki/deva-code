import { NO_GROUP_QUEUE_COUNTS_ATOM } from "@deva/client-runtime/state/group-queues";
import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import { THREAD_GROUP_MAX_DEPTH, type EnvironmentId } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import type { MenuAction } from "@react-native-menu/menu";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { memo, useState } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { flattenThemeColor, themeColorWithAlpha } from "../../lib/mobileTheme";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { appAtomRegistry } from "../../state/atom-registry";
import { groupQueueCountsAtom } from "../../state/coordinatorQueues";
import { environmentServerConfigsAtom } from "../../state/server";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { GroupQueueControls, useQueueCountLabels } from "../queues/QueueControls";
import { useGroupPriorityMenu } from "./PriorityQuota";
import { toggleSubgroupPin, ungroupThreadGroup } from "./threadGroupActions";
import { ThreadGroupIcon, ThreadGroupTint } from "./ThreadGroupEditSheet";
import { resolveGroupHeadingParts } from "./threadGroupHeading.logic";
import { FOLDER_DOT_CLASS_NAME, useThreadRowMetrics } from "./thread-list-items";
import {
  THREAD_LIST_GROUP_INSETS,
  THREAD_LIST_SIDEBAR_ROW_STYLE,
} from "./thread-list-row-appearance";

const GROUP_MENU_ACTION_IDS = {
  broadcast: "group:broadcast",
  pinSubgroup: "group:toggle-pin",
  edit: "group:edit",
  ungroup: "group:ungroup",
} as const;

/** The actions of a thread group, for its heading in a list and for its own screen. */
export function useThreadGroupMenu(heading: ThreadListGroupHeading, canEdit: boolean) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const priorityMenu = useGroupPriorityMenu(heading.group, heading.environmentIds);
  const menuActions: MenuAction[] = [
    ...(heading.depth > 0
      ? [
          {
            id: GROUP_MENU_ACTION_IDS.pinSubgroup,
            title:
              heading.group.pinned === true
                ? gt`Unpin sub-group from top`
                : gt`Pin sub-group to top`,
            image: heading.group.pinned === true ? "pin.slash" : "pin",
            attributes: { disabled: !canEdit },
          } satisfies MenuAction,
        ]
      : []),
    ...priorityMenu.actions,
    {
      id: GROUP_MENU_ACTION_IDS.broadcast,
      title: gt`Broadcast to active children`,
      image: "megaphone",
      attributes: { disabled: !canEdit },
    },
    {
      id: GROUP_MENU_ACTION_IDS.edit,
      title: gt`Edit group`,
      image: "pencil",
      attributes: { disabled: !canEdit },
    },
    {
      id: GROUP_MENU_ACTION_IDS.ungroup,
      title: gt`Ungroup threads`,
      image: "list.bullet.indent",
      attributes: { disabled: !canEdit, destructive: true },
    },
  ];
  const select = (id: string) => {
    if (id === GROUP_MENU_ACTION_IDS.broadcast) {
      const open = (environmentId: EnvironmentId) =>
        navigation.navigate("HierarchyBroadcast", {
          environmentId,
          root: { kind: "group", groupId: heading.group.id },
          title: heading.group.name,
        });
      const [first, ...others] = heading.environmentIds;
      if (first && others.length === 0) open(first);
      else {
        const configs = appAtomRegistry.get(environmentServerConfigsAtom);
        void Dialog.choose(
          gt`Choose a machine`,
          heading.environmentIds.map((id) => ({
            text: configs.get(id)?.environment.label ?? id,
            onPress: () => open(id),
          })),
        );
      }
      return;
    }
    if (id === GROUP_MENU_ACTION_IDS.pinSubgroup) {
      toggleSubgroupPin(heading.group, m);
    }
    if (id.startsWith("group-priority:")) return void priorityMenu.run(id);
    if (id === GROUP_MENU_ACTION_IDS.edit) navigation.navigate("ThreadGroupEdit", heading.group);
    if (id === GROUP_MENU_ACTION_IDS.ungroup) ungroupThreadGroup(heading.group, m);
  };
  return { actions: menuActions, select };
}

/** A long press or ⋯ opens the group actions. */
export const ThreadListGroupHeader = memo(function ThreadListGroupHeader(props: {
  readonly heading: ThreadListGroupHeading;
  readonly sharedWakeLabelText: string | undefined;
  /** Every machine under the heading lets this connection change its threads. */
  readonly canEdit: boolean;
  readonly pane?: "screen" | "sidebar";
  readonly onToggle: (heading: ThreadListGroupHeading) => void;
}) {
  const gt = useGT();
  const { heading } = props;
  const navigation = useNavigation();
  const queueCountLabels = useQueueCountLabels();
  // A Settled heading lists only settled threads, which never count.
  const queueCounts = useAtomValue(
    heading.section === "settled"
      ? NO_GROUP_QUEUE_COUNTS_ATOM
      : groupQueueCountsAtom(heading.group.id),
  );
  const { projectIconSize } = useThreadRowMetrics();
  const window = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const parts = resolveGroupHeadingParts({
    heading,
    wakeLabel: props.sharedWakeLabelText,
    counts: queueCounts,
    width: measuredWidth ?? window.width,
    chevronWidth: projectIconSize,
    fontScale: window.fontScale,
  });
  const sidebarPane = props.pane === "sidebar";
  const mutedText = sidebarPane ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebarPane ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const theme = useUniwindTheme();
  const inactiveNameColor = flattenThemeColor(
    themeColorWithAlpha(
      theme[sidebarPane ? "--color-drawer-foreground" : "--color-foreground"],
      0.25,
    ),
    theme[sidebarPane ? "--color-drawer-foreground-muted" : "--color-foreground-muted"],
  );
  const countLabel = `${heading.count}${heading.partial ? "+" : ""}`;
  const pullRequestLabel = `${heading.pullRequestCount}${heading.partial ? "+" : ""}`;
  const { actions: menuActions, select: selectMenuAction } = useThreadGroupMenu(
    heading,
    props.canEdit,
  );
  const onMenuAction = ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) =>
    selectMenuAction(nativeEvent.event);
  const accessibilityLabel = [
    heading.group.name,
    ...(queueCounts.openNeedsYou > 0 ? [queueCountLabels.needsYou(queueCounts.openNeedsYou)] : []),
    ...(queueCounts.openWaits > 0 ? [queueCountLabels.waits(queueCounts.openWaits)] : []),
    gt`${plural(
      { count: heading.count },
      {
        one: part`${{ shown: countLabel }} thread`,
        other: part`${{ shown: countLabel }} threads`,
      },
    )}`,
    ...(props.sharedWakeLabelText ? [props.sharedWakeLabelText] : []),
    ...(heading.pullRequestCount > 0 ? [gt`Pull requests: ${{ count: pullRequestLabel }}`] : []),
  ].join(", ");
  const depthIndent = Math.min(heading.depth, THREAD_GROUP_MAX_DEPTH - 1) * 14;
  return (
    <View
      onLayout={({ nativeEvent }) => setMeasuredWidth(nativeEvent.layout.width)}
      className={cn(
        "mt-1 flex-row items-center pr-1",
        !sidebarPane && THREAD_LIST_GROUP_INSETS.headingClassName,
      )}
      style={{
        marginLeft: THREAD_LIST_GROUP_INSETS.marginLeft + depthIndent,
        ...(sidebarPane ? { paddingLeft: THREAD_LIST_SIDEBAR_ROW_STYLE.paddingHorizontal } : {}),
      }}
    >
      {heading.group.icon && heading.group.icon.kind !== "emoji" ? (
        <ThreadGroupTint
          color={heading.group.icon.color}
          heading
          end={heading.collapsed && !heading.active}
        />
      ) : null}
      <Menu
        accessibilityLabel={accessibilityLabel}
        actions={menuActions}
        style={{ minWidth: 0, flex: 1 }}
        onPressAction={onMenuAction}
        shouldOpenOnLongPress
      >
        <Pressable
          accessibilityHint={
            heading.collapsed ? gt`Shows the group's threads.` : gt`Hides the group's threads.`
          }
          accessibilityLabel={accessibilityLabel}
          accessibilityRole="button"
          accessibilityState={{ expanded: !heading.collapsed }}
          className="min-h-[44px] flex-row items-center gap-2 pr-1 android:min-h-[48px]"
          onPress={() => props.onToggle(heading)}
          style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
        >
          {/* As wide as a row's project icon, so the name starts where row titles do. */}
          <View style={{ width: projectIconSize, alignItems: "flex-start" }}>
            <SymbolView
              name="chevron.down"
              size={12}
              tintColorClassName={mutedTint}
              type="monochrome"
              style={{ transform: [{ rotate: heading.collapsed ? "-90deg" : "0deg" }] }}
            />
          </View>
          {heading.group.icon ? <ThreadGroupIcon icon={heading.group.icon} size={18} /> : null}
          <Text
            className={cn(
              "min-w-0 flex-1 text-sm font-t3-medium",
              heading.active && (sidebarPane ? "text-drawer-foreground" : "text-foreground"),
            )}
            style={heading.active ? undefined : { color: inactiveNameColor }}
            numberOfLines={1}
          >
            {heading.group.name}
          </Text>
          {parts.pin ? (
            <SymbolView name="pin" size={11} tintColorClassName={mutedTint} type="monochrome" />
          ) : null}
          {heading.dot ? (
            <View className={cn("h-1.5 w-1.5 rounded-full", FOLDER_DOT_CLASS_NAME[heading.dot])} />
          ) : null}
          {parts.wakeLabel ? (
            <View className="shrink-0 flex-row items-center gap-1">
              <SymbolView
                name="clock"
                size={11}
                tintColorClassName="accent-adaptive-sky-600-400"
                type="monochrome"
              />
              <Text className="text-xs text-adaptive-sky-600-400" numberOfLines={1}>
                {props.sharedWakeLabelText}
              </Text>
            </View>
          ) : null}
          {parts.pullRequests ? (
            <View className="shrink-0 flex-row items-center gap-0.5">
              <SymbolView
                name={PullRequestGlyph.pullRequest}
                size={11}
                tintColorClassName={mutedTint}
              />
              <Text className={cn("text-xs tabular-nums", mutedText)}>{pullRequestLabel}</Text>
            </View>
          ) : null}
          {parts.threadCount ? (
            <Text className={cn("min-w-3 text-center text-xs tabular-nums", mutedText)}>
              {countLabel}
            </Text>
          ) : null}
        </Pressable>
      </Menu>
      {/* Beside the toggle, not in it, so a screen reader reaches each count on its own. */}
      <GroupQueueControls
        groupName={heading.group.name}
        counts={queueCounts}
        tintColorClassName={mutedTint}
        onOpen={(section) =>
          navigation.navigate("CoordinatorQueues", {
            section,
            group: { id: heading.group.id, name: heading.group.name },
          })
        }
      />
      <Menu
        accessible
        accessibilityLabel={gt`Group actions for ${{ name: heading.group.name }}`}
        accessibilityRole="button"
        actions={menuActions}
        onPressAction={onMenuAction}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          className="size-[44px] items-center justify-center android:size-[48px]"
        >
          <SymbolView name="ellipsis" size={14} tintColorClassName={mutedTint} type="monochrome" />
        </View>
      </Menu>
    </View>
  );
});
