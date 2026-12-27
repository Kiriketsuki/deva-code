import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  type CentralSkillSummary,
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_ENVIRONMENT_TEMPLATE_ID,
  DEVA_TOOLKIT_IDS,
  type DevaToolkitId,
  type DevaToolkitVisibility,
  type EnvironmentTemplate,
  type EnvironmentTemplateId,
  mcpServerTransportSummary,
  OrchestratorMcpFailure,
  type ProjectId,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerProvider,
  type ServerSettings,
  type SkillSourceKind,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { applyThreadToolOverrides, isSkillDisabled, isT3McpServer } from "@deva/shared/agentTools";
import {
  checkChildTemplateAllowed,
  resolveEffectiveEnvironmentTemplate,
  resolveEnvironmentTemplateById,
  resolveEnvironmentTemplates,
  resolveTemplateToolkitVisibility,
} from "@deva/shared/environmentTemplates";
import { resolveProjectSettings } from "@deva/shared/projectSettings";
import * as Effect from "effect/Effect";

import type {
  McpProviderSessionSkillPolicy,
  McpProviderSessionTools,
} from "@deva/provider-core/server/mcpSession";

type TemplateSessionMeta = Pick<
  McpProviderSessionTools,
  "templateId" | "toolkitVisibility" | "suppressNativeMcps" | "extendedTools" | "skillPolicy"
>;

/** Disables server-baseline MCP servers outside an allowlist template before project/thread overrides run. */
function applyTemplateMcpAllowlist(
  settings: ServerSettings,
  template: EnvironmentTemplate,
): ServerSettings {
  if (template.mode !== "allowlist") return settings;
  const allowed = new Set(template.mcpServers);
  const mcpServers = Object.fromEntries(
    Object.entries(settings.mcpServers).map(([name, server]) => [
      name,
      allowed.has(name) ? server : { ...server, enabled: false },
    ]),
  );
  return { ...settings, mcpServers };
}

function resolveEffectiveSkillPolicy(
  settings: ServerSettings,
  projectId: ProjectId | null,
  template: EnvironmentTemplate,
  threadOverrides: ThreadToolOverrides | undefined,
  jitUnlockedSkills?: ReadonlyArray<string>,
): McpProviderSessionSkillPolicy {
  if (template.mode !== "allowlist") {
    return {
      mode: template.mode,
      allowedSkills: [...template.skills.allowlist],
      allowedSkillTags: [...template.skills.tags],
      includeNativeSkills: template.skills.includeNativeSkills,
    };
  }
  // Server baseline -> Template allowlist -> Project overrides -> Thread overrides -> Human JIT turn unlock.
  const allowed = new Map<string, string>();
  for (const name of template.skills.allowlist) {
    if (!isSkillDisabled(settings.disabledSkills, name)) {
      allowed.set(name.toLowerCase(), name);
    }
  }
  const projectSkillOverrides =
    projectId === null ? undefined : settings.projectSettingsOverrides[projectId]?.disabledSkills;
  if (projectSkillOverrides !== undefined) {
    for (const [name, off] of Object.entries(projectSkillOverrides)) {
      const key = name.toLowerCase();
      if (off) allowed.delete(key);
      else allowed.set(key, allowed.get(key) ?? name);
    }
  }
  if (threadOverrides?.skills !== undefined) {
    for (const [name, on] of Object.entries(threadOverrides.skills)) {
      const key = name.toLowerCase();
      if (on) allowed.set(key, allowed.get(key) ?? name);
      else allowed.delete(key);
    }
  }
  const resolvedJit = new Map<string, string>();
  if (!template.skills.includeNativeSkills && jitUnlockedSkills !== undefined) {
    for (const rawName of jitUnlockedSkills) {
      const name = rawName.trim();
      if (name.length === 0) continue;
      const key = name.toLowerCase();
      if (allowed.has(key)) continue;
      allowed.set(key, name);
      resolvedJit.set(key, name);
    }
  }
  const sortedJit = [...resolvedJit.values()].toSorted();
  return {
    mode: template.mode,
    allowedSkills: [...allowed.values()].toSorted(),
    allowedSkillTags: [...template.skills.tags],
    includeNativeSkills: template.skills.includeNativeSkills,
    ...(sortedJit.length === 0 ? {} : { jitUnlockedSkills: sortedJit }),
  };
}

