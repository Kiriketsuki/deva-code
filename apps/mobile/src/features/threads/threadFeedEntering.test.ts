import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { freshMessageEntrance } from "./threadFeedEntering";

const FRESH = "2026-01-01T00:00:09.000Z";
const OLD = "2026-01-01T00:00:01.000Z";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-01-01T00:00:10.000Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(["user", "assistant"] as const)("shows a fresh %s message at once on Android", (role) => {
  expect(freshMessageEntrance("android", role, FRESH)).toBeNull();
});

it("animates only fresh messages on iOS", () => {
  expect(freshMessageEntrance("ios", "user", FRESH)).toBe("fade-in-down");
  expect(freshMessageEntrance("ios", "assistant", FRESH)).toBe("fade-in");
  expect(freshMessageEntrance("ios", "user", OLD)).toBeNull();
  expect(freshMessageEntrance("ios", "assistant", "")).toBeNull();
});
