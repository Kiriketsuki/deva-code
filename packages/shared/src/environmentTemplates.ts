import {
  CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS,
  type ThreadHierarchyRole,
  type EnvironmentTemplateRole,
  BUILTIN_ENVIRONMENT_TEMPLATE_IDS,
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  type GovernanceRoleId,
  isBuiltInEnvironmentTemplateId,
  isLegacyOverridableBuiltInEnvironmentTemplateId,
  type OrchestrationV2Actor,
  type OrchestrationV2CreationSource,
  type ProjectId,
  type ServerSettings,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { SKILL_MENTION_PATTERN } from "./composerInlineTokens.ts";
import { extractInlineSkillMentions } from "./inlineSkills.ts";

/**
 * Maps every registered Deva MCP tool name in `McpHttpServer.layerTools` to its owning toolkit.
 * Verified by server tests against the live `McpServer` tool list so no tool goes uncategorized.
 */
export const DEVA_TOOLKIT_TOOLS: Readonly<Record<DevaToolkitId, ReadonlyArray<string>>> = {
  orchestrator: [
    "orchestrator_capabilities",
    "delegate_task",
    "task_status",
    "task_cancel",
    "deva_workflow_stop",
    "deva_background_wait",
    "deva_schedule",
    "request_secret",
    "deva_thread_list",
    "deva_thread_read",
    "deva_thread_send",
    "deva_thread_wait",
    "deva_thread_interrupt",
    "deva_thread_force_stop",
    "deva_thread_handoff",
    "deva_environment_links",
    "deva_environment_link",
    "deva_environment_unlink",
  ],
  thread: [
    "deva_thread_organize",
    "deva_thread_group",
    "deva_queue",
    "deva_pending_request",
    "deva_thread_configure",
    "deva_thread_transfer",
    "deva_thread_search",
    "deva_submit_output",
    "deva_thread_constitution_read",
    "deva_thread_constitution_update",
    "deva_hierarchy_broadcast",
    "deva_governance_merge_authorize",
    "deva_governance_merge_execute",
    "deva_compaction",
  ],
  workflow: ["deva_workflow"],
  attachment: [
    "deva_attachment_prepare_upload",
    "deva_attachment_discard",
    "deva_thread_send_attachments",
  ],
  project: [
    "deva_thread_launch",
    "deva_thread_import",
    "deva_project_list",
    "deva_project_read",
    "deva_project_create",
    "deva_project_update",
    "deva_project_delete",
    "deva_project_clone",
  ],
  environment: [
    "deva_environment_read",
    "deva_environment_preferences_update",
    "deva_mcp_servers_read",
    "deva_mcp_server_update",
  ],
  theme: ["deva_theme_read", "deva_theme_set"],
  homeWidgets: ["deva_widget_set", "deva_widget_list", "deva_widget_delete"],
  worktree: ["deva_worktree_handoff", "deva_worktree_status", "deva_worktree_list"],
  pullRequests: [
    "link_pull_request",
    "unlink_pull_request",
    "list_thread_pull_requests",
    "watch_pull_request",
    "unwatch_pull_request",
    "deva_pr_watch_refresh",
  ],
  issues: ["link_issue", "unlink_issue", "list_thread_issues"],
  externalImport: [
    "deva_import_local_t3_scan",
    "deva_import_local_t3_list",
    "deva_import_local_t3_run",
    "deva_import_peer_projects",
    "deva_import_peer_list",
    "deva_import_peer_pull",
    "deva_import_cli_scan",
    "deva_import_cli_run",
  ],
  coordinatorQueues: ["deva_wait", "deva_needs_you", "deva_decision"],
  html: ["html_preview", "html_render"],
  message: ["send_to_user"],
  skills: ["deva_skill"],
  memory: [
    "deva_fact_add",
    "deva_fact_update",
    "deva_fact_retire",
    "deva_fact_link",
    "deva_fact_unlink",
    "deva_fact_list",
    "deva_fact_search",
    "deva_sim_cite",
    "deva_sim_predict",
    "deva_sim_observe",
    "deva_sim_pending",
    "deva_sim_search",
    "deva_sim_merge",
    "deva_sirke_open",
    "deva_sirke_spoke",
    "deva_sirke_compare",
    "deva_sirke_verdict",
    "deva_sirke_decide",
    "deva_sirke_escalate",
    "deva_sirke_status",
  ],
  events: ["deva_events"],
  routing: ["deva_route"],
};

export const DEVA_TOOL_TO_TOOLKIT: Readonly<Record<string, DevaToolkitId>> = Object.fromEntries(
  DEVA_TOOLKIT_IDS.flatMap((toolkitId) =>
    DEVA_TOOLKIT_TOOLS[toolkitId].map((toolName) => [toolName, toolkitId] as const),
  ),
);

export function toolkitForDevaTool(toolName: string): DevaToolkitId | undefined {
  return Object.hasOwn(DEVA_TOOL_TO_TOOLKIT, toolName) ? DEVA_TOOL_TO_TOOLKIT[toolName] : undefined;
}

const COORDINATOR_EAGER_TOOLKITS: ReadonlyArray<DevaToolkitId> = ["coordinatorQueues"];

/** Every tool some role lists up front. A client config that must name tools in advance uses it. */
export const ROLE_EAGER_DEVA_TOOL_NAMES: ReadonlyArray<string> = COORDINATOR_EAGER_TOOLKITS.flatMap(
  (toolkitId) => DEVA_TOOLKIT_TOOLS[toolkitId],
);

/**
 * Toolkits a thread lists before any search because of its stored role. Owner and Orch threads
 * forget deferred queue tools after a compaction or a long run, so they get them up front.
 */
export function roleEagerDevaToolkits(
  threadRole: GovernanceRoleId | undefined,
): ReadonlyArray<DevaToolkitId> {
  return threadRole === "owner" || threadRole === "orch" ? COORDINATOR_EAGER_TOOLKITS : [];
}

/**
 * Calibrated startup schema byte weights per toolkit (based on `agentContextBudget.json` total ~56 KB).
 * Deferred toolkits only pay their lightweight search stub weight on startup.
 */
const DEVA_TOOLKIT_ESTIMATED_BYTES: Readonly<Record<DevaToolkitId, number>> = {
  orchestrator: 16_400,
  thread: 8_600,
  workflow: 1_200,
  attachment: 2_100,
  project: 5_800,
  environment: 3_200,
  theme: 1_400,
  homeWidgets: 1_800,
  worktree: 1_900,
  pullRequests: 9_100,
  issues: 3_400,
  externalImport: 2_400,
  coordinatorQueues: 5_300,
  html: 1_900,
  message: 650,
  skills: 700,
  memory: 11_500,
  events: 1_100,
  routing: 314,
};

const DEFERRED_TOOLKIT_STARTUP_BYTES = 180;
const ESTIMATED_MCP_SERVER_STARTUP_BYTES = 2_400;
const ESTIMATED_SKILL_STARTUP_BYTES = 260;
const BYTES_PER_TOKEN = 4;

/** All available templates: built-in presets merged with user custom templates. */
export function resolveEnvironmentTemplates(
  settings: Pick<ServerSettings, "environmentTemplates">,
): Readonly<Record<string, EnvironmentTemplate>> {
  const merged: Record<string, EnvironmentTemplate> = { ...BUILTIN_ENVIRONMENT_TEMPLATES };
  for (const [id, template] of Object.entries(settings.environmentTemplates)) {
    if (isBuiltInEnvironmentTemplateId(id) && !isLegacyOverridableBuiltInEnvironmentTemplateId(id))
      continue;
    merged[id] = { ...template, id, builtIn: false };
  }
  return merged;
}

/** Ordered list: built-ins in canonical order, then custom templates sorted by name. */
export function listEnvironmentTemplates(
  settings: Pick<ServerSettings, "environmentTemplates">,
): ReadonlyArray<EnvironmentTemplate> {
  const templates = resolveEnvironmentTemplates(settings);
  const builtIns = BUILTIN_ENVIRONMENT_TEMPLATE_IDS.map((id) => templates[id]!).filter(
    (template) => template.builtIn === true,
  );
  const custom = Object.values(templates)
    .filter((template) => template.builtIn !== true)
    .sort((left, right) => left.name.localeCompare(right.name));
  return [...builtIns, ...custom];
}

export function resolveEnvironmentTemplateById(
  settings: Pick<ServerSettings, "environmentTemplates">,
  templateId: string | undefined,
): EnvironmentTemplate | undefined {
  if (templateId === undefined) return undefined;
  const templates = resolveEnvironmentTemplates(settings);
  return Object.hasOwn(templates, templateId) ? templates[templateId] : undefined;
}

/** Effective template ID precedence: thread override -> project default -> server default -> "default". */
export function resolveEffectiveEnvironmentTemplateId(
  settings: Pick<
    ServerSettings,
    "environmentTemplates" | "defaultEnvironmentTemplateId" | "projectSettingsOverrides"
  >,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
): EnvironmentTemplateId {
  const templates = resolveEnvironmentTemplates(settings);
  const candidates = [
    threadOverrides?.templateId,
    projectId === null
      ? undefined
      : settings.projectSettingsOverrides[projectId]?.defaultEnvironmentTemplateId,
    settings.defaultEnvironmentTemplateId,
    DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  ];
  for (const candidate of candidates) {
    if (candidate !== undefined && Object.hasOwn(templates, candidate)) {
      return candidate;
    }
  }
  return DEFAULT_ENVIRONMENT_TEMPLATE_ID;
}

export function resolveEffectiveEnvironmentTemplate(
  settings: Pick<
    ServerSettings,
    "environmentTemplates" | "defaultEnvironmentTemplateId" | "projectSettingsOverrides"
  >,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
): EnvironmentTemplate {
  const templates = resolveEnvironmentTemplates(settings);
  const id = resolveEffectiveEnvironmentTemplateId(settings, projectId, threadOverrides);
  return templates[id] ?? BUILTIN_ENVIRONMENT_TEMPLATES.default;
}

/**
 * Expands a template's sparse `devaToolkits` map into an explicit entry for every toolkit.
 * In `allowlist` mode, omitted toolkits default to `"hidden"` (default-deny).
 * In `inherit` mode, omitted toolkits default to `"deferred"`.
 */
export function resolveTemplateToolkitVisibility(
  template: Pick<EnvironmentTemplate, "mode" | "devaToolkits">,
): Readonly<Record<DevaToolkitId, DevaToolkitVisibility>> {
  const fallback: DevaToolkitVisibility = template.mode === "allowlist" ? "hidden" : "deferred";
  const resolved = {} as Record<DevaToolkitId, DevaToolkitVisibility>;
  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    resolved[toolkitId] = Object.hasOwn(template.devaToolkits, toolkitId)
      ? template.devaToolkits[toolkitId]!
      : fallback;
  }
  return resolved;
}

