import { groupChecklistItemsByCategory } from "@deva/client-runtime/state/handheld-compaction";
import type { HandheldCompactionChecklistItem } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  computeHandheldThresholdTickPercent,
  flattenVisibleChecklistItems,
  hasSelectedReseedContent,
  moveChecklistFocusIndex,
  providerSupportsHandheldCompaction,
  ratioFromThresholdPercent,
  thresholdPercentFromRatio,
} from "./handheldCompaction.logic";

function item(
  id: string,
  category: HandheldCompactionChecklistItem["category"],
  checked = true,
): HandheldCompactionChecklistItem {
  return {
    id,
    category,
    text: `Item ${id}`,
    checked,
    source: "extracted",
    tokenEstimate: 100,
  };
}

describe("handheldCompaction.logic", () => {
  it("gates provider support on freshContext and handheld capabilities, not native /compact", () => {
    expect(
      providerSupportsHandheldCompaction({
        freshContextSupported: true,
        driverKind: "antigravity",
      }),
    ).toBe(true);
    expect(
      providerSupportsHandheldCompaction({
        freshContextSupported: true,
        driverKind: "acpRegistry",
      }),
    ).toBe(true);
    expect(
      providerSupportsHandheldCompaction({
        freshContextSupported: false,
        driverKind: "claudeAgent",
      }),
    ).toBe(false);
    expect(
      providerSupportsHandheldCompaction({
        freshContextSupported: true,
        driverKind: null,
      }),
    ).toBe(false);
  });

  it("computes the pre-compact threshold tick when enabled", () => {
    expect(
      computeHandheldThresholdTickPercent({
        enabled: false,
        ratio: 0.85,
        maxTokens: 200_000,
        autoCompactThreshold: 160_000,
      }),
    ).toBeNull();

    const tick = computeHandheldThresholdTickPercent({
      enabled: true,
      ratio: 0.85,
      maxTokens: 200_000,
      autoCompactThreshold: 160_000,
    });
    expect(tick).toEqual({
      thresholdTokens: 136_000,
      tickPercent: 68,
    });

    const fallbackTick = computeHandheldThresholdTickPercent({
      enabled: true,
      ratio: 0.8,
      maxTokens: 200_000,
      autoCompactThreshold: null,
    });
    expect(fallbackTick).toEqual({
      thresholdTokens: 160_000,
      tickPercent: 80,
    });
  });

  it("applies the ratio to the resolved native threshold for a known driver", () => {
    expect(
      computeHandheldThresholdTickPercent({
        enabled: true,
        ratio: 0.85,
        maxTokens: 1_000_000,
        autoCompactThreshold: null,
        driverKind: "claudeAgent",
      }),
    ).toEqual({ thresholdTokens: 311_950, tickPercent: 31.195 });
    expect(
      computeHandheldThresholdTickPercent({
        enabled: true,
        ratio: 0.85,
        maxTokens: 1_000_000,
        autoCompactThreshold: 700_000,
        driverKind: "claudeAgent",
      })?.thresholdTokens,
    ).toBe(595_000);
  });

  it("codex with no reported threshold ticks at 85% of the blocking 90% point", () => {
    expect(
      computeHandheldThresholdTickPercent({
        enabled: true,
        ratio: 0.85,
        maxTokens: 1_000_000,
        autoCompactThreshold: null,
        driverKind: "codex",
      }),
    ).toEqual({ thresholdTokens: 765_000, tickPercent: 76.5 });
  });

  it("guards against reseeding with nothing selected", () => {
    expect(hasSelectedReseedContent(null)).toBe(false);
    expect(
      hasSelectedReseedContent({
        items: [item("1", "goal", false)],
        sections: [
          {
            providerKey: "required_sec",
            title: "Required",
            priority: 1,
            markdown: "base",
            included: true,
            required: true,
            tokenEstimate: 10,
          },
        ],
        userNotes: "   ",
      }),
    ).toBe(false);
    expect(
      hasSelectedReseedContent({
        items: [item("1", "goal", true)],
        sections: [],
        userNotes: "",
      }),
    ).toBe(true);
    expect(
      hasSelectedReseedContent({
        items: [item("1", "goal", false)],
        sections: [],
        userNotes: "Carry over auth fix",
      }),
    ).toBe(true);
    expect(
      hasSelectedReseedContent({
        items: [item("1", "goal", false)],
        sections: [
          {
            providerKey: "diff",
            title: "Diff",
            priority: 1,
            markdown: "changes",
            included: true,
            tokenEstimate: 20,
          },
        ],
        userNotes: "",
      }),
    ).toBe(true);
  });

  it("navigates flat visible checklist items skipping collapsed groups", () => {
    const groups = groupChecklistItemsByCategory([
      item("a", "goal"),
      item("b", "decision"),
      item("c", "file"),
    ]);
    const visible = flattenVisibleChecklistItems(groups, new Set(["decision"]));
    expect(visible.map((entry) => entry.id)).toEqual(["a", "c"]);

    expect(moveChecklistFocusIndex(-1, 1, 2)).toBe(0);
    expect(moveChecklistFocusIndex(-1, -1, 2)).toBe(1);
    expect(moveChecklistFocusIndex(0, 1, 2)).toBe(1);
    expect(moveChecklistFocusIndex(1, 1, 2)).toBe(0);
    expect(moveChecklistFocusIndex(0, -1, 2)).toBe(1);
    expect(moveChecklistFocusIndex(0, 1, 0)).toBe(-1);
  });

  it("converts threshold ratios and percents within bounds", () => {
    expect(thresholdPercentFromRatio(0.85)).toBe(85);
    expect(thresholdPercentFromRatio(0.2)).toBe(50);
    expect(thresholdPercentFromRatio(1.2)).toBe(95);
    expect(ratioFromThresholdPercent(85)).toBe(0.85);
    expect(ratioFromThresholdPercent(40)).toBe(0.5);
    expect(ratioFromThresholdPercent(99)).toBe(0.95);
  });
});
