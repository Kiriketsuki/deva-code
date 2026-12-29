import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { GestureResponderEvent, PressableProps } from "react-native";
import { expect, it, vi } from "vite-plus/test";

import type { MenuProps } from "./Menu.types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let menu: MenuProps;
let trigger: PressableProps;
function Trigger(props: PressableProps) {
  trigger = props;
  return null;
}

/* oxlint-disable deva/no-mock-soup-in-tests -- Render the real iOS menu and work row without UIKit. */
vi.mock("@react-native-menu/menu", () => ({
  MenuView: (props: MenuProps) => {
    menu = props;
    return props.children;
  },
}));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "light" }),
}));
vi.mock("react-native", () => ({
  Pressable: Trigger,
  View: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./AppText", () => ({ AppText: () => null }));
/* oxlint-enable deva/no-mock-soup-in-tests */

const { Menu } = await import("./Menu");
const { WorkLogPressable } = await import("../../features/threads/work-log-layout");

function release(held: number) {
  return {
    nativeEvent: { identifier: 0 },
    touchHistory: { touchBank: [{ startTimeStamp: 10, currentTimeStamp: 10 + held }] },
    persist: vi.fn(),
  } as unknown as GestureResponderEvent;
}

it("never sends a long release when UIKit cancels before or during menu preparation", () => {
  const send = vi.fn();
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      <Menu actions={[{ id: "queue", title: "Queue" }]} shouldOpenOnLongPress>
        <Trigger onPress={send} />
      </Menu>,
    ),
  );

  trigger.onPress?.(release(500));
  menu.onMenuInteractionStart?.();
  trigger.onPress?.(release(800));
  menu.onCloseMenu?.();
  expect(send).not.toHaveBeenCalled();

  menu.onMenuInteractionStart?.();
  trigger.onPress?.(release(300));
  expect(send).not.toHaveBeenCalled();
  menu.onCloseMenu?.();
  expect(send).toHaveBeenCalledTimes(1);
  trigger.onPress?.({ nativeEvent: {} } as GestureResponderEvent);
  expect(send).toHaveBeenCalledTimes(2);
});

it("copies the work row instead of expanding it when movement cancels the timer", () => {
  const toggle = vi.fn();
  const copy = vi.fn();
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  act(() =>
    root.render(
      <WorkLogPressable onPress={toggle} onLongPress={copy}>
        {null}
      </WorkLogPressable>,
    ),
  );
  trigger.onPress?.(release(800));
  expect(toggle).not.toHaveBeenCalled();
  expect(copy).toHaveBeenCalledTimes(1);
  trigger.onPress?.(release(300));
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(copy).toHaveBeenCalledTimes(1);
});
