import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import { DEFAULT_SERVER_SETTINGS } from "@deva/contracts";
import { ServerSettingsError } from "@deva/contracts/settings";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    environments: [] as ReturnType<typeof environment>[],
    selectedIds: null as ReadonlySet<string> | null,
    readOnly: new Set<string>(),
    /** The first settings of the present session, when they differ from the ones on the page. */
    first: new Map<string, string>(),
    updateSettings: vi.fn(),
    announce: vi.fn(),
    confirm: vi.fn<(request: ConfirmDialogRequest) => void>(),
  },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views or the device connection. The page and the state of its fields stay real. */
vi.mock("react-native", () => ({
  View: Children,
  AccessibilityInfo: { announceForAccessibility: mocks.announce },
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button onClick={onPress}>{children}</button>
  ),
  Platform: { OS: "android" },
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: mocks.confirm }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: (props: { label: string; disabled: boolean; onPress: () => void }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string | { readonly first: string }) => {
    if (typeof atom === "string") return !mocks.readOnly.has(atom);
    const folder = mocks.first.get(atom.first);
    return folder === undefined ? null : { settings: { worktreesDirectory: folder } };
  },
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: { permissionAtom: (id: string) => id } },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { initialConfigValueAtom: (id: string) => ({ first: id }) },
  useEnvironmentScopeDenied: (id: string) => mocks.readOnly.has(id),
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.environments }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.updateSettings }));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({ selectedIds: mocks.selectedIds }),
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({ title: "Filter", items: [] }),
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section data-title={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => title,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    editable: boolean;
    onChangeText: (text: string) => void;
  }) => (
    <input
      value={props.value}
      disabled={!props.editable}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    accessibilityLabel: string;
    value: boolean;
    disabled: boolean;
    onValueChange: (next: boolean) => void;
  }) => (
    <button
      disabled={props.disabled}
      aria-pressed={props.value}
      onClick={() => props.onValueChange(!props.value)}
    >
      {props.accessibilityLabel}
    </button>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    accessibilityLabel?: string;
    disabled: boolean;
    onPress: () => void;
  }) => (
    <button aria-label={props.accessibilityLabel} disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));

import { SettingsStorageRouteScreen } from "./SettingsStorageRouteScreen";

function environment(environmentId: string, worktreesDirectory = "", capability = true) {
  return {
    environmentId,
    label: `sample-${environmentId}`,
    connection: { phase: "connected", error: null },
    serverConfig: {
      settings: { ...DEFAULT_SERVER_SETTINGS, worktreesDirectory },
      environment: { capabilities: capability ? { worktreesDirectory: true } : {} },
    },
  };
}

let root: Root;
let container: HTMLDivElement;

const render = () => act(() => root.render(<SettingsStorageRouteScreen />));
const part = (id: string) => container.querySelector(`[data-title="sample-${id}"]`)!;
const field = (id: string, index = 0) =>
  part(id).querySelectorAll<HTMLInputElement>("input:not([type=radio])")[index];
const button = (id: string, label: string) =>
  [...part(id).querySelectorAll("button")].find((entry) => entry.textContent === label)!;
const press = (id: string, label: string) => act(async () => button(id, label).click());
const type = (id: string, text: string, index = 0) =>
  act(() => {
    const input = field(id, index)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** The settings stream or the connection of one computer brings a new state. */
const change = (id: string, next: (current: ReturnType<typeof environment>) => object) => {
  mocks.environments = mocks.environments.map((entry) =>
    entry.environmentId === id ? { ...entry, ...next(entry) } : entry,
  );
  render();
};
const shows = (id: string, folder: string) =>
  change(id, () => ({ serverConfig: environment(id, folder).serverConfig }));
const connection = (id: string, phase: string) =>
  change(id, () => ({ connection: { phase, error: null } }));
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.environments = [environment("desk", "/old/desk"), environment("laptop", "D:\\laptop")];
  mocks.selectedIds = null;
  mocks.readOnly = new Set();
  mocks.first.clear();
  mocks.confirm.mockClear();
  mocks.announce.mockClear();
  mocks.updateSettings.mockReset();
  mocks.updateSettings.mockResolvedValue(AsyncResult.success(undefined));
  render();
});
afterEach(() => act(() => root.unmount()));