export function hasAnyVisibleDevaToolkit(
  visibility: Readonly<Record<DevaToolkitId, DevaToolkitVisibility>>,
): boolean {
  return DEVA_TOOLKIT_IDS.some((id) => visibility[id] !== "hidden");
}

const STARTER_PROMPT_ADVISORY_HEADER =
  "[Template starter instructions. Advisory only. Does not grant tools, skills, or permissions.]";

// Neutralize inline `/command` tokens without lookbehind so Hermes stays compatible.
const STARTER_SLASH_COMMAND_PATTERN = /(^|\s)\/(?=[^\s/]+(?:\s|$))/gu;

// Strip skill-mention sigils and neutralize slash commands so starter text cannot dispatch skills or commands.
function sanitizeStarterPromptText(text: string): string {
  return text
    .replace(SKILL_MENTION_PATTERN, "$1$2")
    .replace(STARTER_SLASH_COMMAND_PATTERN, "$1/\u2060");
}

/** Prepends advisory framing to the first turn. Empty or blank starter text leaves the prompt as is. */
export function composeTemplateStarterPrompt(
  starterPrompt: string | undefined,
  promptText: string,
): string {
  const trimmed = starterPrompt?.trim() ?? "";
  if (trimmed === "") return promptText;
  const block = `${STARTER_PROMPT_ADVISORY_HEADER}\n${sanitizeStarterPromptText(trimmed)}`;
  return promptText === "" ? block : `${block}\n\n${promptText}`;
}

