import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ManagedPolicySummary,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceMutation,
  ServerSettingsError,
  type ServerProvider,
  type ServerSettings,
} from "@deva/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type Mutate = (request: {
  readonly input: { readonly providerInstanceMutation: ProviderInstanceMutation };
}) => Promise<AsyncResult.AsyncResult<unknown, Error>>;

const { Children, mocks } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => children,
  mocks: {
    targets: [] as unknown[],
    readOnly: false,
    allowed: true,
    providers: new Map<string, unknown[]>(),
    mutate: null as unknown,
    config: null as unknown,
    listeners: new Set<() => void>(),
  },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The editor, the shared draft rules and the save command input stay real. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
  ScrollView: Children,
  Pressable: ButtonStub,
  TextInput: () => null,
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", async () => {
  const { createContext, useSyncExternalStore } = await import("react");
  return {
    RegistryContext: createContext({ get: () => null }),
    useAtomValue: (atom: unknown) => {
      const currentConfig = useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => mocks.listeners.delete(listener);
        },
        () => mocks.config,
      );
      return atom === "config"
        ? currentConfig
        : atom === "settings"
          ? mocks.allowed
          : atom === "initial"
            ? null
            : mocks.providers;
    },
  };
});
vi.mock("../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({}) }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    configValueAtom: () => "config",
    listTextGeneratorModels: { permissionAtom: () => "settings" },
    updateSettings: { permissionAtom: () => "settings" },
  },
}));
vi.mock("../../state/session", () => ({
  environmentSession: { initialConfigValueAtom: () => "initial" },
  useEnvironmentsWithScope: () => new Set(mocks.readOnly ? [] : ["env"]),
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => (request: never) => (mocks.mutate as (request: never) => unknown)(request),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({ environments: mocks.targets }),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({ selectedTargets: mocks.targets, selectedIds: null }),
}));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => null,
}));
vi.mock("./components/SettingsScreen", () => ({ SettingsScreen: Children }));
vi.mock("./components/SettingsSection", () => ({ SettingsSection: Children }));
vi.mock("./ClaudeAccounts", () => ({ AddClaudeAccount: () => null, ClaudeAccount: () => null }));
vi.mock("./DeepSeekHarnessAccount", () => ({ DeepSeekHarnessAccount: () => null }));
vi.mock("../../components/ProviderIcon", () => ({ ProviderIcon: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    accessory,
  }: {
    label: string;
    description?: string;
    accessory?: ReactNode;
  }) => (
    <>
      {`${label} ${description}`}
      {accessory}
    </>
  ),
}));

interface ButtonMock {
  readonly label?: string;
  readonly accessibilityLabel?: string;
  readonly disabled?: boolean;
  readonly children?: ReactNode;
  readonly onPress?: () => void;
}
function ButtonStub({ label, accessibilityLabel, disabled, children, onPress }: ButtonMock) {
  return (
    <button aria-label={accessibilityLabel ?? label} disabled={disabled} onClick={onPress}>
      {children ?? label}
    </button>
  );
}
vi.mock("../../components/ui/Button", () => ({ Button: ButtonStub }));
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: ButtonStub }));
vi.mock("../../components/ui/ListChoiceRow", () => ({ ListChoiceRow: ButtonStub }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: ButtonStub }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: ButtonStub }));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    accessibilityLabel: string;
    disabled: boolean;
    value: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      role="switch"
      aria-label={props.accessibilityLabel}
      aria-checked={props.value}
      disabled={props.disabled}
      onClick={() => props.onValueChange(!props.value)}
    />
  ),
}));

interface InputMock {
  readonly accessibilityLabel: string;
  readonly value: string;
  readonly editable: boolean;
  readonly secureTextEntry?: boolean;
  readonly autoComplete?: string;
  readonly onChangeText: (value: string) => void;
}
function InputStub(props: InputMock) {
  return (
    <input
      type={props.secureTextEntry ? "password" : "text"}
      aria-label={props.accessibilityLabel}
      autoComplete={props.autoComplete}
      value={props.value}
      disabled={!props.editable}
      onChange={(event) => props.onChangeText(event.target.value)}
    />
  );
}
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    accessibilityRole,
  }: {
    children: ReactNode;
    accessibilityRole?: string;
  }) => <span role={accessibilityRole}>{children}</span>,
  AppTextInput: InputStub,
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