function templateSessionMeta(
  template: EnvironmentTemplate,
  skillPolicy?: McpProviderSessionSkillPolicy,
): TemplateSessionMeta {
  const hasCustomToolkitMap = Object.keys(template.devaToolkits).length > 0;
  const toolkitVisibility =
    template.mode === "allowlist" || hasCustomToolkitMap
      ? resolveTemplateToolkitVisibility(template)
      : undefined;
  const resolvedSkillPolicy: McpProviderSessionSkillPolicy = skillPolicy ?? {
    mode: template.mode,
    allowedSkills: [...template.skills.allowlist],
    allowedSkillTags: [...template.skills.tags],
    includeNativeSkills: template.skills.includeNativeSkills,
  };
  return {
    templateId: template.id,
    ...(toolkitVisibility === undefined ? {} : { toolkitVisibility }),
    suppressNativeMcps: template.suppressNativeMcps,
    ...(template.extendedTools ? { extendedTools: true as const } : {}),
    skillPolicy: resolvedSkillPolicy,
  };
}

function canonicalToolkitVisibility(
  visibility: Readonly<Record<DevaToolkitId, DevaToolkitVisibility>> | undefined,
): Record<DevaToolkitId, DevaToolkitVisibility> | null {
  if (visibility === undefined) return null;
  const canonical = {} as Record<DevaToolkitId, DevaToolkitVisibility>;
  for (const toolkitId of DEVA_TOOLKIT_IDS) {
    canonical[toolkitId] = visibility[toolkitId];
  }
  return canonical;
}

function canonicalSkillPolicy(
  policy: McpProviderSessionSkillPolicy | undefined,
): McpProviderSessionSkillPolicy | null {
  if (policy === undefined) return null;
  const jitUnlockedSkills =
    policy.jitUnlockedSkills === undefined || policy.jitUnlockedSkills.length === 0
      ? undefined
      : [...new Set(policy.jitUnlockedSkills)].toSorted();
  return {
    mode: policy.mode,
    allowedSkills: [...new Set(policy.allowedSkills)].toSorted(),
    allowedSkillTags: [...new Set(policy.allowedSkillTags)].toSorted(),
    includeNativeSkills: policy.includeNativeSkills,
    ...(jitUnlockedSkills === undefined ? {} : { jitUnlockedSkills }),
  };
}

function isDefaultInheritMeta(meta: TemplateSessionMeta | undefined): boolean {
  if (meta === undefined) return true;
  if (meta.templateId !== undefined && meta.templateId !== DEFAULT_ENVIRONMENT_TEMPLATE_ID) {
    return false;
  }
  if (meta.toolkitVisibility !== undefined) return false;
  if (meta.suppressNativeMcps === true) return false;
  if (meta.extendedTools === true) return false;
  const policy = meta.skillPolicy;
  if (
    policy !== undefined &&
    (policy.mode !== "inherit" ||
      policy.includeNativeSkills !== true ||
      policy.allowedSkills.length > 0 ||
      policy.allowedSkillTags.length > 0 ||
      (policy.jitUnlockedSkills !== undefined && policy.jitUnlockedSkills.length > 0))
  ) {
    return false;
  }
  return true;
}

/**
 * A thread's tools from secret-materialized settings: server baseline, template allowlist,
 * project overrides, then thread overrides, with disabled servers dropped. The fingerprint
 * covers the full config (including template policy) and is only compared, never sent.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
  options?: { readonly jitUnlockedSkills?: ReadonlyArray<string> | undefined },
): McpProviderSessionTools {
  const template = resolveEffectiveEnvironmentTemplate(settings, projectId, threadOverrides);
  const baseline = applyTemplateMcpAllowlist(settings, template);
  const effective = applyThreadToolOverrides(
    resolveProjectSettings(baseline, projectId).settings,
    threadOverrides,
  );
  const servers: ResolvedMcpServer[] = Object.entries(effective.mcpServers)
    .filter(([, server]) => server.enabled)
    .map(([name, server]) => ({ name, transport: server.transport }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
  // A server T3 itself gives the agent has its own switch; the list only reaches the agent's own.
  const agentServersOff = settings.disabledAgentMcpServers.filter(
    (name) => !isT3McpServer(settings, name),
  );
  const skillPolicy = resolveEffectiveSkillPolicy(
    settings,
    projectId,
    template,
    threadOverrides,
    options?.jitUnlockedSkills,
  );
  const jitLowered = new Set(
    (skillPolicy.jitUnlockedSkills ?? []).map((name) => name.toLowerCase()),
  );
  const disabledSkills =
    jitLowered.size === 0
      ? effective.disabledSkills
      : effective.disabledSkills.filter((name) => !jitLowered.has(name.toLowerCase()));
  return agentTools(
    servers,
    disabledSkills,
    agentServersOff,
    templateSessionMeta(template, skillPolicy),
  );
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
  agentServersOff: ReadonlyArray<string> = [],
  template?: TemplateSessionMeta,
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const disabledAgentMcpServers = [...new Set(agentServersOff)].toSorted();
  const fingerprint =
    isDefaultInheritMeta(template) &&
    servers.length === 0 &&
    disabledSkills.length === 0 &&
    disabledAgentMcpServers.length === 0
      ? ""
      : JSON.stringify({
          templateId: template?.templateId ?? DEFAULT_ENVIRONMENT_TEMPLATE_ID,
          servers,
          disabledSkills,
          disabledAgentMcpServers,
          suppressNativeMcps: template?.suppressNativeMcps ?? false,
          ...(template?.extendedTools === true ? { extendedTools: true } : {}),
          toolkitVisibility: canonicalToolkitVisibility(template?.toolkitVisibility),
          skillPolicy: canonicalSkillPolicy(template?.skillPolicy),
        });
  return {
    ...(template?.templateId === undefined ? {} : { templateId: template.templateId }),
    ...(template?.toolkitVisibility === undefined
      ? {}
      : { toolkitVisibility: template.toolkitVisibility }),
    ...(template?.suppressNativeMcps === undefined
      ? {}
      : { suppressNativeMcps: template.suppressNativeMcps }),
    ...(template?.extendedTools === true ? { extendedTools: true as const } : {}),
    ...(template?.skillPolicy === undefined ? {} : { skillPolicy: template.skillPolicy }),
    servers,
    disabledSkills,
    ...(disabledAgentMcpServers.length === 0 ? {} : { disabledAgentMcpServers }),
    fingerprint,
  };
}

const SOURCE_PRECEDENCE: Record<SkillSourceKind, number> = {
  project: 3,
  central: 2,
  native: 1,
};

export interface ResolvedSpawnTemplate {
  readonly childTemplate: EnvironmentTemplate | undefined;
  readonly toolOverrides: ThreadToolOverrides | undefined;
}

/**
 * Validates and resolves a child spawn's template against the parent's active template.
 * Always enforces `allowChildTemplates` for thread callers, including omitted `templateId`
 * and cross-project launches where an unpinned child could inherit a broader project default.
 */
