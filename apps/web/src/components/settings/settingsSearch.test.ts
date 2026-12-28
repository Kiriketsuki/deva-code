import { describe, expect, it } from "vite-plus/test";
import { mSource, type Msg } from "gt-react";

import {
  filterAvailableSettingsSearchItems,
  getSettingsSearchTargetScope,
  isSettingsSearchScopeAvailable,
  searchSettings,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsSearchItem,
} from "./settingsSearch";

const ITEMS: ReadonlyArray<SettingsSearchItem> = [
  {
    id: "word-wrap",
    title: "Word wrap",
    to: "/settings/general",
    searchTerms: ["long lines in code previews"],
  },
  {
    id: "network-access",
    title: "Network access",
    to: "/settings/access",
    searchTerms: ["remote pairing backend"],
  },
  {
    id: "providers",
    title: "Providers",
    to: "/settings/providers",
    searchTerms: ["claude codex agents"],
  },
  {
    id: "provider-updates",
    title: "Update checks",
    to: "/settings/general",
  },
  {
    id: "automatic-updates",
    title: "Automatic updates",
    to: "/settings/general",
  },
];

describe("searchSettings", () => {
  it("matches titles, sections, and remembered setting details", () => {
    expect(searchSettings("word", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    expect(searchSettings("network", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("sharing", ITEMS).map((item) => item.id)).toEqual(["network-access"]);
    expect(searchSettings("claude", ITEMS).map((item) => item.id)).toEqual(["providers"]);
    expect(searchSettings("long lines", ITEMS).map((item) => item.id)).toEqual(["word-wrap"]);
    const spanish = (message: string | Msg) =>
      message === "Word wrap" ? "Ajuste de línea" : mSource(message);
    expect(searchSettings("ajuste", ITEMS, spanish).map((item) => item.id)).toEqual(["word-wrap"]);
    const sourceControlItems: ReadonlyArray<SettingsSearchItem> = [
      { id: "commit-style", title: "Commit style", to: "/settings/source-control" },
    ];
    for (const [section, nav] of [
      ["Versionshantering och ärenden", "Versioner och ärenden"],
      ["Page title", "Navigation: localized suffix"],
    ] as const) {
      const translate = (message: string | Msg) =>
        message === SETTINGS_NAV_LABELS["/settings/source-control"]
          ? nav
          : message === SETTINGS_SECTION_LABELS["/settings/source-control"]
            ? section
            : mSource(message);
      for (const query of [section, nav]) {
        expect(
          searchSettings(query, sourceControlItems, translate).map((item) => item.id),
          query,
        ).toEqual(["commit-style"]);
      }
    }
    for (const query of ["fallback", "fallback agent", "fallback model"]) {
      expect(searchSettings(query)[0]).toMatchObject({
        id: "fallback-model",
        to: "/settings/threads",
        scope: "environment-defaults",
      });
    }
  });

  it("shows the Tools page in nav and search only when an environment has the Labs MCP gateway on", () => {
    for (const enabled of [false, true]) {
      const navPaths = settingsNavGroups(false, enabled).flatMap((group) => group.paths);
      const searchPaths = searchSettings(
        "mcp",
        filterAvailableSettingsSearchItems({
          hasCloudPublicConfig: false,
          hasEnvironment: true,
          hasProviderSettingsEnvironment: true,
          canManageLocalBackend: false,
          isWslSettingsRowVisible: false,
          hasThreadAutoSettlement: false,
          hasMcpGatewayEnvironment: enabled,
        }),
      ).map((item) => item.to);
      expect(navPaths.includes("/settings/tools")).toBe(enabled);
      expect(searchPaths.includes("/settings/tools")).toBe(enabled);
      // Constitutions stays always visible in nav even when Tools/MCP gateway is off.
      expect(navPaths.includes("/settings/templates")).toBe(true);
    }
  });

  it("finds the Constitutions page by each word and by the names of the earlier rows", () => {
    const page = [
      "default-environment-template",
      "environment-templates",
      "custom-environment-templates",
    ];
    for (const query of ["constitution", "role", "template", "prompt", "permission"]) {
      const ids = searchSettings(query).map((item) => item.id);
      expect(ids, query).toEqual(expect.arrayContaining(page));
    }
    for (const [query, id] of [
      ["Default template", "default-environment-template"],
      ["Environment templates", "environment-templates"],
      ["Role prompts", "environment-templates"],
      ["Custom roles", "custom-environment-templates"],
    ] as const) {
      expect(searchSettings(query)[0]?.id, query).toBe(id);
    }
    const shown = searchSettings("constitution")
      .filter((item) => item.to === "/settings/templates")
      .map((item) => mSource(item.title));
    expect(shown.join(" ")).not.toMatch(/template/i);
  });

  it("finds settings by the section heading they sit under", () => {
    const ids = (query: string) => searchSettings(query).map((item) => item.id);
    expect(ids("creation")).toEqual(
      expect.arrayContaining([
        "storage-worktrees-location",
        "worktree-submodules",
        "start-from-origin",
      ]),
    );
    expect(ids("confirmations")).toEqual(
      expect.arrayContaining(["unpin-confirmation", "terminal-close-confirmation"]),
    );
  });

  it("finds each Rules row by its current and earlier names without a new id or target", () => {
    const RULES_ROWS = {
      "governance-kill-switch": {
        title: "Pause main merges",
        scope: "environment-defaults",
      },
      "governance-shell-guard": { title: "Local merge guard", scope: "environment-defaults" },
      "auto-settle-merged-threads": { title: "Settle merged threads", scope: "project-defaults" },
      "auto-settle-inactive-threads": { title: "Inactivity timer", scope: "project-defaults" },
      "days-before-auto-settle": {
        title: "Days of inactivity before settlement",
        scope: "project-defaults",
        targetId: "auto-settle-inactive-threads",
      },
      "keep-threads-with-pull-requests": {
        title: "Keep threads with a PR",
        scope: "project-defaults",
        targetId: "auto-settle-inactive-threads",
      },
    } as const;
    const find = (query: string) =>
      searchSettings(query).map((item) => ({ ...item, title: mSource(item.title) }));
    for (const [id, row] of Object.entries(RULES_ROWS)) {
      expect(find(row.title)[0], row.title).toMatchObject({ id, to: "/settings/threads", ...row });
    }
    for (const [query, id] of [
      ["Resume main merges", "governance-kill-switch"],
      ["Pause automatic main merges", "governance-kill-switch"],
      ["Pause all main auto-merges", "governance-kill-switch"],
      ["Resume automatic main merges", "governance-kill-switch"],
      ["Resume main auto-merges", "governance-kill-switch"],
      ["Global kill switch", "governance-kill-switch"],
      ["Guard local merges", "governance-shell-guard"],
      ["Auto-settle merged threads", "auto-settle-merged-threads"],
      ["Auto-settle inactive threads", "auto-settle-inactive-threads"],
      ["Days of inactivity before auto-settle", "days-before-auto-settle"],
    ] as const) {
      expect(find(query)[0]?.id, query).toBe(id);
    }
    const ids = (query: string) => find(query).map((item) => item.id);
    const mergeRules = ["governance-kill-switch", "governance-shell-guard"];
    const roles = ["environment-templates", "custom-environment-templates"];
    const settlement = Object.keys(RULES_ROWS).filter((id) => !id.startsWith("governance"));
    expect(ids("Merge rules")).toEqual(expect.arrayContaining(mergeRules));
    expect(ids("Role defaults")).toEqual(expect.arrayContaining(roles));
    expect(ids("Settlement")).toEqual(expect.arrayContaining(settlement));
    expect(ids("auto-settle")).toEqual(expect.arrayContaining(settlement));
    expect(ids("Rules")).toEqual(expect.arrayContaining([...mergeRules, ...settlement]));
    for (const query of ["governance", "Roles & governance"]) {
      expect(ids(query), query).toEqual(expect.arrayContaining([...mergeRules, ...roles]));
    }
    for (const query of ["policy", "merge policy", "grant", "kill switch"]) {
      expect(ids(query), query).toContain("governance-kill-switch");
    }
  });

  it("finds each thread, template, tool and restart field by its current and earlier names", () => {
    const FIELDS = {
      "default-model": { title: "Default model", scope: "project-defaults" },
      "fallback-model": { title: "Fallback model", scope: "environment-defaults" },
      "default-permissions": { title: "Default permissions", scope: "project-defaults" },
      "new-threads": { title: "Default workspace", scope: "project-defaults" },
      "default-environment-template": { title: "New threads start as", scope: "project-defaults" },
      "continue-threads-after-server-update": {
        title: "Continue after restart",
        scope: "project-defaults",
      },
      "decision-engine": { title: "Thread routing", scope: "environment" },
    } as const;
    const find = (query: string) =>
      searchSettings(query).map((item) => ({ ...item, title: mSource(item.title) }));
    for (const [id, field] of Object.entries(FIELDS)) {
      expect(find(field.title)[0], field.title).toMatchObject({ id, ...field });
    }
    for (const [query, id] of [
      ["Permissions", "default-permissions"],
      ["Default environment template", "default-environment-template"],
      ["Continue threads after restarts", "continue-threads-after-server-update"],
      ["Routing & decision engine", "decision-engine"],
      ["Routing mode", "decision-engine"],
      ["Cascade order", "decision-engine"],
      ["Routing provider", "decision-engine"],
      ["Agent MCP servers", "mcp-servers"],
      ["Found in your agents", "mcp-servers"],
      ["Enable skill root", "skills-registry"],
    ] as const) {
      expect(find(query)[0]?.id, query).toBe(id);
    }
    expect(find("New threads").map((item) => item.id)).toContain("new-threads");
    // Both lists also have a project section, so these names must not open a machine-only row.
    for (const [query, id] of [
      ["Project MCP servers", "mcp-servers"],
      ["Loaded skills", "skills-registry"],
    ] as const) {
      expect(
        find(query).map((item) => item.id),
        query,
      ).not.toContain(id);
    }
    expect(find("Default template")[0]?.to).toBe("/settings/templates");
    expect(find("Continue after restart")[0]?.to).toBe("/settings/maintenance");
    expect(find("Thread routing")[0]?.to).toBe("/settings/threads");
  });

  it("matches query words across fields and ranks the strongest result first", () => {
    expect(searchSettings("pairing remote", ITEMS).map((item) => item.id)).toEqual([
      "network-access",
    ]);
    expect(
      searchSettings("remote pairing")
        .slice(0, 2)
        .map((item) => item.id),
    ).toEqual(["network-access", "connections-environment"]);
  });

  it("hides settings whose controls are unavailable", () => {
    const available = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: false,
      hasEnvironment: false,
      hasProviderSettingsEnvironment: false,
      canManageLocalBackend: false,
      isWslSettingsRowVisible: false,
      hasThreadAutoSettlement: false,
    });

    const gatedIds = new Set<string>([
      "follow-change-request-templates",
      "git-fetch-interval",
      "network-access",
      "publish-agent-activity",
      "provider-health-check-interval",
      "source-control-writer-model",
      "review-guide-model",
      "review-guide-instructions",
      "source-control-writing-style",
      "t3-connect",
      "hold-webhooks-while-offline",
      "tailscale-https",
      "wsl-backend",
      "auto-settle-inactive-threads",
      "auto-settle-merged-threads",
      "days-before-auto-settle",
      "linked-environments",
    ]);
    expect(available.map((item) => item.id).filter((id) => gatedIds.has(id))).toEqual([]);
  });

  it("finds keybinding commands by label, command id, and default key", () => {
    expect(searchSettings("toggle sidebar")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("sidebar.toggle")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("mod+b")[0]?.id).toBe("keybinding-sidebar.toggle");
    expect(searchSettings("copy link")[0]).toMatchObject({
      id: "keybinding-thread.copyReference",
      to: "/settings/keybindings",
    });
  });

  it("opens Labs search results under All environments", () => {
    const labsItems = filterAvailableSettingsSearchItems({
      hasCloudPublicConfig: true,
      hasEnvironment: true,
      hasProviderSettingsEnvironment: true,
      canManageLocalBackend: true,
      isWslSettingsRowVisible: true,
      hasThreadAutoSettlement: true,
      hasPrimaryEnvironment: true,
      managedTunnelActive: true,
      hasPeerLinkHost: true,
      hasFastWorktreeCheckoutEnvironment: true,
      hasTextGeneratorsEnvironment: true,
      hasSecretProvidersEnvironment: true,
      hasMcpGatewayEnvironment: true,
    }).filter((item) => item.to === "/settings/labs");

    const blockedInAllScope = labsItems
      .filter(
        (item) =>
          !isSettingsSearchScopeAvailable(getSettingsSearchTargetScope(item.id)!.scope, "all"),
      )
      .map((item) => item.id);

    expect(blockedInAllScope).toEqual(["worktree-fast-checkout"]);
  });

  it("opens commit and pull request writing targets from project and checkout scopes", () => {
    for (const id of ["source-control-writing-style", "follow-change-request-templates"]) {
      const scope = getSettingsSearchTargetScope(id)!.scope;
      expect(isSettingsSearchScopeAvailable(scope, "project")).toBe(true);
      expect(isSettingsSearchScopeAvailable(scope, "checkout")).toBe(true);
    }
  });
});