const { SettingsProviderAccountsRouteScreen } =
  await import("./SettingsProviderAccountsRouteScreen");

const TYPED = "fake-typed-value";
const savedSecret = { name: "FAKE_TOKEN", value: "", sensitive: true, valueRedacted: true };
const config = { homePath: "~/.fake", apiKey: "\u2022\u2022\u2022\u2022\u2022\u2022" };
let element: HTMLElement;
let root: Root;

function configure(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  managedPolicy?: ManagedPolicySummary,
  driver = "claudeAgent",
  autoUpdateProviders = false,
) {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    autoUpdateProviders,
    providerInstances: {
      claude_proxy: { driver, displayName: "Proxy", config, environment },
      opencode_off: { driver: "opencode", displayName: "Open off", enabled: false },
    },
  } as unknown as ServerSettings;
  mocks.targets = [
    {
      environmentId: EnvironmentId.make("env"),
      label: "Laptop",
      connection: { phase: "connected" },
      serverConfig: {
        settings,
        managedPolicy,
        environment: { serverVersion: "0.56.0", platform: { os: "linux" } },
      },
    },
  ];
  mocks.providers = new Map([
    ["env", [{ instanceId: "codex", driver: "codex" } as unknown as ServerProvider]],
  ]);
}
const show = () => act(async () => root.render(<SettingsProviderAccountsRouteScreen key="s" />));
const labelled = <E extends HTMLElement>(label: string) => {
  const match = element.querySelector<E>(`[aria-label="${label}"]`);
  if (match === null) throw new Error(`Nothing is labelled ${label}`);
  return match;
};
const press = (label: string) => act(async () => labelled(label).click());
const type = (label: string, text: string) =>
  act(async () => {
    const input = labelled<HTMLInputElement>(label);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.config = null;
  mocks.allowed = true;
  mocks.readOnly = false;
  mocks.mutate = vi.fn<Mutate>(async () => AsyncResult.success({}));
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
  vi.unstubAllGlobals();
});

it("drops the generator form when the computer starts limiting provider drivers", async () => {
  configure([]);
  const current = {
    environment: { serverVersion: "0.56.0", capabilities: { textGeneratorUpdates: true } },
    settings: DEFAULT_SERVER_SETTINGS,
  };
  mocks.config = current;
  await show();
  await press("Text generators on Laptop");
  await press("Add generator");
  await type("API key", TYPED);
  mocks.config = {
    ...current,
    managedPolicy: {
      organization: "Office",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [] } },
    },
  };
  act(() => {
    for (const notify of mocks.listeners) notify();
  });
  expect(element.textContent).toContain("Managed by Office");
  expect(element.querySelector('[aria-label="Connect"]')).toBeNull();
  expect(element.querySelector('[aria-label="Add generator"]')).toBeNull();
  mocks.config = current;
  act(() => {
    for (const notify of mocks.listeners) notify();
  });
  await press("Add generator");
  expect(labelled<HTMLInputElement>("API key").value).toBe("");
  expect(mocks.mutate).not.toHaveBeenCalled();
});

it("offers generator key sources only when the computer enables secret providers", async () => {
  configure([]);
  const current = {
    environment: { serverVersion: "0.56.0", capabilities: { textGeneratorUpdates: true } },
    settings: { ...DEFAULT_SERVER_SETTINGS, secretProviders: { app: { label: "Office" } } },
    secretReferences: true,
  };
  mocks.config = { ...current, featureFlags: { secretProviders: false } };
  await show();
  await press("Text generators on Laptop");
  await press("Add generator");
  expect(element.querySelector('[aria-label="Office"]')).toBeNull();
  mocks.config = { ...current, featureFlags: { secretProviders: true } };
  act(() => {
    for (const notify of mocks.listeners) notify();
  });
  await press("Office");
  labelled("Secret reference");
});

