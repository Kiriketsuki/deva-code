import {
  type AgentToolsList,
  type AgentToolsMcpServer,
  type AgentToolsSkill,
  type CentralSkillSummary,
  mcpServerTransportSummary,
  type ProjectId,
  type ProviderInstanceId,
  type ResolvedMcpServer,
  type ServerProvider,
  type ServerSettings,
  type SkillSourceKind,
  type ThreadToolOverrides,
} from "@deva/contracts";
import { applyThreadToolOverrides, isSkillDisabled, isT3McpServer } from "@deva/shared/agentTools";
import { resolveProjectSettings } from "@deva/shared/projectSettings";

import type { McpProviderSessionTools } from "@deva/provider-core/server/mcpSession";

/**
 * A thread's tools from secret-materialized settings: project overrides, then
 * the thread's own, disabled servers dropped. The fingerprint covers the full
 * config (a rotated secret counts) and is only compared, never sent.
 */
export function resolveAgentTools(
  settings: ServerSettings,
  projectId: ProjectId | null,
  threadOverrides?: ThreadToolOverrides,
): McpProviderSessionTools {
  const effective = applyThreadToolOverrides(
    resolveProjectSettings(settings, projectId).settings,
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
  return agentTools(servers, effective.disabledSkills, agentServersOff);
}

export function agentTools(
  servers: ReadonlyArray<ResolvedMcpServer>,
  skills: ReadonlyArray<string>,
  agentServersOff: ReadonlyArray<string> = [],
): McpProviderSessionTools {
  const disabledSkills = [...new Set(skills)].toSorted();
  const disabledAgentMcpServers = [...new Set(agentServersOff)].toSorted();
  const fingerprint =
    servers.length === 0 && disabledSkills.length === 0 && disabledAgentMcpServers.length === 0
      ? ""
      : JSON.stringify({ servers, disabledSkills, disabledAgentMcpServers });
  return {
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

const byName = (left: { readonly name: string }, right: { readonly name: string }) =>
  left.name.localeCompare(right.name);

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
  const project = resolveProjectSettings(input.settings, input.projectId).settings;
  const effective = applyThreadToolOverrides(project, input.overrides);
  const projectEntries =
    input.projectId === null
      ? undefined
      : input.settings.projectSettingsOverrides[input.projectId]?.mcpServers;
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
    mcpServers,
    skills: [...skills.values()]
      .map((skill): AgentToolsSkill => ({
        ...skill,
        settingsEnabled: !isSkillDisabled(project.disabledSkills, skill.name),
        enabled: !isSkillDisabled(effective.disabledSkills, skill.name),
      }))
      .toSorted(byName),
  };
}
