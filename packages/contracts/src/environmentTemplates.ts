import { GOVERNANCE_ROLE_DEFAULT_PROMPTS } from "./governanceRoles.ts";
import { ThreadHierarchyRole } from "./threadTopology.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ForwardCompatibleArray, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { McpServerName } from "./agentTools.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const ENVIRONMENT_TEMPLATE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export const EnvironmentTemplateId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(48),
  Schema.isPattern(ENVIRONMENT_TEMPLATE_ID_PATTERN),
);
export type EnvironmentTemplateId = typeof EnvironmentTemplateId.Type;

export const DEFAULT_ENVIRONMENT_TEMPLATE_ID: EnvironmentTemplateId = "default";

// Earlier versions allowed custom templates to use these IDs.
export const LEGACY_OVERRIDABLE_BUILTIN_ENVIRONMENT_TEMPLATE_IDS = [
  "owner",
  "fix",
  "review",
  "plan",
] as const;

export function isLegacyOverridableBuiltInEnvironmentTemplateId(id: string): boolean {
  return LEGACY_OVERRIDABLE_BUILTIN_ENVIRONMENT_TEMPLATE_IDS.some((legacyId) => legacyId === id);
}

export const BUILTIN_ENVIRONMENT_TEMPLATE_IDS = [
  "default",
  "minimal",
  "coder",
  "orchestrator",
  "browser-qa",
  "research",
  "answerer",
  ...LEGACY_OVERRIDABLE_BUILTIN_ENVIRONMENT_TEMPLATE_IDS,
] as const;

export type BuiltInEnvironmentTemplateId = (typeof BUILTIN_ENVIRONMENT_TEMPLATE_IDS)[number];

const BUILTIN_ENVIRONMENT_TEMPLATE_ID_SET: ReadonlySet<string> = new Set(
  BUILTIN_ENVIRONMENT_TEMPLATE_IDS,
);

export function isBuiltInEnvironmentTemplateId(id: string): id is BuiltInEnvironmentTemplateId {
  return BUILTIN_ENVIRONMENT_TEMPLATE_ID_SET.has(id);
}

export const EnvironmentTemplateMode = Schema.Literals(["inherit", "allowlist"]);
export type EnvironmentTemplateMode = typeof EnvironmentTemplateMode.Type;

/** All non-search Deva MCP toolkits registered in McpHttpServer.layerTools. */
export const DEVA_TOOLKIT_IDS = [
  "orchestrator",
  "thread",
  "workflow",
  "attachment",
  "project",
  "environment",
  "theme",
  "homeWidgets",
  "worktree",
  "pullRequests",
  "issues",
  "externalImport",
  "coordinatorQueues",
  "html",
  "message",
  "skills",
  "memory",
  "events",
  "routing",
] as const;

export const DevaToolkitId = Schema.Literals(DEVA_TOOLKIT_IDS);
export type DevaToolkitId = typeof DevaToolkitId.Type;

export const DevaToolkitVisibility = Schema.Literals(["eager", "deferred", "hidden"]);
export type DevaToolkitVisibility = typeof DevaToolkitVisibility.Type;

export const EnvironmentTemplateToolkitMap = Schema.Struct({
  orchestrator: Schema.optionalKey(DevaToolkitVisibility),
  thread: Schema.optionalKey(DevaToolkitVisibility),
  workflow: Schema.optionalKey(DevaToolkitVisibility),
  attachment: Schema.optionalKey(DevaToolkitVisibility),
  project: Schema.optionalKey(DevaToolkitVisibility),
  environment: Schema.optionalKey(DevaToolkitVisibility),
  theme: Schema.optionalKey(DevaToolkitVisibility),
  homeWidgets: Schema.optionalKey(DevaToolkitVisibility),
  worktree: Schema.optionalKey(DevaToolkitVisibility),
  pullRequests: Schema.optionalKey(DevaToolkitVisibility),
  issues: Schema.optionalKey(DevaToolkitVisibility),
  externalImport: Schema.optionalKey(DevaToolkitVisibility),
  coordinatorQueues: Schema.optionalKey(DevaToolkitVisibility),
  html: Schema.optionalKey(DevaToolkitVisibility),
  message: Schema.optionalKey(DevaToolkitVisibility),
  skills: Schema.optionalKey(DevaToolkitVisibility),
  memory: Schema.optionalKey(DevaToolkitVisibility),
  events: Schema.optionalKey(DevaToolkitVisibility),
  routing: Schema.optionalKey(DevaToolkitVisibility),
} satisfies Record<DevaToolkitId, unknown>);
export type EnvironmentTemplateToolkitMap = typeof EnvironmentTemplateToolkitMap.Type;

