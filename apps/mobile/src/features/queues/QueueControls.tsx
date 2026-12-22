import {
  coordinatorQueueBadges,
  type CoordinatorQueuesTab,
} from "@deva/client-runtime/state/coordinator-queue-items";
import type { GroupQueueCounts } from "@deva/client-runtime/state/group-queues";
import { useAtomValue } from "@effect/atom-react";
import { part, plural, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { coordinatorQueuesGlobal } from "../../state/coordinatorQueues";

const CONTROL_SIZE = 44;
const HOME_ICON_SIZE = 22;
const HEADING_ICON_SIZE = 18;

export function QueueCountBadge(props: {
  readonly count: string;
  readonly urgent: boolean;
  /** The muted fill matches a selected section, so the badge needs another fill there. */
  readonly onSelected?: boolean;
}) {
  return (
    <View
      className={cn(
        "items-center justify-center rounded-full",
        props.urgent ? "bg-red-600" : props.onSelected ? "bg-card" : "bg-secondary",
      )}
      style={{ minWidth: 16, height: 16, paddingHorizontal: 4 }}
    >
      <Text
        allowFontScaling={false}
        className={cn(
          "font-t3-semibold tabular-nums",
          props.urgent ? "text-white" : "text-secondary-foreground",
        )}
        style={{ fontSize: 10, lineHeight: 14 }}
      >
        {props.count}
      </Text>
    </View>
  );
}

function QueueControl(props: {
  readonly icon: AppSymbolName;
  readonly label: string;
  readonly badge: string | null;
  readonly urgent: boolean;
  readonly iconSize?: number;
  readonly tintColorClassName?: string;
  readonly onPress: () => void;
}) {
  const iconSize = props.iconSize ?? HOME_ICON_SIZE;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      className="items-center justify-center active:opacity-70"
      style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }}
      onPress={props.onPress}
    >
      <SymbolView
        name={props.icon}
        size={iconSize}
        tintColorClassName={props.tintColorClassName ?? "accent-header-foreground"}
      />
      {props.badge !== null ? (
        <View
          className="absolute"
          style={{
            top: (CONTROL_SIZE - iconSize) / 2 - 7,
            left: (CONTROL_SIZE + iconSize) / 2 - 10,
          }}
        >
          <QueueCountBadge count={props.badge} urgent={props.urgent} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** What a screen reader hears for an open count, on Home and on a thread group heading. */
export function useQueueCountLabels() {
  const gt = useGT();
  return {
    needsYou: (count: number) =>
      gt`Needs You, ${plural(
        { count },
        {
          one: part`${{ count }} item needs you`,
          other: part`${{ count }} items need you`,
        },
      )}`,
    waits: (count: number) =>
      gt`Waiting For, ${plural(
        { count },
        {
          one: part`${{ count }} wait`,
          other: part`${{ count }} waits`,
        },
      )}`,
  };
}

/** Needs You keeps the red count. A wait is passive, so its count is muted (issue 152). */
export function QueueControls(props: { readonly onOpen: (section: CoordinatorQueuesTab) => void }) {
  const gt = useGT();
  const labels = useQueueCountLabels();
  const { openNeedsYou, openWaits } = useAtomValue(coordinatorQueuesGlobal.globalCountsAtom);
  const badges = coordinatorQueueBadges({ openNeedsYou, openWaits });
  return (
    <View className="flex-row items-center">
      <QueueControl
        icon="tray"
        label={
          openNeedsYou > 0
            ? labels.needsYou(openNeedsYou)
            : gt({ context: "button that opens the list of items that need the user" })`Needs You`
        }
        badge={badges.needsYou}
        urgent
        onPress={() => props.onOpen("needs-you")}
      />
      <QueueControl
        icon="clock"
        label={
          openWaits > 0
            ? labels.waits(openWaits)
            : gt({ context: "button that opens the list of open waits" })`Waiting For`
        }
        badge={badges.waits}
        urgent={false}
        onPress={() => props.onOpen("waiting-for")}
      />
    </View>
  );
}

/** The open counts of one thread group. A count of zero shows nothing. */
export function GroupQueueControls(props: {
  readonly groupName: string;
  readonly counts: GroupQueueCounts;
  readonly tintColorClassName: string;
  readonly onOpen: (section: CoordinatorQueuesTab) => void;
}) {
  const labels = useQueueCountLabels();
  const { openNeedsYou, openWaits } = props.counts;
  const badges = coordinatorQueueBadges(props.counts);
  return (
    <>
      {badges.needsYou !== null ? (
        <QueueControl
          icon="tray"
          iconSize={HEADING_ICON_SIZE}
          tintColorClassName={props.tintColorClassName}
          label={[props.groupName, labels.needsYou(openNeedsYou)].join(", ")}
          badge={badges.needsYou}
          urgent
          onPress={() => props.onOpen("needs-you")}
        />
      ) : null}
      {badges.waits !== null ? (
        <QueueControl
          icon="clock"
          iconSize={HEADING_ICON_SIZE}
          tintColorClassName={props.tintColorClassName}
          label={[props.groupName, labels.waits(openWaits)].join(", ")}
          badge={badges.waits}
          urgent={false}
          onPress={() => props.onOpen("waiting-for")}
        />
      ) : null}
    </>
  );
}
