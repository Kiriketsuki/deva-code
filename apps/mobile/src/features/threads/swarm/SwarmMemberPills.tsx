import type { SwarmBoardMember, SwarmBoardMemberState } from "@deva/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { cn } from "../../../lib/cn";
import { SWARM_STATE_DOT_CLASS } from "./swarmBoard.logic";

export function SwarmStateDot(props: { readonly state: SwarmBoardMemberState }) {
  return (
    <View className={cn("size-2 shrink-0 rounded-full", SWARM_STATE_DOT_CLASS[props.state])} />
  );
}

/** One label per member state, so each call site shows the same words. */
export function useSwarmStateLabel(): (state: SwarmBoardMemberState) => string {
  const gt = useGT();
  const working = gt({ context: "swarm member state" })`Working`;
  const waiting = gt({ context: "swarm member state" })`Waiting`;
  const killed = gt({ context: "swarm member state" })`Killed`;
  return (state) => (state === "working" ? working : state === "waiting" ? waiting : killed);
}

/** A horizontal strip of members. A tap filters the board to one member. A second tap clears it. */
export function SwarmMemberPills(props: {
  readonly members: ReadonlyArray<SwarmBoardMember>;
  readonly selected: string | null;
  readonly onSelect: (name: string | null) => void;
}) {
  const gt = useGT();
  const stateLabel = useSwarmStateLabel();
  if (props.members.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      nestedScrollEnabled
      contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}
    >
      {props.members.map((member) => {
        const selected = props.selected === member.name;
        const state = stateLabel(member.state);
        return (
          <Pressable
            key={member.name}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={
              member.unreadCount > 0
                ? gt`${{ name: member.name }}, ${{ state }}, ${{ unread: member.unreadCount }} unread`
                : gt`${{ name: member.name }}, ${{ state }}`
            }
            accessibilityHint={
              selected ? gt`Shows posts from every member` : gt`Shows only this member's posts`
            }
            onPress={() => {
              void Haptics.selectionAsync();
              props.onSelect(selected ? null : member.name);
            }}
            className={cn(
              "min-h-11 min-w-11 flex-row items-center gap-1.5 rounded-2xl border px-3 py-1.5 active:opacity-70",
              selected ? "border-primary bg-primary/10" : "border-border bg-grouped-card",
              member.state === "killed" && !selected && "opacity-60",
            )}
          >
            <SwarmStateDot state={member.state} />
            <Text textRole="footnote" numberOfLines={1} className="font-t3-medium text-foreground">
              {member.name}
            </Text>
            {member.unreadCount > 0 ? (
              <View className="min-w-4 items-center rounded-full bg-primary px-1.5">
                <Text textRole="caption" className="tabular-nums text-primary-foreground">
                  {member.unreadCount}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
