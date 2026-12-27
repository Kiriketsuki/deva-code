import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT } from "gt-react-native";
import { memo, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { cn } from "../../lib/cn";
import { flattenThemeColor } from "../../lib/mobileTheme";
import { groupQueueCountsAtom } from "../../state/coordinatorQueues";
import { GroupQueueControls, useQueueCountLabels } from "../queues/QueueControls";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadGroupIcon } from "../threads/ThreadGroupEditSheet";
import { useThreadGroupMenu } from "../threads/ThreadListGroupHeader";
import {
  GROUP_CARD_OUTER_INSET,
  groupCardSliceOverlap,
  mostUrgentSectionState,
  type GroupCardEndItem,
  type GroupCardHeaderItem,
  type GroupCardPartHeaderItem,
  type GroupCardQuietToggleItem,
  type GroupCardRail,
  type GroupCardUrgentState,
} from "./home-group-items";

const CARD_GAP = 10;
const HEADER_ELBOW_TOP = 22;

function railOffsetX(column: number, indentStep: number): number {
  return GROUP_CARD_OUTER_INSET + column * indentStep + Math.round(indentStep * 0.45);
}

/**
 * Draws the outer padding, indentation and vertical connector rails for one virtual list item of
 * a group card. Each item draws only its own vertical slice so the list stays virtual.
 */
function GroupCardFrame(props: {
  readonly rail: GroupCardRail;
  readonly indentStep: number;
  /** Draws the horizontal branch elbow into a sub-group card header. */
  readonly elbow?: boolean;
  /** Draws a vertical stub down through the bottom gap to connect a direct child card. */
  readonly childRailColumn?: number | null;
  /** Bridges the top card seam when this slice continues straight from the previous list item. */
  readonly cardContinuesAbove?: boolean;
  /** Bridges the bottom card seam when this slice continues straight into the next list item. */
  readonly cardContinuesBelow?: boolean;
  readonly children: ReactNode;
}) {
  const {
    rail,
    indentStep,
    elbow = false,
    childRailColumn = null,
    cardContinuesAbove = false,
    cardContinuesBelow = false,
  } = props;
  const { scale } = useWindowDimensions();
  const { themeVariables } = useAppearancePreferences();
  // The rails overlap across slices, so paint the translucent border over the screen only once.
  const backgroundColor = flattenThemeColor(
    themeVariables["--color-border"],
    themeVariables["--color-screen"],
  );
  const overlap = groupCardSliceOverlap(scale);
  const cardLeft = GROUP_CARD_OUTER_INSET + rail.depth * indentStep;
  const ownColumn = rail.depth - 1;
  const ownRailX = ownColumn >= 0 ? railOffsetX(ownColumn, indentStep) : 0;
  return (
    <View
      style={{
        position: "relative",
        paddingLeft: cardLeft,
        paddingRight: GROUP_CARD_OUTER_INSET,
      }}
    >
      {rail.depth > 0 || childRailColumn !== null ? (
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          className="absolute inset-0"
        >
          {rail.ancestorContinues[0] ? (
            <View
              style={{
                backgroundColor,
                position: "absolute",
                left: railOffsetX(0, indentStep),
                top: -overlap,
                bottom: -overlap,
                width: 1,
              }}
            />
          ) : null}
          {rail.ancestorContinues[1] ? (
            <View
              style={{
                backgroundColor,
                position: "absolute",
                left: railOffsetX(1, indentStep),
                top: -overlap,
                bottom: -overlap,
                width: 1,
              }}
            />
          ) : null}
          {ownColumn >= 0 && elbow ? (
            <>
              <View
                style={{
                  backgroundColor,
                  position: "absolute",
                  left: ownRailX,
                  top: -overlap,
                  height: HEADER_ELBOW_TOP + 1 + overlap,
                  width: 1,
                }}
              />
              <View
                style={{
                  backgroundColor,
                  position: "absolute",
                  left: ownRailX,
                  top: HEADER_ELBOW_TOP,
                  width: Math.max(0, cardLeft - ownRailX) + 1,
                  height: 1,
                }}
              />
              {rail.ownContinues ? (
                <View
                  style={{
                    backgroundColor,
                    position: "absolute",
                    left: ownRailX,
                    top: HEADER_ELBOW_TOP,
                    bottom: -overlap,
                    width: 1,
                  }}
                />
              ) : null}
            </>
          ) : ownColumn >= 0 && rail.ownContinues ? (
            <View
              style={{
                backgroundColor,
                position: "absolute",
                left: ownRailX,
                top: -overlap,
                bottom: -overlap,
                width: 1,
              }}
            />
          ) : null}
          {childRailColumn !== null ? (
            <View
              style={{
                backgroundColor,
                position: "absolute",
                left: railOffsetX(childRailColumn, indentStep),
                bottom: -overlap,
                height: CARD_GAP + overlap + 0.5,
                width: 1,
              }}
            />
          ) : null}
        </View>
      ) : null}
      {cardContinuesAbove ? (
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          className="border-x border-border bg-card"
          style={{
            position: "absolute",
            left: cardLeft,
            right: GROUP_CARD_OUTER_INSET,
            top: -overlap,
            height: overlap * 2,
          }}
        />
      ) : null}
      {cardContinuesBelow ? (
        <View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          className="border-x border-border bg-card"
          style={{
            position: "absolute",
            left: cardLeft,
            right: GROUP_CARD_OUTER_INSET,
            bottom: -overlap,
            height: overlap * 2,
          }}
        />
      ) : null}
      {props.children}
    </View>
  );
}

