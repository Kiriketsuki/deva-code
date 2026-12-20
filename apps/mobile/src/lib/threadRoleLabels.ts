import type { GovernanceRoleId } from "@deva/contracts";
import { msg, type Msg } from "gt-react-native";

export const ROLE_LABELS: Record<GovernanceRoleId, string | Msg> = {
  none: msg({ context: "thread role preset, no role selected" })`None`,
  owner: msg({ context: "thread role preset" })`Owner`,
  orch: msg({ context: "thread role preset" })`Orch`,
  worker: msg({ context: "thread role preset" })`Worker`,
  reviewer: msg({ context: "thread role preset" })`Reviewer`,
};