function cleanup(
  id: string,
  patch: Partial<typeof DEFAULT_SERVER_SETTINGS.storageCleanup> = {},
  lockedSettings: string[] = [],
  advanced = true,
) {
  change(id, ({ serverConfig }) => ({
    serverConfig: {
      ...serverConfig,
      environment: {
        capabilities: {
          worktreesDirectory: true,
          storageCleanup: true,
          projectWorktreeCleanup: true,
          settledWorktreeCleanup: advanced,
          storageCleanupRun: advanced,
        },
      },
      settings: {
        ...serverConfig.settings,
        storageCleanup: { ...serverConfig.settings.storageCleanup, ...patch },
      },
      managedPolicy: { organization: "Sample", lockedSettings },
    },
  }));
}

describe("SettingsStorageRouteScreen", () => {
  it("sends only the chosen age to one computer after an explicit save", async () => {
    const label = "Delete old rotated logs on sample-desk";
    const save = () =>
      part("desk").querySelector<HTMLButtonElement>(`[aria-label="Save ${label}"]`)!;
    expect(button("desk", label)).toBeUndefined();
    cleanup("desk");
    await press("desk", "CleanupOff");
    await press("desk", label);
    expect(field("desk", 1)!.value).toBe("8");
    for (const text of ["", "0", "-1", "3.5", "3651", "1e2"]) {
      type("desk", text, 1);
      expect(save().disabled).toBe(true);
    }
    expect(mocks.announce).toHaveBeenCalledOnce();
    type("desk", "3650", 1);
    cleanup("desk", { logsAfterDays: 30, worktreeOnMerge: true });
    expect(field("desk", 1)!.value).toBe("3650");
    expect(part("desk").textContent).toContain("Current value in days: 30");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    await act(async () => save().click());
    expect(mocks.updateSettings.mock.calls).toEqual([
      [{ environmentId: "desk", input: { patch: { storageCleanup: { logsAfterDays: 3650 } } } }],
    ]);
    cleanup("laptop", { logsAfterDays: 3650 });
    expect(container.textContent).not.toContain("Saved");
    cleanup("desk", { logsAfterDays: 3650 });
    expect(part("desk").textContent).toContain("Saved");
    type("desk", "1", 1);
    await press("desk", label);
    expect(mocks.updateSettings.mock.calls.slice(1)).toEqual([
      [{ environmentId: "desk", input: { patch: { storageCleanup: { logsAfterDays: null } } } }],
    ]);
  });

  it("never confirms a lost reply and never sends an age from a cancelled draft", async () => {
    cleanup("desk");
    await press("desk", "CleanupOff");
    await press("desk", "Advanced");
    const label = "Delete settled worktrees on sample-desk";
    await press("desk", label);
    await press("desk", label);
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    await press("desk", label);
    type("desk", "0", 1);
    mocks.updateSettings.mockResolvedValue(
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
    );
    await act(async () =>
      part("desk").querySelector<HTMLButtonElement>(`[aria-label="Save ${label}"]`)!.click(),
    );
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    const question = mocks.confirm.mock.calls[0]![0];
    expect(question.title).toContain(label);
    expect(question.title).toContain("0 days");
    await act(async () => question.onConfirm());
    expect(mocks.updateSettings.mock.calls).toEqual([
      [
        {
          environmentId: "desk",
          input: { patch: { storageCleanup: { worktreeSettledAfterDays: 0 } } },
        },
      ],
    ]);
    cleanup("desk", { worktreeSettledAfterDays: 0 });
    expect(part("desk").textContent).toContain("No answer");
    expect(part("desk").textContent).not.toContain("Saved");
  });

  it("asks before activating a worktree age, but not when editing an active one", async () => {
    cleanup("desk", { worktreeKeepWhen: "tracked-changes" });
    await press("desk", "CleanupOff");
    const label = "Delete inactive worktrees on sample-desk";
    const save = () =>
      act(async () =>
        part("desk").querySelector<HTMLButtonElement>(`[aria-label="Save ${label}"]`)!.click(),
      );
    await press("desk", label);
    type("desk", "1", 1);
    await save();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    const question = mocks.confirm.mock.calls[0]![0];
    expect(question.title).toContain("1 day");
    expect(question.message).toContain("untracked and ignored files");
    question.onCancel!();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    cleanup("desk", { worktreeAfterDays: 30 });
    expect(field("desk", 1)!.value).toBe("1");
    await save();
    expect(mocks.confirm).toHaveBeenCalledOnce();
    expect(mocks.updateSettings.mock.calls).toEqual([
      [{ environmentId: "desk", input: { patch: { storageCleanup: { worktreeAfterDays: 1 } } } }],
    ]);
  });

  it("drops the suggested age when another client starts cleanup", async () => {
    cleanup("desk");
    await press("desk", "CleanupOff");
    await press("desk", "Delete inactive worktrees on sample-desk");
    expect(field("desk", 1)!.value).toBe("8");
    cleanup("desk", { worktreeAfterDays: 30 });
    expect(field("desk", 1)!.value).toBe("30");
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it.each(["custom", "off"])("keeps computer overrides read only in %s mode", async (mode) => {
    cleanup("desk");
    change("desk", ({ serverConfig }) => ({
      serverConfig: {
        ...serverConfig,
        settings: {
          ...serverConfig.settings,
          worktreeCleanup:
            mode === "off"
              ? { mode }
              : {
                  mode,
                  rules: { ...DEFAULT_SERVER_SETTINGS.storageCleanup, worktreeAfterDays: 30 },
                },
        },
      },
    }));
    await press("desk", mode === "off" ? "CleanupOff" : "Cleanup1 on");
    await press("desk", "Advanced");
    expect(button("desk", "Delete merged worktrees on sample-desk").disabled).toBe(true);
    expect(button("desk", "Delete inactive worktrees on sample-desk").disabled).toBe(true);
    expect(button("desk", "Edited tracked files").disabled).toBe(true);
    expect(part("desk").textContent).toContain("Change them on the web.");
    expect(button("desk", "Delete old rotated logs on sample-desk").disabled).toBe(false);
    expect(field("desk", 1)).toBeUndefined();
  });

  it("shows the project note only for a visible computer with a project rule", () => {
    cleanup("desk");
    const note = "Projects can have their own worktree cleanup rules on the web.";
    expect(container.textContent).not.toContain(note);
    change("desk", ({ serverConfig }) => ({
      serverConfig: {
        ...serverConfig,
        settings: {
          ...serverConfig.settings,
          projectSettingsOverrides: { sample: { worktreeCleanup: { mode: "off" } } },
        },
      },
    }));
    expect(container.textContent).toContain(note);
    mocks.selectedIds = new Set(["laptop"]);
    render();
    expect(container.textContent).not.toContain(note);
  });

  it("hides unsupported choices and saves file protection without enabling a cleanup", async () => {
    cleanup("desk", {}, [], false);
    await press("desk", "CleanupOff");
    expect(button("desk", "Advanced")).toBeUndefined();
    expect(button("desk", "Delete merged worktrees on sample-desk")).toBeUndefined();
    expect(part("desk").textContent).toContain("Update");
    expect(part("desk").textContent).not.toContain("Delete settled worktrees");
    expect(button("desk", "Any local files")).toBeUndefined();
    cleanup("desk");
    await press("desk", "Advanced");
    await press("desk", "Any local files");
    expect(mocks.updateSettings.mock.calls).toEqual([
      [
        {
          environmentId: "desk",
          input: { patch: { storageCleanup: { worktreeKeepWhen: "any-local-files" } } },
        },
      ],
    ]);
  });

  it.each([
    ["Delete worktrees with deleted threads", "worktreeOnDelete"],
    ["Delete merged worktrees", "worktreeOnMerge"],
    ["Delete unchanged worktrees", "worktreeUnchanged"],
  ])("requires one confirmation for %s, even after repeated taps", async (title, key) => {
    cleanup("desk");
    const label = title + " on sample-desk";
    expect(button("desk", label)).toBeUndefined();
    await press("desk", "CleanupOff");
    await press("desk", "Advanced");
    await press("desk", label);
    await press("desk", label);
    expect(mocks.confirm).toHaveBeenCalledOnce();
    const first = mocks.confirm.mock.calls[0]![0];
    expect(first).toMatchObject({ title: label, confirmText: "Turn on", destructive: true });
    expect(first.message).toContain("ignored files, including .env");
    first.onCancel!();
    first.onConfirm();
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    await press("desk", label);
    const second = mocks.confirm.mock.calls[1]![0];
    await act(async () => {
      second.onConfirm();
      second.onConfirm();
    });
    expect(mocks.updateSettings.mock.calls).toEqual([
      [{ environmentId: "desk", input: { patch: { storageCleanup: { [key]: true } } } }],
    ]);
    cleanup("desk", { [key]: true });
    await press("desk", label);
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.updateSettings.mock.calls[1]).toEqual([
      { environmentId: "desk", input: { patch: { storageCleanup: { [key]: false } } } },
    ]);
  });

  it("asks only before weakening protection for active worktree rules", async () => {
    cleanup("desk", { logsAfterDays: 10 });
    await press("desk", "Cleanup1 on");
    await press("desk", "Advanced");
    await press("desk", "Edited tracked files");
    expect(mocks.confirm).not.toHaveBeenCalled();
    cleanup("desk", { worktreeSettledAfterDays: 0, worktreeKeepWhen: "tracked-changes" });
    await press("desk", "Any local files");
    expect(mocks.confirm).not.toHaveBeenCalled();
    cleanup("desk", { worktreeKeepWhen: "any-local-files" });
    await press("desk", "Uncommitted changes");
    mocks.confirm.mock.calls[0]![0].onCancel!();
    await press("desk", "Edited tracked files");
    mocks.confirm.mock.calls[1]![0].onCancel!();
    cleanup("desk", { worktreeKeepWhen: "uncommitted-changes" });
    await press("desk", "Edited tracked files");
    const question = mocks.confirm.mock.calls[2]![0];
    expect(question.message).toContain("untracked and ignored files");
    expect(mocks.updateSettings).toHaveBeenCalledTimes(2);
    await act(async () => question.onConfirm());
    expect(mocks.updateSettings.mock.calls[2]).toEqual([
      {
        environmentId: "desk",
        input: { patch: { storageCleanup: { worktreeKeepWhen: "tracked-changes" } } },
      },
    ]);
  });

  it("drops an answer when the warning changes or the computer leaves the page", async () => {
    cleanup("desk");
    await press("desk", "CleanupOff");
    const title = "Delete merged worktrees on sample-desk";
    await press("desk", title);
    cleanup("desk", { worktreeKeepWhen: "tracked-changes" });
    await act(async () => mocks.confirm.mock.calls[0]![0].onConfirm());
    expect(part("desk").textContent).toContain("File protection changed");
    await press("desk", title);
    mocks.selectedIds = new Set(["laptop"]);
    render();
    await act(async () => mocks.confirm.mock.calls[1]![0].onConfirm());
    expect(mocks.updateSettings).not.toHaveBeenCalled();
  });

  it("respects policy, connection and access independently for each computer", async () => {
    const merge = "Delete merged worktrees on sample-desk";
    const logs = "Delete old rotated logs on sample-desk";
    cleanup("desk", {}, ["worktreeCleanup"]);
    await press("desk", "CleanupOff");
    expect(button("desk", merge).disabled).toBe(true);
    expect(part("desk").textContent).toContain("Managed by Sample.");
    expect(button("desk", logs).disabled).toBe(false);
    cleanup("desk", { logsAfterDays: 30 }, ["storageCleanup.logsAfterDays"]);
    expect(part("desk").textContent).toContain("30 days. Managed by Sample.");
    expect(field("desk", 1)).toBeUndefined();
    expect(button("desk", logs).disabled).toBe(true);
    await press("desk", merge);
    connection("desk", "offline");
    await act(async () => mocks.confirm.mock.calls[0]![0].onConfirm());
    expect(mocks.updateSettings).not.toHaveBeenCalled();
    expect(button("desk", merge).disabled).toBe(true);
    connection("desk", "connected");
    expect(button("desk", merge).disabled).toBe(true);
    mocks.readOnly.add("desk");
    cleanup("desk");
    expect(button("desk", logs).disabled).toBe(true);
  });

  it("saves to the computer of the field and says Saved only after it shows the folder", async () => {
    expect(button("laptop", "Save").disabled).toBe(true);
    type("laptop", " E:\\worktrees ");
    await press("laptop", "Save");
    expect(mocks.updateSettings.mock.calls).toEqual([
      [{ environmentId: "laptop", input: { patch: { worktreesDirectory: "E:\\worktrees" } } }],
    ]);
    expect(field("desk")!.value).toBe("/old/desk");
    expect(container.textContent).not.toContain("Saved");
    shows("laptop", "E:\\worktrees");
    expect(part("laptop").textContent).toContain("Saved");
    expect(part("desk").textContent).not.toContain("Saved");
    expect(button("laptop", "Save").disabled).toBe(true);
  });

  it("clears a refused text without a write when nothing is saved", async () => {
    shows("desk", "");
    expect(button("desk", "Reset to default").disabled).toBe(true);
    const error = new ServerSettingsError({
      settingsPath: "settings.json",
      operation: "use-worktrees-directory",
    });
    mocks.updateSettings.mockResolvedValue(AsyncResult.failure(Cause.fail(error)));
    type("desk", "relative");
    await press("desk", "Save");
    expect(part("desk").textContent).toContain(error.message);
    expect(field("desk")!.value).toBe("relative");
    await press("desk", "Reset to default");
    expect(field("desk")!.value).toBe("");
    expect(part("desk").textContent).not.toContain(error.message);
    expect(mocks.updateSettings).toHaveBeenCalledOnce();
  });

  it("keeps the old folder marked until the settings of the new session arrive", () => {
    type("desk", "/typed");
    connection("desk", "reconnecting");
    expect(part("desk").textContent).toContain("Not connected to sample-desk");
    mocks.first.set("desk", "/new/desk");
    connection("desk", "connected");
    expect(part("desk").textContent).not.toContain("Not connected");
    expect(part("desk").textContent).toContain(
      "Last known folder, possibly out of date: /old/desk",
    );
    expect(field("desk")!.disabled).toBe(true);
    expect(button("desk", "Save")).toBeUndefined();
    shows("desk", "/new/desk");
    expect(part("desk").textContent).toContain("Current folder: /new/desk");
    expect(field("desk")!.value).toBe("/typed");
    expect(field("desk")!.disabled).toBe(false);

    connection("laptop", "offline");
    mocks.first.set("laptop", "D:\\laptop");
    connection("laptop", "connected");
    expect(field("laptop")!.disabled).toBe(false);
  });

  it("does not call a connected computer without settings not connected", () => {
    change("desk", () => ({ serverConfig: null }));
    expect(part("desk").textContent).toContain("Loading the settings of sample-desk");
    expect(part("desk").textContent).not.toContain("Not connected");
  });

  it("turns off the controls of a computer that the person cannot change", () => {
    mocks.readOnly = new Set(["desk"]);
    change("desk", () => ({}));
    expect(field("desk")!.value).toBe("/old/desk");
    expect(field("desk")!.disabled).toBe(true);
    expect(button("desk", "Reset to default").disabled).toBe(true);
    expect(part("desk").textContent).toContain("cannot change settings on sample-desk");
    expect(field("laptop")!.disabled).toBe(false);
  });
});
