import "~/index.css";
import {
  COMPACTION_WARNING_RATIO,
  COMPACTION_URGENT_RATIO,
  deriveCompactionProximity,
} from "@deva/client-runtime/state/compaction-proximity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { CompactionMeter } from "./CompactionMeter";

it.each([
  [74, "neutral"],
  [COMPACTION_WARNING_RATIO * 100, "warning"],
  [COMPACTION_URGENT_RATIO * 100, "urgent"],
] as const)("shows %i percent and the %s level with exact token counts", async (percent, level) => {
  const onCompact = vi.fn();
  const proximity = deriveCompactionProximity({
    usedTokens: percent * 1000,
    maxTokens: 200_000,
    autoCompactThreshold: 100_000,
  });
  await using screen = await render(
    <CompactionMeter proximity={proximity} compact={level === "neutral"} onCompact={onCompact} />,
    { router: false },
  );
  const trigger = screen.getByRole("button", { name: `Context usage at ${percent}% of threshold` });
  await expect.element(trigger).toHaveAttribute("data-level", level);
  await trigger.click();
  for (const text of [`${percent},000`, "200,000", "100,000", "Automatic compaction"]) {
    await expect.element(page.getByText(text, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: "Compact now" }).click();
  expect(onCompact).toHaveBeenCalledOnce();
});

it("shows a tooltip without a percentage when the provider reports no limit", async () => {
  await using screen = await render(
    <CompactionMeter proximity={{ status: "unavailable" }} compact />,
    { router: false },
  );
  const label = "Context usage not reported by this provider";
  await screen.getByRole("button", { name: label }).hover();
  await expect.element(page.getByText(label, { exact: true })).toBeVisible();
  await expect.element(page.getByText(/\d+%/)).not.toBeInTheDocument();
});
