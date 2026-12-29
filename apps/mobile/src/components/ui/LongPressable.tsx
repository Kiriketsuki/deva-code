import { Pressable, type PressableProps } from "react-native";
import { longPressHandlers } from "./longPress";

export function LongPressable(props: PressableProps) {
  if (!props.onLongPress) return <Pressable {...props} />;
  return <Pressable {...props} {...longPressHandlers(props.onPress, props.onLongPress)} />;
}
