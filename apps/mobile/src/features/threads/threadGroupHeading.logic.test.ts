import { describe, expect, it } from "vite-plus/test";

import { resolveGroupHeadingParts } from "./threadGroupHeading.logic";

const heading = {
  group: { id: "g", name: "A long group name", icon: { kind: "emoji", emoji: "🚀" }, pinned: true },
  depth: 1,
  dot: "working",
  pullRequestCount: 3,
  count: 12,
  partial: false,
} as unknown as Parameters<typeof resolveGroupHeadingParts>[0]["heading"];
const parts = (input: Partial<Parameters<typeof resolveGroupHeadingParts>[0]>) =>
  resolveGroupHeadingParts({
    heading,
    wakeLabel: "in 3h",
    counts: { openNeedsYou: 1, openWaits: 1 },
    width: 312,
    chevronWidth: 20,
    fontScale: 1,
    ...input,
  });
const shown = (input: Parameters<typeof parts>[0]) =>
  Object.entries(parts(input))
    .filter(([, visible]) => visible)
    .map(([part]) => part);

describe("resolveGroupHeadingParts", () => {
  it.each([
    [600, ["dot", "pullRequests", "wakeLabel", "pin", "threadCount"]],
    [410, ["dot", "wakeLabel", "pin", "threadCount"]],
    [360, ["dot", "pin", "threadCount"]],
    [312, ["dot"]],
  ])("drops the least useful parts first at %i dp", (width, expected) => {
    expect(shown({ width })).toEqual(expected);
  });

  it("keeps every part without a queue count", () => {
    expect(shown({ counts: { openNeedsYou: 0, openWaits: 0 } })).toHaveLength(5);
  });

  it("drops the attention dot only beside the red count", () => {
    const attention = { ...heading, dot: "attention" as const };
    expect(parts({ heading: attention }).dot).toBe(false);
    expect(parts({ heading: attention, counts: { openNeedsYou: 0, openWaits: 1 } }).dot).toBe(true);
  });
});
