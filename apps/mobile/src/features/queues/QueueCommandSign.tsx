import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { BusyMark } from "../../components/ui/BusyMark";
import type { QueueItemSign } from "./useQueueItemCommand";

/** The line of a command. `showBusy` adds its state where the tapped button is not on screen. */
export function QueueCommandSign(props: {
  readonly sign: QueueItemSign;
  readonly showBusy: boolean;
  readonly maxFontSizeMultiplier?: number | undefined;
}) {
  const { sign } = props;
  const busy = props.showBusy && sign.busy;
  if (!busy && sign.line === null) return null;
  return (
    <View className="gap-1 py-1">
      {busy ? (
        <View className="flex-row items-center gap-1.5">
          <BusyMark colorClassName="accent-foreground" />
          <Text textRole="footnote" className="shrink font-t3-semibold">
            {sign.busyLabel}
          </Text>
        </View>
      ) : null}
      {sign.line !== null ? (
        <Text textRole="footnote" maxFontSizeMultiplier={props.maxFontSizeMultiplier}>
          {sign.line}
        </Text>
      ) : null}
    </View>
  );
}
