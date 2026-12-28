import type {
  EnvironmentTemplate,
  EnvironmentTemplateId,
  ThreadToolOverrides,
} from "@deva/contracts";
import {
  estimateTemplateStartupBudget,
  type TemplateStartupBudgetEstimate,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

export {
  DEVA_TOOLKIT_META,
  PROVIDER_SUPPRESSION_ORDER,
  TEMPLATE_HIERARCHY_ROLE_OPTIONS,
  TEMPLATE_ROLE_OPTIONS,
  countKnownProviderSkills,
  createBlankTemplateDraft,
  createClonedTemplateDraft,
  draftFromTemplate,
  parseTokenList,
  templateFromDraft,
  validateTemplateDraft,
  type ChildTemplatesPolicyKind,
  type TemplateDraftProblem,
  type TemplateEditorDraft,
} from "@deva/client-runtime/state/role-draft";

/** Compact single-line token hint for composer pickers and menus. */
export function formatCompactTemplateBudget(
  estimate: Pick<TemplateStartupBudgetEstimate, "totalTokens">,
  resolve: MessageResolver = mSource,
): string {
  const tokens =
    estimate.totalTokens >= 1_000
      ? `${(estimate.totalTokens / 1_000).toFixed(1)}k`
      : String(estimate.totalTokens);
  return resolve(msg`~${{ tokens }} tok`);
}

export function buildTemplatePickerOptions(input: {
  readonly templates: readonly EnvironmentTemplate[];
  readonly configuredMcpServerNames: readonly string[];
  readonly knownSkillCount: number;
  readonly resolve?: MessageResolver;
}) {
  const resolve = input.resolve ?? mSource;
  return input.templates.map((template) => {
    const { totalTokens } = estimateTemplateStartupBudget({
      template,
      configuredMcpServerNames: input.configuredMcpServerNames,
      knownSkillCount: input.knownSkillCount,
    });
    const tokens = totalTokens.toLocaleString();
    return {
      id: template.id,
      name: template.name,
      description: templatePickerDescription(template, resolve),
      budget: resolve(msg`~${{ tokens }} tokens`),
    };
  });
}

/**
 * Returns the next `ThreadToolOverrides` with `skillName` pinned to `true` for the thread.
 * Preserves existing `templateId`, `mcpServers`, and other `skills` entries without mutating inputs.
 */
export function buildNextThreadSkillOverrides(input: {
  readonly currentOverrides: ThreadToolOverrides | undefined;
  readonly skillName: string;
}): ThreadToolOverrides {
  const normalizedTarget = input.skillName.toLowerCase();
  const nextSkills: Record<string, boolean> = {};
  for (const [name, enabled] of Object.entries(input.currentOverrides?.skills ?? {})) {
    if (name.toLowerCase() !== normalizedTarget) {
      nextSkills[name] = enabled;
    }
  }
  nextSkills[input.skillName] = true;
  return {
    ...(input.currentOverrides?.templateId !== undefined
      ? { templateId: input.currentOverrides.templateId }
      : {}),
    ...(input.currentOverrides?.mcpServers !== undefined
      ? { mcpServers: { ...input.currentOverrides.mcpServers } }
      : {}),
    skills: nextSkills,
  };
}

/**
 * Builds the `ThreadToolOverrides` payload from draft thread state (`templateId` and
 * `skillOverrides`) for `thread.create` and JIT skill unlock checks. Returns `undefined` when empty.
 */
export function buildDraftThreadToolOverrides(
  draft:
    | {
        readonly templateId?: EnvironmentTemplateId | undefined;
        readonly skillOverrides?: Readonly<Record<string, boolean>> | undefined;
      }
    | null
    | undefined,
): ThreadToolOverrides | undefined {
  if (!draft) return undefined;
  const skillEntries = Object.entries(draft.skillOverrides ?? {});
  const hasSkills = skillEntries.length > 0;
  if (draft.templateId === undefined && !hasSkills) {
    return undefined;
  }
  return {
    ...(draft.templateId !== undefined ? { templateId: draft.templateId } : {}),
    ...(hasSkills ? { skills: Object.fromEntries(skillEntries) } : {}),
  };
}