/** Side-bordered card slice that wraps a thread row or delegated task row. */
export function GroupCardRowShell(props: {
  readonly rail: GroupCardRail;
  readonly indentStep: number;
  readonly isCardTop?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <GroupCardFrame
      rail={props.rail}
      indentStep={props.indentStep}
      cardContinuesAbove={!props.isCardTop}
      cardContinuesBelow
    >
      <View
        className={cn(
          "border-x border-border bg-card",
          props.isCardTop && "rounded-t-xl border-t pt-2",
        )}
      >
        {props.children}
      </View>
    </GroupCardFrame>
  );
}

interface UrgentLook {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}

function urgentStateLook(urgent: GroupCardUrgentState, gt: ReturnType<typeof useGT>): UrgentLook {
  const { count } = urgent;
  switch (urgent.kind) {
    case "needs-you":
      return {
        label: gt`${plural({ count }, { one: part`${{ count }} needs you`, other: part`${{ count }} need you` })}`,
        icon: "exclamationmark.circle.fill",
        className: "text-warning-foreground",
        iconTintClassName: "accent-warning-foreground",
      };
    case "failed":
      return {
        label: gt`${{ count }} failed`,
        icon: "xmark.circle",
        className: "text-danger-foreground",
        iconTintClassName: "accent-danger-foreground",
      };
    case "limited":
      return {
        label: gt`${{ count }} limited`,
        icon: "exclamationmark.circle.fill",
        className: "text-warning-foreground",
        iconTintClassName: "accent-warning-foreground",
      };
    case "offline":
      return {
        label: gt`${{ count }} offline`,
        icon: "wifi.slash",
        className: "text-foreground-muted",
        iconTintClassName: "accent-foreground-muted",
      };
    case "working":
      return {
        label: gt`${{ count }} working`,
        icon: "circle.dashed",
        className: "text-adaptive-sky-700-400",
        iconTintClassName: "accent-adaptive-sky-700-400",
      };
    case "done":
      return {
        label: gt`${{ count }} done`,
        icon: "checkmark.circle.fill",
        className: "text-adaptive-emerald-700-300",
        iconTintClassName: "accent-adaptive-emerald-700-300",
      };
  }
}

