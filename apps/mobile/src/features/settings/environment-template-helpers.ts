import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  type ThreadHierarchyRole,
  ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS,
  ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS,
  isBuiltInEnvironmentTemplateId,
  isLegacyOverridableBuiltInEnvironmentTemplateId,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type AllowChildTemplates,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentId,
  type EnvironmentTemplate,
  type EnvironmentTemplateDefaultProviderModel,
  type EnvironmentTemplateId,
  type EnvironmentTemplateMode,
  type EnvironmentTemplateRole,
  type ProviderSuppressionSupport,
  type ServerSettingsPatch,
} from "@deva/contracts";
import {
  resolveTemplateToolkitVisibility,
  suggestCustomTemplateId,
  type TemplateStartupBudgetEstimate,
} from "@deva/shared/environmentTemplates";
import { mSource, msg, type Msg } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";

const CUSTOM_TEMPLATE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]{0,47}$/;
const RESERVED_MCP_NAMES = new Set(["deva-code", "deva-code-direct"]);

export function groupTemplateTiles(templates: readonly EnvironmentTemplate[]) {
  const presets = new Map(templates.filter((item) => item.builtIn).map((item) => [item.id, item]));
  const ordered = (...ids: string[]) => ids.flatMap((id) => presets.get(id) ?? []);
  return [
    { title: msg("General"), templates: ordered("default", "minimal") },
    {
      title: msg({ context: "Templates for leading a project" })`Lead`,
      templates: ordered("owner", "orchestrator", "answerer"),
    },
    {
      title: msg("Work"),
      templates: ordered("coder", "fix", "review", "plan", "research", "browser-qa"),
    },
    { title: msg("Your roles"), templates: templates.filter((item) => !item.builtIn) },
  ].filter((group) => group.templates.length > 0);
}

export const PROVIDER_SUPPRESSION_ORDER = [
  "claudeAgent",
  "codex",
  "pi",
  "deepseekHarness",
  "opencode",
  "antigravity",
  "acpRegistry",
] as const satisfies ReadonlyArray<keyof typeof PROVIDER_TEMPLATE_SUPPRESSION_MATRIX>;

export const HIERARCHY_ROLE_LABELS: Readonly<Record<ThreadHierarchyRole, string | Msg>> = {
  answerer: msg("Answerer"),
  owner: msg("Owner"),
  orch: msg("Orchestrator"),
  build: msg("Build"),
  fix: msg("Fix"),
  test: msg("Test"),
  review: msg("Review"),
  diagnose: msg("Diagnose"),
  plan: msg("Plan"),
  research: msg("Research"),
  ops: msg("Ops"),
  scratch: msg("Scratch"),
  worker: msg("Worker"),
  custom: msg("Custom"),
};
export const TEMPLATE_MODE_LABELS: Readonly<Record<EnvironmentTemplateMode, string | Msg>> = {
  inherit: msg({ context: "environment template mode" })`Inherit`,
  allowlist: msg({ context: "environment template mode" })`Allowlist`,
};

export const TOOLKIT_VISIBILITY_LABELS: Readonly<Record<DevaToolkitVisibility, string | Msg>> = {
  eager: msg({ context: "toolkit startup visibility" })`Eager`,
  deferred: msg({ context: "toolkit startup visibility" })`Deferred`,
  hidden: msg({ context: "toolkit startup visibility" })`Hidden`,
};

export const SUPPRESSION_SUPPORT_LABELS: Readonly<
  Record<ProviderSuppressionSupport, string | Msg>
> = {
  enforced: msg({ context: "provider suppression support level" })`Enforced`,
  partial: msg({ context: "provider suppression support level" })`Partial`,
  advisory: msg({ context: "provider suppression support level" })`Advisory`,
};

