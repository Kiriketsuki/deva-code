import {
  coordinatorQueueBadges,
  type CoordinatorQueuesTab,
} from "@deva/client-runtime/state/coordinator-queue-items";
import { useAtomValue } from "@effect/atom-react";
import { part, plural, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { coordinatorQueuesGlobal } from "../../state/coordinatorQueues";

const CONTROL_SIZE = 44;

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
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      className="items-center justify-center active:opacity-70"
      style={{ width: CONTROL_SIZE, height: CONTROL_SIZE }}
      onPress={props.onPress}
    >
      <SymbolView name={props.icon} size={22} tintColorClassName="accent-header-foreground" />
      {props.badge !== null ? (
        <View className="absolute" style={{ top: 4, left: 23 }}>
          <QueueCountBadge count={props.badge} urgent={props.urgent} />
        </View>
      ) : null}
    </Pressable>
  );
}

/** Needs You keeps the red count. A wait is passive, so its count is muted (issue 152). */
export function QueueControls(props: { readonly onOpen: (section: CoordinatorQueuesTab) => void }) {
  const gt = useGT();
  const { openNeedsYou, openWaits } = useAtomValue(coordinatorQueuesGlobal.globalCountsAtom);
  const badges = coordinatorQueueBadges({ openNeedsYou, openWaits });
  return (
    <View className="flex-row items-center">
      <QueueControl
        icon="tray"
        label={
          openNeedsYou > 0
            ? gt`Needs You, ${plural(
                { count: openNeedsYou },
                {
                  one: part`${{ count: openNeedsYou }} item needs you`,
                  other: part`${{ count: openNeedsYou }} items need you`,
                },
              )}`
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
            ? gt`Waiting For, ${plural(
                { count: openWaits },
                {
                  one: part`${{ count: openWaits }} wait`,
                  other: part`${{ count: openWaits }} waits`,
                },
              )}`
            : gt({ context: "button that opens the list of open waits" })`Waiting For`
        }
        badge={badges.waits}
        urgent={false}
        onPress={() => props.onOpen("waiting-for")}
      />
    </View>
  );
}