/** The top of a sub-group card. Tapping folds this card and all sub-group cards below it. */
export const GroupCardHeader = memo(function GroupCardHeader(props: {
  readonly item: GroupCardHeaderItem;
  readonly canEdit: boolean;
  readonly indentStep: number;
  readonly onToggle: (heading: ThreadListGroupHeading) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { fontScale } = useWindowDimensions();
  const { item } = props;
  const { heading } = item;
  const queueCountLabels = useQueueCountLabels();
  const queueCounts = useAtomValue(groupQueueCountsAtom(heading.group.id));
  const { actions: menuActions, select: selectMenuAction } = useThreadGroupMenu(
    heading,
    props.canEdit,
  );
  const onMenuAction = ({ nativeEvent }: { readonly nativeEvent: { readonly event: string } }) =>
    selectMenuAction(nativeEvent.event);
  const countLabel = gt`${plural(
    { count: heading.count },
    {
      one: part`${{ count: heading.count }} thread`,
      other: part`${{ count: heading.count }} threads`,
    },
  )}`;
  const allFoldedStates = item.collapsed
    ? [
        item.stateCounts.needsYou > 0
          ? urgentStateLook({ kind: "needs-you", count: item.stateCounts.needsYou }, gt).label
          : null,
        item.stateCounts.failed > 0
          ? urgentStateLook({ kind: "failed", count: item.stateCounts.failed }, gt).label
          : null,
        item.stateCounts.limited > 0
          ? urgentStateLook({ kind: "limited", count: item.stateCounts.limited }, gt).label
          : null,
        item.stateCounts.offline > 0
          ? urgentStateLook({ kind: "offline", count: item.stateCounts.offline }, gt).label
          : null,
        item.stateCounts.working > 0
          ? urgentStateLook({ kind: "working", count: item.stateCounts.working }, gt).label
          : null,
        item.stateCounts.done > 0
          ? urgentStateLook({ kind: "done", count: item.stateCounts.done }, gt).label
          : null,
      ].filter((label): label is string => label !== null)
    : [];
  const urgent = item.collapsed ? mostUrgentSectionState(item.stateCounts) : null;
  const urgentLook = urgent ? urgentStateLook(urgent, gt) : null;
  const accessibilityLabel = [
    heading.group.name,
    ...allFoldedStates,
    ...(queueCounts.openNeedsYou > 0 ? [queueCountLabels.needsYou(queueCounts.openNeedsYou)] : []),
    ...(queueCounts.openWaits > 0 ? [queueCountLabels.waits(queueCounts.openWaits)] : []),
    countLabel,
  ].join(", ");
  const iconSize = Math.round(16 * Math.min(fontScale, 1.4));
  return (
    <GroupCardFrame
      rail={item.rail}
      indentStep={props.indentStep}
      elbow
      childRailColumn={item.closesCard ? item.childRailColumn : null}
      cardContinuesBelow={!item.closesCard}
    >
      <View
        className={cn(
          "border-border bg-card",
          item.closesCard ? "rounded-xl border" : "rounded-t-xl border-x border-t",
        )}
      >
        <View className="flex-row items-center pl-3 pr-1">
          <Menu
            accessibilityLabel={accessibilityLabel}
            actions={menuActions}
            style={{ minWidth: 0, flex: 1 }}
            onPressAction={onMenuAction}
            shouldOpenOnLongPress
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={accessibilityLabel}
              accessibilityHint={
                item.collapsed ? gt`Shows the group's threads.` : gt`Hides the group's threads.`
              }
              accessibilityState={{ expanded: !item.collapsed }}
              className="min-h-[44px] justify-center rounded-lg py-2 pr-1 active:bg-screen"
              onPress={() => props.onToggle(heading)}
            >
              <View className="flex-row items-center gap-2">
                <SymbolView
                  name="chevron.down"
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                  style={{ transform: [{ rotate: item.collapsed ? "-90deg" : "0deg" }] }}
                />
                {heading.group.icon ? (
                  <ThreadGroupIcon icon={heading.group.icon} size={iconSize} />
                ) : null}
                <Text
                  textRole="footnote"
                  className="min-w-0 flex-1 font-t3-semibold text-foreground"
                  numberOfLines={1}
                >
                  {heading.group.name}
                </Text>
                {heading.group.pinned ? (
                  <SymbolView
                    name="pin"
                    size={11}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                ) : null}
                <Text textRole="caption" className="shrink-0 tabular-nums text-foreground-muted">
                  {countLabel}
                </Text>
              </View>
              {urgentLook ? (
                <View className="mt-1 flex-row items-center gap-1 pl-[19px]">
                  <SymbolView
                    name={urgentLook.icon}
                    size={Math.round(13 * Math.min(fontScale, 1.4))}
                    tintColorClassName={urgentLook.iconTintClassName}
                    type="monochrome"
                  />
                  <Text textRole="caption" className={cn("font-t3-medium", urgentLook.className)}>
                    {urgentLook.label}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </Menu>
          <GroupQueueControls
            groupName={heading.group.name}
            counts={queueCounts}
            tintColorClassName="accent-foreground-muted"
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
              className="min-h-[44px] w-9 items-center justify-center"
            >
              <SymbolView
                name="ellipsis"
                size={14}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
            </View>
          </Menu>
        </View>
      </View>
      {item.closesCard ? <View style={{ height: CARD_GAP }} /> : null}
    </GroupCardFrame>
  );
});

/** State part heading inside a card: "Needs a look", "Working", or "Done". */
export const GroupCardPartHeader = memo(function GroupCardPartHeader(props: {
  readonly item: GroupCardPartHeaderItem;
  readonly indentStep: number;
}) {
  const gt = useGT();
  const { item } = props;
  const label =
    item.part === "needs-a-look"
      ? gt({ context: "group card section for threads that need attention" })`Needs a look`
      : item.part === "working"
        ? gt({ context: "group card section for running threads" })`Working`
        : gt({ context: "group card section for finished unread threads" })`Done`;
  const toneClassName =
    item.part === "needs-a-look"
      ? "text-warning-foreground"
      : item.part === "working"
        ? "text-adaptive-sky-700-400"
        : "text-adaptive-emerald-700-300";
  return (
    <GroupCardFrame
      rail={item.rail}
      indentStep={props.indentStep}
      cardContinuesAbove={!item.isCardTop}
      cardContinuesBelow
    >
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={gt`${{ section: label }}, ${{ count: item.count }}`}
        className={cn(
          "flex-row items-center justify-between border-border bg-card px-3 pb-0.5",
          item.isCardTop
            ? "rounded-t-xl border-x border-t pt-2.5"
            : cn("border-x", item.hasPreviousPart ? "pt-2.5" : "pt-1.5"),
        )}
      >
        <Text textRole="caption" className={cn("font-t3-bold", toneClassName)}>
          {label}
        </Text>
        <Text textRole="caption" className={cn("font-t3-bold tabular-nums", toneClassName)}>
          {item.count}
        </Text>
      </View>
    </GroupCardFrame>
  );
});

/** Fold line for quiet threads inside a card. Starts closed and opens in screen memory. */
export const GroupCardQuietToggle = memo(function GroupCardQuietToggle(props: {
  readonly item: GroupCardQuietToggleItem;
  readonly indentStep: number;
  readonly onToggle: (cardId: string) => void;
}) {
  const gt = useGT();
  const { item, onToggle } = props;
  const label = gt`${{ count: item.count }} quiet`;
  const accessibleLabel = gt`${plural(
    { count: item.count },
    {
      one: part`${{ count: item.count }} quiet thread`,
      other: part`${{ count: item.count }} quiet threads`,
    },
  )}`;
  return (
    <GroupCardFrame
      rail={item.rail}
      indentStep={props.indentStep}
      cardContinuesAbove={!item.isCardTop}
      cardContinuesBelow
    >
      <View
        className={cn(
          "border-border bg-card",
          item.isCardTop ? "rounded-t-xl border-x border-t" : "border-x",
        )}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibleLabel}
          accessibilityHint={item.expanded ? gt`Hides quiet threads.` : gt`Shows quiet threads.`}
          accessibilityState={{ expanded: item.expanded }}
          className="min-h-[44px] flex-row items-center gap-1.5 px-3 active:bg-screen"
          onPress={() => onToggle(item.cardId)}
        >
          <Text textRole="label" className="text-foreground-muted">
            {label}
          </Text>
          <SymbolView
            name="chevron.right"
            size={11}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
            style={{ transform: [{ rotate: item.expanded ? "90deg" : "0deg" }] }}
          />
        </Pressable>
      </View>
    </GroupCardFrame>
  );
});

/** Bottom rounded cap and vertical spacing gap closing an open group card. */
export const GroupCardEnd = memo(function GroupCardEnd(props: {
  readonly item: GroupCardEndItem;
  readonly indentStep: number;
}) {
  const { item } = props;
  return (
    <GroupCardFrame
      rail={item.rail}
      indentStep={props.indentStep}
      childRailColumn={item.childRailColumn}
      cardContinuesAbove
    >
      <View className="h-3 rounded-b-xl border-x border-b border-border bg-card" />
      <View style={{ height: CARD_GAP }} />
    </GroupCardFrame>
  );
});