/** Pure UTF-8 length. Hermes can lack `Buffer`, and `TextEncoder` is not present on every runtime. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export interface TemplateStartupBudgetEstimate {
  readonly totalBytes: number;
  readonly totalTokens: number;
  readonly devaToolkitsBytes: number;
  readonly eagerToolkitCount: number;
  readonly deferredToolkitCount: number;
  readonly hiddenToolkitCount: number;
  readonly mcpServersBytes: number;
  readonly enabledMcpCount: number;
  readonly skillsBytes: number;
  readonly estimatedSkillCount: number;
  readonly starterPromptBytes: number;
}

export function estimateTemplateStartupBudget(input: {
  readonly template: EnvironmentTemplate;
  readonly configuredMcpServerNames?: ReadonlyArray<string> | undefined;
  readonly knownSkillCount?: number | undefined;
}): TemplateStartupBudgetEstimate {
  const { template } = input;
  const visibility = resolveTemplateToolkitVisibility(template);
  let devaToolkitsBytes = 0;
  let eagerToolkitCount = 0;
  let deferredToolkitCount = 0;
  let hiddenToolkitCount = 0;

  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    const mode = visibility[toolkitId];
    if (mode === "eager") {
      eagerToolkitCount += 1;
      devaToolkitsBytes += DEVA_TOOLKIT_ESTIMATED_BYTES[toolkitId];
    } else if (mode === "deferred") {
      deferredToolkitCount += 1;
      devaToolkitsBytes += DEFERRED_TOOLKIT_STARTUP_BYTES;
    } else {
      hiddenToolkitCount += 1;
    }
  }

  const configured = input.configuredMcpServerNames ?? [];
  const enabledMcpCount =
    template.mode === "inherit"
      ? configured.length
      : configured.length > 0
        ? configured.filter((name) => template.mcpServers.includes(name)).length
        : template.mcpServers.length;
  const mcpServersBytes = enabledMcpCount * ESTIMATED_MCP_SERVER_STARTUP_BYTES;

  const knownSkills = Math.max(0, input.knownSkillCount ?? 0);
  const estimatedSkillCount =
    template.mode === "inherit" || template.skills.includeNativeSkills
      ? Math.max(knownSkills, template.skills.allowlist.length)
      : template.skills.allowlist.length;
  const skillsBytes = estimatedSkillCount * ESTIMATED_SKILL_STARTUP_BYTES;

  const starterPromptBytes = utf8ByteLength(template.starterPrompt?.trim() ?? "");
  const totalBytes = devaToolkitsBytes + mcpServersBytes + skillsBytes + starterPromptBytes;
  return {
    totalBytes,
    totalTokens: Math.ceil(totalBytes / BYTES_PER_TOKEN),
    devaToolkitsBytes,
    eagerToolkitCount,
    deferredToolkitCount,
    hiddenToolkitCount,
    mcpServersBytes,
    enabledMcpCount,
    skillsBytes,
    estimatedSkillCount,
    starterPromptBytes,
  };
}

export type ChildTemplateCheckResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: "template_escalation_denied";
      readonly message: string;
      readonly violations: ReadonlyArray<string>;
    };

/**
 * Checks whether `parentTemplate` may spawn a child using `childTemplate`.
 * `"attenuated"` forbids widening mode, hidden toolkits, MCP servers, skills, or child rights.
 */
