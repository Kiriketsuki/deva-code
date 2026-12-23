import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";

import { quotaAlertAtom } from "../../../state/priorityQuota";

/** The quota badge of the Usage tab: its short text, and what a screen reader says for it. */
export function useUsageBadge() {
  const gt = useGT();
  const alert = useAtomValue(quotaAlertAtom);
  if (alert === null) return null;
  const { lowestPct } = alert;
  return lowestPct === null
    ? { text: "!", label: gt`Quota notice` }
    : { text: `${lowestPct}%`, label: gt`Low quota, ${{ percent: lowestPct }}% left` };
}
