import { describe, expect, it, vi } from "vite-plus/test";

const native = vi.hoisted(() => ({
  enabled: false,
  Platform: { OS: "android" },
  AppState: { currentState: "active", addEventListener: vi.fn() },
  listeners: new Set<(enabled: boolean) => void>(),
}));

vi.mock("react-native", () => ({
  AppState: native.AppState,
  Platform: native.Platform,
  AccessibilityInfo: {
    addEventListener: (_event: string, listener: (enabled: boolean) => void) => {
      native.listeners.add(listener);
      return { remove: () => native.listeners.delete(listener) };
    },
    isReduceMotionEnabled: () => Promise.resolve(native.enabled),
  },
}));

import { isScreenPollingEnabled, readReduceMotionEnabled, subscribeReduceMotion } from "./appState";

describe("reduce motion store", () => {
  it("reads as reduced until the native seed lands", async () => {
    native.enabled = false;
    const unsubscribe = subscribeReduceMotion(() => undefined);
    expect(readReduceMotionEnabled()).toBe(true);
    await Promise.resolve();
    expect(readReduceMotionEnabled()).toBe(false);
    unsubscribe();
  });

  it("keeps the value current between observers without notifying again", async () => {
    // Seeded by the first test; a later observer starts from the known value.
    const onChange = vi.fn();
    subscribeReduceMotion(onChange)();
    expect(readReduceMotionEnabled()).toBe(false);

    // Changed while nobody listened: the native listener still reports it.
    for (const listener of native.listeners) listener(true);
    const unsubscribe = subscribeReduceMotion(onChange);
    expect(readReduceMotionEnabled()).toBe(true);
    await Promise.resolve();
    expect(onChange).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("screen polling", () => {
  it.each([
    { OS: "android", state: "active", enabled: true },
    { OS: "android", state: "background", enabled: false },
    { OS: "ios", state: "inactive", enabled: true },
    { OS: "ios", state: "background", enabled: true },
  ])("on $OS while $state: $enabled", ({ OS, state, enabled }) => {
    native.Platform.OS = OS;
    native.AppState.currentState = state;
    expect(isScreenPollingEnabled()).toBe(enabled);
  });
});
