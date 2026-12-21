import type { MoneySummary } from "@deva/contracts";
import { expect, it } from "vite-plus/test";
import { useSpendDisclosure } from "./useSpendDisclosure";
import { act } from "react";
import { createRoot } from "react-dom/client";
const data: MoneySummary = {
  total: 5,
  hour: 1,
  metered: true,
  unpriced: 0,
  polling: false,
  balances: [],
  rows: [{ group: "model", name: "example-model", usd: 5 }],
  statuses: [
    {
      scope: "global",
      id: "g",
      target: "global",
      period: "daily",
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

function ThreadSpend({ metered }: { metered: boolean }) {
  const { cue, expanded, toggle } = useSpendDisclosure({ ...data, metered }, "thread");
  return (
    <button onClick={toggle}>
      {cue}
      {expanded ? data.rows[0]?.name : null}
    </button>
  );
}
it("closes a thread breakdown on subscriptions and keeps the cap warning", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  try {
    await act(async () => root.render(<ThreadSpend metered />));
    expect(element.textContent).not.toContain("example-model");
    await act(async () => element.querySelector("button")?.click());
    expect(element.textContent).toContain("example-model");
    await act(async () => root.render(<ThreadSpend metered={false} />));
    expect(element.textContent).toBe("blocked");
  } finally {
    await act(async () => root.unmount());
  }
});
