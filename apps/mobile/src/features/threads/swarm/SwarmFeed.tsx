import type { SwarmBoardMessage } from "@deva/contracts";
import { LegendList } from "@legendapp/list/react-native";
import * as Haptics from "expo-haptics";
import { T, useGT, Var } from "gt-react-native";
import type { ReactElement } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { LIST_SECTION_RADIUS } from "../../../components/ui/ListSection";
import { cn } from "../../../lib/cn";
import { NativeScrollView } from "../../../native/NativeScrollViewMarker";
import { swarmPostTime, swarmRecipients, tokenizeSwarmMessage } from "./swarmBoard.logic";

/** The board's posts, newest first, so the controls and the latest post share the top. */
export function SwarmFeed(props: {
  readonly messages: ReadonlyArray<SwarmBoardMessage>;
  readonly memberFilter: string | null;
  readonly sourceSeq: number | null;
  readonly onClearFilter: () => void;
  readonly header: ReactElement;
  readonly bottomInset: number;
}) {
  const gt = useGT();
  return (
    <LegendList
      renderScrollComponent={NativeScrollView}
      nestedScrollEnabled
      data={props.messages.slice().reverse()}
      keyExtractor={(message) => String(message.seq)}
      estimatedItemSize={88}
      recycleItems
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingTop: 8, paddingBottom: props.bottomInset }}
      ListHeaderComponent={
        <View className="gap-3 pb-3">
          {props.header}
          {props.memberFilter !== null || props.sourceSeq !== null ? (
            <View className="mx-5 flex-row items-center justify-between gap-2">
              <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
                {props.sourceSeq !== null ? (
                  gt`Post #${{ number: props.sourceSeq }}`
                ) : (
                  <T>
                    Posts from and to <Var>{props.memberFilter}</Var>
                  </T>
                )}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.selectionAsync();
                  props.onClearFilter();
                }}
                className="min-h-11 min-w-11 items-center justify-center rounded-full px-2 py-1 active:opacity-70"
              >
                <Text textRole="label" className="font-t3-medium text-primary">
                  {gt({ context: "verb, removes the member filter" })`Clear`}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      }
      ListEmptyComponent={
        <Text className="px-5 pt-6 text-center text-sm text-foreground-muted">
          {props.memberFilter === null ? (
            <T>No posts on the board yet</T>
          ) : (
            <T>
              No posts from or to <Var>{props.memberFilter}</Var>
            </T>
          )}
        </Text>
      }
      renderItem={({ item }) => <SwarmPost message={item} />}
    />
  );
}

function SwarmPost(props: { readonly message: SwarmBoardMessage }) {
  const { message } = props;
  const recipients = swarmRecipients(message).join(" ");
  return (
    <View
      className="mx-5 mb-2 gap-1 border-continuous border border-border bg-grouped-card px-3 py-2.5"
      style={{ borderRadius: LIST_SECTION_RADIUS }}
    >
      <View className="flex-row items-center gap-2">
        <Text
          textRole="footnote"
          numberOfLines={1}
          className="shrink font-t3-medium text-foreground"
        >
          {message.agent}
        </Text>
        {recipients ? (
          <Text textRole="label" numberOfLines={1} className="shrink text-foreground-muted">
            <T>
              to <Var>{recipients}</Var>
            </T>
          </Text>
        ) : null}
        <View className="flex-1" />
        <Text textRole="caption" className="shrink-0 tabular-nums text-foreground-muted">
          {swarmPostTime(message.time)}
        </Text>
      </View>
      <Text textRole="footnote" selectable className="text-foreground">
        {tokenizeSwarmMessage(message.text).map((token) =>
          token.kind === "text" ? (
            token.value
          ) : (
            <Text
              key={token.start}
              className={cn(
                "font-t3-medium",
                token.kind === "all" ? "text-adaptive-amber-700-300" : "text-primary",
              )}
            >
              {token.value}
            </Text>
          ),
        )}
      </Text>
    </View>
  );
}
