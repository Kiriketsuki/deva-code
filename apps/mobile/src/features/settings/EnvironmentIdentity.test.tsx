import {
  DEFAULT_SERVER_SETTINGS,
  ENVIRONMENT_MACHINE_KINDS,
  ENVIRONMENT_NAME_MAX_LENGTH,
  EnvironmentId,
  type ServerConfig,
  type EnvironmentMachineKind,
} from "@deva/contracts";
import { ServerSettingsError } from "@deva/contracts/settings";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { EnvironmentIdentity } from "./EnvironmentIdentity";
import { filterSettingsSections } from "./settings-search";

const { children, mocks } = vi.hoisted(() => ({
  children: ({ children }: { children?: ReactNode }) => children,
  mocks: { allowed: true, denied: false, first: null as ServerConfig | null, update: vi.fn() },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native controls and the live connection. The settings and edit state stay real. */
vi.mock("react-native", () => ({ View: children, Platform: { OS: "android" } }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (key: string) => (key === "first" ? mocks.first : mocks.allowed),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: { updateSettings: { permissionAtom: () => "allowed" } },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { initialConfigValueAtom: () => "first" },
  useEnvironmentScopeDenied: () => mocks.denied,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.update }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: children,
  AppTextInput: (p: {
    value: string;
    editable: boolean;
    placeholder: string;
    maxLength: number;
    onChangeText: (text: string) => void;
  }) => (
    <input
      value={p.value}
      disabled={!p.editable}
      placeholder={p.placeholder}
      maxLength={p.maxLength}
      onChange={(event) => p.onChangeText(event.target.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (p: { label: string; disabled: boolean; onPress: () => void }) => (
    <button disabled={p.disabled} onClick={p.onPress}>
      {p.label}
    </button>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: (p: { detail: string }) => <span>{p.detail}</span>,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (p: {
    children: ReactNode;
    actions: { id: string; title: string; state: string }[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {p.children}
      {p.actions.map((action) => (
        <button
          key={action.id}
          data-id={action.id}
          aria-pressed={action.state === "on"}
          onClick={() => p.onPressAction({ nativeEvent: { event: action.id } })}
        >
          {action.title}
        </button>
      ))}
    </div>
  ),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

const desk = EnvironmentId.make("desk");
function server(
  name = "",
  icon: EnvironmentMachineKind | null = null,
  locks: string[] = [],
  capabilities: Record<string, boolean> = { environmentName: true, environmentIcon: true },
) {
  return {
    environment: {
      environmentId: desk,
      label: name || "sample-desk",
      platform: { machine: "desktop" },
      capabilities,
    },
    settings: { ...DEFAULT_SERVER_SETTINGS, environmentName: name, environmentIcon: icon },
    managedPolicy: { organization: "Sample", lockedSettings: locks },
  } as unknown as ServerConfig;
}

let root: Root;
let container: HTMLDivElement;
const show = (config: ServerConfig | null, connected = true) =>
  act(() =>
    root.render(<EnvironmentIdentity environmentId={desk} config={config} connected={connected} />),
  );
const input = () => container.querySelector("input")!;
const save = () => container.querySelector("button:not([data-id])") as HTMLButtonElement;
const pick = (id: string) => container.querySelector<HTMLButtonElement>(`[data-id="${id}"]`)!;
const type = (text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  root = createRoot(container);
  mocks.update.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  mocks.allowed = true;
  mocks.denied = false;
  mocks.first = null;
});
afterEach(() => act(() => root.unmount()));

describe("Computer name and icon", () => {
  it("waits for the reply even when the settings arrive first", async () => {
    const reply = Promise.withResolvers<AsyncResult.Success<void>>();
    mocks.update.mockReturnValue(reply.promise);
    show(server());
    type("Studio");
    await act(async () => save().click());
    show(server("Studio"));
    expect(container.textContent).not.toContain("Saved");
    expect(input().disabled).toBe(true);
    await act(async () => reply.resolve(AsyncResult.success(undefined)));
    expect(container.textContent).toContain("Saved");
    expect(input().disabled).toBe(false);
  });

  it("sends only the trimmed name and waits for the matching server settings", async () => {
    show(server("Desk", "laptop"));
    expect(input().placeholder).toBe("Machine name");
    expect(input().maxLength).toBe(ENVIRONMENT_NAME_MAX_LENGTH);
    type(" Desk ");
    expect(save().disabled).toBe(true);
    type("a".repeat(65));
    expect(save().disabled).toBe(true);
    type("  Studio  ");
    await act(async () => save().click());
    expect(mocks.update.mock.calls).toEqual([
      [{ environmentId: desk, input: { patch: { environmentName: "Studio" } } }],
    ]);
    expect(container.textContent).not.toContain("Saved");
    show(server("Other", "cloud"));
    expect(input().value).toBe("  Studio  ");
    expect(container.textContent).not.toContain("Saved");
    show(server("Studio", "cloud"));
    expect(input().value).toBe("Studio");
    expect(container.textContent).toContain("Saved");
  });

  it("restores the machine label on an empty name and follows later changes", async () => {
    show(server("Studio"));
    type("   ");
    await act(async () => save().click());
    expect(mocks.update.mock.calls[0]).toEqual([
      { environmentId: desk, input: { patch: { environmentName: "" } } },
    ]);
    show(server());
    expect(input().value).toBe("");
    expect(input().placeholder).toBe("sample-desk");
    expect(container.textContent).toContain("Saved");
    show(server("Office"));
    expect(input().value).toBe("Office");
    expect(container.textContent).not.toContain("Saved");
  });

  it("offers every machine kind, resets to detection and leaves the draft alone", async () => {
    show(server());
    expect(
      [...container.querySelectorAll("[data-id]")].map((n) => n.getAttribute("data-id")),
    ).toEqual(ENVIRONMENT_MACHINE_KINDS);
    expect(container.querySelector('[aria-pressed="true"]')).toBeNull();
    type("Draft");
    await act(async () => pick("cloud").click());
    expect(container.textContent).not.toContain("Saved");
    show(server("", "cloud"));
    expect(container.textContent).toContain("Saved");
    expect(pick("cloud").getAttribute("aria-pressed")).toBe("true");
    await act(async () => pick("desktop").click());
    expect(mocks.update.mock.calls).toEqual(
      ["cloud", null].map((environmentIcon) => [
        { environmentId: desk, input: { patch: { environmentIcon } } },
      ]),
    );
    expect(input().value).toBe("Draft");
  });

  it("keeps a draft through refusal, disconnection and stale settings on reconnect", async () => {
    const old = server();
    show(old);
    const error = new ServerSettingsError({
      operation: "write-file",
      settingsPath: "settings.json",
    });
    mocks.update.mockResolvedValue(AsyncResult.failure(Cause.fail(error)));
    type("Draft");
    await act(async () => save().click());
    expect(container.textContent).toContain(error.message);
    show(old, false);
    expect(input().disabled).toBe(true);
    expect(pick("cloud")).toBeNull();
    show(old);
    expect(save().disabled).toBe(true);
    mocks.first = old;
    show(old);
    expect(save().disabled).toBe(false);
    expect(input().value).toBe("Draft");
  });

  it("never reports success on a lost reply even when the name matches", async () => {
    show(server());
    type("Draft");
    mocks.update.mockResolvedValue(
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
    await act(async () => save().click());
    show(server("Draft"));
    expect(container.textContent).toContain("No answer");
    expect(container.textContent).not.toContain("Saved");
    expect(input().value).toBe("Draft");
  });

  it("checks policy and capability separately for each field and blocks missing permission", () => {
    show(server("", null, ["environmentName"]));
    expect(input().disabled).toBe(true);
    expect(container.textContent).toContain("Managed by Sample.");
    expect(pick("cloud")).not.toBeNull();
    show(server("", null, ["environmentIcon"]));
    expect(input().disabled).toBe(false);
    expect(pick("cloud")).toBeNull();
    show(server("", null, [], { environmentName: true }));
    expect(input().disabled).toBe(false);
    expect(pick("desktop")).toBeNull();
    show(server("", null, [], { environmentIcon: true }));
    expect(input()).toBeNull();
    expect(pick("desktop")).not.toBeNull();
    mocks.denied = true;
    show(server());
    expect(input().disabled).toBe(true);
    expect(pick("cloud")).toBeNull();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it.each(["name", "rename", "computer", "icon", "machine"])(
    "finds the environments page with %s",
    (query) => {
      expect(
        filterSettingsSections(
          [{ rows: [{ id: "SettingsEnvironments", label: "Environments" }] }],
          query,
        ),
      ).toHaveLength(1);
    },
  );
});