export const DEVA_TOOLKIT_LABELS: Readonly<Record<DevaToolkitId, string | Msg>> = {
  orchestrator: msg({ context: "Deva toolkit name" })`Orchestrator`,
  thread: msg({ context: "Deva toolkit name" })`Threads`,
  workflow: msg({ context: "Deva toolkit name" })`Workflows`,
  attachment: msg({ context: "Deva toolkit name" })`Attachments`,
  project: msg({ context: "Deva toolkit name" })`Projects`,
  environment: msg({ context: "Deva toolkit name" })`Environment`,
  theme: msg({ context: "Deva toolkit name" })`Theme`,
  homeWidgets: msg({ context: "Deva toolkit name" })`Home widgets`,
  worktree: msg({ context: "Deva toolkit name" })`Worktrees`,
  pullRequests: msg({ context: "Deva toolkit name" })`Pull requests`,
  issues: msg({ context: "Deva toolkit name" })`Issues`,
  externalImport: msg({ context: "Deva toolkit name" })`External import`,
  coordinatorQueues: msg({ context: "Deva toolkit name" })`Coordinator queues`,
  html: msg({ context: "Deva toolkit name" })`HTML preview`,
  message: msg({ context: "Deva toolkit name" })`User message`,
  skills: msg({ context: "Deva toolkit name" })`Skills`,
  memory: msg({ context: "Deva toolkit name" })`Kioku memory`,
  routing: msg({ context: "Deva toolkit name" })`Thread routing`,
  events: msg({ context: "Deva toolkit name" })`Event bus`,
};

export type ChildTemplatePolicyMode = "attenuated" | "all" | "specific";

export interface CustomTemplateDraft {
  readonly role?:
    | Pick<import("@deva/contracts").RoleDefinition, "baseRole" | "prompt" | "deny">
    | undefined;
  readonly id: string;
  readonly idLocked: boolean;
  readonly idTouched: boolean;
  readonly name: string;
  readonly description: string;
  readonly hierarchyRole?: ThreadHierarchyRole | undefined;
  readonly titlePrefix: string;
  readonly titlePattern: string;
  readonly starterPrompt: string;
  readonly mode: EnvironmentTemplateMode;
  readonly devaToolkits: Readonly<Record<DevaToolkitId, DevaToolkitVisibility>>;
  readonly mcpServers: ReadonlyArray<string>;
  readonly extraMcpServersText: string;
  readonly skillsAllowlistText: string;
  readonly skillsTagsText: string;
  readonly includeNativeSkills: boolean;
  readonly suppressNativeMcps: boolean;
  readonly extendedTools: boolean;
  readonly childPolicyMode: ChildTemplatePolicyMode;
  readonly allowedChildTemplateIds: ReadonlyArray<string>;
  readonly defaultRole?: EnvironmentTemplateRole | undefined;
  readonly defaultProviderModel?: EnvironmentTemplateDefaultProviderModel | undefined;
}

export function formatTemplateStartupBudget(
  estimate: TemplateStartupBudgetEstimate,
  resolve: MessageResolver = mSource,
): string {
  const tokens = estimate.totalTokens.toLocaleString("en-US");
  const kb = (estimate.totalBytes / 1000).toFixed(1);
  return resolve(msg`~${{ tokens }} tok · ${{ kb }} KB`);
}

export function formatTemplateCompactBudget(
  estimate: TemplateStartupBudgetEstimate,
  resolve: MessageResolver = mSource,
): string {
  const tokens = estimate.totalTokens.toLocaleString("en-US");
  return resolve(msg`~${{ tokens }} tok`);
}

export function templateUsesNativeSuppression(
  template: Pick<EnvironmentTemplate, "suppressNativeMcps" | "skills">,
): boolean {
  return template.suppressNativeMcps || !template.skills.includeNativeSkills;
}