it("confirms removal of the first generator and waits for the computer to drop it", async () => {
  configure([]);
  const environment = { serverVersion: "0.56.0", capabilities: { textGeneratorUpdates: true } };
  mocks.config = {
    environment,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerators: {
        app: {
          kind: "openaiCompatible",
          enabled: true,
          label: "Office",
          baseUrl: "https://app.invalid",
          apiKey: "",
        },
      },
    },
  };
  await show();
  await press("Text generators on Laptop");
  await press("Remove");
  expect(mocks.mutate).not.toHaveBeenCalled();
  await press("Remove");
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env",
    input: { patch: { textGenerators: { app: null } } },
  });
  expect(element.textContent).not.toContain("Saved");
  mocks.config = { environment, settings: DEFAULT_SERVER_SETTINGS };
  act(() => {
    for (const notify of mocks.listeners) notify();
  });
  expect(element.textContent).toContain("Saved");
});
it("does not confirm a replacement key when the reply omits the generator", async () => {
  configure([]);
  mocks.config = {
    environment: { serverVersion: "0.56.0", capabilities: { textGeneratorUpdates: true } },
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      textGenerators: {
        app: {
          kind: "openaiCompatible",
          enabled: true,
          label: "Office",
          baseUrl: "https://app.invalid",
          apiKey: config.apiKey,
        },
      },
    },
  };
  mocks.mutate = vi.fn().mockResolvedValue(AsyncResult.success(DEFAULT_SERVER_SETTINGS));
  await show();
  await press("Text generators on Laptop");
  await press("Edit");
  await type("API key", TYPED);
  await press("Connect");
  await press("Save");
  expect(mocks.mutate).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: {
      patch: { textGenerators: { app: { update: expect.objectContaining({ apiKey: TYPED }) } } },
    },
  });
  expect(element.textContent).toContain("Could not save");
  expect(element.textContent).not.toContain(TYPED);
  expect(element.textContent).not.toContain("Saved");
});
it("checks the new generator before saving and discards the check when its address changes", async () => {
  configure([]);
  mocks.config = {
    environment: { serverVersion: "0.56.0", capabilities: { textGeneratorUpdates: true } },
    settings: DEFAULT_SERVER_SETTINGS,
  };
  await show();
  await press("Text generators on Laptop");
  await press("Add generator");
  await press("Custom (OpenAI-compatible)");
  await type("Base URL", "https://app.invalid");
  await press("Connect");
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env",
    input: {
      id: "custom",
      config: {
        kind: "openaiCompatible",
        baseUrl: "https://app.invalid",
        enabled: true,
        apiKey: "",
      },
    },
  });
  await type("Base URL", "https://app.invalid/api");
  expect(element.querySelector('[aria-label="Save"]')).toBeNull();
  await press("Connect");
  await press("Save");
  expect(mocks.mutate).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: {
      patch: {
        textGenerators: {
          custom: {
            kind: "openaiCompatible",
            baseUrl: "https://app.invalid/api",
            enabled: true,
            apiKey: "",
          },
        },
      },
    },
  });
  expect(element.textContent).not.toContain("Saved");
});
it("saves the edited variables with the rest of the instance unchanged", async () => {
  configure([savedSecret, { name: "OLD", value: "1", sensitive: false }]);
  await show();
  expect(element.textContent).toContain("Open off No variables");
  expect(element.textContent).toContain("Codex No variables");
  await press("Environment variables of Proxy");
  expect(labelled<HTMLInputElement>("Environment variable name 1").disabled).toBe(true);
  expect(
    labelled<HTMLButtonElement>("Mark environment variable FAKE_TOKEN as sensitive").disabled,
  ).toBe(true);

  await press("Remove environment variable OLD");
  await press("Add variable");
  await type("Environment variable name 3", "NEW-NAME");
  await type("Value of environment variable NEW-NAME", TYPED);
  expect(labelled<HTMLInputElement>("Value of environment variable NEW-NAME").type).toBe(
    "password",
  );
  expect(labelled("Value of environment variable NEW-NAME").getAttribute("autocomplete")).toBe(
    "off",
  );
  expect(element.querySelector("[aria-label='Show secret']")).toBeNull();
  await press("Save");
  expect(mocks.mutate).not.toHaveBeenCalled();
  expect(element.querySelector("[role=alert]")?.textContent).toContain("Use only letters");

  await type("Environment variable name 3", "NEW_NAME");
  await press("Save");
  expect(mocks.mutate).toHaveBeenCalledWith({
    environmentId: "env",
    input: {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: "claude_proxy",
        instance: {
          driver: "claudeAgent",
          displayName: "Proxy",
          config,
          environment: [
            savedSecret,
            { name: "NEW_NAME", value: TYPED, sensitive: true, valueRedacted: false },
          ],
        },
      },
    },
  });
  expect(element.querySelector("input")).toBeNull();
  await press("Environment variables of Proxy");
  expect([...element.querySelectorAll("input")].map((input) => input.value)).not.toContain(TYPED);
});

