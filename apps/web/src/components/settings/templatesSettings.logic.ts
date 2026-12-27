import {
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  type ThreadHierarchyRole,
  ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS,
  ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS,
  THREAD_HIERARCHY_ROLES,
  EnvironmentTemplateId,
  PROVIDER_TEMPLATE_SUPPRESSION_MATRIX,
  type AllowChildTemplates,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentTemplate,
  type EnvironmentTemplateDefaultProviderModel,
  type EnvironmentTemplateMode,
  type EnvironmentTemplateRole,
  type EnvironmentTemplateToolkitMap,
  type ServerProvider,
  type ThreadToolOverrides,
  isBuiltInEnvironmentTemplateId,
  isLegacyOverridableBuiltInEnvironmentTemplateId,
} from "@deva/contracts";
import {
  DEVA_TOOLKIT_TOOLS,
  estimateTemplateStartupBudget,
  resolveTemplateToolkitVisibility,
  suggestCustomTemplateId,
  type TemplateStartupBudgetEstimate,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import * as Schema from "effect/Schema";
import { mSource, msg, type Msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

const isValidTemplateId = Schema.is(EnvironmentTemplateId);

export interface DevaToolkitMeta {
  readonly id: DevaToolkitId;
  readonly label: string | Msg;
  readonly description: string | Msg;
  readonly toolCount: number;
}

export const DEVA_TOOLKIT_META: ReadonlyArray<DevaToolkitMeta> = [
  {
    id: "orchestrator",
    label: msg("Orchestrator"),
    description: msg("Delegate tasks, manage threads, schedules, and linked machines."),
    toolCount: DEVA_TOOLKIT_TOOLS.orchestrator.length,
  },
  {
    id: "thread",
    label: msg("Thread management"),
    description: msg("Organize, group, queue, search, and configure threads."),
    toolCount: DEVA_TOOLKIT_TOOLS.thread.length,
  },
  {
    id: "workflow",
    label: msg("Workflows"),
    description: msg("Inspect and run durable multi-step workflows."),
    toolCount: DEVA_TOOLKIT_TOOLS.workflow.length,
  },
  {
    id: "attachment",
    label: msg("Attachments"),
    description: msg("Prepare, upload, send, and discard chat attachments."),
    toolCount: DEVA_TOOLKIT_TOOLS.attachment.length,
  },
  {
    id: "project",
    label: msg("Projects"),
    description: msg("List, read, create, update, clone, and launch threads in projects."),
    toolCount: DEVA_TOOLKIT_TOOLS.project.length,
  },
  {
    id: "environment",
    label: msg("Environment & MCP"),
    description: msg("Read environment settings and manage MCP server configurations."),
    toolCount: DEVA_TOOLKIT_TOOLS.environment.length,
  },
  {
    id: "theme",
    label: msg("Appearance & theme"),
    description: msg("Read and update UI theme and sidebar row layout preferences."),
    toolCount: DEVA_TOOLKIT_TOOLS.theme.length,
  },
  {
    id: "homeWidgets",
    label: msg("Home widgets"),
    description: msg("Create, list, and delete custom home dashboard widgets."),
    toolCount: DEVA_TOOLKIT_TOOLS.homeWidgets.length,
  },
  {
    id: "worktree",
    label: msg("Worktrees"),
    description: msg("Inspect Git worktree status, list worktrees, and hand off work."),
    toolCount: DEVA_TOOLKIT_TOOLS.worktree.length,
  },
  {
    id: "pullRequests",
    label: msg("Pull requests"),
    description: msg("Read, create, review, merge PRs, and inspect or rerun CI."),
    toolCount: DEVA_TOOLKIT_TOOLS.pullRequests.length,
  },
  {
    id: "issues",
    label: msg("Issues"),
    description: msg("List, read, create, comment on, and link repository issues."),
    toolCount: DEVA_TOOLKIT_TOOLS.issues.length,
  },
  {
    id: "externalImport",
    label: msg("External imports"),
    description: msg("Scan and import sessions from local CLIs or peer machines."),
    toolCount: DEVA_TOOLKIT_TOOLS.externalImport.length,
  },
  {
    id: "coordinatorQueues",
    label: msg("Coordinator queues"),
    description: msg("Wait for events, flag the user, and record decisions."),
    toolCount: DEVA_TOOLKIT_TOOLS.coordinatorQueues.length,
  },
  {
    id: "html",
    label: msg("HTML preview & render"),
    description: msg("Render interactive HTML previews and visual diagrams inline."),
    toolCount: DEVA_TOOLKIT_TOOLS.html.length,
  },
  {
    id: "message",
    label: msg("Direct messaging"),
    description: msg("Send progress updates directly to the user."),
    toolCount: DEVA_TOOLKIT_TOOLS.message.length,
  },
  {
    id: "skills",
    label: msg("Skills"),
    description: msg("List, search, and read skills from the central skills registry."),
    toolCount: DEVA_TOOLKIT_TOOLS.skills.length,
  },
  {
    id: "memory",
    label: msg("Kioku memory"),
    description: msg("Record facts, track problems, and run Sirke review loops."),
    toolCount: DEVA_TOOLKIT_TOOLS.memory.length,
  },
  {
    id: "events",
    label: msg("Event bus"),
    description: msg("Subscribe to and read thread, PR, and check events."),
    toolCount: DEVA_TOOLKIT_TOOLS.events.length,
  },
  {
    id: "routing",
    label: msg("Thread routing"),
    description: msg("Suggest a thread or template for a prompt."),
    toolCount: DEVA_TOOLKIT_TOOLS.routing.length,
  },
];

const HIERARCHY_ROLE_LABELS: Readonly<Record<ThreadHierarchyRole, string | Msg>> = {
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
export const TEMPLATE_HIERARCHY_ROLE_OPTIONS = THREAD_HIERARCHY_ROLES.map((value) => ({
  value,
  label: HIERARCHY_ROLE_LABELS[value],
}));
export const TEMPLATE_ROLE_OPTIONS: ReadonlyArray<{
  readonly value: EnvironmentTemplateRole;
  readonly label: string | Msg;
}> = [
  { value: "implementation", label: msg("Implementation") },
  { value: "research", label: msg("Research") },
  { value: "review", label: msg("Review") },
  { value: "design", label: msg("Design") },
  { value: "test", label: msg("Test") },
  { value: "general", label: msg("General") },
];

export const PROVIDER_SUPPRESSION_ORDER = [
  "claudeAgent",
  "codex",
  "pi",
  "deepseekHarness",
  "opencode",
  "antigravity",
  "acpRegistry",
] as const satisfies ReadonlyArray<keyof typeof PROVIDER_TEMPLATE_SUPPRESSION_MATRIX>;

export type ChildTemplatesPolicyKind = "attenuated" | "all" | "explicit";

export interface TemplateEditorDraft {
  readonly id: string;
  readonly idManuallyEdited: boolean;
  readonly name: string;
  readonly description: string;
  readonly mode: EnvironmentTemplateMode;
  readonly devaToolkits: Readonly<Record<DevaToolkitId, DevaToolkitVisibility>>;
  readonly mcpServers: ReadonlyArray<string>;
  readonly includeNativeSkills: boolean;
  readonly skillAllowlistText: string;
  readonly skillTagsText: string;
  readonly suppressNativeMcps: boolean;
  readonly extendedTools: boolean;
  readonly childPolicyKind: ChildTemplatesPolicyKind;
  readonly explicitChildTemplateIds: ReadonlyArray<string>;
  readonly defaultRole: EnvironmentTemplateRole | null;
  readonly hierarchyRole: ThreadHierarchyRole | null;
  readonly titlePrefix: string;
  readonly titlePattern: string;
  readonly starterPrompt: string;
  readonly defaultProviderModel?: EnvironmentTemplateDefaultProviderModel | undefined;
}

export type TemplateDraftProblem =
  | { readonly field: "name"; readonly reason: "empty" | "too-long" }
  | {
      readonly field: "id";
      readonly reason: "empty" | "invalid-format" | "built-in" | "duplicate";
    }
  | { readonly field: "description"; readonly reason: "too-long" }
  | { readonly field: "titlePattern"; readonly reason: "too-long" }
  | { readonly field: "titlePrefix"; readonly reason: "too-long" }
  | { readonly field: "starterPrompt"; readonly reason: "too-long" };

/** Formats a startup budget estimate as `~X tokens · Y KB`. */
export function formatTemplateBudget(
  estimate: Pick<TemplateStartupBudgetEstimate, "totalBytes" | "totalTokens">,
  resolve: MessageResolver = mSource,
): string {
  const tokens =
    estimate.totalTokens >= 1_000
      ? `${(estimate.totalTokens / 1_000).toFixed(1)}k`
      : String(estimate.totalTokens);
  const kilobytes = (estimate.totalBytes / 1_024).toFixed(1);
  return resolve(msg`~${{ tokens }} tokens · ${{ kilobytes }} KB`);
}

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

/** Counts unique skills discovered across all provider snapshots for an environment. */
export function countKnownProviderSkills(
  providers:
    | ReadonlyArray<Pick<ServerProvider, "skills" | "workspaceSnapshots">>
    | null
    | undefined,
): number {
  if (!providers || providers.length === 0) return 0;
  const names = new Set<string>();
  for (const provider of providers) {
    for (const skill of provider.skills) {
      names.add(skill.name.toLowerCase());
    }
    for (const snapshot of provider.workspaceSnapshots ?? []) {
      for (const skill of snapshot.skills) {
        names.add(skill.name.toLowerCase());
      }
    }
  }
  return names.size;
}

export function summarizeTemplateToolkits(
  template: Pick<EnvironmentTemplate, "mode" | "devaToolkits">,
): {
  readonly eager: number;
  readonly deferred: number;
  readonly hidden: number;
  readonly eagerIds: ReadonlyArray<DevaToolkitId>;
  readonly deferredIds: ReadonlyArray<DevaToolkitId>;
} {
  const visibility = resolveTemplateToolkitVisibility(template);
  const eagerIds: DevaToolkitId[] = [];
  const deferredIds: DevaToolkitId[] = [];
  let hidden = 0;
  for (const id of DEVA_TOOLKIT_IDS) {
    const mode = visibility[id];
    if (mode === "eager") eagerIds.push(id);
    else if (mode === "deferred") deferredIds.push(id);
    else hidden += 1;
  }
  return {
    eager: eagerIds.length,
    deferred: deferredIds.length,
    hidden,
    eagerIds,
    deferredIds,
  };
}

export function parseTokenList(raw: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const items: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const trimmed = part.trim();
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(trimmed);
  }
  return items;
}

export function draftFromTemplate(template: EnvironmentTemplate): TemplateEditorDraft {
  const childPolicyKind: ChildTemplatesPolicyKind =
    template.allowChildTemplates === "all"
      ? "all"
      : template.allowChildTemplates === "attenuated"
        ? "attenuated"
        : "explicit";
  return {
    id: template.id,
    idManuallyEdited: true,
    name: template.name,
    description: template.description,
    mode: template.mode,
    devaToolkits: resolveTemplateToolkitVisibility(template),
    mcpServers: [...template.mcpServers],
    includeNativeSkills: template.skills.includeNativeSkills,
    skillAllowlistText: template.skills.allowlist.join(", "),
    skillTagsText: template.skills.tags.join(", "),
    suppressNativeMcps: template.suppressNativeMcps,
    extendedTools: template.extendedTools,
    childPolicyKind,
    explicitChildTemplateIds: Array.isArray(template.allowChildTemplates)
      ? [...template.allowChildTemplates]
      : [],
    defaultRole: template.defaultRole ?? null,
    hierarchyRole: template.hierarchyRole ?? null,
    titlePrefix: template.titlePrefix ?? "",
    titlePattern: template.titlePattern ?? "",
    starterPrompt: template.starterPrompt ?? "",
    ...(template.defaultProviderModel === undefined
      ? {}
      : { defaultProviderModel: template.defaultProviderModel }),
  };
}

export function createBlankTemplateDraft(existingIds: ReadonlySet<string>): TemplateEditorDraft {
  const defaultToolkits = resolveTemplateToolkitVisibility({
    mode: "allowlist",
    devaToolkits: { message: "eager" },
  });
  return {
    id: suggestCustomTemplateId("custom-template", existingIds),
    idManuallyEdited: false,
    name: "",
    description: "",
    mode: "allowlist",
    devaToolkits: defaultToolkits,
    mcpServers: [],
    includeNativeSkills: false,
    skillAllowlistText: "",
    skillTagsText: "",
    suppressNativeMcps: true,
    extendedTools: false,
    childPolicyKind: "attenuated",
    explicitChildTemplateIds: [],
    defaultRole: null,
    hierarchyRole: null,
    titlePrefix: "",
    titlePattern: "",
    starterPrompt: "",
  };
}

export function createClonedTemplateDraft(
  source: EnvironmentTemplate,
  existingIds: ReadonlySet<string>,
  resolve: MessageResolver = mSource,
): TemplateEditorDraft {
  const clonedName = resolve(msg`${{ name: source.name }} Copy`).slice(0, 80);
  const clonedId = suggestCustomTemplateId(`${source.id}-custom`, existingIds);
  const base = draftFromTemplate(source);
  return {
    ...base,
    id: clonedId,
    idManuallyEdited: false,
    name: clonedName,
  };
}

export function validateTemplateDraft(
  draft: TemplateEditorDraft,
  existingIds: ReadonlySet<string>,
  mode: "create" | "edit",
): TemplateDraftProblem | undefined {
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0) return { field: "name", reason: "empty" };
  if (trimmedName.length > 80) return { field: "name", reason: "too-long" };

  const trimmedId = draft.id.trim();
  if (trimmedId.length === 0) return { field: "id", reason: "empty" };
  if (!isValidTemplateId(trimmedId)) return { field: "id", reason: "invalid-format" };
  if (
    isBuiltInEnvironmentTemplateId(trimmedId) &&
    !(
      mode === "edit" &&
      existingIds.has(trimmedId) &&
      isLegacyOverridableBuiltInEnvironmentTemplateId(trimmedId)
    )
  )
    return { field: "id", reason: "built-in" };
  if (mode === "create" && existingIds.has(trimmedId)) {
    return { field: "id", reason: "duplicate" };
  }

  if (draft.description.trim().length > 500) {
    return { field: "description", reason: "too-long" };
  }
  if (draft.titlePrefix.trim().length > ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS)
    return { field: "titlePrefix", reason: "too-long" };
  if (draft.titlePattern.trim().length > ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS)
    return { field: "titlePattern", reason: "too-long" };
  if (draft.starterPrompt.trim().length > ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS) {
    return { field: "starterPrompt", reason: "too-long" };
  }
  return undefined;
}

export function templateFromDraft(draft: TemplateEditorDraft): EnvironmentTemplate {
  const fallback: DevaToolkitVisibility = draft.mode === "allowlist" ? "hidden" : "deferred";
  const devaToolkits: Partial<Record<DevaToolkitId, DevaToolkitVisibility>> = {};
  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    const value = draft.devaToolkits[toolkitId];
    if (value !== fallback) {
      devaToolkits[toolkitId] = value;
    }
  }
  const allowChildTemplates: AllowChildTemplates =
    draft.childPolicyKind === "all"
      ? "all"
      : draft.childPolicyKind === "attenuated"
        ? "attenuated"
        : draft.explicitChildTemplateIds;

  const starterPrompt = draft.starterPrompt.trim();
  const titlePrefix = draft.titlePrefix.trim();
  const titlePattern = draft.titlePattern.trim();

  return {
    id: draft.id.trim(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    builtIn: false,
    mode: draft.mode,
    mcpServers: draft.mode === "inherit" ? [] : [...draft.mcpServers],
    devaToolkits: devaToolkits as EnvironmentTemplateToolkitMap,
    skills: {
      allowlist: parseTokenList(draft.skillAllowlistText),
      tags: parseTokenList(draft.skillTagsText),
      includeNativeSkills: draft.includeNativeSkills,
    },
    suppressNativeMcps: draft.suppressNativeMcps,
    extendedTools: draft.extendedTools,
    allowChildTemplates,
    ...(draft.defaultProviderModel === undefined
      ? {}
      : { defaultProviderModel: draft.defaultProviderModel }),
    ...(draft.defaultRole !== null ? { defaultRole: draft.defaultRole } : {}),
    ...(draft.hierarchyRole ? { hierarchyRole: draft.hierarchyRole } : {}),
    ...(titlePrefix ? { titlePrefix } : {}),
    ...(titlePattern ? { titlePattern } : {}),
    ...(starterPrompt.length > 0 ? { starterPrompt } : {}),
  };
}

/**
 * Computes the next `ThreadToolOverrides` when switching a thread's template or resetting it
 * back to `"default"`. Preserves existing per-thread `mcpServers` and `skills` switches.
 */
export function buildNextThreadToolOverrides(input: {
  readonly currentOverrides: ThreadToolOverrides | undefined;
  readonly nextTemplateId: EnvironmentTemplateId | null;
  readonly inheritedDefaultTemplateId: EnvironmentTemplateId;
}): ThreadToolOverrides {
  const preserved: ThreadToolOverrides = {
    ...(input.currentOverrides?.mcpServers !== undefined
      ? { mcpServers: input.currentOverrides.mcpServers }
      : {}),
    ...(input.currentOverrides?.skills !== undefined
      ? { skills: input.currentOverrides.skills }
      : {}),
  };
  // Passing null clears any explicit thread override so the thread inherits project/env defaults.
  if (input.nextTemplateId === null) {
    return preserved;
  }
  // When picking the inherited default template, drop the redundant override so future default changes apply.
  if (input.nextTemplateId === input.inheritedDefaultTemplateId) {
    return preserved;
  }
  return {
    ...preserved,
    templateId: input.nextTemplateId,
  };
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

/** Whether a thread is using a non-`default` environment template (warranting an active badge). */
export function isNonDefaultTemplate(templateId: EnvironmentTemplateId | undefined): boolean {
  return templateId !== undefined && templateId !== DEFAULT_ENVIRONMENT_TEMPLATE_ID;
}