export const EnvironmentTemplateSkills = Schema.Struct({
  /** Explicit skill names allowed in allowlist mode. */
  allowlist: ForwardCompatibleArray(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Skill tags allowed in allowlist mode (consumed by central-skills-server when enabled). */
  tags: ForwardCompatibleArray(TrimmedNonEmptyString).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** When false, provider-native user/workspace skills are suppressed where supported. */
  includeNativeSkills: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});
export type EnvironmentTemplateSkills = typeof EnvironmentTemplateSkills.Type;

export const AllowChildTemplates = Schema.Union([
  Schema.Literal("all"),
  Schema.Literal("attenuated"),
  ForwardCompatibleArray(EnvironmentTemplateId),
]);
export type AllowChildTemplates = typeof AllowChildTemplates.Type;

export const EnvironmentTemplateRole = Schema.Literals([
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
]);
export type EnvironmentTemplateRole = typeof EnvironmentTemplateRole.Type;

export const EnvironmentTemplateDefaultProviderModel = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type EnvironmentTemplateDefaultProviderModel =
  typeof EnvironmentTemplateDefaultProviderModel.Type;

export const ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS = 32;
export const ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS = 120;

export const ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS = 2_000;

/**
 * Default-deny capability profile for a session's MCP servers, Deva toolkits,
 * skills, native provider config suppression, and child-template spawning.
 */
export const EnvironmentTemplate = Schema.Struct({
  id: EnvironmentTemplateId,
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(80)),
  description: Schema.String.check(Schema.isMaxLength(500)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  builtIn: Schema.optionalKey(Schema.Boolean),
  mode: EnvironmentTemplateMode.pipe(Schema.withDecodingDefault(Effect.succeed("allowlist"))),
  mcpServers: ForwardCompatibleArray(McpServerName).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  devaToolkits: EnvironmentTemplateToolkitMap.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  skills: EnvironmentTemplateSkills.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({ allowlist: [], tags: [], includeNativeSkills: false }),
    ),
  ),
  suppressNativeMcps: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** Shows the opt-in workspace admin tools to the thread. Discovery only: it grants no write access. */
  extendedTools: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  allowChildTemplates: AllowChildTemplates.pipe(
    Schema.withDecodingDefault(Effect.succeed("attenuated" as const)),
  ),
  hierarchyRole: Schema.optionalKey(ThreadHierarchyRole),
  titlePrefix: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ENVIRONMENT_TEMPLATE_TITLE_PREFIX_MAX_CHARS)),
  ),
  titlePattern: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(ENVIRONMENT_TEMPLATE_TITLE_PATTERN_MAX_CHARS)),
  ),
  defaultRole: Schema.optionalKey(EnvironmentTemplateRole),
  defaultProviderModel: Schema.optionalKey(EnvironmentTemplateDefaultProviderModel),
  /** Advisory text sent once with the first turn. It never grants tools, skills, or permissions. */
  starterPrompt: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(ENVIRONMENT_TEMPLATE_STARTER_PROMPT_MAX_CHARS)),
  ),
});
export type EnvironmentTemplate = typeof EnvironmentTemplate.Type;

export const EnvironmentTemplates = Schema.Record(EnvironmentTemplateId, EnvironmentTemplate);
export type EnvironmentTemplates = typeof EnvironmentTemplates.Type;

const coderProfile = {
  builtIn: true,
  mode: "allowlist",
  mcpServers: [],
  devaToolkits: {
    worktree: "deferred",
    pullRequests: "deferred",
    issues: "deferred",
    attachment: "deferred",
    message: "eager",
  },
  skills: { allowlist: [], tags: ["coding", "testing"], includeNativeSkills: false },
  suppressNativeMcps: true,
  extendedTools: false,
  allowChildTemplates: "attenuated",
} as const;
const orchestratorProfile = {
  builtIn: true,
  mode: "allowlist",
  mcpServers: [],
  devaToolkits: {
    orchestrator: "eager",
    thread: "deferred",
    project: "deferred",
    worktree: "deferred",
    pullRequests: "deferred",
    issues: "deferred",
    attachment: "deferred",
    coordinatorQueues: "deferred",
    events: "deferred",
    routing: "deferred",
    html: "deferred",
    message: "eager",
  },
  skills: { allowlist: [], tags: ["orchestration"], includeNativeSkills: true },
  suppressNativeMcps: false,
  extendedTools: false,
  allowChildTemplates: "all",
} as const;
const researchProfile = {
  builtIn: true,
  mode: "allowlist",
  mcpServers: [],
  devaToolkits: {
    issues: "deferred",
    pullRequests: "deferred",
    html: "deferred",
    message: "eager",
  },
  skills: { allowlist: [], tags: ["research"], includeNativeSkills: false },
  suppressNativeMcps: true,
  extendedTools: false,
  allowChildTemplates: "attenuated",
} as const;
export const CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS: Partial<
  Record<ThreadHierarchyRole, { readonly titlePrefix: string; readonly titlePattern: string }>