const refuse = (error: Error) => {
  mocks.mutate = vi.fn<Mutate>(async () => AsyncResult.failure(Cause.fail(error)));
};

it("shows a refusal without the sent secret, also after the draft changes", async () => {
  configure([savedSecret]);
  refuse(new ServerSettingsError({ settingsPath: `C:/fake/${TYPED}`, operation: "write-file" }));
  await show();
  await press("Environment variables of Proxy");
  await type("Value of environment variable FAKE_TOKEN", TYPED);
  await press("Save");
  const alert = () => element.querySelector("[role=alert]")?.textContent;
  expect(alert()).toContain("Server settings write-file failed at C:/fake/");
  expect(labelled<HTMLInputElement>("Value of environment variable FAKE_TOKEN").value).toBe(TYPED);
  await type("Value of environment variable FAKE_TOKEN", "fake-other");
  expect(alert()).toContain("Server settings write-file failed at C:/fake/");
  expect(element.innerHTML).not.toContain(TYPED);

  refuse(new Error("Expected a string, got fake-other"));
  await press("Save");
  expect(alert()).toBe("Could not save the Proxy account.");
});

it("blocks the save on a conflict until the user loads the latest variables", async () => {
  configure([savedSecret]);
  await show();
  await press("Environment variables of Proxy");
  await type("Value of environment variable FAKE_TOKEN", TYPED);
  configure([{ name: "FAKE_TOKEN", value: "theirs", sensitive: false }]);
  await show();
  expect(element.querySelector("[role=alert]")?.textContent).toContain("FAKE_TOKEN");
  expect(labelled<HTMLInputElement>("Value of environment variable FAKE_TOKEN").type).toBe(
    "password",
  );
  expect(labelled<HTMLButtonElement>("Save").disabled).toBe(true);
  await press("Load the latest");
  expect(labelled<HTMLInputElement>("Value of environment variable FAKE_TOKEN").value).toBe(
    "theirs",
  );
});

it("drops the draft when another driver takes over the instance", async () => {
  configure([]);
  await show();
  await press("Environment variables of Proxy");
  await press("Add variable");
  await type("Value of environment variable 1", TYPED);
  configure([], undefined, "codex");
  await show();
  expect(element.querySelector("input")).toBeNull();
  await press("Environment variables of Proxy");
  expect(element.querySelector("input")).toBeNull();
});

it("lists a configured instance of a driver the policy blocks, not an unconfigured one", async () => {
  configure([], {
    organization: "Example Corp",
    lockedSettings: [],
    limits: { providers: { allowedDrivers: ["claudeAgent"] } },
  } as unknown as ManagedPolicySummary);
  await show();
  expect(element.textContent).toContain("Open off No variables");
  expect(element.textContent).not.toContain("Codex");
  await press("Environment variables of Open off");
  labelled("Add variable");
});

it.each([
  { driver: "claudeAgent", given: true, saved: "withheld", leaves: false },
  { driver: "acpRegistry", given: false, saved: "given", leaves: true },
])("switches the GitHub login of the project for $driver", async (row) => {
  configure([savedSecret], undefined, row.driver);
  await show();
  await press("Environment variables of Proxy");
  const label = "GitHub login of the project for Proxy";
  expect(labelled(label).getAttribute("aria-checked")).toBe(String(row.given));
  expect(element.textContent?.includes("The token leaves this machine")).toBe(row.leaves);
  expect(element.textContent).toContain("A change ends the running sessions of this provider.");
  await press(label);
  expect(mocks.mutate).toHaveBeenCalledWith({
    environmentId: "env",
    input: {
      patch: {},
      providerInstanceMutation: {
        operation: "upsert",
        instanceId: "claude_proxy",
        instance: {
          driver: row.driver,
          displayName: "Proxy",
          config,
          environment: [savedSecret],
          projectLogin: row.saved,
        },
      },
    },
  });
});

it("says when an older server drops the choice of the GitHub login", async () => {
  configure([]);
  mocks.mutate = vi.fn<Mutate>(async () =>
    AsyncResult.success({ providerInstances: { claude_proxy: { driver: "claudeAgent", config } } }),
  );
  await show();
  await press("Environment variables of Proxy");
  await press("GitHub login of the project for Proxy");
  expect(element.querySelector("[role=alert]")?.textContent).toContain(
    "This environment does not support this setting.",
  );
});