export function parseCsvList(value: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of value.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function createEmptyCustomTemplateDraft(
  existingIds: ReadonlySet<string>,
): CustomTemplateDraft {
  const devaToolkits = resolveTemplateToolkitVisibility({
    mode: "allowlist",
    devaToolkits: { message: "eager" },
  });
  return {
    id: suggestCustomTemplateId("custom", existingIds),
    idLocked: false,
    idTouched: false,
    name: "",
    description: "",
    titlePrefix: "",
    titlePattern: "",
    starterPrompt: "",
    mode: "allowlist",
    devaToolkits,
    mcpServers: [],
    extraMcpServersText: "",
    skillsAllowlistText: "",
    skillsTagsText: "",
    includeNativeSkills: false,
    suppressNativeMcps: true,
    extendedTools: false,
    childPolicyMode: "attenuated",
    allowedChildTemplateIds: [],
  };
}

export function createCloneTemplateDraft(
  source: EnvironmentTemplate,
  existingIds: ReadonlySet<string>,
  configuredMcpServerNames: ReadonlyArray<string>,
): CustomTemplateDraft {
  const copyName = `${source.name} Copy`.slice(0, 80);
  const configuredSet = new Set(configuredMcpServerNames);
  const knownMcps = source.mcpServers.filter((name) => configuredSet.has(name));
  const extraMcps = source.mcpServers.filter((name) => !configuredSet.has(name));
  const childPolicyMode: ChildTemplatePolicyMode =
    source.allowChildTemplates === "all"
      ? "all"
      : source.allowChildTemplates === "attenuated"
        ? "attenuated"
        : "specific";
  return {
    id: suggestCustomTemplateId(copyName, existingIds),
    idLocked: false,
    idTouched: false,
    name: copyName,
    description: source.description,
    hierarchyRole: source.hierarchyRole,
    titlePrefix: source.titlePrefix ?? "",
    titlePattern: source.titlePattern ?? "",
    starterPrompt: source.starterPrompt ?? "",
    mode: source.mode,
    devaToolkits: resolveTemplateToolkitVisibility(source),
    mcpServers: knownMcps,
    extraMcpServersText: extraMcps.join(", "),
    skillsAllowlistText: source.skills.allowlist.join(", "),
    skillsTagsText: source.skills.tags.join(", "),
    includeNativeSkills: source.skills.includeNativeSkills,
    suppressNativeMcps: source.suppressNativeMcps,
    extendedTools: source.extendedTools,
    childPolicyMode,
    allowedChildTemplateIds: Array.isArray(source.allowChildTemplates)
      ? [...source.allowChildTemplates]
      : [],
    ...(source.defaultRole === undefined ? {} : { defaultRole: source.defaultRole }),
    ...(source.defaultProviderModel === undefined
      ? {}
      : { defaultProviderModel: source.defaultProviderModel }),
  };
}

export function createEditTemplateDraft(
  source: EnvironmentTemplate,
  configuredMcpServerNames: ReadonlyArray<string>,
): CustomTemplateDraft {
  const configuredSet = new Set(configuredMcpServerNames);
  const knownMcps = source.mcpServers.filter((name) => configuredSet.has(name));
  const extraMcps = source.mcpServers.filter((name) => !configuredSet.has(name));
  const childPolicyMode: ChildTemplatePolicyMode =
    source.allowChildTemplates === "all"
      ? "all"
      : source.allowChildTemplates === "attenuated"
        ? "attenuated"
        : "specific";
  return {
    id: source.id,
    idLocked: true,
    idTouched: true,
    name: source.name,
    description: source.description,
    hierarchyRole: source.hierarchyRole,
    titlePrefix: source.titlePrefix ?? "",
    titlePattern: source.titlePattern ?? "",
    starterPrompt: source.starterPrompt ?? "",
    mode: source.mode,
    devaToolkits: resolveTemplateToolkitVisibility(source),
    mcpServers: knownMcps,
    extraMcpServersText: extraMcps.join(", "),
    skillsAllowlistText: source.skills.allowlist.join(", "),
    skillsTagsText: source.skills.tags.join(", "),
    includeNativeSkills: source.skills.includeNativeSkills,
    suppressNativeMcps: source.suppressNativeMcps,
    extendedTools: source.extendedTools,
    childPolicyMode,
    allowedChildTemplateIds: Array.isArray(source.allowChildTemplates)
      ? [...source.allowChildTemplates]
      : [],
    ...(source.defaultRole === undefined ? {} : { defaultRole: source.defaultRole }),
    ...(source.defaultProviderModel === undefined
      ? {}
      : { defaultProviderModel: source.defaultProviderModel }),
  };
}

export function draftToPreviewTemplate(draft: CustomTemplateDraft): EnvironmentTemplate {
  const combinedMcps = mergeMcpServerNames(draft.mcpServers, draft.extraMcpServersText);
  const devaToolkits: Record<string, DevaToolkitVisibility> = {};
  const fallback: DevaToolkitVisibility = draft.mode === "allowlist" ? "hidden" : "deferred";
  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    const visibility = draft.devaToolkits[toolkitId];
    if (visibility !== fallback) {
      devaToolkits[toolkitId] = visibility;
    }
  }
  const allowChildTemplates: AllowChildTemplates =
    draft.childPolicyMode === "all"
      ? "all"
      : draft.childPolicyMode === "attenuated"
        ? "attenuated"
        : [...draft.allowedChildTemplateIds];
  const starterPrompt = draft.starterPrompt.trim();
  const titlePrefix = draft.titlePrefix.trim();
  const titlePattern = draft.titlePattern.trim();
  return {
    id: (draft.id.trim() || "custom") as EnvironmentTemplateId,
    name: draft.name.trim() || "Custom",
    description: draft.description.trim(),
    ...(draft.hierarchyRole ? { hierarchyRole: draft.hierarchyRole } : {}),
    ...(titlePrefix ? { titlePrefix } : {}),
    ...(titlePattern ? { titlePattern } : {}),
    ...(starterPrompt.length === 0 ? {} : { starterPrompt }),
    builtIn: false,
    mode: draft.mode,
    mcpServers: combinedMcps,
    devaToolkits,
    skills: {
      allowlist: parseCsvList(draft.skillsAllowlistText),
      tags: parseCsvList(draft.skillsTagsText),
      includeNativeSkills: draft.includeNativeSkills,
    },
    suppressNativeMcps: draft.suppressNativeMcps,
    extendedTools: draft.extendedTools,
    allowChildTemplates,
    ...(draft.defaultRole === undefined ? {} : { defaultRole: draft.defaultRole }),
    ...(draft.defaultProviderModel === undefined
      ? {}
      : { defaultProviderModel: draft.defaultProviderModel }),
  };
}