> = {
  answerer: { titlePrefix: "Answerer:", titlePattern: "Answerer: {{area}}" },
  owner: { titlePrefix: "Owner:", titlePattern: "Owner: {{area}}" },
  orch: { titlePrefix: "Orch:", titlePattern: "Orch: {{area}} · {{slug}}" },
  build: { titlePrefix: "Build:", titlePattern: "Build: {{area}} · {{slug}}" },
  fix: { titlePrefix: "Fix:", titlePattern: "Fix: {{area}} · {{slug}}" },
  review: { titlePrefix: "Review:", titlePattern: "Review: {{area}} · {{slug}}" },
  test: { titlePrefix: "Test:", titlePattern: "Test: {{area}} · {{slug}}" },
  research: { titlePrefix: "Research:", titlePattern: "Research: {{area}} · {{slug}}" },
  plan: { titlePrefix: "Plan:", titlePattern: "Plan: {{area}} · {{slug}}" },
  diagnose: { titlePrefix: "Diagnose:", titlePattern: "Diagnose: {{area}} · {{slug}}" },
};

/** Built-in capability profiles. Always present and immutable; users can inspect or clone them. */
export const BUILTIN_ENVIRONMENT_TEMPLATES: Readonly<
  Record<BuiltInEnvironmentTemplateId, EnvironmentTemplate>
> = {
  default: {
    id: "default",
    name: "Default",
    description:
      "Inherits all configured MCP servers, Deva toolkits, and native skills with full delegation rights.",
    builtIn: true,
    mode: "inherit",
    mcpServers: [],
    devaToolkits: {},
    skills: { allowlist: [], tags: [], includeNativeSkills: true },
    suppressNativeMcps: false,
    extendedTools: false,
    allowChildTemplates: "all",
  },
  minimal: {
    id: "minimal",
    name: "Minimal",
    description:
      "Ultra-lean sandbox: no external MCP servers, no native skills, and only direct user messaging.",
    builtIn: true,
    mode: "allowlist",
    mcpServers: [],
    devaToolkits: {
      message: "eager",
    },
    skills: { allowlist: [], tags: [], includeNativeSkills: false },
    suppressNativeMcps: true,
    extendedTools: false,
    allowChildTemplates: "attenuated",
  },
  coder: {
    id: "coder",
    name: "Coder",
    description:
      "Focused coding profile with worktree, PR, issue, and attachment toolkits deferred on demand.",
    ...coderProfile,
    hierarchyRole: "build",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.build,
    defaultRole: "implementation",
  },
  orchestrator: {
    id: "orchestrator",
    name: "Orchestrator",
    description:
      "Coordinator profile with eager delegation tools and full child-template spawning authority.",
    ...orchestratorProfile,
    hierarchyRole: "orch",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.orch,
    defaultRole: "general",
  },
  "browser-qa": {
    id: "browser-qa",
    name: "Browser QA",
    description:
      "UI verification profile with eager HTML preview/render tools and browser QA skills.",
    builtIn: true,
    mode: "allowlist",
    mcpServers: [],
    devaToolkits: {
      html: "eager",
      attachment: "deferred",
      issues: "deferred",
      pullRequests: "deferred",
      message: "eager",
    },
    skills: {
      allowlist: ["test-t3-app", "agent-browser"],
      tags: ["qa", "browser"],
      includeNativeSkills: false,
    },
    suppressNativeMcps: true,
    extendedTools: false,
    allowChildTemplates: "attenuated",
    hierarchyRole: "test",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.test,
    defaultRole: "test",
  },
  research: {
    id: "research",
    name: "Research",
    description:
      "Lean read-focused research profile with deferred issue, PR, and HTML rendering toolkits.",
    ...researchProfile,
    hierarchyRole: "research",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.research,
    defaultRole: "research",
  },
  answerer: {
    ...researchProfile,
    id: "answerer",
    name: "Answerer",
    description: "Answers questions about the paired Owner’s work without making changes.",
    hierarchyRole: "answerer",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.answerer,
    starterPrompt: GOVERNANCE_ROLE_DEFAULT_PROMPTS.answerer,
    devaToolkits: {
      orchestrator: "eager",
      thread: "deferred",
      memory: "deferred",
      issues: "deferred",
      pullRequests: "deferred",
      // A Constitution helper asks with deva_needs_you. The gate still refuses it to an Answerer.
      coordinatorQueues: "deferred",
    },
    allowChildTemplates: [],
  },
  owner: {
    ...orchestratorProfile,
    id: "owner",
    name: "Owner",
    description: "Coordinates projects with full child-template spawning authority.",
    hierarchyRole: "owner",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.owner,
    defaultRole: "general",
  },
  fix: {
    ...coderProfile,
    id: "fix",
    name: "Fix",
    description: "Investigates and fixes defects with coding and testing tools.",
    hierarchyRole: "fix",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.fix,
    defaultRole: "implementation",
  },
  review: {
    ...researchProfile,
    id: "review",
    name: "Review",
    description: "Reviews pull requests and issues with review skills.",
    hierarchyRole: "review",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.review,
    defaultRole: "review",
    skills: { ...researchProfile.skills, tags: ["review"] },
  },
  plan: {
    ...researchProfile,
    id: "plan",
    name: "Plan",
    description: "Plans changes with issue and pull request context.",
    hierarchyRole: "plan",
    ...CANONICAL_HIERARCHY_ROLE_TITLE_DEFAULTS.plan,
    defaultRole: "design",
    skills: { ...researchProfile.skills, tags: ["planning"] },
  },
};

