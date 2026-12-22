import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type ManagedPolicySummary,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceMutation,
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
    providers: new Map<string, unknown[]>(),
    mutate: null as unknown,
  },
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The editor, the shared draft rules and the save command input stay real. */
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: Children,
  ScrollView: Children,
  Pressable: Children,
  TextInput: () => null,
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("react-native-keyboard-controller", () => ({ KeyboardAvoidingView: Children }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@effect/atom-react", async () => {
  const { createContext } = await import("react");
  return {
    RegistryContext: createContext({ get: () => null }),
    useAtomValue: () => mocks.providers,
  };
});
vi.mock("../../state/presentation", () => ({ environmentPresentations: {} }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({}) }));
vi.mock("../../state/server", () => ({ serverEnvironment: { configValueAtom: () => null } }));
vi.mock("../../state/session", () => ({
  useEnvironmentsWithScope: () => new Set(mocks.readOnly ? [] : ["env"]),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.mutate }));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({ selectedTargets: mocks.targets }),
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
  ListRowLayout: ({ label, description }: { label: string; description?: string }) =>
    `${label} ${description}`,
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
vi.mock("../../components/ui/ControlPill", () => ({ ControlPill: ButtonStub }));
vi.mock("../../components/ui/ListActionRow", () => ({ ListActionRow: ButtonStub }));
vi.mock("../../components/ui/RowPressable", () => ({ RowPressable: ButtonStub }));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    accessibilityLabel: string;
    disabled: boolean;
    value: boolean;
    onValueChange: () => void;
  }) => (
    <button
      role="switch"
      aria-label={props.accessibilityLabel}
      aria-checked={props.value}
      disabled={props.disabled}
      onClick={props.onValueChange}
    />
  ),
}));

interface InputMock {
  readonly accessibilityLabel: string;
  readonly value: string;
  readonly editable: boolean;
  readonly secret?: boolean;
  readonly onChangeText: (value: string) => void;
}
function InputStub(props: InputMock) {
  return (
    <input
      type={props.secret ? "password" : "text"}
      aria-label={props.accessibilityLabel}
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
vi.mock("../../components/ui/SecretTextInput", () => ({ SecretTextInput: InputStub }));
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
) {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      claude_proxy: { driver: "claudeAgent", displayName: "Proxy", config, environment },
      opencode_off: { driver: "opencode", displayName: "Open off", enabled: false },
    },
  } as unknown as ServerSettings;
  mocks.targets = [
    {
      environmentId: EnvironmentId.make("env"),
      label: "Laptop",
      serverConfig: { settings, managedPolicy },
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
  mocks.readOnly = false;
  mocks.mutate = vi.fn<Mutate>(async () => AsyncResult.success({}));
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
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

it("keeps the draft and shows the server error without the typed secret", async () => {
  configure([savedSecret]);
  mocks.mutate = vi.fn<Mutate>(async () =>
    AsyncResult.failure(Cause.fail(new Error(`The server refused ${TYPED}.`))),
  );
  await show();
  await press("Environment variables of Proxy");
  await type("Value of environment variable FAKE_TOKEN", TYPED);
  await press("Save");
  expect(element.querySelector("[role=alert]")?.textContent).toContain("The server refused ");
  expect(element.innerHTML.replace(/<input[^>]*>/g, "")).not.toContain(TYPED);
  expect(labelled<HTMLInputElement>("Value of environment variable FAKE_TOKEN").value).toBe(TYPED);
});

it("lists the variables of a read-only connection with no edit control", async () => {
  mocks.readOnly = true;
  configure([savedSecret, { name: "OPEN", value: "shown", sensitive: false }]);
  await show();
  await press("Environment variables of Proxy");
  expect(element.textContent).toContain("Limited permissions");
  expect(element.textContent).toContain("FAKE_TOKENSensitive value saved");
  expect(element.textContent).toContain("OPENshown");
  expect(element.querySelector("input, [role=switch], [aria-label='Add variable']")).toBeNull();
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
