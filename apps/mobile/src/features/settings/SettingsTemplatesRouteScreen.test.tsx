import {
  BUILTIN_ENVIRONMENT_TEMPLATES,
  DEFAULT_SERVER_SETTINGS,
  type EnvironmentId,
  type EnvironmentTemplate,
  type ProjectId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@deva/contracts";
import { findJitUnlockableComposerSkills } from "@deva/shared/environmentTemplates";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { pinSkillInToolOverrides } from "../../lib/threadToolOverrides";

import type { SettingsTarget } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    environments: [] as unknown[],
    writable: new Set<string>(),
    threads: [] as unknown[],
    settingsAtom: null as unknown,
    writeSettings: vi.fn(),
    update: vi.fn(),
    navigate: vi.fn(),
    goBack: vi.fn(),
    alert: vi.fn(),
    guarded: false,
    focused: true,
    projectKey: null as string | null,
  },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views (react-native, the symbol, menu, scroll and keyboard views), navigation (the Settings screen, the environment filter and menu) or device state (environments, scopes, threads and the settings commands). The two role pages, the delete question, the role rules, Button, SettingsSection, SettingsSwitchRow and AppText stay real. */
vi.mock("react-native", () => {
  const Box = (tag: "div" | "span") =>
    function Box(props: { children?: ReactNode; className?: string; accessibilityLabel?: string }) {
      const Tag = tag;
      return (
        <Tag className={props.className} aria-label={props.accessibilityLabel}>
          {props.children}
        </Tag>
      );
    };
  return {
    View: Box("div"),
    Text: Box("span"),
    ActivityIndicator: () => null,
    StyleSheet: { hairlineWidth: 1, create: (styles: unknown) => styles },
    Platform: {
      OS: "ios",
      select: (o: { ios?: unknown; default?: unknown }) => o.ios ?? o.default,
    },
    I18nManager: { isRTL: false },
    useWindowDimensions: () => ({ width: 390, height: 800, fontScale: 1 }),
    Pressable: (props: {
      children?: ReactNode;
      accessibilityLabel?: string;
      accessibilityRole?: string;
      accessibilityHint?: string;
      accessibilityState?: { checked?: boolean; disabled?: boolean };
      disabled?: boolean;
      onPress?: () => void;
    }) => (
      <button
        role={props.accessibilityRole}
        aria-checked={props.accessibilityState?.checked}
        aria-disabled={props.accessibilityState?.disabled}
        aria-description={props.accessibilityHint}
        aria-label={props.accessibilityLabel}
        disabled={props.disabled}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
    Switch: (props: {
      accessibilityLabel?: string;
      value: boolean;
      disabled?: boolean;
      onValueChange: (value: boolean) => void;
    }) => (
      <input
        type="checkbox"
        role="switch"
        aria-label={props.accessibilityLabel}
        checked={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onValueChange(event.target.checked)}
      />
    ),
    TextInput: (props: {
      accessibilityLabel?: string;
      value?: string;
      editable?: boolean;
      onChangeText?: (text: string) => void;
    }) => (
      <input
        aria-label={props.accessibilityLabel}
        value={props.value}
        disabled={props.editable === false}
        onChange={(event) => props.onChangeText?.(event.target.value)}
      />
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAwareScrollView: Children,
  KeyboardStickyView: Children,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollViewMarker: Children }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({
    navigate: mocks.navigate,
    goBack: mocks.goBack,
    isFocused: () => mocks.focused,
  }),
  usePreventRemove: (guarded: boolean) => {
    mocks.guarded = guarded;
  },
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    children?: ReactNode;
    actions: ReadonlyArray<{ id: string; title: string }>;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <>
      {props.children}
      {props.actions.map((action) => (
        <button
          key={action.id}
          role="menuitem"
          onClick={() => props.onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </>
  ),
}));
vi.mock("expo-haptics", () => ({ selectionAsync: vi.fn() }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "1234abcd-0000-4000-8000-000000000000" }));
vi.mock("../../components/ui/ScreenScrollView", async () => {
  const { createContext } = await import("react");
  return { ScreenScrollView: Children, ScreenScrollViewBottomInset: createContext(0) };
});
vi.mock("../../state/session", () => ({
  useEnvironmentScope: (id: string | null) => id !== null && mocks.writable.has(id),
  useEnvironmentsWithScope: () => mocks.writable,
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.environments }),
}));
vi.mock("../../state/entities", () => ({ useThreadShells: () => mocks.threads }));
vi.mock("../../state/shell", () => ({ useEnvironmentShellHasSnapshot: () => true }));
vi.mock("../../state/server", async () => {
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([]);
  return {
    serverEnvironment: {
      settingsValueAtom: () => mocks.settingsAtom,
      providersValueAtom: () => providers,
    },
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));
vi.mock("./components/SettingsScreen", () => ({
  SettingsScreen: (props: { title: string; onBack?: () => void; children?: ReactNode }) => (
    <main aria-label={props.title}>
      <button onClick={props.onBack}>Back</button>
      {props.children}
    </main>
  ),
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({ title: "Filter", icon: "gear", items: [] }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.environments.filter(
      (entry) => (entry as { connection: { phase: string } }).connection.phase === "connected",
    ),
    projectGroups: [],
    selectedProjectKey: mocks.projectKey,
    selectedIds: null,
  }),
}));
vi.mock("./useSettingsWriter", () => ({ useSettingsWriter: () => mocks.writeSettings }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import type { RoleTarget } from "./role-editor";
import { SettingsRoleRouteScreen } from "./SettingsRoleRouteScreen";
import { SettingsTemplatesRouteScreen } from "./SettingsTemplatesRouteScreen";

const localEnvId = "local" as EnvironmentId;
const remoteEnvId = "remote" as EnvironmentId;
const projectId = "project" as ProjectId;

function makeSettingsTarget(
  environmentId: EnvironmentId,
  settings: ServerSettings,
  overrides: {
    readonly phase?: string;
    readonly databaseMigration?: number;
    readonly managedPolicy?: {
      readonly organization: string;
      readonly lockedSettings: readonly string[];
    };
  } = {},
): SettingsTarget {
  return {
    environmentId,
    label: environmentId === localEnvId ? "Office" : "Laptop",
    connection: { phase: overrides.phase ?? "connected" },
    serverConfig: {
      settings,
      environment: {
        capabilities: { projectSettingsOverrides: true },
        databaseMigration: overrides.databaseMigration ?? 200,
      },
      ...(overrides.managedPolicy ? { managedPolicy: overrides.managedPolicy } : {}),
    },
  } as unknown as SettingsTarget;
}

describe("settings scopes and thread tools", () => {
  it("plans default role selection across environment and project scopes", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      defaultEnvironmentTemplateId: "default",
      projectSettingsOverrides: {
        [projectId]: { defaultEnvironmentTemplateId: "coder" },
      },
    };
    const envTarget = makeSettingsTarget(localEnvId, settings);

    // Environment scope writes server-wide defaultEnvironmentTemplateId.
    const envTargets = resolveMobileSettingsTargets([envTarget], null);
    expect(uniformMobileSetting(envTargets, "defaultEnvironmentTemplateId")).toBe("default");
    expect(
      planMobileScopedSettingsPatch(envTargets, false, { defaultEnvironmentTemplateId: "minimal" }),
    ).toEqual([{ environmentId: localEnvId, patch: { defaultEnvironmentTemplateId: "minimal" } }]);

    // Project scope writes into projectSettingsOverrides and clears cleanly.
    const projectTargets = resolveMobileSettingsTargets(
      [envTarget],
      [{ environmentId: localEnvId, id: projectId }],
    );
    expect(uniformMobileSetting(projectTargets, "defaultEnvironmentTemplateId")).toBe("coder");
    expect(
      planMobileScopedSettingsPatch(projectTargets, true, {
        defaultEnvironmentTemplateId: "browser-qa",
      }),
    ).toEqual([
      {
        environmentId: localEnvId,
        patch: {
          projectSettingsOverrides: {
            [projectId]: { defaultEnvironmentTemplateId: "browser-qa" },
          },
        },
      },
    ]);
    expect(planMobileScopedSettingsClear(projectTargets, ["defaultEnvironmentTemplateId"])).toEqual(
      [
        {
          environmentId: localEnvId,
          patch: { projectSettingsOverrides: { [projectId]: null } },
        },
      ],
    );
  });

  it("names the organization that manages a setting", () => {
    const managedPolicy = {
      organization: "Acme Corp",
      lockedSettings: ["defaultEnvironmentTemplateId"],
    };
    const target = makeSettingsTarget(remoteEnvId, DEFAULT_SERVER_SETTINGS, { managedPolicy });
    const targets = resolveMobileSettingsTargets([target], null);
    expect(managedSettingReason(targets, ["defaultEnvironmentTemplateId"])).toBe(
      "Managed by Acme Corp.",
    );
    expect(managedSettingReason(targets, ["environmentTemplates"])).toBeUndefined();
  });

  it("pins a JIT-unlocked skill for the thread without mutating the base template", () => {
    const baseTemplate = BUILTIN_ENVIRONMENT_TEMPLATES["browser-qa"];
    const baseAllowlistBefore = [...baseTemplate.skills.allowlist];
    const existingOverrides = {
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
    };

    expect(
      findJitUnlockableComposerSkills({
        text: "Run $test-t3-app and $secret-skill",
        template: baseTemplate,
        threadOverrides: existingOverrides,
      }),
    ).toEqual(["secret-skill"]);

    const updatedOverrides = pinSkillInToolOverrides(existingOverrides, "secret-skill");
    expect(updatedOverrides).toEqual({
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
      skills: { "secret-skill": true },
    });
    expect(existingOverrides).toEqual({
      templateId: baseTemplate.id,
      mcpServers: { playwright: true },
    });
    expect(baseTemplate.skills.allowlist).toEqual(baseAllowlistBefore);
    expect(
      findJitUnlockableComposerSkills({
        text: "Run $test-t3-app and $secret-skill",
        template: baseTemplate,
        threadOverrides: updatedOverrides,
      }),
    ).toEqual([]);
  });
});

const ownTools: EnvironmentTemplate = {
  ...BUILTIN_ENVIRONMENT_TEMPLATES.coder,
  id: "release-helper",
  name: "Release helper",
  description: "Prepares a release and merges it",
  builtIn: false,
};
const ownPermissions = {
  id: "release-helper",
  name: "Release helper",
  baseRole: "owner" as const,
  deny: ["spawn" as const],
  prompt: "Prepare the release.",
};
const withRole: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  environmentTemplates: { "release-helper": ownTools },
  threadCustomRoles: [ownPermissions],
};
const own: RoleTarget = { kind: "own", id: "release-helper" };

