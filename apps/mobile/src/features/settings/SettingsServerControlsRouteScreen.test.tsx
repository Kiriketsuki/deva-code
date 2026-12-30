import {
  buildMainMergeGrant,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  resolveMainMergeGrant,
  ThreadId,
  TrimmedNonEmptyString,
  type ManagedPolicySummary,
  type ServerSettingsPatch,
  type ThreadConstitution,
} from "@deva/contracts";
import type { OwnerMergeRuleThreadCandidate } from "@deva/client-runtime/state/merge-rules";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import * as Duration from "effect/Duration";
import * as Cause from "effect/Cause";
import { RpcClientError } from "effect/rpc";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => {
  const permissionAtom = { permission: "set kill switch" };
  const mocks = {
    first: null as unknown,
    settingsPermission: true,
    listeners: new Set<() => void>(),
    branchNaming: { onChange: (_patch: ServerSettingsPatch) => {} },
    updateSettings: vi.fn(),
    setKillSwitch: vi.fn(),
    setPresence: vi.fn(),
    presenceCommand: { permissionAtom: () => ({ permission: "set presence" }) },
    navigate: vi.fn(),
    alert: vi.fn(),
    targets: [] as ReturnType<typeof environment>[],
    allEnvironments: [] as Array<{
      readonly environmentId: string;
      readonly label: string;
      readonly connection: { readonly phase: string };
      readonly serverConfig: unknown;
    }>,
    selectedIds: null as ReadonlySet<string> | null,
    selectEnvironment: vi.fn<(environmentId: string) => void>(),
    shellHasSnapshot: true,
    threadShells: [] as Array<OwnerMergeRuleThreadCandidate>,
    cachedConstitutions: new Map<string, ThreadConstitution>(),
    readOnly: new Set<string>(),
    projectSelected: false,
    canSetKillSwitch: true,
    permissionAtom,
    permissionChecks: [] as (string | null)[],
    killSwitchCommand: {
      permissionAtom: (environmentId: string | null) => {
        mocks.permissionChecks.push(environmentId);
        return permissionAtom;
      },
    },
    cachedAtom: (ref: { readonly environmentId: string; readonly threadId: string }) => ({
      cachedThreadKey: `${ref.environmentId}:${ref.threadId}`,
    }),
  };
  return { Children: ({ children }: { children?: ReactNode }) => children, mocks };
});

vi.mock("react-native", () => ({
  View: Children,
  Alert: { alert: mocks.alert },
  Pressable: ({
    children,
    disabled,
    onPress,
    accessibilityLabel,
  }: {
    children?: ReactNode;
    disabled?: boolean;
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button disabled={disabled} onClick={onPress} aria-label={accessibilityLabel}>
      {children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => {
    if (atom === "first") return mocks.first;
    if (atom === "settings") return mocks.settingsPermission;
    if (typeof atom === "string" && atom.startsWith("config:"))
      return mocks.targets.find((e) => e.environmentId === atom.slice(7))?.serverConfig ?? null;
    if (atom === mocks.permissionAtom) return mocks.canSetKillSwitch;
    if (typeof atom === "object" && atom !== null && "cachedThreadKey" in atom) {
      return (
        mocks.cachedConstitutions.get((atom as { cachedThreadKey: string }).cachedThreadKey) ?? null
      );
    }
    return AsyncResult.success({});
  },
  useAtomSet: () => () => {},
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: {},
  saveMobilePreferences: {},
}));
vi.mock("./components/IssueTrackerSection", () => ({ IssueTrackerSection: () => null }));
vi.mock("./components/SourceControlProvidersSection", () => ({
  SourceControlProvidersSection: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: mocks.navigate }),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { initialConfigValueAtom: () => "first" },
  readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () =>
    new Set(
      mocks.targets
        .map((target) => target.environmentId)
        .filter((environmentId) => !mocks.readOnly.has(environmentId)),
    ),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    updateSettings: { permissionAtom: () => "settings" },
    configValueAtom: (id: string) => "config:" + id,
    setHumanPresence: mocks.presenceCommand,
  },
}));
vi.mock("../../state/shell", () => ({
  useEnvironmentShellHasSnapshot: () => mocks.shellHasSnapshot,
}));
vi.mock("../../state/threadGovernance", () => ({
  threadGovernanceEnvironment: { setKillSwitch: mocks.killSwitchCommand },
}));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: { cachedAtom: mocks.cachedAtom },
}));
vi.mock("../../state/entities", () => ({
  useThreadShells: () => mocks.threadShells,
  useServerConfigs: () => new Map(mocks.targets.map((t) => [t.environmentId, t.serverConfig])),
}));
vi.mock("../../state/workspace", () => ({ useWorkspaceEnvironments: () => [] }));
vi.mock("../../state/environments", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useEnvironments: () => ({
      environments: useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => {
            mocks.listeners.delete(listener);
          };
        },
        () => (mocks.allEnvironments.length > 0 ? mocks.allEnvironments : mocks.targets),
      ),
    }),
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === mocks.killSwitchCommand
      ? mocks.setKillSwitch
      : command === mocks.presenceCommand
        ? mocks.setPresence
        : mocks.updateSettings,
}));
vi.mock("../threads/thread-settings-options", () => ({
  RUNTIME_MODE_CHOICES: [],
  withManagedRuntimeModeLimits: (choices: readonly unknown[]) => choices,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: Children,
  AppTextInput: (props: {
    accessibilityLabel?: string;
    defaultValue?: string;
    value?: string;
    placeholder?: string;
    editable?: boolean;
    onChangeText?: (text: string) => void;
    onEndEditing?: () => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      disabled={props.editable === false}
      {...(props.value === undefined
        ? { defaultValue: props.defaultValue }
        : { value: props.value })}
      onChange={(event) => props.onChangeText?.(event.target.value)}
      onBlur={() => props.onEndEditing?.()}
    />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    accessibilityLabel,
    disabled,
    fullWidth,
    onPress,
  }: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    fullWidth?: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={accessibilityLabel ?? label}
      data-full-width={fullWidth ? "true" : undefined}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsScreen", () => ({
  SettingsScreen: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div data-screen-title={title}>{children}</div>
  ),
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease.circle",
    items: [],
  }),
}));
vi.mock("./components/DatabaseStorageNotice", () => ({ DatabaseStorageNotice: () => null }));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({
    title,
    footer,
    children,
  }: {
    title?: string;
    footer?: string;
    children?: ReactNode;
  }) => (
    <section data-title={title} data-footer={footer}>
      {children}
    </section>
  ),
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({
    label,
    selected,
    disabled,
    onPress,
  }: {
    label: string;
    selected: boolean;
    disabled?: boolean;
    onPress: () => void;
  }) => (
    <button
      role="radio"
      aria-checked={selected}
      aria-label={label}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListActionRow", () => ({
  ListActionRow: ({
    label,
    description,
    onPress,
  }: {
    label: string;
    description?: string;
    onPress: () => void;
  }) => (
    <button data-action-row={label} data-description={description} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: ({
    label,
    description,
    onPress,
    disabled,
  }: {
    label: string;
    description?: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button
      data-action-row={label}
      data-disclosure="true"
      data-description={description}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/NumberField", () => ({
  NumberField: ({
    label,
    value,
    disabled,
    formatValue,
    onValueChange,
  }: {
    label: string;
    value: number;
    disabled?: boolean;
    formatValue?: (value: number) => string;
    onValueChange: (value: number) => void;
  }) => (
    <button
      role="spinbutton"
      aria-label={label}
      aria-valuenow={value}
      aria-valuetext={formatValue?.(value)}
      disabled={disabled}
      onClick={() => onValueChange(value + 1)}
    />
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: ({
    label,
    subtitle,
    value,
    disabled,
    onValueChange,
  }: {
    label: string;
    subtitle?: string;
    value: boolean | null;
    disabled?: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      data-subtitle={subtitle}
      aria-checked={value ?? "mixed"}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
    >
      {label}
    </button>
  ),
}));
vi.mock("./components/SettingsRow", () => ({
  SettingsRow: ({ label, target }: { label: string; target?: string }) => (
    <span data-target={target}>{label}</span>
  ),
}));
vi.mock("./components/BranchNamingSettings", () => ({
  BranchNamingSettings: (props: { onChange: (patch: ServerSettingsPatch) => void }) => {
    mocks.branchNaming.onChange = props.onChange;
    return null;
  },
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: mocks.targets,
    selectedIds: mocks.selectedIds,
    selectEnvironment: mocks.selectEnvironment,
    projectGroups: [
      {
        key: "project",
        label: "Project",
        members: mocks.targets.flatMap(({ environmentId }) =>
          ["project", "second-checkout"].map((id) => ({
            project: { environmentId, id, workspaceRoot: `/work/${id}` },
          })),
        ),
      },
    ],
    selectedProjectKey: mocks.projectSelected ? "project" : null,
  }),
}));

import { BackgroundActivitySection } from "./BackgroundActivitySection";
import { WorkflowSettings } from "./ThreadComputerSettings";
import { SettingsGovernanceRouteScreen } from "./SettingsGovernanceRouteScreen";
import {
  SettingsEnvironmentMaintenanceRouteScreen,
  SettingsThreadsRouteScreen,
  SettingsEnvironmentSourceControlRouteScreen,
  SettingsWorktreesRouteScreen,
} from "./SettingsServerControlsRouteScreen";
import { filterSettingsSections } from "./settings-search";

function environment(
  environmentId: string,
  label: string,
  options?: {
    readonly databaseMigration?: number | undefined;
    readonly managedPolicy?: ManagedPolicySummary | undefined;
  },
) {
  return {
    environmentId,
    label,
    connection: { phase: "connected" },
    serverConfig: {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        defaultAutoPull: false,
        sidebarAutoSettleOnMerge: false,
      },
      ...(options?.managedPolicy === undefined ? {} : { managedPolicy: options.managedPolicy }),
      environment: {
        serverVersion: "0.56.0",
        databaseMigration:
          options !== undefined && "databaseMigration" in options ? options.databaseMigration : 175,
        capabilities: { projectSettingsOverrides: true, threadAutoSettlement: true },
      },
    },
  };
}

