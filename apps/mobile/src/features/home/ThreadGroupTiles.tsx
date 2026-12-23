import type { ThreadGroupTile } from "@deva/client-runtime/state/thread-group-rollup";
import { part, plural, useGT } from "gt-react-native";
import { memo } from "react";
import { Pressable, useWindowDimensions, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { ThreadGroupIcon } from "../threads/ThreadGroupEditSheet";
import { homeTilesItemsAreEqual, type HomeTilesItem } from "./home-group-items";

const SHOWN_STATES = 2;

interface TileState {
  readonly key: string;
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly className: string;
  readonly iconTintClassName: string;
}

/** The states of a tile, the most urgent first. */
function useTileStates(tile: ThreadGroupTile): ReadonlyArray<TileState> {
  const gt = useGT();
  const { needsYou, failed, working, done } = tile;
  return [
    ...(needsYou > 0
      ? [
          {
            key: "needs-you",
            label: gt`${plural({ count: needsYou }, { one: part`${{ count: needsYou }} needs you`, other: part`${{ count: needsYou }} need you` })}`,
            icon: "exclamationmark.circle.fill" as const,
            className: "text-warning-foreground",
            iconTintClassName: "accent-warning-foreground",
          },
        ]
      : []),
    ...(failed > 0
      ? [
          {
            key: "failed",
            label: gt`${{ count: failed }} failed`,
            icon: "xmark.circle" as const,
            className: "text-danger-foreground",
            iconTintClassName: "accent-danger-foreground",
          },
        ]
      : []),
    ...(working > 0
      ? [
          {
            key: "working",
            label: gt`${{ count: working }} working`,
            icon: "circle.dashed" as const,
            className: "text-adaptive-sky-700-400",
            iconTintClassName: "accent-adaptive-sky-700-400",
          },
        ]
      : []),
    ...(done > 0
      ? [
          {
            key: "done",
            label: gt`${{ count: done }} done`,
            icon: "checkmark.circle.fill" as const,
            className: "text-adaptive-emerald-700-300",
            iconTintClassName: "accent-adaptive-emerald-700-300",
          },
        ]
      : []),
  ];
}

function GroupTile(props: {
  readonly tile: ThreadGroupTile;
  readonly onOpen: (groupId: string | null) => void;
}) {
  const gt = useGT();
  const { tile, onOpen } = props;
  const { fontScale } = useWindowDimensions();
  const states = useTileStates(tile);
  const name = tile.group?.name ?? gt({ context: "tile of threads in no group" })`No group`;
  const count = gt`${plural(
    { count: tile.count },
    {
      one: part`${{ count: tile.count }} thread`,
      other: part`${{ count: tile.count }} threads`,
    },
  )}`;
  return (
    <Pressable
      accessibilityRole="button"
      // The tile cuts a long name and shows two states. Its name for a screen reader has them all.
      accessibilityLabel={[name, ...states.map(({ label }) => label), count].join(", ")}
      accessibilityHint={gt`Opens the threads of this group.`}
      className="min-h-24 min-w-0 flex-1 justify-between gap-2 rounded-xl border border-border bg-card p-3 active:bg-screen"
      onPress={() => onOpen(tile.groupId)}
    >
      <View className="flex-row items-start gap-2">
        {tile.group?.icon ? (
          <View className="pt-0.5">
            <ThreadGroupIcon icon={tile.group.icon} size={18 * fontScale} />
          </View>
        ) : null}
        <Text textRole="footnote" numberOfLines={2} className="min-w-0 flex-1 font-t3-semibold">
          {name}
        </Text>
      </View>
      <View className="gap-0.5">
        <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
          {states.slice(0, SHOWN_STATES).map((state) => (
            <View key={state.key} className="flex-row items-center gap-1">
              <SymbolView
                name={state.icon}
                size={13 * fontScale}
                tintColorClassName={state.iconTintClassName}
                type="monochrome"
              />
              <Text textRole="caption" className={cn("shrink font-t3-medium", state.className)}>
                {state.label}
              </Text>
            </View>
          ))}
        </View>
        <Text textRole="caption" className="text-foreground-muted">
          {count}
        </Text>
      </View>
    </Pressable>
  );
}

/** One line of the grid. The last line of an odd number keeps its tile at the width of a column. */
export const ThreadGroupTiles = memo(
  function ThreadGroupTiles(props: {
    readonly item: HomeTilesItem;
    readonly onOpen: (groupId: string | null) => void;
  }) {
    const { tiles, columns } = props.item;
    return (
      <View className="flex-row gap-2.5 px-5 pb-2.5">
        {tiles.map((tile) => (
          <GroupTile key={tile.groupId ?? ""} tile={tile} onOpen={props.onOpen} />
        ))}
        {/* The padding of a tile counts in its width, so the empty place has the same. */}
        {tiles.length < columns ? <View className="flex-1 border border-transparent p-3" /> : null}
      </View>
    );
  },
  (previous, next) =>
    previous.onOpen === next.onOpen && homeTilesItemsAreEqual(previous.item, next.item),
);
