import {
  DEVA_TOOLKIT_IDS,
  ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS,
  type ThreadHierarchyRole,
  ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS,
  ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS,
  THREAD_HIERARCHY_ROLES,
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
} from "@deva/contracts";
import {
  DEVA_TOOLKIT_TOOLS,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { mSource, msg, type M, type Msg } from "gt-i18n";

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
    description: msg("Suggest a thread or role for a prompt."),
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

/** The tools half of a role. A new role has an empty ID until its save. */
export interface TemplateEditorDraft {
  readonly id: string;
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
  | { readonly field: "description"; readonly reason: "too-long" }
  | { readonly field: "titlePattern"; readonly reason: "too-long" }
  | { readonly field: "titlePrefix"; readonly reason: "too-long" }
  | { readonly field: "starterPrompt"; readonly reason: "too-long" };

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

export function createBlankTemplateDraft(): TemplateEditorDraft {
  const defaultToolkits = resolveTemplateToolkitVisibility({
    mode: "allowlist",
    devaToolkits: { message: "eager" },
  });
  return {
    id: "",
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

export function changeDraftMode(
  draft: TemplateEditorDraft,
  mode: EnvironmentTemplateMode,
): TemplateEditorDraft {
  if (draft.mode === mode) return draft;
  // Preserve explicit visibility picks while switching omitted fallback semantics cleanly.
  const devaToolkits = resolveTemplateToolkitVisibility({
    mode,
    devaToolkits: mode === "inherit" ? {} : draft.devaToolkits,
  });
  return { ...draft, mode, devaToolkits };
}

export function createClonedTemplateDraft(
  source: EnvironmentTemplate,
  resolve: M = mSource,
): TemplateEditorDraft {
  return {
    ...draftFromTemplate(source),
    id: "",
    name: resolve(msg`${{ name: source.name }} Copy`).slice(0, 80),
    // The shipped description is for the model, so the copy takes the sentence of the list.
    description: templatePickerDescription(source, resolve),
  };
}

export function validateTemplateDraft(
  draft: TemplateEditorDraft,
): TemplateDraftProblem | undefined {
  const trimmedName = draft.name.trim();
  if (trimmedName.length === 0) return { field: "name", reason: "empty" };
  if (trimmedName.length > 80) return { field: "name", reason: "too-long" };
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
