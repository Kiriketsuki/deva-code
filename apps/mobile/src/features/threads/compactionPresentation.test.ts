import {
  COMPACTION_URGENT_RATIO,
  COMPACTION_WARNING_RATIO,
  deriveCompactionProximity,
} from "@deva/client-runtime/state/compaction-proximity";
import { expect, it } from "vite-plus/test";
import { compactionMeterPresentation, compactionPresentation } from "./compactionPresentation";

it.each([
  [74, "text-foreground-muted"],
  [COMPACTION_WARNING_RATIO * 100, "text-warning-foreground"],
  [COMPACTION_URGENT_RATIO * 100, "text-danger-foreground"],
] as const)("shows %i percent in the mobile meter with %s", (percent, color) => {
  const proximity = deriveCompactionProximity({ usedTokens: percent, autoCompactThreshold: 100 });
  expect(compactionMeterPresentation({ proximity, canStart: true, permitted: true })).toEqual({
    value: `${percent}%`,
    label: `Context usage at ${percent}% of threshold`,
    color,
    actionLabel: "Compact now",
  });
});

it("hides Compact now when the composer, permission or usage blocks it", () => {
  const proximity = deriveCompactionProximity({ usedTokens: 90, maxTokens: 100 });
  expect(
    compactionMeterPresentation({ proximity, canStart: false, permitted: true }).actionLabel,
  ).toBeNull();
  expect(
    compactionMeterPresentation({ proximity, canStart: true, permitted: false }).actionLabel,
  ).toBeNull();
  expect(
    compactionMeterPresentation({
      proximity: { status: "unavailable" },
      canStart: true,
      permitted: true,
    }),
  ).toEqual({
    value: "?",
    label: "Context usage not reported by this provider",
    color: "text-foreground-muted",
    actionLabel: null,
  });
});

it("only exposes a compaction summary and savings after completion", () => {
  const input = { label: "Context compaction failed", locale: "en", active: false };
  const counts = { beforeTokenCount: 500, afterTokenCount: 100 };
  expect(
    compactionPresentation({
      ...input,
      active: true,
      compacting: "Compacting before the cache expires…",
      item: { status: "running" },
    }).label,
  ).toBe("Compacting before the cache expires…");
  expect(
    compactionPresentation({ ...input, active: true, item: { status: "running", ...counts } }),
  ).toMatchObject({
    label: "Compacting context...",
    expandable: false,
    tokens: null,
  });
  expect(
    compactionPresentation({
      ...input,
      item: { status: "failed", summary: "No space", ...counts },
    }),
  ).toMatchObject({
    label: "Context compaction failed · No space",
    expandable: false,
    tokens: null,
  });
  expect(
    compactionPresentation({
      ...input,
      item: { status: "completed", summary: " Current plan ", ...counts },
    }),
  ).toMatchObject({
    label: "Context compacted",
    expandable: true,
    summary: "Current plan",
    tokens: { before: "500", after: "100" },
  });
});
