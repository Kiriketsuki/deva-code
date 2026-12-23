import { describe, expect, it } from "vite-plus/test";
import {
  effectiveHiddenNavigationTabs,
  quotaBadgeTab,
  visibleNavigationTabs,
} from "./navigation-tab-order";

describe("navigation tab order", () => {
  it("keeps the other shared entry available when its remembered holder is hidden", () => {
    const hidden = effectiveHiddenNavigationTabs(
      ["usage", "pullRequests"],
      "threads",
      "pullRequests",
    );
    expect(visibleNavigationTabs(undefined, hidden)).toEqual(["threads", "issues"]);
    const activeHidden = effectiveHiddenNavigationTabs(["issues"], "issues", "issues");
    expect(visibleNavigationTabs(undefined, activeHidden)).toEqual([
      "threads",
      "pullRequests",
      "usage",
    ]);
    expect(
      visibleNavigationTabs(
        undefined,
        effectiveHiddenNavigationTabs(["issues", "pullRequests"], "threads", "issues"),
      ),
    ).toEqual(["threads", "usage"]);
    expect(
      visibleNavigationTabs(undefined, effectiveHiddenNavigationTabs([], "threads", "issues")),
    ).toEqual(["threads", "issues", "usage"]);
  });
});

it("puts the quota badge on Usage, or on Settings while the bar leaves Usage out", () => {
  const badgeFor = (hidden?: string[], capacity?: number) =>
    quotaBadgeTab([...visibleNavigationTabs(undefined, hidden, capacity), "settings"]);
  expect(badgeFor()).toBe("usage");
  expect(badgeFor(["usage"])).toBe("settings");
  expect(badgeFor([], 3)).toBe("settings");
});