function mergeMcpServerNames(selected: ReadonlyArray<string>, extraText: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const name of [...selected, ...parseCsvList(extraText)]) {
    if (seen.has(name)) continue;
    seen.add(name);
    result.push(name);
  }
  return result;
}

export function validateCustomTemplateDraft(
  draft: CustomTemplateDraft,
  existingCustomIds: ReadonlySet<string>,
  resolve: MessageResolver = mSource,
):
  | { readonly ok: true; readonly template: EnvironmentTemplate }
  | { readonly ok: false; readonly error: string } {
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0) {
    return { ok: false, error: resolve(msg("Enter a role name.")) };
  }
  if (trimmedName.length > 80) {
    return { ok: false, error: resolve(msg("Role name must be 80 characters or fewer.")) };
  }
  const trimmedId = draft.id.trim();
  if (!CUSTOM_TEMPLATE_ID_PATTERN.test(trimmedId)) {
    return {
      ok: false,
      error: resolve(
        msg(
          "Role ID must start with a lowercase letter or digit and use only lowercase letters, digits, hyphens, or underscores (max 48 characters).",
        ),
      ),
    };
  }
  if (
    isBuiltInEnvironmentTemplateId(trimmedId) &&
    !(
      draft.idLocked &&
      existingCustomIds.has(trimmedId) &&
      isLegacyOverridableBuiltInEnvironmentTemplateId(trimmedId)
    )
  ) {
    return {
      ok: false,
      error: resolve(msg("Built-in role IDs are reserved. Choose a different ID.")),
    };
  }
  if (!draft.idLocked && existingCustomIds.has(trimmedId)) {
    return {
      ok: false,
      error: resolve(msg("A custom role with this ID already exists.")),
    };
  }
  const trimmedDescription = draft.description.trim();
  if (trimmedDescription.length > 500) {
    return { ok: false, error: resolve(msg("Description must be 500 characters or fewer.")) };
  }
  if (draft.titlePrefix.trim().length > ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS)
    return { ok: false, error: resolve(msg("Title prefix must be 32 characters or fewer.")) };
  if (draft.titlePattern.trim().length > ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS)
    return { ok: false, error: resolve(msg("Title pattern must be 120 characters or fewer.")) };
  if (draft.starterPrompt.trim().length > ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS) {
    const max = ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS.toLocaleString("en-US");
    return {
      ok: false,
      error: resolve(msg`Starter prompt must be ${{ max }} characters or fewer.`),
    };
  }
  const mcpServers = mergeMcpServerNames(draft.mcpServers, draft.extraMcpServersText);
  for (const server of mcpServers) {
    if (!MCP_SERVER_NAME_PATTERN.test(server) || RESERVED_MCP_NAMES.has(server)) {
      return {
        ok: false,
        error: resolve(msg`MCP server "${{ server }}" is not a valid server name.`),
      };
    }
  }
  return {
    ok: true,
    template: {
      ...draftToPreviewTemplate(draft),
      id: trimmedId,
      name: trimmedName,
      description: trimmedDescription,
      mcpServers,
    },
  };
}

