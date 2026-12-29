import type { GestureResponderEvent, PressableProps } from "react-native";

const LONG_PRESS_MS = 500;

// Movement can cancel the JS timer, and a busy JS thread can delay it past release.
// Keyboard and accessibility clicks have no native touch record.
export function isLongPress(event: GestureResponderEvent) {
  const touch = event.touchHistory?.touchBank[Number(event.nativeEvent.identifier)];
  return touch != null && touch.currentTimeStamp - touch.startTimeStamp >= LONG_PRESS_MS;
}

export function longPressHandlers(
  onPress: PressableProps["onPress"],
  onLongPress: NonNullable<PressableProps["onLongPress"]>,
) {
  return {
    delayLongPress: LONG_PRESS_MS,
    onLongPress,
    onPress: (event: GestureResponderEvent) => {
      if (isLongPress(event)) onLongPress(event);
      else onPress?.(event);
    },
  };
}