it("lists the variables of a read-only connection with no edit control", async () => {
  mocks.readOnly = true;
  configure([savedSecret, { name: "OPEN", value: "shown", sensitive: false }]);
  await show();
  await press("Environment variables of Proxy");
  expect(element.textContent).toContain("Limited permissions");
  expect(element.textContent).toContain("FAKE_TOKENSensitive value saved");
  expect(element.textContent).toContain("OPENshown");
  expect(element.querySelector("input, [aria-label='Add variable']")).toBeNull();
  expect([...element.querySelectorAll("[role=switch]")]).toEqual([labelled(updates)]);
  expect(labelled<HTMLButtonElement>(updates).disabled).toBe(true);
});

it("shows a variable the policy pins by name and reason only", async () => {
  configure([savedSecret, { name: "PINNED", value: "https://fake.invalid", sensitive: false }], {
    organization: "Example Corp",
    lockedSettings: [],
    limits: { providers: { lockedInstanceFields: { claudeAgent: ["environment.PINNED"] } } },
  } as ManagedPolicySummary);
  await show();
  await press("Environment variables of Proxy");
  expect(element.textContent).toContain("PINNEDManaged by Example Corp.");
  expect(element.innerHTML).not.toContain("fake.invalid");
  expect(element.querySelector("[aria-label='Remove environment variable PINNED']")).toBeNull();
  labelled("Remove environment variable FAKE_TOKEN");
});

const updates = "Automatically update provider CLIs on Laptop";
it("asks before installing and waits for the computer to show the change", async () => {
  configure([]);
  await show();
  await press(updates);
  await press("Cancel");
  expect(mocks.mutate).not.toHaveBeenCalled();
  await press(updates);
  await press("Turn on");
  expect(mocks.mutate).toHaveBeenCalledExactlyOnceWith({
    environmentId: "env",
    input: { patch: { autoUpdateProviders: true } },
  });
  expect(labelled(updates).getAttribute("aria-checked")).toBe("false");
  expect(element.textContent).not.toContain("Saved");
  configure([], undefined, "claudeAgent", true);
  await show();
  expect(element.textContent).toContain("Saved");
  await press(updates);
  expect(mocks.mutate).toHaveBeenLastCalledWith({
    environmentId: "env",
    input: { patch: { autoUpdateProviders: false } },
  });
});

it("does not claim success when the setting arrives before a refusal", async () => {
  configure([]);
  const reply = Promise.withResolvers<Awaited<ReturnType<Mutate>>>();
  mocks.mutate = vi.fn(() => reply.promise);
  await show();
  await press(updates);
  await press("Turn on");
  configure([], undefined, "claudeAgent", true);
  await show();
  expect(element.textContent).not.toContain("Saved");
  await act(async () => reply.resolve(AsyncResult.failure(Cause.fail(new Error("Refused")))));
  expect(element.textContent).not.toContain("Saved");
  expect(labelled<HTMLButtonElement>(updates).disabled).toBe(false);
});

it("withdraws confirmation when a policy or the connection blocks updates", async () => {
  configure([]);
  await show();
  await press(updates);
  configure([], {
    organization: "Office",
    lockedSettings: ["autoUpdateProviders"],
  } as unknown as ManagedPolicySummary);
  await show();
  expect(element.textContent).toContain("Managed by Office");
  expect(element.textContent).not.toContain("Turn on");
  configure([]);
  mocks.allowed = false;
  await show();
  expect(labelled<HTMLButtonElement>(updates).disabled).toBe(true);
  mocks.allowed = true;
  mocks.readOnly = true;
  await show();
  expect(labelled<HTMLButtonElement>(updates).disabled).toBe(true);
  expect(mocks.mutate).not.toHaveBeenCalled();
});

it("reports a matching setting without claiming success after an interruption", async () => {
  configure([]);
  mocks.mutate = vi.fn(async () => AsyncResult.failure(Cause.interrupt()));
  await show();
  await press(updates);
  await press("Turn on");
  configure([], undefined, "claudeAgent", true);
  await show();
  expect(element.textContent).not.toContain("Saved");
  expect(element.textContent).toContain("No reply");
});
