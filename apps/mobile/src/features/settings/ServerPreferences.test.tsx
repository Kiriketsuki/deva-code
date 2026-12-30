import { AuthSettingsWriteScope, DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@deva/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ServerPreferences } from "./ServerPreferences";

const { children, mocks } = vi.hoisted(() => ({
  children: ({ children }: { children: ReactNode }) => children,
  mocks: { connected: true, locked: false, allowed: true, scope: true, update: vi.fn() },
}));
/* oxlint-disable deva/no-mock-soup-in-tests -- The native views and live connection need substitutes in jsdom. The confirmation and settings writer stay real. */
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId: id,
        label: "Office",
        connection: { phase: mocks.connected ? "connected" : "disconnected" },
      },
    ],
  }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({ selectedIds: null, selectedProjectKey: null }),
}));
vi.mock("react-native", () => ({ View: children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: children,
  AppTextInput: (props: {
    value: string;
    editable: boolean;
    onChangeText: (s: string) => void;
  }) => (
    <input
      value={props.value}
      disabled={!props.editable}
      onChange={(e) => props.onChangeText(e.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("./components/SettingsSwitchRow", () => ({
  SettingsSwitchRow: (props: {
    label: string;
    value: boolean;
    disabled: boolean;
    onValueChange: (v: boolean) => void;
  }) => (
    <button
      disabled={props.disabled}
      aria-checked={props.value}
      onClick={() => props.onValueChange(!props.value)}
    >
      {props.label}
    </button>
  ),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { initialConfigValueAtom: () => "initial" },
  useEnvironmentsWithScope: (_targets: unknown, scope: string) =>
    new Set(mocks.scope && scope === AuthSettingsWriteScope ? [id] : []),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => "config",
    updateSettings: { permissionAtom: () => "allowed" },
  },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (key: string) =>
    key === "initial"
      ? null
      : key === "config"
        ? {
            environment: { serverVersion: "0.56.0" },
            settings: DEFAULT_SERVER_SETTINGS,
            managedPolicy: {
              organization: "Office",
              lockedSettings: mocks.locked ? ["mcpGatewayEnabled"] : [],
            },
          }
        : mocks.allowed,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));
/* oxlint-enable deva/no-mock-soup-in-tests */

let node: HTMLElement;
let root: Root;
const id = EnvironmentId.make("office");
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  node = document.createElement("div");
  root = createRoot(node);
  mocks.connected = true;
  mocks.locked = false;
  mocks.allowed = true;
  mocks.scope = true;
  mocks.update.mockReset().mockResolvedValue(AsyncResult.success({}));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

const press = (label: string) =>
  act(async () => {
    const b = [...node.querySelectorAll("button")].find((b) => b.textContent === label);
    if (!b) throw new Error(label);
    b.click();
  });
it("withdraws gateway confirmation if policy changes before consent", async () => {
  const show = () => act(async () => root.render(<ServerPreferences field="mcpGatewayEnabled" />));
  await show();
  await press("Office");
  expect(node.textContent).toContain("Turn on");
  mocks.locked = true;
  await show();
  expect(node.textContent).not.toContain("Turn on");
  expect(node.textContent).toContain("Managed by Office");
  expect(mocks.update).not.toHaveBeenCalled();
  mocks.locked = false;
  await show();
  await press("Office");
  await press("Turn on");
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    environmentId: id,
    input: { patch: { mcpGatewayEnabled: true } },
  });
  expect(node.textContent).not.toContain("Saved");
});
it("keeps the typed project folder when the computer disconnects during a save", async () => {
  const show = () =>
    act(async () => root.render(<ServerPreferences field="addProjectBaseDirectory" />));
  mocks.update.mockResolvedValue(AsyncResult.failure(Cause.interrupt()));
  await show();
  const input = node.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "app");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Save");
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({
    environmentId: id,
    input: { patch: { addProjectBaseDirectory: "app" } },
  });
  expect(node.textContent).toContain("No answer");
  mocks.connected = false;
  await show();
  expect(input.value).toBe("app");
  expect(input.disabled).toBe(true);
  expect(node.textContent).not.toContain("Saved");
});
