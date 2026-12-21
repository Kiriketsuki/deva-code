import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import type { GovernanceRoleId } from "@deva/contracts";
import { msg, type Msg, type useMessages } from "gt-react-native";

export const ROLE_LABELS: Record<GovernanceRoleId, string | Msg> = {
  none: msg({ context: "thread role preset, no role selected" })`None`,
  answerer: msg("Answerer"),
  owner: msg({ context: "thread role preset" })`Owner`,
  orch: msg({ context: "thread role preset" })`Orch`,
  worker: msg({ context: "thread role preset" })`Worker`,
  reviewer: msg({ context: "thread role preset" })`Reviewer`,
};

export function resolveMobileThreadRoleLabel({
  role,
  customRoleId,
  customRoleName,
  settings,
  m,
}: {
  role: GovernanceRoleId;
  customRoleId: string | undefined;
  customRoleName: string | undefined;
  settings: ThreadRoleSettings | null | undefined;
  m: ReturnType<typeof useMessages>;
}) {
  return (
    customRoleName ?? findCustomRoleDefinition(settings, customRoleId)?.name ?? m(ROLE_LABELS[role])
  );
}
