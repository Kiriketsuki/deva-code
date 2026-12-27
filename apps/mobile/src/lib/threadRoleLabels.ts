import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import { draftConstitution } from "./draftConstitution";
import { constitutionRole } from "@deva/client-runtime/state/constitution-role";
import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  type EnvironmentTemplate,
  type GovernanceRoleId,
  type ThreadConstitutionInput,
  type ThreadConstitutionSummary,
} from "@deva/contracts";
import { msg, type Msg, type useMessages } from "gt-react-native";

export const ROLE_LABELS: Record<GovernanceRoleId, string | Msg> = {
  none: msg({ context: "thread role preset, no role selected" })`None`,
  answerer: msg("Answerer"),
  owner: msg({ context: "thread role preset" })`Owner`,
  orch: msg({ context: "thread role preset" })`Orch`,
  worker: msg({ context: "thread role preset" })`Worker`,
  reviewer: msg({ context: "thread role preset" })`Reviewer`,
};

export function constitutionRoleLabel(
  template: EnvironmentTemplate,
  current:
    | {
        threadRole?: GovernanceRoleId | undefined;
        customRoleId?: string | null | undefined;
        customRoleName?: string | undefined;
      }
    | null
    | undefined,
  settings: ThreadRoleSettings | null,
  m: ReturnType<typeof useMessages>,
) {
  const role = constitutionRole(template, settings);
  const custom = current?.customRoleId ?? undefined;
  const id = current?.threadRole ?? "none";
  const matches = role.threadRole === id && role.customRoleId === custom;
  const name =
    current?.customRoleName ??
    findCustomRoleDefinition(settings, custom)?.name ??
    custom ??
    (matches ? template.name : ROLE_LABELS[id] ? m(ROLE_LABELS[id]) : id);
  return { matches, name };
}

export function composerRoleLabel(
  template: EnvironmentTemplate,
  current: ThreadConstitutionInput | ThreadConstitutionSummary | null | undefined,
  pending: boolean,
  settings: ThreadRoleSettings | null,
  m: ReturnType<typeof useMessages>,
) {
  const identity = pending ? draftConstitution(current ?? undefined, template, settings) : current;
  if (
    template.id === DEFAULT_ENVIRONMENT_TEMPLATE_ID &&
    !identity?.customRoleId &&
    (!identity?.threadRole || identity.threadRole === "none")
  )
    return null;
  return identity ? constitutionRoleLabel(template, identity, settings, m).name : template.name;
}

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
