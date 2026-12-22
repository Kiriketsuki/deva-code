import { describe, expect, it } from "vite-plus/test";

import {
  needsYouPriorityVariant,
  threadQueueTabDotTone,
  threadQueueTabStatus,
  waitStatusVariant,
} from "./coordinatorQueues.logic";

describe("coordinatorQueues.logic", () => {
  it("gives each priority its own variant and keeps an open wait muted", () => {
    expect(needsYouPriorityVariant("urgent")).toBe("destructive");
    expect(needsYouPriorityVariant("high")).toBe("warning");
    expect(needsYouPriorityVariant("normal")).toBe("info");
    expect(needsYouPriorityVariant("low")).toBe("secondary");
    expect(waitStatusVariant("open")).not.toMatch(/warning|destructive|error/);
  });

  it("puts Needs You before waits in the tab status", () => {
    expect(threadQueueTabStatus(null)).toBeNull();
    expect(threadQueueTabStatus({ openNeedsYou: 0, openWaits: 0, activeDecisions: 2 })).toBeNull();
    expect(threadQueueTabStatus({ openNeedsYou: 0, openWaits: 1, activeDecisions: 0 })).toBe(
      "waiting",
    );
    expect(threadQueueTabStatus({ openNeedsYou: 1, openWaits: 3, activeDecisions: 0 })).toBe(
      "needs_you",
    );
  });

  it("makes only the Needs You dot urgent", () => {
    expect(threadQueueTabDotTone("needs_you")).toBe("urgent");
    expect(threadQueueTabDotTone("waiting")).toBe("muted");
    expect(threadQueueTabDotTone(null)).toBeNull();
  });
});
