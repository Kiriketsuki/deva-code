import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import type { ParkedShelf } from "./home-view";

function ShelfLink(props: { readonly label: string; readonly onPress: () => void }) {
  const gt = useGT();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityHint={gt`Shows them in Threads.`}
      className="min-h-12 min-w-12 flex-row items-center gap-1 rounded-lg active:bg-card"
      onPress={props.onPress}
    >
      <Text textRole="label" className="shrink text-foreground-muted">
        {props.label}
      </Text>
      <SymbolView name="chevron.right" size={12} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

/** The last line of a group screen: what the group holds in the shelves of `Threads`. */
export function ParkedThreadsLine(props: {
  readonly settled: number;
  readonly snoozed: number;
  /** The machines hold older settled threads that the phone did not load. */
  readonly moreSettled: boolean;
  readonly onOpen: (shelf: ParkedShelf) => void;
}) {
  const gt = useGT();
  const { settled, snoozed, onOpen } = props;
  if (settled === 0 && snoozed === 0) return null;
  const settledCount = `${settled}${props.moreSettled ? "+" : ""}`;
  return (
    <View className="flex-row flex-wrap items-center gap-x-5 px-5 py-1">
      {settled > 0 ? (
        <ShelfLink
          label={gt`${{ count: settledCount }} settled`}
          onPress={() => onOpen("settled")}
        />
      ) : null}
      {snoozed > 0 ? (
        <ShelfLink label={gt`${{ count: snoozed }} snoozed`} onPress={() => onOpen("snoozed")} />
      ) : null}
    </View>
  );
}