export const ProviderSuppressionSupport = Schema.Literals(["enforced", "partial", "advisory"]);
export type ProviderSuppressionSupport = typeof ProviderSuppressionSupport.Type;

export interface ProviderTemplateSuppressionCapability {
  readonly driver: string;
  readonly label: string;
  readonly nativeMcps: ProviderSuppressionSupport;
  readonly nativeSkills: ProviderSuppressionSupport;
  readonly summary: string;
}

/**
 * Authoritative built-in native MCP/skill suppression parity matrix.
 * Deva-managed MCP servers and Deva toolkits are always strictly enforced server-side.
 */
export const PROVIDER_TEMPLATE_SUPPRESSION_MATRIX: Readonly<
  Record<
    "claudeAgent" | "codex" | "pi" | "deepseekHarness" | "opencode" | "antigravity" | "acpRegistry",
    ProviderTemplateSuppressionCapability
  >
> = {
  claudeAgent: {
    driver: "claudeAgent",
    label: "Claude Code",
    nativeMcps: "enforced",
    nativeSkills: "enforced",
    summary:
      "Enforced via --strict-mcp-config, ENABLE_CLAUDEAI_MCP_SERVERS=false, deniedMcpServers, --setting-sources, and skillOverrides.",
  },
  codex: {
    driver: "codex",
    label: "Codex",
    nativeMcps: "enforced",
    nativeSkills: "enforced",
    summary:
      "Enforced for discovered config.toml MCP servers (mcp_servers.<name>.enabled=false) and skills/list entries.",
  },
  pi: {
    driver: "pi",
    label: "Pi",
    nativeMcps: "enforced",
    nativeSkills: "enforced",
    summary: "Enforced via --no-mcp, --no-skills, and explicit --skill <path> launch flags.",
  },
  opencode: {
    driver: "opencode",
    label: "OpenCode",
    nativeMcps: "partial",
    nativeSkills: "enforced",
    summary:
      "Skills enforced via wildcard deny + explicit allow rules; native MCPs denied per-session in v2 (advisory on external servers).",
  },
  antigravity: {
    driver: "antigravity",
    label: "Antigravity",
    nativeMcps: "advisory",
    nativeSkills: "advisory",
    summary:
      "Advisory for local GEMINI_HOME config; Deva toolkits and Deva-managed MCP servers remain strictly enforced server-side.",
  },
  deepseekHarness: {
    driver: "deepseekHarness",
    label: "DeepSeek Harness",
    nativeMcps: "advisory",
    nativeSkills: "advisory",
    summary:
      "Deva enforces managed MCP servers and toolkits. Native Harness settings remain advisory.",
  },
  acpRegistry: {
    driver: "acpRegistry",
    label: "ACP Registry",
    nativeMcps: "advisory",
    nativeSkills: "advisory",
    summary:
      "Advisory for native agent CLI config (ACP protocol lacks suppression flags); Deva toolkits and managed MCP servers remain enforced.",
  },
};
