import type { MoneySummary } from "@deva/contracts";
import { budgetLimitMessage } from "@deva/client-runtime/state/usage";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { MoneyPanel } from "./MoneyPanel";
const data: MoneySummary = {
  total: 5,
  hour: 1,
  metered: true,
  unpriced: 2,
  freeOrSubscriptionTurns: 1,
  polling: false,
  balances: [],
  rows: [{ group: "model", name: "example-model", usd: 5 }],
  statuses: [
    {
      scope: "global",
      id: "g",
      target: "global",
      period: "daily",
      resetAt: 1800000000000,
      limit: 5,
      spent: 5,
      thresholds: [75, 90],
      warning: 90,
      hard: true,
      blocked: true,
      override: false,
    },
  ],
};

import { render } from "../../../test/render";
it("allows a human to grant one turn only when settings are writable", async () => {
  const save = vi.fn();
  const panel = (writable: boolean, thread = false) => (
    <MoneyPanel
      {...(thread ? { threadId: "chosen" } : {})}
      pending={false}
      failed={false}
      writable={writable}
      data={{ ...data, waitingForBudget: thread }}
      save={save}
    />
  );
  await using screen = await render(panel(false));
  expect(screen.container.textContent).toContain("Budget exhausted");
  expect(screen.container.textContent).toContain("Unpriced turns (2)");
  expect(screen.container.textContent).toContain("Free or subscription turns (1)");
  expect(screen.container.textContent).toContain(
    "Resets " + new Date(1800000000000).toLocaleString(),
  );
  expect(screen.container.textContent).not.toContain("Allow one human turn");
  await screen.rerender(panel(true));
  expect(screen.container.textContent).not.toContain("Allow one human turn");
  await screen.rerender(panel(false, true));
  expect(screen.container.textContent).toContain("Waiting for budget");
  expect(screen.container.textContent).not.toContain("Allow one human turn");
  await screen.rerender(panel(true, true));
  expect(screen.container.textContent).toContain(
    "The override applies to the next human message or “Send now” in this thread.",
  );
  await screen.locator.getByRole("button", { name: "Allow one human turn" }).click();
  expect(save).toHaveBeenCalledWith({
    type: "override",
    threadId: "chosen",
    id: "g",
    enabled: true,
  });
});

it("says beside the limit why it cannot save the amount", async () => {
  await using screen = await render(
    <MoneyPanel pending={false} failed={false} writable data={data} save={vi.fn()} />,
  );
  const limit = screen.locator.getByLabelText("Limit in USD");
  const reason = mSource(budgetLimitMessage);
  expect(screen.container.textContent).not.toContain(reason);
  await limit.fill("1.000");
  await expect.element(screen.locator.getByRole("alert")).toHaveTextContent(reason);
  await expect.element(screen.locator.getByRole("button", { name: "Save budget" })).toBeDisabled();
  await limit.fill("7,50");
  await expect.element(screen.locator.getByRole("button", { name: "Save budget" })).toBeEnabled();
  expect(screen.container.textContent).not.toContain(reason);
});