function presenceEnvironment() {
  const local = environment("local", "Local");
  Object.assign(local.serverConfig.environment.capabilities, { humanPresence: true });
  Object.assign(local.serverConfig, {
    humanPresence: { mode: "auto", status: "present", autoAwayMinutes: 5 },
  });
  return local;
}

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.targets = [environment("local", "Local")];
  mocks.allEnvironments = [];
  mocks.first = null;
  mocks.settingsPermission = true;
  mocks.selectedIds = null;
  mocks.selectEnvironment.mockReset();
  mocks.shellHasSnapshot = true;
  mocks.threadShells = [];
  mocks.cachedConstitutions.clear();
  mocks.projectSelected = false;
  mocks.readOnly = new Set();
  mocks.canSetKillSwitch = true;
  mocks.permissionChecks.length = 0;
  mocks.alert.mockReset();
  mocks.navigate.mockReset();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
  mocks.setKillSwitch.mockReset();
  mocks.setPresence.mockReset();
  mocks.setPresence.mockResolvedValue(AsyncResult.success(undefined));
  mocks.setKillSwitch.mockResolvedValue(AsyncResult.success(undefined));
});

afterEach(() => {
  act(() => root.unmount());
});

describe("SettingsServerControlsRouteScreen", () => {
  const publishSettings = () =>
    act(() => {
      for (const notify of mocks.listeners) notify();
    });
  const pressControl = (label: string) =>
    act(async () => {
      const button = [...container.querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === label || b.textContent === label,
      );
      if (!button) throw new Error(label);
      button.click();
    });
  const enter = (label: string, text: string) =>
    act(() => {
      const field = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  it("waits for the writing mode on the selected computer before it shows custom instructions", async () => {
    mocks.targets.push(environment("office", "Office"));
    act(() => root.render(<SettingsEnvironmentSourceControlRouteScreen />));
    await pressControl("Commits & pull requests on Office");
    await pressControl("Custom instructions");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "office",
      input: { patch: { sourceControlWritingStyle: { mode: "custom" } } },
    });
    expect(container.textContent).not.toContain("Saved");
    const office = environment("office", "Office");
    office.serverConfig.settings.sourceControlWritingStyle = {
      ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
      mode: "custom",
    };
    mocks.targets = [mocks.targets[0]!, office];
    publishSettings();
    expect(container.textContent).toContain("Saved");
    enter("Custom commit and pull request instructions", "  Keep it short  ");
    await pressControl("Save");
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "office",
      input: { patch: { sourceControlWritingStyle: { customInstructions: "Keep it short" } } },
    });
    await pressControl("Review guides (beta)");
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "office",
      input: { patch: { reviewGuidesEnabled: true } },
    });
    expect(container.textContent).not.toContain("Review guide model");
  });
  it("sets a computer default model and resets to automatic", async () => {
    const local = mocks.targets[0]!;
    Object.assign(local.serverConfig, {
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          displayName: "Office",
          enabled: true,
          installed: true,
          auth: { status: "authenticated" },
          models: [{ slug: "small", name: "Small" }],
        },
      ],
    });
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Default model");
    await pressControl("Office");
    await pressControl("Small");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        patch: {
          defaultModelSelection: expect.objectContaining({ instanceId: "codex", model: "small" }),
        },
      },
    });
    Object.assign(local.serverConfig.settings, {
      defaultModelSelection: { instanceId: "codex", model: "small" },
    });
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Default model");
    await pressControl("Reset to default");
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { patch: { defaultModelSelection: null } },
    });
  });

  it("offers only shared models and writes to the selected project checkouts", async () => {
    mocks.projectSelected = true;
    mocks.targets.push(environment("second", "Office"));
    for (const [index, target] of mocks.targets.entries()) {
      Object.assign(target.serverConfig, {
        providers: [
          {
            instanceId: "codex",
            driver: "codex",
            displayName: "Office",
            enabled: true,
            installed: true,
            auth: { status: "authenticated" },
            models: [
              { slug: "small", name: "Small" },
              { slug: "large", name: "Large" },
              { slug: "old", name: "Old" },
            ],
            updateRequiredModels: [{ slug: "old" }],
          },
        ],
      });
      if (index === 1)
        Object.assign(target.serverConfig.settings, {
          providerModelPreferences: { codex: { hiddenModels: ["large"] } },
        });
    }
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Default model");
    await pressControl("Office");
    expect(container.textContent).not.toContain("Large");
    expect(container.textContent).not.toContain("Old");
    await pressControl("Small");
    const override = {
      defaultModelSelection: expect.objectContaining({ instanceId: "codex", model: "small" }),
    };
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    for (const environmentId of ["local", "second"]) {
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        environmentId,
        input: {
          patch: {
            projectSettingsOverrides: {
              project: override,
              "second-checkout": override,
            },
          },
        },
      });
    }
  });
  it("restores the computer model for just the project without clearing its other settings", async () => {
    mocks.projectSelected = true;
    const office = mocks.targets[0]!;
    Object.assign(office.serverConfig, { providers: [] });
    Object.assign(office.serverConfig.settings, {
      projectSettingsOverrides: {
        project: {
          defaultModelSelection: { instanceId: "app", model: "small" },
          defaultRuntimeMode: "full-access",
        },
        "second-checkout": { defaultModelSelection: null, defaultAutoPull: true },
      },
    });
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Default model");
    await pressControl("Use computer default");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: {
        patch: {
          projectSettingsOverrides: {
            project: { defaultRuntimeMode: "full-access" },
            "second-checkout": { defaultAutoPull: true },
          },
        },
      },
    });
  });
  it("offers text generators to writers but keeps review guides on capable agents", async () => {
    const office = environment("office", "Office");
    Object.assign(office.serverConfig, { providers: [] });
    Object.assign(office.serverConfig.settings, {
      reviewGuidesEnabled: true,
      textGenerators: { app: { enabled: true, label: "Office writer" } },
      sourceControlWriterModelSelection: { instanceId: "app", model: "small" },
    });
    mocks.targets = [office];
    act(() => root.render(<SettingsEnvironmentSourceControlRouteScreen />));
    await pressControl("Commits & pull requests on Office");
    await pressControl("Review guide model");
    expect(container.textContent).not.toContain("Office writer");
    await pressControl("Cancel");
    await pressControl("Source control writer model");
    expect(container.textContent).toContain("Office writer");
    await pressControl("Turn off");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "office",
      input: { patch: { sourceControlWriterModelSelection: null } },
    });
    expect(container.textContent).not.toContain("Saved");
  });
  it("writes the idle mode to one computer and limits older switches to two modes", async () => {
    const remote = environment("remote", "Office");
    Object.assign(remote.serverConfig.settings, { idleCompaction: "onReturn" });
    mocks.targets.push(remote);
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Thread behavior on Office");
    await pressControl("Never");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote",
      input: { patch: { idleCompaction: "off" } },
    });
    mocks.targets = [environment("remote", "Office")];
    Object.assign(mocks.targets[0]!.serverConfig.settings, {
      idleCompaction: undefined,
      compactIdleThreads: false,
    });
    publishSettings();
    expect(container.querySelector('[aria-label="Never"]')).toBeNull();
    await pressControl("Before the cache expires (beta)");
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "remote",
      input: { patch: { compactIdleThreads: true } },
    });
  });
  it("keeps a title draft through a disconnect and blocks a conflicting edit", async () => {
    const local = mocks.targets[0]!;
    act(() => root.render(<SettingsThreadsRouteScreen />));
    await pressControl("Thread behavior on Local");
    enter("Thread title instructions", "First word");
    mocks.allEnvironments = [{ ...local, connection: { phase: "disconnected" } }];
    mocks.targets = [];
    publishSettings();
    await pressControl("Save");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    mocks.allEnvironments = [];
    mocks.targets = [environment("local", "Local")];
    mocks.targets[0]!.serverConfig.settings.threadTitleInstructions = "Changed";
    publishSettings();
    expect(
      container.querySelector<HTMLInputElement>('[aria-label="Thread title instructions"]')?.value,
    ).toBe("First word");
    await pressControl("Save");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });
  it("confirms workflow activation and a reduction of skipped history", async () => {
    act(() => root.render(<WorkflowSettings />));
    await pressControl("Workflows on Local");
    await pressControl("Workflows");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    await pressControl("Turn on");
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { workflowsEnabled: true } },
    });
    mocks.targets = [environment("local", "Local")];
    mocks.targets[0]!.serverConfig.settings.workflowsEnabled = true;
    publishSettings();
    enter("Skipped runs kept", "10001");
    await pressControl("Save");
    enter("Skipped runs kept", "0");
    await pressControl("Save");
    expect(mocks.updateSettings).toHaveBeenCalledTimes(1);
    await pressControl("Reduce history");
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: { patch: { workflowSkippedRunsKept: 0 } },
    });
  });

  it("titles the submodule choices Submodules", () => {
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    const titles = [...container.querySelectorAll("section")].map((node) => node.dataset.title);
    expect(titles).toContain("Submodules");
    expect(titles).not.toContain("Worktree submodules");
  });

  it("saves none when Skip is chosen under Submodules", async () => {
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Skip"]')!.click(),
    );

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { patch: { worktreeSubmodules: "none" } },
    });
  });

  it("titles the presence choices Presence mode and keeps the Auto-away after row", () => {
    mocks.targets = [presenceEnvironment()];
    act(() => root.render(<SettingsEnvironmentMaintenanceRouteScreen />));

    const section = container.querySelector<HTMLElement>("section[data-title='Presence mode']");
    expect(section).not.toBeNull();
    expect(container.querySelector("section[data-title='Presence']")).toBeNull();
    expect(section!.textContent).toContain("Auto-away after");
  });

  it("saves away when Away is chosen under Presence mode", async () => {
    mocks.targets = [presenceEnvironment()];
    act(() => root.render(<SettingsEnvironmentMaintenanceRouteScreen />));

    const section = container.querySelector<HTMLElement>("section[data-title='Presence mode']")!;
    await act(async () => section.querySelector<HTMLButtonElement>('[aria-label="Away"]')!.click());

    expect(mocks.setPresence).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      input: { mode: "away" },
    });
  });

  it("links thread settings to the routing screen", () => {
    act(() => root.render(<SettingsThreadsRouteScreen />));
    expect(container.querySelector('[data-target="SettingsRouting"]')?.textContent).toBe(
      "Thread routing",
    );
  });

  it("sends a draft saved during a pending write once that write settles", async () => {
    const pending = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(pending.promise);
    act(() => root.render(<SettingsWorktreesRouteScreen />));

    act(() => mocks.branchNaming.onChange({ branchNamingMode: "custom" }));
    act(() => mocks.branchNaming.onChange({ branchNameInstructions: "Use issue IDs." }));
    expect(mocks.updateSettings).toHaveBeenCalledOnce();

    await act(async () => pending.resolve(AsyncResult.success(undefined)));

    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings).toHaveBeenLastCalledWith({
      environmentId: "local",
      input: {
        patch: { branchNamingMode: "custom", branchNameInstructions: "Use issue IDs." },
      },
    });
  });

  it("disables auto-settle when a selected environment cannot save settings", () => {
    const remote = environment("remote", "Remote");
    // Auto-settle rows skip a server without auto-settlement, but the page still saves to it.
    remote.serverConfig.environment.capabilities.threadAutoSettlement = false;
    mocks.targets = [environment("local", "Local"), remote];
    mocks.readOnly = new Set(["remote"]);
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const autoSettle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (button) => button.textContent === "Settle merged threads",
    )!;
    expect(autoSettle.disabled).toBe(true);
  });

  it("distinguishes approvals for the same tool in two checkouts on one environment", async () => {
    const remote = environment("remote", "Remote");
    const approval = {
      projectId: ProjectId.make("project"),
      instanceId: ProviderInstanceId.make("codex"),
      server: "deva-code-direct",
      tool: "delegate_task",
    } as const;
    const second = { ...approval, projectId: ProjectId.make("second-checkout") };
    remote.serverConfig.settings.codexMcpToolApprovals = [approval, second];
    mocks.targets = [environment("local", "Local"), remote];
    act(() => root.render(<SettingsThreadsRouteScreen />));

    const header = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Deva Code tools, 2 always allowed"]',
    )!;
    expect(container.textContent).not.toContain("delegate_task");
    act(() => header.click());
    const revoke = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Revoke approval for delegate_task · /work/second-checkout · Codex · Remote"]',
    )!;
    await act(async () => revoke.click());

    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "remote",
      input: { patch: { revokeCodexMcpToolApprovals: [second] } },
    });
  });

  it("resets only visible approvals in one write per environment", async () => {
    const local = environment("local", "Local");
    const remote = environment("remote", "Remote");
    const delegate = {
      projectId: ProjectId.make("project"),
      instanceId: ProviderInstanceId.make("codex"),
      server: "deva-code-direct",
      tool: "delegate_task",
    } as const;
    const schedule = { ...delegate, server: "deva-code", tool: "deva_schedule" } as const;
    local.serverConfig.settings.codexMcpToolApprovals = [
      delegate,
      schedule,
      { ...delegate, projectId: ProjectId.make("another-project") },
    ];
    remote.serverConfig.settings.codexMcpToolApprovals = [schedule];
    mocks.targets = [local, remote];
    mocks.projectSelected = true;
    act(() => root.render(<SettingsThreadsRouteScreen />));
    const header = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Deva Code tools, 3 always allowed"]',
    )!;
    act(() => header.click());
    const reset = container.querySelector<HTMLButtonElement>('button[aria-label="Reset all"]')!;
    await act(async () => reset.click());
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "local",
      input: { patch: { revokeCodexMcpToolApprovals: [delegate, schedule] } },
    });
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      environmentId: "remote",
      input: { patch: { revokeCodexMcpToolApprovals: [schedule] } },
    });
  });
  describe("Rules and settlement labels", () => {
    const section = (title: string) =>
      container.querySelector<HTMLElement>(`section[data-title="${title}"]`);
    const control = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!;
    const switchLabelled = (label: string) =>
      [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (button) => button.textContent === label,
      )!;
    const sectionTitles = () =>
      [...container.querySelectorAll("section")].flatMap((element) => {
        const title = element.getAttribute("data-title");
        return title === null ? [] : [title];
      });

    it.each([true, false])(
      "shows the machine state before Settlement and opens Merge rules (paused %s)",
      (paused) => {
        mocks.targets[0]!.serverConfig.settings.governanceMainAutoMergePaused = paused;
        act(() => root.render(<SettingsThreadsRouteScreen />));
        const row = control('[data-action-row="Merge rules"]');
        expect(row.dataset.disclosure).toBe("true");
        expect(control('[data-action-row="Default model"]').dataset.disclosure).toBe("true");
        expect(row.dataset.description).toBe(paused ? "Paused on Local" : "Active on Local");
        expect(row.closest("section")?.nextElementSibling).toBe(section("Settlement"));
        expect(control('[data-action-row="Rules"]')).toBeNull();
        act(() => row.click());
        expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("SettingsGovernance");
      },
    );

    it("names the Rules screen, its sections and the selected machine", () => {
      mocks.targets = [environment("local", "Local"), environment("remote", "Remote")];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));

      expect(
        container.querySelector("[data-screen-title]")?.getAttribute("data-screen-title"),
      ).toBe("Merge rules");
      expect(container.textContent).toContain("Changes here apply to Local only.");
      expect(sectionTitles()).toEqual(["Merge rules", "Owners"]);
      const mergeRules = section("Merge rules")!;
      expect(mergeRules.dataset.footer).toBe(
        "While paused, Deva Code on Local merges nothing into the default branch or a protected branch. This includes merges that you approve. Merges on GitHub still work. Each Owner keeps its saved rule.",
      );
      expect(mergeRules.textContent).toContain("Active on Local");
      expect(section("Owners")!.textContent).toContain("No Owner threads on this machine.");
    });

    it("lists active then settled Owner rows for the selected machine and opens their Constitution", () => {
      mocks.targets = [environment("local", "Local"), environment("remote", "Remote")];
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-settled"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Billing",
          archivedAt: null,
          settledOverride: "settled",
          settledAt: "2026-12-23T00:00:00.000Z",
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "autonomous",
          },
        },
        {
          id: ThreadId.make("owner-shop"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Shop",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
        {
          id: ThreadId.make("owner-default"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Docs",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
          },
        },
        {
          id: ThreadId.make("owner-archived"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Archived",
          archivedAt: "2026-12-20T00:00:00.000Z",
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
          },
        },
        {
          id: ThreadId.make("owner-remote"),
          environmentId: EnvironmentId.make("remote"),
          title: "Owner: Remote Only",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "strict",
          },
        },
      ];

      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const owners = section("Owners")!;
      const rows = [...owners.querySelectorAll<HTMLButtonElement>("button")];
      expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
        "Owner: Docs. Human only. You approve each merge into main. Default.",
        "Owner: Shop. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
        "Owner: Billing. Settled. Autonomous. Merges into main without asking you, when its saved requirements pass. Set in: this thread.",
      ]);
      expect(owners.textContent).not.toContain("Owner: Archived");
      expect(owners.textContent).not.toContain("Owner: Remote Only");

      act(() => rows[1]!.click());
      expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("ThreadConstitution", {
        environmentId: "local",
        threadId: "owner-shop",
        focusSection: "main-merges",
      });
    });

    it("ignores a stale cached constitution when the summary has a higher revision and uses a newer cache", () => {
      const stamp = { updatedAt: "2026-12-24T00:00:00.000Z", updatedBy: "user" };
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-stale-cache"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Stale Cache",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: NonNegativeInt.make(3),
            promptRevision: NonNegativeInt.make(1),
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
        {
          id: ThreadId.make("owner-fresh-cache"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Fresh Cache",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: NonNegativeInt.make(2),
            promptRevision: NonNegativeInt.make(1),
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
      ];
      mocks.cachedConstitutions.set("local:owner-stale-cache", {
        threadId: ThreadId.make("owner-stale-cache"),
        threadRole: "owner",
        stakeholders: [],
        mainMergeGrant: buildMainMergeGrant("human_only", stamp),
        promptSnapshot: "",
        promptRevision: NonNegativeInt.make(1),
        promptSourceHash: "",
        threadDoc: "",
        revision: NonNegativeInt.make(1),
        updatedAt: IsoDateTime.make(stamp.updatedAt),
      });
      mocks.cachedConstitutions.set("local:owner-fresh-cache", {
        threadId: ThreadId.make("owner-fresh-cache"),
        threadRole: "owner",
        stakeholders: [],
        mainMergeGrant: resolveMainMergeGrant(
          { preset: "autonomous", requireChecksPassing: false },
          stamp,
        ),
        promptSnapshot: "",
        promptRevision: NonNegativeInt.make(1),
        promptSourceHash: "",
        threadDoc: "",
        revision: NonNegativeInt.make(3),
        updatedAt: IsoDateTime.make(stamp.updatedAt),
      });

      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const owners = section("Owners")!;
      const rows = [...owners.querySelectorAll<HTMLButtonElement>("button")];
      expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
        "Owner: Fresh Cache. Autonomous (custom). Merges into main without asking you, with custom requirements: CI checks off. Set in: this thread.",
        "Owner: Stale Cache. Standard. At most 400 changed lines and 3 automatic merges a day. CI, coverage, and independent review must pass. Set in: this thread.",
      ]);
    });

    it("shows Loading Owners while the thread snapshot has not arrived yet", () => {
      mocks.shellHasSnapshot = false;
      mocks.threadShells = [];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const owners = section("Owners")!;
      expect(owners.textContent).toContain("Loading Owners…");
      expect(owners.textContent).not.toContain("No Owner threads on this machine.");
    });

    it("selects the thread's machine when opened with a route environmentId among two machines", () => {
      mocks.targets = [environment("local", "Local"), environment("remote", "Remote")];
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-local"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Local Only",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
        {
          id: ThreadId.make("owner-remote"),
          environmentId: EnvironmentId.make("remote"),
          title: "Owner: Remote Only",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "strict",
          },
        },
      ];
      act(() =>
        root.render(
          <SettingsGovernanceRouteScreen
            route={{ params: { environmentId: EnvironmentId.make("remote") } }}
          />,
        ),
      );
      expect(mocks.selectEnvironment).toHaveBeenCalledExactlyOnceWith("remote");
      expect(section("Merge rules")!.textContent).toContain("Active on Remote");
      expect(section("Owners")!.textContent).toContain("Owner: Remote Only");
      expect(section("Owners")!.textContent).not.toContain("Owner: Local Only");
    });

    it("shows Paused on every Owner row while main merges are paused and keeps Settled visible", () => {
      mocks.targets[0]!.serverConfig.settings.governanceMainAutoMergePaused = true;
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-shop"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Shop",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
        {
          id: ThreadId.make("owner-billing"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Billing",
          archivedAt: null,
          settledOverride: "settled",
          settledAt: "2026-12-23T00:00:00.000Z",
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "strict",
          },
        },
      ];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const owners = section("Owners")!;
      const rows = [...owners.querySelectorAll<HTMLButtonElement>("button")];
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain("Paused");
      expect(rows[0]!.textContent).toContain(
        "Main merges are paused on this machine. Saved rule: Standard.",
      );
      expect(rows[0]!.textContent).not.toContain("Settled");
      expect(rows[1]!.textContent).toContain(
        "Main merges are paused on this machine. Saved rule: Strict.",
      );
      expect(rows[1]!.textContent).toContain("Settled");
      expect(rows[1]!.getAttribute("aria-label")).toBe(
        "Owner: Billing. Settled. Paused. Main merges are paused on this machine. Saved rule: Strict.",
      );
      expect(owners.textContent).not.toContain("Paused on this machine");
    });

    it("shows an explicit offline message when the selected machine is disconnected", () => {
      mocks.targets = [];
      mocks.allEnvironments = [
        {
          environmentId: "work-mini",
          label: "Work Mini",
          connection: { phase: "disconnected" },
          serverConfig: null,
        },
      ];
      mocks.selectedIds = new Set(["work-mini"]);
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(container.textContent).toContain(
        "Work Mini is offline. Reconnect to view or change Merge rules.",
      );
    });

    it("shows Rule not reported instead of Human only on an older server", () => {
      mocks.targets = [environment("old", "Old Server", { databaseMigration: undefined })];
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-old"),
          environmentId: EnvironmentId.make("old"),
          title: "Owner: Legacy",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 0,
            hasThreadDoc: false,
          },
        },
      ];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const owners = section("Owners")!;
      expect(owners.textContent).toContain("Rule not reported");
      expect(owners.textContent).toContain("Older server");
      expect(owners.textContent).not.toContain("Human only");
    });

    it("locks machine merge controls when managed policy locks them", () => {
      mocks.targets = [
        environment("local", "Local", {
          managedPolicy: {
            organization: TrimmedNonEmptyString.make("Acme"),
            lockedSettings: ["governanceMainAutoMergePaused", "governanceLocalShellGuardEnabled"],
          },
        }),
      ];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(control('button[aria-label="Pause main merges on Local"]').disabled).toBe(true);
      expect(switchLabelled("Local merge guard").disabled).toBe(true);
      expect(section("Merge rules")!.dataset.footer).toContain("Managed by Acme.");
    });

    it("pauses and resumes main merges on the selected machine", async () => {
      mocks.targets = [environment("local", "Local"), environment("remote", "Remote")];
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(mocks.permissionChecks).toContain("local");
      expect(mocks.permissionChecks).not.toContain("remote");

      const pause = control('button[aria-label="Pause main merges on Local"]');
      expect(pause.textContent).toBe("Pause main merges");
      expect(pause.dataset.fullWidth).toBe("true");
      await act(async () => pause.click());
      expect(mocks.setKillSwitch).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: { paused: true },
      });
      expect(container.textContent).toContain("Paused on Local");

      const resume = control('button[aria-label="Resume main merges on Local"]');
      expect(resume.textContent).toBe("Resume main merges");
      await act(async () => resume.click());
      expect(mocks.setKillSwitch).toHaveBeenCalledTimes(2);
      expect(mocks.setKillSwitch).toHaveBeenLastCalledWith({
        environmentId: "local",
        input: { paused: false },
      });
      expect(container.textContent).toContain("Active on Local");
      expect(mocks.updateSettings).not.toHaveBeenCalled();
    });

    it("scopes pending pause state to the paused machine when switching to another machine", async () => {
      const local = environment("local", "Local");
      const remote = environment("remote", "Remote");
      mocks.targets = [local];
      mocks.selectedIds = new Set(["local"]);
      mocks.threadShells = [
        {
          id: ThreadId.make("owner-local"),
          environmentId: EnvironmentId.make("local"),
          title: "Owner: Local",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "standard",
          },
        },
        {
          id: ThreadId.make("owner-remote"),
          environmentId: EnvironmentId.make("remote"),
          title: "Owner: Remote",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          constitutionSummary: {
            threadRole: "owner",
            revision: 1,
            promptRevision: 1,
            hasThreadDoc: false,
            mainMergePreset: "strict",
          },
        },
      ];

      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      await act(async () => control('button[aria-label="Pause main merges on Local"]').click());
      expect(container.textContent).toContain("Paused on Local");
      expect(section("Owners")!.textContent).toContain("Paused");

      mocks.targets = [remote];
      mocks.selectedIds = new Set(["remote"]);
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(container.textContent).toContain("Active on Remote");
      expect(control('button[aria-label="Pause main merges on Remote"]').textContent).toBe(
        "Pause main merges",
      );
      expect(section("Owners")!.textContent).toContain("Owner: Remote");
      expect(section("Owners")!.textContent).toContain("Strict");
      expect(section("Owners")!.textContent).not.toContain("Paused");

      mocks.targets = [local];
      mocks.selectedIds = new Set(["local"]);
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(container.textContent).toContain("Paused on Local");
    });

    it("shows a saved pause and resumes it", async () => {
      mocks.targets[0]!.serverConfig.settings.governanceMainAutoMergePaused = true;
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      expect(container.textContent).toContain("Paused on Local");
      await act(async () => control('button[aria-label="Resume main merges on Local"]').click());
      expect(mocks.setKillSwitch).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: { paused: false },
      });
    });

    it("keeps the pause control off without permission", async () => {
      mocks.canSetKillSwitch = false;
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const pause = control('button[aria-label="Pause main merges on Local"]');
      expect(pause.disabled).toBe(true);
      await act(async () => pause.click());
      expect(mocks.setKillSwitch).not.toHaveBeenCalled();
    });

    it.each([
      { saved: false, title: "Could not pause main merges" },
      { saved: true, title: "Could not resume main merges" },
    ])("reports $title", async ({ saved, title }) => {
      mocks.targets[0]!.serverConfig.settings.governanceMainAutoMergePaused = saved;
      mocks.setKillSwitch.mockResolvedValueOnce(AsyncResult.fail(new Error("Server refused")));
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const verb = saved ? "Resume" : "Pause";
      await act(async () => control(`button[aria-label="${verb} main merges on Local"]`).click());
      expect(mocks.alert).toHaveBeenCalledExactlyOnceWith(title, "Server refused");
      expect(mocks.setKillSwitch).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: { paused: !saved },
      });
    });

    it("labels the Local merge guard and keeps its setting", async () => {
      mocks.targets[0]!.serverConfig.settings.governanceLocalShellGuardEnabled = false;
      act(() => root.render(<SettingsGovernanceRouteScreen route={{ params: undefined }} />));
      const guard = switchLabelled("Local merge guard");
      expect(guard.dataset.subtitle).toBe(
        "Blocks raw gh pr merge commands in Claude shell tools, so merges go through the Deva Code Merge rules. Other providers do not run this check.",
      );
      expect(
        container.querySelector('section[data-footer="Local merge guard applies to Local."]'),
      ).not.toBeNull();
      await act(async () => guard.click());
      expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
        environmentId: "local",
        input: { patch: { governanceLocalShellGuardEnabled: true } },
      });
    });

    it("names the Settlement rows and the day input", async () => {
      mocks.targets[0]!.serverConfig.settings.sidebarAutoSettleAfterDays = 7;
      act(() => root.render(<SettingsThreadsRouteScreen />));
      expect(section("Settlement")).not.toBeNull();
      expect(container.textContent).toContain("Days of inactivity before settlement");
      const days = control(
        '[role="spinbutton"][aria-label="Days of inactivity before settlement"]',
      );
      expect(days.getAttribute("aria-valuetext")).toBe("7 days");

      await act(async () => switchLabelled("Settle merged threads").click());
      await act(async () => switchLabelled("Inactivity timer").click());
      await act(async () => days.click());
      expect(mocks.updateSettings.mock.calls.map(([call]) => call.input.patch)).toEqual([
        { sidebarAutoSettleOnMerge: true },
        { sidebarAutoSettleAfterDays: null },
        { sidebarAutoSettleAfterDays: 8 },
      ]);
    });

    it("names the Settlement defaults that differ between environments", () => {
      const remote = environment("remote", "Remote");
      remote.serverConfig.settings.sidebarAutoSettleOnMerge = true;
      mocks.targets = [environment("local", "Local"), remote];
      act(() => root.render(<SettingsThreadsRouteScreen />));
      expect(section("Across environments")?.textContent).toContain("Settlement defaults differ");
      expect(container.textContent).toContain("Apply Settlement defaults");
    });

    const SEARCH_ROWS = [
      { id: "SettingsThreads", label: "Threads" },
      { id: "SettingsAppearance", label: "Appearance" },
      { id: "SettingsArchive", label: "Archive" },
    ];
    const searchResults = (query: string) =>
      filterSettingsSections([{ rows: SEARCH_ROWS }], query).flatMap((entry) =>
        entry.rows.map((row) => row.label),
      );

    it.each([
      // Web names for the fields on this page.
      "Default model",
      "Model for new threads",
      "Rules",
      "Merge rules",
      "Local merge guard",
      "Pause main merges",
      "Resume main merges",
      "Pause automatic main merges",
      "Resume automatic main merges",
      "Settlement",
      "Settle merged threads",
      "Inactivity timer",
      "Days of inactivity before settlement",
      // Words and full phrases that found these fields under their old names.
      "governance",
      "policy",
      "merge policy",
      "grant",
      "Roles & governance",
      "kill switch",
      "Global kill switch",
      "Pause all main auto-merges",
      "auto-merge",
      "merge guard",
      "Guard local merges",
      "Auto-settle",
      "Auto-settle merged threads",
      "Auto-settle inactive threads",
      "Inactive days",
      "Days before auto-settle",
      "settle",
    ])("finds the Threads page for %s", (query) => {
      expect(searchResults(query)).toEqual(["Threads"]);
    });
  });
});

