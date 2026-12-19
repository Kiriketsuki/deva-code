import type { EnvironmentTemplateId, ThreadToolOverrides } from "@deva/contracts";

function normalizeSkillOverrides(
  skills: Readonly<Record<string, boolean>> | undefined,
): Record<string, boolean> | undefined {
  if (skills === undefined) return undefined;
  const entries = Object.entries(skills).filter(([name]) => name.trim().length > 0);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

/**
 * Builds wire `ThreadToolOverrides` from draft template and skill overrides,
 * omitting absent keys so Effect `Schema.optionalKey` invariants hold.
 */
export function buildDraftToolOverrides(input: {
  readonly templateId?: EnvironmentTemplateId | undefined;
  readonly skillOverrides?: Readonly<Record<string, boolean>> | undefined;
}): ThreadToolOverrides | undefined {
  const skills = normalizeSkillOverrides(input.skillOverrides);
  if (input.templateId === undefined && skills === undefined) {
    return undefined;
  }
  return {
    ...(input.templateId === undefined ? {} : { templateId: input.templateId }),
    ...(skills === undefined ? {} : { skills }),
  };
}

/**
 * Extracts draft-persisted template and skill overrides from a `ThreadToolOverrides` payload.
 */
export function extractDraftToolOverrides(toolOverrides: ThreadToolOverrides | undefined): {
  readonly templateId?: EnvironmentTemplateId;
  readonly skillOverrides?: Readonly<Record<string, boolean>>;
} {
  if (toolOverrides === undefined) return {};
  const skills = normalizeSkillOverrides(toolOverrides.skills);
  return {
    ...(toolOverrides.templateId === undefined ? {} : { templateId: toolOverrides.templateId }),
    ...(skills === undefined ? {} : { skillOverrides: skills }),
  };
}

/**
 * Pins a human-invoked `$skill` to thread overrides without mutating the base template
 * or dropping existing `templateId` / `mcpServers` / `skills` overrides.
 */
export function pinSkillInToolOverrides(
  current: ThreadToolOverrides | undefined,
  skillName: string,
): ThreadToolOverrides {
  const trimmed = skillName.trim();
  const existingSkills = normalizeSkillOverrides(current?.skills);
  const lowered = trimmed.toLowerCase();
  const dedupedExisting =
    existingSkills === undefined || trimmed.length === 0
      ? existingSkills
      : Object.fromEntries(
          Object.entries(existingSkills).filter(([name]) => name.toLowerCase() !== lowered),
        );
  const nextSkills = trimmed.length > 0 ? { ...dedupedExisting, [trimmed]: true } : existingSkills;
  return {
    ...(current?.templateId === undefined ? {} : { templateId: current.templateId }),
    ...(current?.mcpServers === undefined ? {} : { mcpServers: { ...current.mcpServers } }),
    ...(nextSkills === undefined ? {} : { skills: nextSkills }),
  };
}