describe("the pages for roles", () => {
  let root: Root;
  let container: HTMLDivElement;
  let registry: AtomRegistry.AtomRegistry;
  let settingsAtom: Atom.Writable<ServerSettings | null>;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    root = createRoot(container);
    registry = AtomRegistry.make();
    for (const mock of [mocks.update, mocks.navigate, mocks.goBack, mocks.writeSettings]) {
      mock.mockReset();
    }
    mocks.writeSettings.mockResolvedValue(undefined);
    mocks.focused = true;
    mocks.projectKey = null;
    mocks.threads = [];
    mocks.writable = new Set([localEnvId, remoteEnvId]);
  });
  afterEach(() => act(() => root.unmount()));

  const show = (page: ReactNode) =>
    act(() =>
      root.render(<RegistryContext.Provider value={registry}>{page}</RegistryContext.Provider>),
    );
  const connect = (
    settings: ServerSettings,
    overrides?: Parameters<typeof makeSettingsTarget>[2],
  ) => {
    mocks.environments = [makeSettingsTarget(localEnvId, settings, overrides)];
  };
  const openList = (settings: ServerSettings) => {
    connect(settings);
    show(<SettingsTemplatesRouteScreen />);
  };
  const rolePage = (role: RoleTarget) => (
    <SettingsRoleRouteScreen
      route={
        { params: { environmentId: localEnvId, role } } as ComponentProps<
          typeof SettingsRoleRouteScreen
        >["route"]
      }
    />
  );
  const openRole = (
    role: RoleTarget,
    settings: ServerSettings,
    overrides?: Parameters<typeof makeSettingsTarget>[2],
  ) => {
    connect(settings, overrides);
    settingsAtom = Atom.make<ServerSettings | null>(settings);
    registry.mount(settingsAtom);
    mocks.settingsAtom = settingsAtom;
    show(rolePage(role));
  };
  const server = () => registry.get(settingsAtom)!;
  /** The next command reaches the server. The reply arrives or gets lost. */
  const answer = (reply: "arrives" | "lost") =>
    mocks.update.mockImplementationOnce(
      async ({ input }: { input: { patch: ServerSettingsPatch } }) => {
        registry.set(settingsAtom, applyServerSettingsPatch(server(), input.patch));
        return reply === "arrives"
          ? { _tag: "Success" }
          : { _tag: "Failure", cause: Cause.interrupt() };
      },
    );
  const receive = (settings: ServerSettings | null) =>
    act(() => registry.set(settingsAtom, settings));

  const text = () => container.textContent ?? "";
  const find = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent === label || node.getAttribute("aria-label") === label,
    );
  const button = (label: string) => {
    const node = find(label);
    if (!node) throw new Error(`No button ${label}. Found: ${text()}`);
    return node;
  };
  const press = (label: string) => act(async () => button(label).click());
  const field = (label: string) => {
    const node = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
    if (!node) throw new Error(`No field ${label}. Found: ${text()}`);
    return node;
  };
  const type = (label: string, value: string) => {
    const input = field(label);
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("lists each role with one line of rights, and completes an old half", async () => {
    openList({
      ...withRole,
      environmentTemplates: {
        ...withRole.environmentTemplates,
        nightly: { ...ownTools, id: "nightly", name: "Nightly check" },
        docs_writer: { ...ownTools, id: "docs_writer", name: "Docs writer" },
      },
      threadCustomRoles: [
        ownPermissions,
        { ...ownPermissions, id: "design", name: "Design review", baseRole: "reviewer", deny: [] },
      ],
      threadRoleDefaultPrompts: { worker: "Changed." },
    });
    button("Owner, Leads a project and starts other threads, Can write, merge and start threads");
    button("Coder, Edited, Builds a change in the code, Can write");
    button("Release helper, Prepares a release and merges it, Can write and merge");
    expect(text()).not.toMatch(/template|\btok\b|KB/i);

    await press("Add tools, Design review");
    await press("Set permissions, Nightly check");
    await press("Make a copy, Docs writer");
    expect(mocks.navigate.mock.calls.map(([, params]) => params.role)).toMatchObject([
      { kind: "own", id: "design" },
      { kind: "own", id: "nightly" },
      { kind: "copy", source: { id: "docs_writer" }, permissions: { baseRole: "worker" } },
    ]);
  });

  it("changes the role for new threads and returns to the list", async () => {
    openList(withRole);
    await press("New threads start as, Default");
    expect(button("Default").getAttribute("aria-checked")).toBe("true");
    await press("Release helper");
    expect(mocks.writeSettings.mock.calls[0]?.[1]).toEqual([
      {
        environmentId: localEnvId,
        patch: { defaultEnvironmentTemplateId: "release-helper" },
      },
    ]);
    button("New threads start as, Default");
  });

  it("asks for an update when the server is too old for roles", () => {
    connect(DEFAULT_SERVER_SETTINGS, { databaseMigration: 166 });
    show(<SettingsTemplatesRouteScreen />);
    expect(text()).toContain(
      "The server on Office is too old for roles. Update it to change them.",
    );
    expect(find("New role")).toBeUndefined();

    openRole(own, withRole, { databaseMigration: 166 });
    expect(text()).toContain("The server on Office is too old for roles.");
    expect(find("Save")).toBeUndefined();
  });

  it("shows the roles without a permission to change them", () => {
    mocks.writable = new Set();
    openList(withRole);
    expect(button("New role").disabled).toBe(true);

    openRole(own, withRole);
    expect(text()).toContain("This connection lacks permission to change settings");
    expect(field("Role prompt").disabled).toBe(true);
    expect(find("Save")).toBeUndefined();
    expect(find("Delete")).toBeUndefined();
  });

  it.each([
    {
      lock: "an organization",
      reason: "Managed by Acme Corp.",
      policy: { organization: "Acme Corp", lockedSettings: ["threadCustomRoles"] },
      projectKey: null,
    },
    {
      lock: "a selected project",
      reason: "Roles belong to the machine. Select All projects to change them.",
      policy: undefined,
      projectKey: "project",
    },
  ])(
    "shows the reason and no Save when $lock locks the roles",
    ({ reason, policy, projectKey }) => {
      mocks.projectKey = projectKey;
      openRole(own, withRole, policy ? { managedPolicy: policy } : {});
      expect(text()).toContain(reason);
      expect(field("Role prompt").disabled).toBe(true);
      expect(find("Save")).toBeUndefined();
      expect(find("Delete")).toBeUndefined();
    },
  );

  it("says that a computer has no connection", () => {
    connect(withRole, { phase: "offline" });
    show(<SettingsTemplatesRouteScreen />);
    expect(text()).toContain("Office is offline. Reconnect to view or change its roles.");
  });

  it("makes one role when the connection drops after the save", async () => {
    openRole({ kind: "new" }, DEFAULT_SERVER_SETTINGS);
    await press("Save");
    expect(text()).toContain("Enter a role name.");
    expect(mocks.update).not.toHaveBeenCalled();

    type("Name", "Docs");
    type("Role prompt", "Write docs.");
    expect(mocks.guarded).toBe(true);
    // The command does not reach the server.
    mocks.update.mockResolvedValueOnce({ _tag: "Failure", cause: Cause.interrupt() });
    await press("Save");
    expect(text()).toContain("The connection dropped before this finished.");
    expect(field("Role prompt").value).toBe("Write docs.");
    // The ID comes from the first try, so a new name never makes a second role.
    type("Name", "Guide");
    // The next one does, but its reply gets lost.
    answer("lost");
    await press("Save");
    expect(mocks.goBack).not.toHaveBeenCalled();
    type("Role prompt", "Write good docs.");
    type("Name", "Guides");
    answer("arrives");
    await press("Save");
    expect(mocks.goBack).toHaveBeenCalledOnce();
    expect(Object.keys(server().environmentTemplates)).toEqual(["docs-1234abcd"]);
    expect(server().threadCustomRoles).toMatchObject([
      { id: "docs-1234abcd", name: "Guides", prompt: "Write good docs." },
    ]);
  });

  it("sends nothing without a change, but completes an old half", async () => {
    openRole(own, withRole);
    await press("Save");
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.goBack).toHaveBeenCalledOnce();

    act(() => root.render(null));
    openRole(own, { ...withRole, threadCustomRoles: [] });
    answer("arrives");
    await press("Save");
    expect(server().threadCustomRoles).toMatchObject([{ id: "release-helper", prompt: "" }]);
  });

  it("stays usable when the save finishes under another page", async () => {
    openRole(own, withRole);
    type("Role prompt", "Mine.");
    mocks.focused = false;
    answer("arrives");
    await press("Save");
    expect(mocks.goBack).not.toHaveBeenCalled();
    expect(mocks.guarded).toBe(false);
    expect(field("Role prompt").disabled).toBe(false);
  });

  it("keeps the text and turns Save off while the connection is away", async () => {
    openRole(own, withRole);
    type("Role prompt", "Mine.");
    mocks.environments = [makeSettingsTarget(localEnvId, withRole, { phase: "connecting" })];
    receive(null);
    show(rolePage(own));
    expect(text()).toContain("Office is not connected. You can save when the connection returns.");
    expect(button("Save").disabled).toBe(true);
    expect(field("Role prompt").value).toBe("Mine.");
    expect(field("Role prompt").disabled).toBe(false);

    connect(withRole);
    receive(withRole);
    show(rolePage(own));
    expect(button("Save").disabled).toBe(false);
  });

  it("asks before it overwrites a change of another device", async () => {
    openRole(own, withRole);
    type("Role prompt", "Mine.");
    receive({ ...withRole, threadCustomRoles: [{ ...ownPermissions, prompt: "Theirs." }] });
    expect(text()).toContain("Somebody changed this role while it was open.");
    expect(text()).toContain("Save is off. Read the note at the top of the page.");
    expect(button("Save").disabled).toBe(true);
    await press("Keep my text");
    answer("arrives");
    await press("Save");
    expect(server().threadCustomRoles).toMatchObject([{ prompt: "Mine." }]);
  });

  it("does not bring back a role that somebody deleted, and offers a copy", async () => {
    openRole(own, withRole);
    type("Role prompt", "Mine.");
    receive(DEFAULT_SERVER_SETTINGS);
    expect(text()).toContain("Somebody deleted this role while it was open.");
    expect(button("Save").disabled).toBe(true);
    await press("Make a copy");
    answer("arrives");
    await press("Save");
    expect(server().threadCustomRoles).toMatchObject([
      { id: "release-helper-copy-1234abcd", prompt: "Mine.", deny: ["spawn"] },
    ]);
  });

  it("deletes both halves after a second tap, and first says what the threads lose", async () => {
    const thread = {
      environmentId: localEnvId,
      projectId,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      toolOverrides: { templateId: "release-helper" },
      constitutionSummary: { threadRole: "owner", customRoleId: "release-helper" },
    };
    mocks.threads = [thread, { ...thread, archivedAt: "2026-12-01T00:00:00.000Z" }];
    openRole(own, withRole);
    await press("Delete");
    expect(container.querySelector("main")?.getAttribute("aria-label")).toBe(
      "Delete Release helper?",
    );
    expect(text()).toContain("2 threads use this role. 1 of them is open.");
    expect(text()).toContain("2 threads may then not write, merge or start threads.");
    expect(text()).toContain("2 threads lose the tools and skills of this role.");
    expect(mocks.update).not.toHaveBeenCalled();
    answer("arrives");
    await press("Delete role");
    expect(server().environmentTemplates).toEqual({});
    expect(server().threadCustomRoles).toEqual([]);
    expect(mocks.goBack).toHaveBeenCalledOnce();
  });

  it("sets the prompt of a built-in role back and saves no other field", async () => {
    openRole(
      { kind: "builtIn", id: "coder" },
      { ...withRole, threadRoleDefaultPrompts: { worker: "Changed." } },
    );
    expect(button("Save").disabled).toBe(true);
    expect(container.querySelector('input[aria-label="Name"]')).toBeNull();
    await press("Set back");
    answer("arrives");
    await press("Save");
    expect(Object.keys(mocks.update.mock.calls[0]![0].input.patch)).toEqual([
      "threadRoleDefaultPrompts",
    ]);
    expect(server().threadRoleDefaultPrompts.worker).not.toBe("Changed.");
  });

  it("copies the role of a thread with its prompt, its rights and its tools", async () => {
    openRole(
      {
        kind: "copy",
        source: BUILTIN_ENVIRONMENT_TEMPLATES.owner,
        permissions: { baseRole: "owner", prompt: "Check first.", deny: ["merge"] },
      },
      DEFAULT_SERVER_SETTINGS,
    );
    type("Name", "Lead");
    answer("arrives");
    await press("Save");
    expect(server().environmentTemplates["lead-1234abcd"]?.skills).toEqual(
      BUILTIN_ENVIRONMENT_TEMPLATES.owner.skills,
    );
    expect(server().threadCustomRoles).toEqual([
      {
        id: "lead-1234abcd",
        name: "Lead",
        baseRole: "owner",
        prompt: "Check first.",
        deny: ["merge"],
      },
    ]);
  });

  it("saves the tools, the servers and the skills of a role", async () => {
    openRole(own, { ...withRole, mcpServers: { github: { enabled: true } } } as never);
    await press(
      "Tools, " +
        container.querySelector('[aria-label^="Tools, "]')!.getAttribute("aria-label")!.slice(7),
    );
    act(() => field("github").click());
    await press("Skills, 2 tags");
    act(() => field("Include native provider skills").click());
    type("Allowed skill names", "test-t3-app, agent-browser");
    answer("arrives");
    await press("Save");
    expect(server().environmentTemplates["release-helper"]).toMatchObject({
      mcpServers: ["github"],
      skills: { allowlist: ["test-t3-app", "agent-browser"], includeNativeSkills: true },
    });
  });
});

