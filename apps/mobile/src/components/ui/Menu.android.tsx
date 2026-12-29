import * as Haptics from "expo-haptics";
import { cloneElement, isValidElement, type ReactElement } from "react";
import type { PressableProps } from "react-native";
import { AndroidAnchoredMenu } from "./AndroidAnchoredMenu.android";
import { longPressHandlers } from "./longPress";
import type { MenuProps } from "./Menu.types";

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
            if (props.canOpen?.() === false) return;
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            open();
          };
          return cloneElement(child, {
            ...longPressHandlers(onPress, openMenu),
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
