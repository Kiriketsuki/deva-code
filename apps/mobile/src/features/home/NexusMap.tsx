import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@deva/client-runtime/state/thread-status";
import { Image } from "expo-image";
import { msg, useMessages } from "gt-react-native";
import { Pressable, View, useWindowDimensions } from "react-native";
import Svg, { Path } from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { CHRYSAKI } from "../../lib/chrysaki";
import type { NexusFrame, NexusNode } from "./nexus.logic";

const STATUS = {
  approval: msg`Needs approval`,
  input: msg`Needs an answer`,
  action: msg`Needs you`,
  working: msg`Working`,
  preparing: msg`Setting up`,
  failed: msg`Failed`,
  limited: msg`Limited`,
  waiting: msg`Waiting`,
  connecting: msg`Connecting`,
  reconnecting: msg`Reconnecting`,
  offline: msg`Offline`,
  ready: msg`Ready`,
} satisfies Record<ThreadListStatus, unknown>;

export function nexusStatus(node: NexusNode) {
  const status = resolveThreadListRowStatus(node.thread);
  const attention = status === "approval" || status === "input" || status === "action";
  const failure = status === "failed" || status === "limited";
  const running = status === "working" || status === "preparing";
  return {
    label: STATUS[status],
    icon: attention || failure ? "exclamationmark.circle" : running ? "play" : "circle",
    color: attention
      ? CHRYSAKI.warn
      : failure
        ? CHRYSAKI.bad
        : running
          ? CHRYSAKI.ok
          : CHRYSAKI["nexus-core"],
  } as const;
}

function station(node: NexusNode) {
  switch (node.hierarchyRole) {
    case "owner":
      return require("../../../assets/workspace/atlas-core.png");
    case "orch":
      return require("../../../assets/workspace/atlas-terrace.png");
    case "review":
    case "test":
      return require("../../../assets/workspace/atlas-spire.png");
    case "research":
    case "plan":
      return require("../../../assets/workspace/atlas-prism.png");
    case "ops":
    case "diagnose":
      return require("../../../assets/workspace/atlas-twins.png");
    default:
      if (node.depth === 0) return require("../../../assets/workspace/atlas-core.png");
      if (node.childKeys.length > 0) return require("../../../assets/workspace/atlas-terrace.png");
      return require("../../../assets/workspace/atlas-studio.png");
  }
}

export function NexusMap(props: {
  readonly frame: NexusFrame;
  readonly onSelect: (key: string) => void;
}) {
  const m = useMessages();
  const { fontScale } = useWindowDimensions();
  const { points, levels, selected } = props.frame;
  const rowHeight = 91 + Math.ceil(16 * Math.max(1, fontScale));
  const height = levels * rowHeight + 12;
  return (
    <View
      className="overflow-hidden rounded-2xl"
      style={{ height, backgroundColor: CHRYSAKI["nexus-plate"] }}
    >
      <Image
        accessible={false}
        source={require("../../../assets/workspace/atlas-grid.png")}
        style={{ position: "absolute", inset: 0 }}
        contentFit="cover"
      />
      <Svg
        style={{ position: "absolute" }}
        width="100%"
        height={height}
        viewBox={`0 0 360 ${height}`}
        preserveAspectRatio="none"
        pointerEvents="none"
        accessible={false}
      >
        {points.map(({ node, x, level }) => {
          const parent = points.find((p) => p.node.threadKey === node.parentKey);
          if (!parent) return null;
          const from = parent.level * rowHeight + 59;
          const to = level * rowHeight + 59;
          const active =
            selected?.threadKey === node.threadKey || selected?.threadKey === parent.node.threadKey;
          return (
            <Path
              key={node.threadKey}
              d={`M${parent.x * 360} ${from} L${x * 360} ${to - 40} V${to}`}
              stroke={active ? CHRYSAKI.warn : CHRYSAKI["nexus-core"]}
              opacity={active ? 1 : 0.64}
              strokeWidth={active ? 2.2 : 1.4}
              strokeLinejoin="round"
              fill="none"
            />
          );
        })}
      </Svg>
      {points.map(({ node, x, level }) => {
        const chosen = selected?.threadKey === node.threadKey;
        const status = nexusStatus(node);
        return (
          <Pressable
            key={node.threadKey}
            accessibilityRole="button"
            accessibilityState={{ selected: chosen }}
            accessibilityLabel={node.thread.title}
            accessibilityHint={m(status.label)}
            className="absolute items-center justify-center gap-0.5 px-0.5 active:opacity-70"
            style={{
              left: `${(x - 1 / 6) * 100}%`,
              top: 6 + level * rowHeight,
              width: "33.333%",
              height: rowHeight,
            }}
            onPress={() => props.onSelect(node.threadKey)}
          >
            <Image
              source={station(node)}
              style={{ width: "86%", maxWidth: 84, height: 75 }}
              contentFit="contain"
              accessible={false}
            />
            <View
              className="max-w-full flex-row items-center gap-1 rounded-lg border px-1.5 py-1"
              style={{
                borderColor: chosen ? CHRYSAKI.warn : CHRYSAKI.line,
                backgroundColor: chosen ? CHRYSAKI.tint : CHRYSAKI.rail,
              }}
            >
              <SymbolView name={status.icon} tintColor={status.color} size={12} />
              <Text
                textRole="caption"
                numberOfLines={1}
                className="shrink font-t3-medium"
                style={{ color: CHRYSAKI.ink }}
              >
                {node.thread.title}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
