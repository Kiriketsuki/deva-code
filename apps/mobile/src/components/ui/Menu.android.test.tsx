import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { GestureResponderEvent, PressableProps } from "react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import type { MenuProps } from "./Menu.types";

const open = vi.fn();

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. The Android Menu stays real. */
vi.mock("expo-haptics", () => ({
  impactAsync: () => Promise.resolve(),
  ImpactFeedbackStyle: { Medium: "medium" },
}));
vi.mock("./AndroidAnchoredMenu.android", () => ({
  AndroidAnchoredMenu: (props: { readonly children: (open: () => void) => ReactNode }) =>
    props.children(open),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

const { Menu } = await import("./Menu.android");

const SEND = [{ id: "queue", title: "Queue" }];

/** A release as React Native reports it. The touch bank holds the times of the native events. */
const release = (start: number | undefined, end: number | undefined) =>
  ({
    nativeEvent: { identifier: 0 },
    touchHistory: { touchBank: [{ startTimeStamp: start, currentTimeStamp: end }] },
  }) as unknown as GestureResponderEvent;

function renderMenu(menu: Partial<MenuProps> = {}, onPress: (() => void) | null = vi.fn()) {
  open.mockClear();
  let pressable: PressableProps = {};
  const Trigger = (props: PressableProps) => {
    pressable = props;
    return null;
  };
  const root = createRoot(document.createElement("div"));
  const render = (more: Partial<MenuProps> = {}) =>
    act(() =>
      root.render(
        <Menu actions={SEND} shouldOpenOnLongPress {...menu} {...more}>
          <Trigger {...(onPress ? { onPress } : {})} />
        </Menu>,
      ),
    );
  render();
  return { onPress, render, props: () => pressable };
}

describe("a long press menu on Android", () => {
  it.each([500, 601, 5_000])("opens and does not tap after %i ms", (held) => {
    const { onPress, props } = renderMenu();
    props().onPress?.(release(10_000, 10_000 + held));
    expect(open).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
  });

  it.each([0, 300, 499])("taps after %i ms", (held) => {
    const { onPress, props } = renderMenu();
    props().onPress?.(release(10_000, 10_000 + held));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("uses one limit for the timer and for the release", () => {
    const { props } = renderMenu();
    const limit = props().delayLongPress!;
    props().onPress?.(release(0, limit - 1));
    expect(open).not.toHaveBeenCalled();
    props().onPress?.(release(0, limit));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a click of TalkBack or a keyboard", { nativeEvent: {}, touchHistory: null }],
    ["a touch without a start time", release(undefined, 10_000)],
    ["a touch without an end time", release(10_000, undefined)],
  ])("taps on %s", (_name, event) => {
    const { onPress, props } = renderMenu();
    props().onPress?.(event as unknown as GestureResponderEvent);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ["no entry", []],
    ["only hidden entries", [{ id: "a", title: "A", attributes: { hidden: true } }]],
  ])("keeps the tap at each length with %s", (_name, actions) => {
    const { onPress, props } = renderMenu({ actions });
    // Without this handler React Native calls onPress also after its long press timer.
    expect(props().onLongPress).toBeUndefined();
    props().onPress?.(release(0, 5_000));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("lets a child without a tap fill an empty menu during the long press", () => {
    const { props } = renderMenu({ actions: [] }, null);
    props().onLongPress?.(release(0, 500));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a long press while the menu cannot open", () => {
    const { onPress, props } = renderMenu({ canOpen: () => false });
    props().onLongPress?.(release(0, 500));
    props().onPress?.(release(0, 5_000));
    expect(open).not.toHaveBeenCalled();
    expect(onPress).not.toHaveBeenCalled();
    props().onPress?.(release(0, 100));
    expect(open).not.toHaveBeenCalled();
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("measures the finger that let go, not another finger on the screen", () => {
    const { onPress, props } = renderMenu();
    props().onPress?.({
      nativeEvent: { identifier: 1 },
      touchHistory: {
        touchBank: [
          { startTimeStamp: 0, currentTimeStamp: 5_000 },
          { startTimeStamp: 4_900, currentTimeStamp: 5_000 },
        ],
      },
    } as unknown as GestureResponderEvent);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("uses the entries of the moment of the release", () => {
    const { onPress, props, render } = renderMenu();
    render({ actions: [] });
    props().onPress?.(release(0, 5_000));
    expect(open).not.toHaveBeenCalled();
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
