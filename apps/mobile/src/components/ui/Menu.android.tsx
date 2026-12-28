import * as Haptics from "expo-haptics";
import { cloneElement, isValidElement, type ReactElement } from "react";
import type { GestureResponderEvent, PressableProps } from "react-native";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import type { MenuProps } from "./Menu.types";

const LONG_PRESS_MS = 500;

/** The time between finger down and finger up on the native side. NaN for a click without a touch. */
function touchDuration(event: GestureResponderEvent): number {
  const touch = event.touchHistory?.touchBank[Number(event.nativeEvent.identifier)];
  return touch ? touch.currentTimeStamp - touch.startTimeStamp : Number.NaN;
}

export function Menu(props: MenuProps) {
  if (props.shouldOpenOnLongPress && isValidElement(props.children)) {
    const child = props.children as ReactElement<PressableProps>;
    const { onPress } = child.props;
    // A child without a tap can fill its menu during the long press, so its menu may start empty.
    const keepsTap = onPress != null && props.actions.every((action) => action.attributes?.hidden);
    return (
      <AndroidAnchoredMenu
        actions={props.actions}
        className={props.className}
        title={props.title}
        style={props.style}
        onPressAction={props.onPressAction}
      >
        {(open) => {
          if (keepsTap) return child;
          const openMenu = () => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            open();
          };
          return cloneElement(child, {
            delayLongPress: LONG_PRESS_MS,
            onLongPress: () => {
              if (props.canOpen?.() !== false) openMenu();
            },
            // React Native calls this after a long press too, if its JS timer is late or a small
            // move of the finger stopped the timer. The native times still show the long press.
            onPress: (event) => {
              if (touchDuration(event) >= LONG_PRESS_MS && props.canOpen?.() !== false) openMenu();
              else onPress?.(event);
            },
            ...(onPress == null ? { android_disableSound: true } : {}),
          });
        }}
      </AndroidAnchoredMenu>
    );
  }
  return (
    <AndroidAnchoredMenu
      actions={props.actions}
      accessibilityLabel={props.accessibilityLabel}
      className={props.className}
      title={props.title}
      style={props.style}
      onPressAction={props.onPressAction}
    >
      {props.children}
    </AndroidAnchoredMenu>
  );
}
