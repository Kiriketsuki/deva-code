import { useState } from "react";
import type { MoneySummary } from "@deva/contracts";
import { spendCue } from "@deva/client-runtime/state/usage";

export function useSpendDisclosure(data: MoneySummary, threadId?: string) {
  const [open, setOpen] = useState(false);
  const cue = spendCue(data.metered, data.statuses);
  return {
    cue,
    expanded: open && (!threadId || data.metered),
    toggle: () => setOpen((value) => !value),
  };
}