describe("SettingsSwitchRow accessible names", () => {
  let root: Root;
  let container: HTMLDivElement;
  const onValueChange = vi.fn();

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    root = createRoot(container);
    onValueChange.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
  });

  const renderRow = (props: { value: boolean | null; accessibilityLabel?: string }) =>
    act(() =>
      root.render(
        <SettingsSwitchRow
          label="Local merge guard"
          value={props.value}
          onValueChange={onValueChange}
          accessibilityLabel={props.accessibilityLabel}
        />,
      ),
    );
  const switchControl = () => container.querySelector<HTMLInputElement>('[role="switch"]')!;
  const mixedButton = () => container.querySelector<HTMLButtonElement>('button[role="button"]')!;

  it("names the switch by its label when the caller passes no name", () => {
    renderRow({ value: true });

    expect(switchControl().getAttribute("aria-label")).toBe("Local merge guard");
  });

  it("names the switch by the passed name and keeps the visible label", () => {
    renderRow({ value: true, accessibilityLabel: "Enable Local merge guard now" });

    expect(switchControl().getAttribute("aria-label")).toBe("Enable Local merge guard now");
    expect(container.textContent).toBe("Local merge guard");
    act(() => switchControl().click());
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("keeps both names of the mixed action, with or without a passed name", () => {
    for (const accessibilityLabel of [undefined, "Enable Local merge guard now"]) {
      renderRow({ value: null, accessibilityLabel });

      expect(mixedButton().getAttribute("aria-label")).toBe(
        "Set Local merge guard on for selected environments",
      );
      expect(container.textContent).toContain("Mixed · Set on");
      act(() => mixedButton().click());
      expect(mixedButton().getAttribute("aria-label")).toBe(
        "Set Local merge guard off for selected environments",
      );
      expect(container.textContent).toContain("Mixed · Set off");
      expect(container.textContent).toContain("Local merge guard");
      act(() => root.render(null));
    }
  });
});