export function planCustomTemplateSavePatch(template: EnvironmentTemplate): ServerSettingsPatch {
  return {
    environmentTemplates: {
      [template.id]: { ...template, builtIn: false },
    },
  };
}

export function planCustomTemplateDeletePatch(input: {
  readonly templateId: EnvironmentTemplateId;
  readonly allowLegacyBuiltInDelete?: boolean;
  readonly currentDefaultTemplateId: EnvironmentTemplateId | null;
}): ServerSettingsPatch | null {
  if (
    isBuiltInEnvironmentTemplateId(input.templateId) &&
    !(
      input.allowLegacyBuiltInDelete &&
      isLegacyOverridableBuiltInEnvironmentTemplateId(input.templateId)
    )
  ) {
    return null;
  }
  return {
    environmentTemplates: { [input.templateId]: null },
    ...(input.currentDefaultTemplateId === input.templateId
      ? { defaultEnvironmentTemplateId: DEFAULT_ENVIRONMENT_TEMPLATE_ID }
      : {}),
  };
}

export function resolveTemplatesScreenPermissions(input: {
  readonly targetEnvironmentIds: ReadonlyArray<EnvironmentId>;
  readonly writableEnvironments: ReadonlySet<EnvironmentId>;
  readonly projectSelected: boolean;
  readonly pendingWrites: number;
  readonly managedDefaultReason: string | undefined;
  readonly managedTemplatesReason: string | undefined;
}): {
  readonly canWriteSettings: boolean;
  readonly canWriteDefaultTemplate: boolean;
  readonly canWriteCustomTemplates: boolean;
} {
  const canWriteSettings =
    input.targetEnvironmentIds.length > 0 &&
    input.targetEnvironmentIds.every((environmentId) =>
      input.writableEnvironments.has(environmentId),
    );
  return {
    canWriteSettings,
    canWriteDefaultTemplate:
      canWriteSettings && input.pendingWrites === 0 && input.managedDefaultReason === undefined,
    canWriteCustomTemplates:
      canWriteSettings &&
      !input.projectSelected &&
      input.pendingWrites === 0 &&
      input.managedTemplatesReason === undefined,
  };
}
