import { constitutionRole } from "@deva/client-runtime/state/constitution-role";
import {
  findCustomRoleDefinition,
  type ThreadRoleSettings,
} from "@deva/client-runtime/state/thread-governance";
import {
  isBuiltInEnvironmentTemplateId,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type ServerSettings,
  type ThreadConstitutionInput,
} from "@deva/contracts";

export function draftTemplateId(
  id: EnvironmentTemplateId | undefined,
  settings: Pick<ServerSettings, "environmentTemplates"> | null | undefined,
) {
  return id && settings && !isBuiltInEnvironmentTemplateId(id) && !settings.environmentTemplates[id]
    ? "default"
    : id;
}

export function portableRole(
  input: ThreadConstitutionInput,
  settings: ThreadRoleSettings | null | undefined,
): ThreadConstitutionInput {
  if (!settings || !input.customRoleId || findCustomRoleDefinition(settings, input.customRoleId))
    return input;
  // A missing definition may have denied writes, merges or delegation. Keep its fail-closed
  // reference unless the base already grants none of those permissions.
  return input.threadRole === "reviewer" || input.threadRole === "answerer"
    ? { ...input, customRoleId: null }
    : { ...input, threadRole: input.threadRole ?? "none" };
}

export function draftConstitution(
  input: ThreadConstitutionInput | undefined,
  template: EnvironmentTemplate,
  settings: ThreadRoleSettings | null,
): ThreadConstitutionInput {
  if (input?.threadRole || input?.customRoleId) return portableRole(input, settings);
  const { threadRole, customRoleId, promptSnapshot } = constitutionRole(template, settings);
  return { threadRole, customRoleId, promptSnapshot, ...input };
}
