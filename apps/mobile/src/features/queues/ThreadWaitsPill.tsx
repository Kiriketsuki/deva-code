import type { ScopedThreadRef } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { part, plural, useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { coordinatorQueuesGlobal } from "../../state/coordinatorQueues";
import { openThreadWaitCount } from "./queuesScreen.logic";

/** Opens the waits of one thread. Hidden without an open wait, as on web. */
export function ThreadWaitsPill({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const navigation = useNavigation();
  // The list that Home counts, so the pill also drops the waits of a host that Home drops.
  const count = useAtomValue(coordinatorQueuesGlobal.globalSnapshotsAtom, (snapshots) =>
    openThreadWaitCount(
      snapshots.find((entry) => entry.environmentId === environmentId)?.snapshot ?? null,
      threadId,
    ),
  );
  if (count === 0) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Waiting For, ${plural(
        { count },
        { one: part`${{ count }} wait`, other: part`${{ count }} waits` },
      )}`}
      className="min-h-[44px] min-w-[44px] justify-center active:opacity-70"
      onPress={() =>
        navigation.navigate("CoordinatorQueues", {
          section: "waiting-for",
          environmentId,
          threadId,
        })
      }
    >
      <View className="flex-row items-center gap-1 rounded-full bg-subtle px-3 py-1">
        <SymbolView name="clock" size={13} tintColorClassName="accent-icon-muted" />
        <Text className="text-xs text-foreground-muted tabular-nums">{count}</Text>
      </View>
    </Pressable>
  );
}