export const resolveChildSpawnTemplate = (input: {
  readonly settings: ServerSettings;
  readonly parentThread:
    | {
        readonly projectId: ProjectId;
        readonly toolOverrides?: ThreadToolOverrides | undefined;
      }
    | undefined;
  readonly targetProjectId?: ProjectId | null | undefined;
  readonly requestedTemplateId: EnvironmentTemplateId | undefined;
}): Effect.Effect<ResolvedSpawnTemplate, OrchestratorMcpFailure> => {
  const templates = resolveEnvironmentTemplates(input.settings);
  const targetProjectId = input.targetProjectId ?? input.parentThread?.projectId ?? null;
  const projectMcpNames =
    input.parentThread === undefined
      ? []
      : Object.keys(
          input.settings.projectSettingsOverrides[input.parentThread.projectId]?.mcpServers ?? {},
        );
  const configuredMcpServerNames = [
    ...new Set([...Object.keys(input.settings.mcpServers), ...projectMcpNames]),
  ];

  if (input.requestedTemplateId === undefined) {
    if (input.parentThread === undefined) {
      return Effect.succeed({ childTemplate: undefined, toolOverrides: undefined });
    }
    const parentTemplate = resolveEffectiveEnvironmentTemplate(
      input.settings,
      input.parentThread.projectId,
      input.parentThread.toolOverrides,
    );
    const check = checkChildTemplateAllowed({
      parentTemplate,
      childTemplate: parentTemplate,
      configuredMcpServerNames,
      templates,
    });
    if (!check.allowed) {
      return Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: check.message,
        }),
      );
    }
    const targetDefaultTemplate = resolveEffectiveEnvironmentTemplate(
      input.settings,
      targetProjectId,
      input.parentThread.toolOverrides,
    );
    const pinnedOverrides =
      targetDefaultTemplate.id === parentTemplate.id
        ? input.parentThread.toolOverrides
        : { ...input.parentThread.toolOverrides, templateId: parentTemplate.id };
    return Effect.succeed({
      childTemplate: undefined,
      toolOverrides: pinnedOverrides,
    });
  }

  const childTemplate = resolveEnvironmentTemplateById(input.settings, input.requestedTemplateId);
  if (childTemplate === undefined) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Environment template "${input.requestedTemplateId}" was not found.`,
      }),
    );
  }
  const parentTemplate =
    input.parentThread === undefined
      ? BUILTIN_ENVIRONMENT_TEMPLATES.default
      : resolveEffectiveEnvironmentTemplate(
          input.settings,
          input.parentThread.projectId,
          input.parentThread.toolOverrides,
        );
  const check = checkChildTemplateAllowed({
    parentTemplate,
    childTemplate,
    configuredMcpServerNames,
    templates,
  });
  if (!check.allowed) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: check.message,
      }),
    );
  }
  return Effect.succeed({
    childTemplate,
    toolOverrides: { templateId: childTemplate.id },
  });
};

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

function caseInsensitiveRecordLookup(
  record: Readonly<Record<string, boolean>> | undefined,
  name: string,
): boolean | undefined {
  if (record === undefined) return undefined;
  const lowered = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lowered) return value;
  }
  return undefined;
}

/**
 * What a thread's sessions get, for a client to show. Skills merge registry
 * entries with providers' own scans under `project > central > native`; one a
 * provider's config already turns off is left out, since T3 only adds "off" rules.
 */
export function listAgentTools(input: {
  readonly settings: ServerSettings;
  readonly projectId: ProjectId | null;
  readonly overrides: ThreadToolOverrides | undefined;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** The folder the thread's agents work in; its scanned skills replace the machine's, as in the composer. */
  readonly cwd?: string | undefined;
  /** Optional Central Skills Server entries merged under `project > central > native`. */
  readonly registrySkills?: ReadonlyArray<CentralSkillSummary> | undefined;
}): AgentToolsList {
  const template = resolveEffectiveEnvironmentTemplate(
    input.settings,
    input.projectId,
    input.overrides,
  );
  const baseline = applyTemplateMcpAllowlist(input.settings, template);
  const project = resolveProjectSettings(baseline, input.projectId).settings;
  const effective = applyThreadToolOverrides(project, input.overrides);
  const projectOverrides =
    input.projectId === null ? undefined : input.settings.projectSettingsOverrides[input.projectId];
  const projectEntries = projectOverrides?.mcpServers;
  const mcpServers = Object.entries(project.mcpServers)
    .map(([name, server]): AgentToolsMcpServer => {
      const own = projectEntries !== undefined && Object.hasOwn(projectEntries, name);
      return {
        name,
        summary: mcpServerTransportSummary(server.transport),
        definedBy: own && projectEntries[name]!.transport !== undefined ? "project" : "settings",
        settingsEnabled: server.enabled,
        enabled: effective.mcpServers[name]!.enabled,
      };
    })
    .toSorted(byName);
  const allowedSkillsSet =
    template.mode === "allowlist" && !template.skills.includeNativeSkills
      ? new Set(template.skills.allowlist.map((name) => name.toLowerCase()))
      : undefined;
  const skills = new Map<
    string,
    {
      name: string;
      description?: string;
      source?: SkillSourceKind;
      providers: ProviderInstanceId[];
    }
  >();
  for (const registrySkill of input.registrySkills ?? []) {
    const key = registrySkill.name.trim().toLowerCase();
    const existing = skills.get(key);
    if (
      existing === undefined ||
      SOURCE_PRECEDENCE[registrySkill.source] >
        (existing.source === undefined ? 0 : SOURCE_PRECEDENCE[existing.source])
    ) {
      skills.set(key, {
        name: registrySkill.name,
        ...(registrySkill.description === undefined
          ? {}
          : { description: registrySkill.description }),
        source: registrySkill.source,
        providers: [...new Set([...(existing?.providers ?? []), ...registrySkill.providers])],
      });
    } else if (existing.description === undefined && registrySkill.description !== undefined) {
      existing.description = registrySkill.description;
    }
  }
  for (const provider of input.providers) {
    const workspace = provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === input.cwd);
    for (const skill of workspace?.skills ?? provider.skills) {
      if (!skill.enabled) continue;
      const key = skill.name.trim().toLowerCase();
      const existing = skills.get(key);
      if (existing === undefined) {
        skills.set(key, {
          name: skill.name,
          ...(skill.description === undefined ? {} : { description: skill.description }),
          ...(input.registrySkills === undefined ? {} : { source: "native" }),
          providers: [provider.instanceId],
        });
      } else {
        if (!existing.providers.includes(provider.instanceId)) {
          existing.providers.push(provider.instanceId);
        }
        if (existing.description === undefined && skill.description !== undefined) {
          existing.description = skill.description;
        }
      }
    }
  }
  return {
    templateId: template.id,
    mcpServers,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => {
        if (allowedSkillsSet === undefined) {
          return {
            ...skill,
            settingsEnabled: !isSkillDisabled(project.disabledSkills, skill.name),
            enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
          };
        }
        const baselineAllowed =
          allowedSkillsSet.has(skill.name.toLowerCase()) &&
          !isSkillDisabled(input.settings.disabledSkills, skill.name);
        const projectOff = caseInsensitiveRecordLookup(
          projectOverrides?.disabledSkills,
          skill.name,
        );
        const settingsEnabled = projectOff === undefined ? baselineAllowed : !projectOff;
        const threadOn = caseInsensitiveRecordLookup(input.overrides?.skills, skill.name);
        return {
          ...skill,
          settingsEnabled,
          enabled: threadOn ?? settingsEnabled,
        };
      })
      .toSorted(byName),
  };
}