describe("Background activity", () => {
  const render = () => {
    mocks.targets = mocks.targets.map((target) => ({
      ...target,
      serverConfig: { ...target.serverConfig, settings: { ...target.serverConfig.settings } },
    }));
    const writable = new Set(
      mocks.targets.map((target) => target.environmentId).filter((id) => !mocks.readOnly.has(id)),
    );
    act(() => root.render(<BackgroundActivitySection writable={writable} />));
  };
  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const click = async (label: string) => act(async () => button(label).click());
  const field = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="Git fetch interval in seconds"]')!;
  const type = (value: string, input = field()) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const open = async () => {
    render();
    await click("Background activity on Office");
  };
  beforeEach(() => {
    mocks.targets = [environment("desk", "Office"), environment("other", "Studio")];
  });

  it("sends one computer a preset and its matching legacy values, then waits for settings", async () => {
    await open();
    await click("Battery saver");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    await click("Save");
    const patch = {
      backgroundActivity: { schemaVersion: 1, profile: "battery-saver", overrides: {} },
      backgroundActivityProfile: "battery-saver",
      automaticGitFetchInterval: Duration.zero,
      providerHealthRefreshInterval: Duration.minutes(15),
    } as const;
    expect(mocks.updateSettings).toHaveBeenCalledExactlyOnceWith({
      environmentId: "desk",
      input: { patch },
    });
    expect(container.textContent).not.toContain("Saved");
    const config = mocks.targets[0]!.serverConfig;
    Object.assign(config.settings, applyServerSettingsPatch(config.settings, patch));
    render();
    expect(container.textContent).toContain("Saved");
  });

  it("migrates old intervals and preserves other overrides through a policy change", async () => {
    const config = mocks.targets[0]!.serverConfig;
    config.settings.providerHealthRefreshInterval = Duration.seconds(71);
    await open();
    await click("Advanced");
    await click("Performance");
    type("0");
    const toggle = [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
      (x) => x.textContent === "Pause on battery",
    )!;
    act(() => toggle.click());
    await click("Save");
    const patch = mocks.updateSettings.mock.calls[0]![0].input.patch;
    const result = applyServerSettingsPatch(config.settings, patch);
    expect(result.backgroundActivity).toEqual({
      schemaVersion: 1,
      profile: "custom",
      baseProfile: "performance",
      overrides: {
        automaticGitFetchInterval: Duration.zero,
        providerHealthRefreshInterval: Duration.seconds(71),
        pauseWhenOnBattery: true,
      },
    });
    expect(result.automaticGitFetchInterval).toEqual(Duration.zero);
    expect(result.providerHealthRefreshInterval).toEqual(Duration.seconds(71));
    expect(result.backgroundActivityProfile).toBe("performance");
  });

  it("blocks invalid intervals and stale drafts, and allows cancellation", async () => {
    await open();
    await click("Advanced");
    for (const invalid of ["", "2.4", "-1", "1e9", "9007199254740991"]) {
      type(invalid);
      expect(button("Save").disabled).toBe(true);
    }
    type("86");
    mocks.targets[0]!.serverConfig.settings.automaticGitFetchInterval = Duration.seconds(40);
    render();
    expect(field().value).toBe("86");
    expect(button("Save").disabled).toBe(true);
    await click("Cancel");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("retains a draft after losing the selected connection and after refusal", async () => {
    await open();
    await click("Advanced");
    type("86");
    const targets = mocks.targets;
    mocks.allEnvironments = [{ ...targets[0]!, connection: { phase: "disconnected" } }];
    mocks.targets = [];
    render();
    expect(field().value).toBe("86");
    expect(button("Save").disabled).toBe(true);
    mocks.allEnvironments = [];
    mocks.targets = targets;
    mocks.first = targets[0]!.serverConfig;
    render();
    mocks.updateSettings.mockResolvedValue(AsyncResult.failure(Cause.fail(new Error("Refused"))));
    await click("Save");
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
    expect(field().value).toBe("86");
    expect(container.textContent).not.toContain("Saved");
  });

  it.each([
    "backgroundActivity.overrides.pauseWhenOnBattery",
    "automaticGitFetchInterval",
    "providerHealthRefreshInterval",
    "backgroundActivityProfile",
  ])("respects a lock on %s", async (key) => {
    mocks.targets = [
      environment("desk", "Office", {
        managedPolicy: {
          organization: TrimmedNonEmptyString.make("Sample"),
          lockedSettings: [key],
        },
      }),
    ];
    await open();
    expect(button("Performance").disabled).toBe(true);
    expect(container.textContent).toContain("Managed by Sample");
  });

  it("resets overrides and waits for both the reply and consistent legacy values", async () => {
    const { settings } = mocks.targets[0]!.serverConfig;
    Object.assign(
      settings,
      applyServerSettingsPatch(settings, {
        backgroundActivity: {
          profile: "custom",
          baseProfile: "performance",
          overrides: { pauseWhenOnBattery: true },
        },
      }),
    );
    const reply = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.updateSettings.mockReturnValueOnce(reply.promise);
    await open();
    await click("Reset all");
    await click("Save");
    const patch = mocks.updateSettings.mock.calls[0]![0].input.patch;
    expect(patch).toEqual({
      backgroundActivity: DEFAULT_SERVER_SETTINGS.backgroundActivity,
      automaticGitFetchInterval: DEFAULT_SERVER_SETTINGS.automaticGitFetchInterval,
      providerHealthRefreshInterval: DEFAULT_SERVER_SETTINGS.providerHealthRefreshInterval,
      backgroundActivityProfile: "balanced",
    });
    Object.assign(mocks.targets[0]!.serverConfig.settings, patch);
    render();
    expect(container.textContent).not.toContain("Saved");
    mocks.targets[0]!.serverConfig.settings.providerHealthRefreshInterval = Duration.seconds(12);
    render();
    await act(async () => reply.resolve(AsyncResult.success(undefined)));
    expect(container.textContent).not.toContain("Saved");
    Object.assign(mocks.targets[0]!.serverConfig.settings, patch);
    render();
    expect(container.textContent).toContain("Saved");
  });

  it("requires five seconds for both power monitors and accepts zero for provider checks", async () => {
    await open();
    await click("Advanced");
    const inputs = container.querySelectorAll<HTMLInputElement>("input");
    type("0", inputs[1]!);
    for (const index of [2, 3]) {
      type("4", inputs[index]!);
      expect(button("Save").disabled).toBe(true);
      type("5", inputs[index]!);
      expect(button("Save").disabled).toBe(false);
    }
    await click("Save");
    expect(mocks.updateSettings.mock.calls[0]![0].input.patch.backgroundActivity.overrides).toEqual(
      {
        providerHealthRefreshInterval: Duration.zero,
        hostPowerMonitorActiveInterval: Duration.seconds(5),
        hostPowerMonitorIdleInterval: Duration.seconds(5),
      },
    );
  });

  it("filters the Maintenance rows to selected computers", () => {
    mocks.selectedIds = new Set(["other"]);
    act(() => root.render(<SettingsEnvironmentMaintenanceRouteScreen />));
    expect(button("Background activity on Office")).toBeNull();
    expect(button("Background activity on Studio")).not.toBeNull();
  });

  it.each(["background activity", "battery saver", "provider health", "Git fetch", "low power"])(
    "finds Maintenance with %s",
    (query) => {
      expect(
        filterSettingsSections(
          [{ rows: [{ id: "SettingsEnvironmentMaintenance", label: "Maintenance" }] }],
          query,
        ),
      ).toHaveLength(1);
    },
  );

  it.each([true, false])(
    "reports matching settings after a lost reply (settings first %s)",
    async (settingsFirst) => {
      const reply = Promise.withResolvers<ReturnType<typeof AsyncResult.failure>>();
      mocks.updateSettings.mockReturnValueOnce(reply.promise);
      await open();
      await click("Battery saver");
      await click("Save");
      const apply = () => {
        Object.assign(
          mocks.targets[0]!.serverConfig.settings,
          mocks.updateSettings.mock.calls[0]![0].input.patch,
        );
        render();
      };
      if (settingsFirst) apply();
      await act(async () =>
        reply.resolve(
          AsyncResult.failure(
            Cause.fail(
              new RpcClientError.RpcClientError({
                reason: new RpcClientError.RpcClientDefect({
                  message: "socket closed",
                  cause: "closed",
                }),
              }),
            ),
          ),
        ),
      );
      if (!settingsFirst) {
        expect(container.textContent).toContain("No answer");
        expect(container.textContent).not.toContain("match your changes");
        apply();
      }
      expect(container.textContent).toContain(
        "No reply. The computer’s settings match your changes.",
      );
      expect(container.textContent).not.toContain("Cancel this edit");
      expect(container.textContent).not.toContain("Saved");
      expect(button("Performance").disabled).toBe(false);
      expect(button("Save").disabled).toBe(true);
      await click("Performance");
      expect(container.textContent).not.toContain("match your changes");
      expect(mocks.updateSettings).toHaveBeenCalledOnce();
    },
  );

  it("repairs a stale mirror even when the chosen preset already matches", async () => {
    const { settings } = mocks.targets[0]!.serverConfig;
    Object.assign(
      settings,
      applyServerSettingsPatch(settings, { backgroundActivity: { profile: "performance" } }),
    );
    settings.automaticGitFetchInterval = Duration.seconds(90);
    await open();
    await click("Performance");
    await click("Save");
    const patch = mocks.updateSettings.mock.calls[0]![0].input.patch;
    expect(patch.automaticGitFetchInterval).toEqual(Duration.seconds(15));
    expect(patch.providerHealthRefreshInterval).toEqual(Duration.seconds(60));
    expect(patch.backgroundActivity.profile).toBe("performance");
  });

  it("denies writes when the command permission changes during an edit", async () => {
    await open();
    await click("Performance");
    mocks.settingsPermission = false;
    render();
    expect(button("Save").disabled).toBe(true);
    await click("Save");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("blocks old servers and read-only access and hides project controls", async () => {
    mocks.targets[0]!.serverConfig.environment.serverVersion = "0.0.29";
    await open();
    expect(button("Performance").disabled).toBe(true);
    mocks.targets[0]!.serverConfig.environment.serverVersion = "0.54.9";
    mocks.readOnly.add("desk");
    render();
    expect(button("Performance").disabled).toBe(true);
    mocks.projectSelected = true;
    act(() => root.render(<SettingsEnvironmentMaintenanceRouteScreen />));
    expect(button("Background activity on Office")).toBeNull();
  });
});
