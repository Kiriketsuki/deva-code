import type {
  DevaToolkitId,
  DevaToolkitVisibility,
  EnvironmentId,
  EnvironmentTemplateId,
  EnvironmentTemplateMode,
  ProjectId,
  ProviderInstanceId,
  ResolvedMcpServer,
  ThreadId,
} from "@deva/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";
/** Sent on Codex's direct-only MCP registration so `tools/list` returns only its direct pair. */
export const MCP_DIRECT_TOOLS_HEADER = "t3-direct-tools";
export const CODEX_DIRECT_ONLY_T3_TOOLS = ["deva_thread_wait", "delegate_task"] as const;
export const CODEX_DIRECT_ONLY_T3_TOOL_SET: ReadonlySet<string> = new Set(
  CODEX_DIRECT_ONLY_T3_TOOLS,
);

export type McpToolExposureMode = "deferred" | "deferred-proxy";

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === "deferred" || trimmed === "deferred-proxy" ? trimmed : undefined;
}

/**
 * Resolved skill allowlist policy for a session, consumed by provider adapters
 * and exposed cleanly for central-skills-server (#41).
 */
export interface McpProviderSessionSkillPolicy {
  readonly mode: EnvironmentTemplateMode;
  readonly allowedSkills: ReadonlyArray<string>;
  readonly allowedSkillTags: ReadonlyArray<string>;
  readonly includeNativeSkills: boolean;
  /** Human-invoked `$skill` names temporarily unlocked for this turn only (never mutates template). */
  readonly jitUnlockedSkills?: ReadonlyArray<string>;
}

/**
 * The user's tools for one thread, resolved from settings, environment template,
 * and the thread's overrides when the session is prepared.
 */
export interface McpProviderSessionTools {
  /** Active environment template id (`"default"` when inherited/unspecified). */
  readonly templateId?: EnvironmentTemplateId;
  /** Resolved visibility for every Deva MCP toolkit; absent means default inherit behavior. */
  readonly toolkitVisibility?: Readonly<Record<DevaToolkitId, DevaToolkitVisibility>>;
  /** When true, adapters suppress provider-native user/local MCP servers where supported. */
  readonly suppressNativeMcps?: boolean;
  /** Present and true only when the template opts the thread in to the extended MCP tool group. */
  readonly extendedTools?: true;
  /** Clean skill allowlist/tag policy for provider adapters and central-skills-server. */
  readonly skillPolicy?: McpProviderSessionSkillPolicy;
  /** Enabled servers with secrets materialized, sorted by name. */
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
  /** Skill names hidden from the agent, sorted. */
  readonly disabledSkills: ReadonlyArray<string>;
  /** Servers of the agent's own config the session skips, sorted; absent means none. */
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
  /**
   * Changes whenever template, servers, toolkits, or skill policy do, without exposing a
   * secret. Session managers and adapters compare it to decide when a live process is stale.
   */
  readonly fingerprint: string;
}

export const EMPTY_MCP_PROVIDER_SESSION_TOOLS: McpProviderSessionTools = {
  servers: [],
  disabledSkills: [],
  fingerprint: "",
};

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagent?: boolean;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
  /** The user's servers and skill switches; absent means none. */
  readonly tools?: McpProviderSessionTools;
  readonly mcpProject?:
    | { readonly id: ProjectId; readonly servers: ReadonlySet<string> }
    | undefined;
  /**
   * Labs MCP gateway: whether T3 must sign this routed server in again before it can serve it.
   * Only then should Settings offer sign-in for a failed startup.
   */
  readonly gatewaySignInRequired?: (server: string) => Effect.Effect<boolean>;
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
