import {
  AuthAccessWriteScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ServerConfig,
} from "@deva/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentAccess } from "./EnvironmentAccess";

const { children, mocks } = vi.hoisted(() => ({
  children: ({ children }: { children: ReactNode }) => children,
  mocks: { allowed: true, scope: true, update: vi.fn() },
}));
/* oxlint-disable deva/no-mock-soup-in-tests -- The native views and live connection need substitutes in jsdom. The confirmation and settings writer stay real. */
vi.mock("react-native", () => ({ View: children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: children }));
vi.mock("../../components/ui/AppText", () => ({ AppText: children }));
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
  useEnvironmentScope: (_id: string, scope: string) =>
    mocks.scope && scope === AuthAccessWriteScope,
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: { permissionAtom: () => "allowed" } },
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (key: string) => (key === "initial" ? null : mocks.allowed),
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
  mocks.allowed = true;
  mocks.scope = true;
  mocks.update.mockReset().mockResolvedValue(AsyncResult.success({}));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
function show({
  approval = true,
  tunnel = false,
  supported = true,
  connected = true,
  lock = "",
  deny = false,
} = {}) {
  const config = {
    environment: { serverVersion: "0.56.0", capabilities: { previewTunnelSetting: supported } },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      requireConnectDeviceApproval: approval,
      enablePreviewTunnel: tunnel,
    },
    managedPolicy: {
      organization: "Office",
      lockedSettings: lock ? [lock] : [],
      limits: deny ? { previewTunnel: false } : {},
    },
  } as unknown as ServerConfig;
  return act(async () =>
    root.render(
      <EnvironmentAccess environmentId={id} label="Office" config={config} connected={connected} />,
    ),
  );
}
const approval = "Require approval for new Deva Connect devices";
const tunnel = "Allow the preview tunnel";
function button(label: string) {
  const found = [...node.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(label);
  return found;
}
const press = (label: string) => act(async () => button(label).click());

it.each([
  [approval, "Stop requiring approval", { requireConnectDeviceApproval: false }],
  [tunnel, "Allow tunnel", { enablePreviewTunnel: true }],
] as const)("requires separate consent before relaxing %s", async (label, confirm, patch) => {
  await show();
  await press(label);
  expect(node.textContent).toContain("Office");
  await press("Cancel");
  expect(mocks.update).not.toHaveBeenCalled();
  await press(label);
  await press(confirm);
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith({ environmentId: id, input: { patch } });
  expect(node.textContent).not.toContain("Saved");
  await show({ approval: false, tunnel: true });
  expect(node.textContent).toContain("Saved");
});
it("withdraws confirmation on disconnect, lock or loss of access", async () => {
  await show();
  await press(approval);
  await show({ connected: false });
  await show();
  expect(node.textContent).not.toContain("Stop requiring approval");
  await press(tunnel);
  await show({ lock: "enablePreviewTunnel" });
  expect(node.textContent).toContain("Managed by Office");
  expect(node.textContent).not.toContain("Allow tunnel");
  await show();
  await press(approval);
  mocks.scope = false;
  await show();
  expect(node.textContent).not.toContain("Stop requiring approval");
  expect(button(approval).disabled).toBe(true);
  mocks.scope = true;
  mocks.allowed = false;
  await show();
  expect(button(tunnel).disabled).toBe(true);
  expect(mocks.update).not.toHaveBeenCalled();
});
it("honors the tunnel capability and shows a policy denial even when the raw value is on", async () => {
  await show({ supported: false });
  expect(button(tunnel).disabled).toBe(true);
  await show({ deny: true, tunnel: true });
  expect(button(tunnel).getAttribute("aria-checked")).toBe("false");
  expect(button(tunnel).disabled).toBe(true);
  expect(node.textContent).toContain("Office");
});
it("can close access without a second tap and reports a lost reply honestly", async () => {
  mocks.update.mockResolvedValue(AsyncResult.failure(Cause.interrupt()));
  await show({ approval: false, tunnel: true });
  await press(tunnel);
  await press(approval);
  expect(mocks.update.mock.calls).toEqual([
    [{ environmentId: id, input: { patch: { enablePreviewTunnel: false } } }],
    [{ environmentId: id, input: { patch: { requireConnectDeviceApproval: true } } }],
  ]);
  await show();
  expect(node.textContent).toContain("No reply");
  expect(node.textContent).not.toContain("Saved");
});
