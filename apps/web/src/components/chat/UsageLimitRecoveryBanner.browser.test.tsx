import { RunId } from "@deva/contracts";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { useUsageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

const RESET_AT = "2099-01-07T12:00:00.000Z";
const STOPPED_AT = "2026-01-01T12:00:00.000Z";
const runId = RunId.make("run-1");

function Banner({ quotaReturnedAt }: { quotaReturnedAt?: string }) {
  const item = useUsageLimitRecoveryBannerItem({
    runId,
    errorCode: null,
    resetAt: RESET_AT,
    stoppedAt: STOPPED_AT,
    settled: false,
    requestPending: false,
    snoozedUntil: null,
    recovery: { runId, resetAt: RESET_AT, autoResume: false, snooze: false, quotaReturnedAt },
    timestampFormat: "24-hour",
    onChange: async () => {},
  });
  return (
    <div>
      <p>{item?.description}</p>
      {item?.actions}
    </div>
  );
}

it("shows the limit as over only for a quota that came back after the failure", async () => {
  for (const { quotaReturnedAt, text, action, snooze } of [
    {
      quotaReturnedAt: "2026-01-01T18:00:00.000Z",
      text: /^Reset /,
      action: "Resume now",
      snooze: false,
    },
    {
      quotaReturnedAt: "2026-01-01T11:00:00.000Z",
      text: /^Resets /,
      action: "Resume at reset",
      snooze: true,
    },
  ]) {
    await using screen = await render(<Banner quotaReturnedAt={quotaReturnedAt} />);
    await expect.element(screen.getByText(text)).toBeVisible();
    await expect.element(screen.getByRole("button", { name: action })).toBeEnabled();
    const sleep = expect.element(screen.getByRole("button", { name: "Snooze until reset" }));
    await (snooze ? sleep.toBeEnabled() : sleep.toBeDisabled());
  }
});