export function checkChildTemplateAllowed(
  input: {
    readonly parentTemplate: EnvironmentTemplate;
    readonly childTemplate: EnvironmentTemplate;
    readonly configuredMcpServerNames?: ReadonlyArray<string> | undefined;
    readonly templates?: Readonly<Record<string, EnvironmentTemplate>> | undefined;
  },
  visited: ReadonlySet<string> = new Set(),
): ChildTemplateCheckResult {
  const { parentTemplate, childTemplate } = input;
  const policy = parentTemplate.allowChildTemplates;

  if (policy === "all") {
    return { allowed: true };
  }

  if (Array.isArray(policy)) {
    if (policy.includes(childTemplate.id)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      code: "template_escalation_denied",
      message: `Template "${parentTemplate.id}" does not allow spawning child template "${childTemplate.id}". Allowed child templates: ${policy.length === 0 ? "none" : policy.join(", ")}.`,
      violations: [`template:${childTemplate.id}`],
    };
  }

  // Policy === "attenuated"
  const violations: string[] = [];

  if (parentTemplate.mode === "allowlist" && childTemplate.mode === "inherit") {
    violations.push("mode cannot widen from allowlist to inherit");
  }

  if (parentTemplate.suppressNativeMcps && !childTemplate.suppressNativeMcps) {
    violations.push("suppressNativeMcps cannot be disabled");
  }

  if (parentTemplate.mode === "allowlist") {
    const parentMcps = new Set(parentTemplate.mcpServers);
    const childMcps =
      childTemplate.mode === "inherit"
        ? (input.configuredMcpServerNames ?? [])
        : childTemplate.mcpServers;
    for (const server of childMcps) {
      if (!parentMcps.has(server)) {
        violations.push(`mcpServer "${server}" is not allowed by parent template`);
      }
    }
  }

  const parentToolkits = resolveTemplateToolkitVisibility(parentTemplate);
  const childToolkits = resolveTemplateToolkitVisibility(childTemplate);
  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    if (parentToolkits[toolkitId] === "hidden" && childToolkits[toolkitId] !== "hidden") {
      violations.push(`toolkit "${toolkitId}" is hidden in parent template`);
    }
  }

  if (!parentTemplate.skills.includeNativeSkills && childTemplate.skills.includeNativeSkills) {
    violations.push("includeNativeSkills cannot be enabled");
  }

  if (!parentTemplate.extendedTools && childTemplate.extendedTools) {
    violations.push("extendedTools cannot be enabled");
  }

  if (parentTemplate.mode === "allowlist" && !parentTemplate.skills.includeNativeSkills) {
    const parentSkills = new Set(parentTemplate.skills.allowlist.map((s) => s.toLowerCase()));
    for (const skill of childTemplate.skills.allowlist) {
      if (!parentSkills.has(skill.toLowerCase())) {
        violations.push(`skill "${skill}" is not allowed by parent template`);
      }
    }
    const parentTags = new Set(parentTemplate.skills.tags.map((t) => t.toLowerCase()));
    for (const tag of childTemplate.skills.tags) {
      if (!parentTags.has(tag.toLowerCase())) {
        violations.push(`skill tag "${tag}" is not allowed by parent template`);
      }
    }
  }

  if (childTemplate.allowChildTemplates === "all") {
    violations.push('allowChildTemplates cannot widen to "all"');
  } else if (Array.isArray(childTemplate.allowChildTemplates)) {
    const nextVisited = new Set(visited);
    nextVisited.add(childTemplate.id);
    for (const grandchildId of childTemplate.allowChildTemplates) {
      if (nextVisited.has(grandchildId)) continue;
      const grandchild =
        input.templates !== undefined && Object.hasOwn(input.templates, grandchildId)
          ? input.templates[grandchildId]
          : isBuiltInEnvironmentTemplateId(grandchildId)
            ? BUILTIN_ENVIRONMENT_TEMPLATES[grandchildId]
            : undefined;
      if (grandchild === undefined) {
        violations.push(`allowChildTemplates entry "${grandchildId}" is unknown`);
        continue;
      }
      const nested = checkChildTemplateAllowed(
        {
          parentTemplate,
          childTemplate: grandchild,
          configuredMcpServerNames: input.configuredMcpServerNames,
          templates: input.templates,
        },
        nextVisited,
      );
      if (!nested.allowed) {
        violations.push(
          `allowChildTemplates entry "${grandchildId}" exceeds parent template (${nested.violations.join(", ")})`,
        );
      }
    }
  }

  if (violations.length > 0) {
    return {
      allowed: false,
      code: "template_escalation_denied",
      message: `Template "${parentTemplate.id}" cannot spawn broader child template "${childTemplate.id}": ${violations.join("; ")}.`,
      violations,
    };
  }

  return { allowed: true };
}

