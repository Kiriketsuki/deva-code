import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  type CentralSkillSummary,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@deva/contracts";
import { isAgentMcpServerOff } from "@deva/shared/agentTools";
import { describe, expect, it } from "vite-plus/test";

import { agentTools, listAgentTools, resolveAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-a");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const skill = (name: string, enabled = true) => ({ name, path: `/skills/${name}`, enabled });
const provider = (
  instanceId: ProviderInstanceId,
  skills: ReturnType<typeof skill>[],
): ServerProvider => ({ instanceId, skills }) as unknown as ServerProvider;

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    github: {
      enabled: false,
      transport: { type: "http", url: "https://api.example.com/mcp", headers: [] },
    },
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  disabledSkills: ["grill-me"],
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("listAgentTools", () => {
  it("shows the thread's switches next to what settings give", () => {
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings,
      projectId,
      overrides,
      providers: [
        provider(claude, [skill("grill-me"), skill("Review"), skill("off-in-provider", false)]),
        provider(codex, [skill("review")]),
      ],
    });

    expect(listed.mcpServers).toEqual([
      {
        name: "docs",
        summary: "node docs.mjs",
        definedBy: "settings",
        settingsEnabled: true,
        enabled: false,
      },
      {
        name: "github",
        summary: "https://api.example.com/mcp",
        definedBy: "settings",
        settingsEnabled: false,
        enabled: true,
      },
      {
        name: "tracker",
        summary: "tracker-mcp",
        definedBy: "project",
        settingsEnabled: true,
        enabled: true,
      },
    ]);
    // Skills are one row per name across providers; one a provider turned off is not offered.
    expect(listed.skills).toEqual([
      { name: "grill-me", providers: [claude], settingsEnabled: false, enabled: true },
      { name: "Review", providers: [claude, codex], settingsEnabled: true, enabled: true },
    ]);
    // Sessions get the same answer the list shows.
    expect(
      resolveAgentTools(settings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["github", "tracker"]);
  });

  it("merges registry and native skills under project > central > native with zero duplicates", () => {
    const registrySkills: ReadonlyArray<CentralSkillSummary> = [
      {
        id: "shared-skill",
        name: "shared-skill",
        description: "Central version",
        tags: [],
        triggers: [],
        source: "central",
        skillPath: "/central/shared-skill/SKILL.md",
        companionFiles: [],
        shadowedSources: [],
        settingsEnabled: true,
        enabled: true,
        providers: [],
      },
      {
        id: "project-wins",
        name: "Project-Wins",
        description: "Project version",
        tags: [],
        triggers: [],
        source: "project",
        skillPath: "/repo/.agents/skills/project-wins/SKILL.md",
        companionFiles: [],
        shadowedSources: ["central"],
        settingsEnabled: true,
        enabled: true,
        providers: [],
      },
      {
        id: "project-wins-central",
        name: "project-wins",
        description: "Central version shadowed by project",
        tags: [],
        triggers: [],
        source: "central",
        skillPath: "/central/project-wins/SKILL.md",
        companionFiles: [],
        shadowedSources: [],
        settingsEnabled: true,
        enabled: true,
        providers: [],
      },
    ];

    const listed = listAgentTools({
      settings,
      projectId,
      overrides: undefined,
      providers: [
        provider(claude, [skill("shared-skill"), skill("project-wins"), skill("native-only")]),
      ],
      registrySkills,
    });

    expect(listed.skills).toEqual([
      {
        name: "native-only",
        source: "native",
        providers: [claude],
        settingsEnabled: true,
        enabled: true,
      },
      {
        name: "Project-Wins",
        description: "Project version",
        source: "project",
        providers: [claude],
        settingsEnabled: true,
        enabled: true,
      },
      {
        name: "shared-skill",
        description: "Central version",
        source: "central",
        providers: [claude],
        settingsEnabled: true,
        enabled: true,
      },
    ]);
  });
});

describe("resolveAgentTools", () => {
  it("turns off only the agents' own servers, never one T3 gives them", () => {
    const off = { ...settings, disabledAgentMcpServers: ["figma", "docs", "tracker", "figma"] };
    const tools = resolveAgentTools(off, projectId);
    expect(tools.disabledAgentMcpServers).toEqual(["figma"]);
    expect(tools.servers.map((server) => server.name)).toEqual(["docs", "tracker"]);
    // The notice and every project agree: a name T3 defines in a project is never "turned off".
    expect(resolveAgentTools(off, null).disabledAgentMcpServers).toEqual(["figma"]);
    expect(["figma", "docs", "tracker"].filter((name) => isAgentMcpServerOff(off, name))).toEqual([
      "figma",
    ]);
  });

  it("carries extendedTools only when the template opts in, and changes the fingerprint", () => {
    const base = resolveAgentTools(DEFAULT_SERVER_SETTINGS, null);
    expect(base.fingerprint).toBe("");
    expect(Object.hasOwn(base, "extendedTools")).toBe(false);

    const admin = { ...BUILTIN_ENVIRONMENT_TEMPLATES.default, id: "admin", builtIn: false };
    const withTemplate = (extendedTools: boolean): ServerSettings => ({
      ...DEFAULT_SERVER_SETTINGS,
      environmentTemplates: { admin: { ...admin, extendedTools } },
    });
    const off = resolveAgentTools(withTemplate(false), null, { templateId: "admin" });
    const on = resolveAgentTools(withTemplate(true), null, { templateId: "admin" });
    expect(Object.hasOwn(off, "extendedTools")).toBe(false);
    expect(on.extendedTools).toBe(true);
    expect(on.fingerprint).not.toBe(off.fingerprint);
    expect(on.fingerprint).toBe(
      resolveAgentTools(withTemplate(true), null, { templateId: "admin" }).fingerprint,
    );

    // An opt-in on an otherwise default profile still restarts the session.
    const defaultId = BUILTIN_ENVIRONMENT_TEMPLATES.default.id;
    expect(agentTools([], [], [], { templateId: defaultId }).fingerprint).toBe("");
    expect(
      agentTools([], [], [], { templateId: defaultId, extendedTools: true }).fingerprint,
    ).not.toBe("");
  });
});
