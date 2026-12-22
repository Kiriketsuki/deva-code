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
    [600, ["pullRequests", "wakeLabel", "pin", "threadCount"]],
    [410, ["wakeLabel", "pin", "threadCount"]],
    [360, ["pin", "threadCount"]],
    [312, []],
  ])("drops the least useful parts first at %i dp", (width, expected) => {
    expect(shown({ width })).toEqual(expected);
  });

  it("keeps every part without a queue count", () => {
    expect(shown({ counts: { openNeedsYou: 0, openWaits: 0 } })).toHaveLength(4);
  });
});