/** Suggests a valid custom template ID slug that doesn't collide with built-in or existing IDs. */
export function suggestCustomTemplateId(
  name: string,
  existingIds: ReadonlySet<string>,
): EnvironmentTemplateId {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[^a-z0-9]+/, "")
      .replace(/-+$/, "")
      .slice(0, 40) || "custom-template";
  const isAvailable = (candidate: string) =>
    !existingIds.has(candidate) && !isBuiltInEnvironmentTemplateId(candidate);
  if (isAvailable(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base.slice(0, 48 - String(suffix).length - 1)}-${suffix}`;
    if (isAvailable(candidate)) return candidate;
  }
}

export interface HumanOriginTurnMessage {
  readonly createdBy: OrchestrationV2Actor;
  readonly creationSource: OrchestrationV2CreationSource;
  readonly scheduledTaskId?: unknown;
  readonly senderThreadId?: unknown;
  readonly linkedSender?: unknown;
  readonly delegatedCompletion?: unknown;
  readonly notification?: unknown;
}

/**
 * True only for direct human web/mobile composer sends; rejects agent, MCP, scheduled,
 * system, cross-thread, and peer-linked turns so prompt injection cannot unlock skills.
 */
export function isHumanOriginTurnMessage(
  message: HumanOriginTurnMessage | null | undefined,
): boolean {
  if (message == null) return false;
  return (
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile") &&
    message.scheduledTaskId === undefined &&
    message.senderThreadId === undefined &&
    message.linkedSender === undefined &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined
  );
}

/** Extracts explicit `$skill` mentions only for direct human web/mobile messages. */
export function extractHumanJitSkillMentions(
  message: (HumanOriginTurnMessage & { readonly text: string }) | null | undefined,
): ReadonlyArray<string> {
  if (message == null || !isHumanOriginTurnMessage(message)) return [];
  return extractInlineSkillMentions(message.text);
}

/**
 * Returns explicit `$skill` mentions in `text` that are currently blocked by an allowlist
 * template (and not already enabled via project/thread overrides) so the composer can show
 * a one-turn JIT unlock notice and a "Keep for this thread" action.
 */
export function findJitUnlockableComposerSkills(input: {
  readonly text: string;
  readonly template: Pick<EnvironmentTemplate, "mode" | "skills">;
  readonly baselineDisabledSkills?: ReadonlyArray<string> | undefined;
  readonly projectDisabledSkills?: Readonly<Record<string, boolean>> | undefined;
  readonly threadOverrides?: ThreadToolOverrides | undefined;
}): ReadonlyArray<string> {
  if (input.template.mode !== "allowlist" || input.template.skills.includeNativeSkills) {
    return [];
  }
  const mentions = extractInlineSkillMentions(input.text);
  if (mentions.length === 0) return [];
  const baselineDisabled = new Set(
    (input.baselineDisabledSkills ?? []).map((name) => name.toLowerCase()),
  );
  const allowed = new Set<string>();
  for (const name of input.template.skills.allowlist) {
    const key = name.toLowerCase();
    if (!baselineDisabled.has(key)) allowed.add(key);
  }
  for (const [name, off] of Object.entries(input.projectDisabledSkills ?? {})) {
    const key = name.toLowerCase();
    if (off) allowed.delete(key);
    else allowed.add(key);
  }
  for (const [name, on] of Object.entries(input.threadOverrides?.skills ?? {})) {
    const key = name.toLowerCase();
    if (on) allowed.add(key);
    else allowed.delete(key);
  }
  return mentions.filter((name) => !allowed.has(name.toLowerCase()));
}

export { CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS };

export const DELEGATE_TASK_ROLE_TO_HIERARCHY_ROLE: Partial<
  Record<EnvironmentTemplateRole, ThreadHierarchyRole>
> = {
  implementation: "build",
  research: "research",
  review: "review",
  design: "plan",
  test: "test",
};

type TemplateRoleInput = {
  readonly template?: Pick<EnvironmentTemplate, "hierarchyRole" | "defaultRole"> | null | undefined;
  readonly hierarchyRole?: ThreadHierarchyRole | null | undefined;
  readonly taskRole?: EnvironmentTemplateRole | null | undefined;
};
type TemplateNamingInput = Omit<TemplateRoleInput, "template"> & {
  readonly template?:
    | Pick<EnvironmentTemplate, "titlePrefix" | "titlePattern" | "hierarchyRole" | "defaultRole">
    | null
    | undefined;
};

export function extractTitlePrefixFromPattern(pattern: string | undefined) {
  return pattern?.split("{{", 1)[0]?.trim() || undefined;
}

const canonicalRolePrefix =
  /^(?:answerer|owner|orch|build|fix|review|test|research|plan|diagnose|ops|scratch|worker|audit|aud):/i;

export function hasCanonicalRolePrefix(title: string) {
  return canonicalRolePrefix.test(title.trimStart());
}

export function stripCanonicalRolePrefix(title: string) {
  return title.trimStart().replace(canonicalRolePrefix, "").trimStart();
}

export function resolveTemplateHierarchyRole({
  template,
  hierarchyRole,
  taskRole,
}: TemplateRoleInput) {
  return (
    hierarchyRole ??
    template?.hierarchyRole ??
    DELEGATE_TASK_ROLE_TO_HIERARCHY_ROLE[taskRole ?? "general"]
  );
}

export function resolveTemplateTitlePrefix({
  template,
  hierarchyRole,
  taskRole,
}: TemplateNamingInput) {
  const defaults = CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS;
  if (
    hierarchyRole != null &&
    template?.hierarchyRole !== undefined &&
    hierarchyRole !== template.hierarchyRole
  ) {
    return defaults[hierarchyRole]?.titlePrefix;
  }
  const mappedRole = DELEGATE_TASK_ROLE_TO_HIERARCHY_ROLE[taskRole ?? "general"];
  return (
    template?.titlePrefix?.trim() ||
    extractTitlePrefixFromPattern(template?.titlePattern) ||
    (hierarchyRole && defaults[hierarchyRole]?.titlePrefix) ||
    (template?.hierarchyRole && defaults[template.hierarchyRole]?.titlePrefix) ||
    (mappedRole && defaults[mappedRole]?.titlePrefix)
  );
}

const nextPrefixSeparator = /[:\])·/|]/;
const trailingPrefixSeparator = /[:\])·/|-]/;

function startsWithPrefixSeparator(rest: string): boolean {
  const first = rest.charAt(0);
  if (nextPrefixSeparator.test(first)) return true;
  return first === "-" && (rest.length === 1 || /\s/.test(rest.charAt(1)));
}

export function titleHasPrefix(title: string, prefix: string) {
  const text = title.trimStart();
  const clean = prefix.trim();
  const rest = text.slice(clean.length);
  const next = rest.charAt(0);
  return (
    clean.length > 0 &&
    text.slice(0, clean.length).toLowerCase() === clean.toLowerCase() &&
    (!next ||
      /\s/.test(next) ||
      startsWithPrefixSeparator(rest) ||
      trailingPrefixSeparator.test(clean.slice(-1)))
  );
}

export function singleLineThreadTitle(title: string) {
  return /[\r\n\u2028\u2029]/.test(title) ? title.replace(/\s+/g, " ").trim() : title.trim();
}

export function formatTemplateTitleWithPrefix(title: string, prefix: string | undefined) {
  const text = title.trim();
  const clean = prefix?.trim();
  if (!clean || !text) return text;
  if (titleHasPrefix(text, clean)) {
    const rest = text.slice(clean.length);
    if (startsWithPrefixSeparator(rest)) return clean + rest;
    return rest ? clean + " " + rest.trimStart() : clean;
  }
  return hasCanonicalRolePrefix(text) ? text : clean + " " + text;
}

export function resolveTemplateTitlePreview(
  input: Omit<TemplateNamingInput, "taskRole"> & {
    readonly sampleTitle?: string | null | undefined;
  },
) {
  const prefix = resolveTemplateTitlePrefix(input);
  const role = resolveTemplateHierarchyRole(input);
  const pattern =
    input.template?.titlePattern?.trim() ||
    (role && CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS[role]?.titlePattern);
  const preview = input.sampleTitle?.trim()
    ? formatTemplateTitleWithPrefix(input.sampleTitle, prefix)
    : (pattern ?? (prefix ? prefix + " ..." : undefined));
  return { prefix, pattern, preview } as const;
}
