import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";

export function VisualUnavailable(props: {
  readonly message: string;
  readonly onRetry?: () => void;
}) {
  const gt = useGT();
  return (
    <View className="grow items-center justify-center gap-2 p-3">
      <Text
        accessibilityRole="alert"
        textRole="footnote"
        className="text-center text-foreground-secondary"
      >
        {props.message}
      </Text>
      {props.onRetry ? (
        <PillAction icon="arrow.clockwise" label={gt`Retry`} onPress={props.onRetry} />
      ) : null}
    </View>
  );
}
