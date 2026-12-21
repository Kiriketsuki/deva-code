import { EnvironmentId } from "@deva/contracts";
import * as Option from "effect/Option";
import { act, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import {
  initialWorkspaceTabsState,
  workspaceTabsReducer,
  type WorkspaceTabsAction,
} from "../layout/workspace/workspace-tabs-state";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    connectPress: vi.fn(),
    request: vi.fn(),
    refresh: vi.fn(),
    settings: vi.fn(),
    alert: vi.fn(),
    selectTab: vi.fn(),
    retry: vi.fn(),
    isFocused: true,
    active: true,
    cloud: false,
    ready: false,
    columns: false,
    history: true,
    data: "",
    permission: { granted: true, canAskAgain: true },
    stateChange: null as ((state: string) => void) | null,
    blur: null as (() => void) | null,
    linked: null as { environmentId: string; label: string; host: string | null } | null,
    computers: new Map<string, object>(),
    listeners: new Set<() => void>(),
    subscribe: (listener: () => void) => {
      harness.listeners.add(listener);
      return () => {
        harness.listeners.delete(listener);
      };
    },
    preparedRoute: "",
    navigation: {
      canGoBack: () => harness.history,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
      addListener: (_event: string, callback: () => void) => {
        harness.blur = callback;
        return () => {
          harness.blur = null;
        };
      },
    },
    leaveSettingsPage: vi.fn(),
    haptics: vi.fn(async () => {}),
  },
}));

vi.mock("react-native", () => ({
  View: Children,
  Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM },
  useWindowDimensions: () => ({ height: 800 }),
  Keyboard: { dismiss: vi.fn() },
  Linking: { openSettings: harness.settings },
  StyleSheet: { absoluteFill: {} },
  AppState: {
    addEventListener: (_event: string, callback: (state: string) => void) => {
      harness.stateChange = callback;
      return {
        remove: () => {
          harness.stateChange = null;
        },
      };
    },
  },
}));
vi.mock("../../lib/appState", () => ({
  isAppActive: () => harness.active,
  useAppActive: () => harness.active,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: (name: string) => ({ type: "REPLACE", payload: { name } }) },
  useIsFocused: () => harness.isFocused,
  useRoute: () => ({ name: "ConnectionsNew" }),
  useNavigation: () => harness.navigation,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: string) =>
    useSyncExternalStore(harness.subscribe, () =>
      atom === "linked" ? harness.linked : (harness.computers.get(atom) ?? null),
    ),
}));
vi.mock("./linkedEnvironmentPrefill", () => ({ linkedEnvironmentPrefillAtom: "linked" }));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: (id: string) => ({
    isReady: useSyncExternalStore(harness.subscribe, () => harness.ready),
    presentation: useSyncExternalStore(harness.subscribe, () => harness.computers.get(id) ?? null),
  }),
}));
vi.mock("../../state/session", () => ({
  usePreparedConnection: () => {
    const route = useSyncExternalStore(harness.subscribe, () => harness.preparedRoute);
    return route
      ? Option.some({
          target: { _tag: "BearerConnectionTarget", connectionId: route },
        })
      : Option.none();
  },
}));
vi.mock("./useRetryEnvironment", () => ({ useRetryEnvironment: () => harness.retry }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: (frame: { data: string }) => void }) => (
    <button aria-label="frame" onClick={() => onBarcodeScanned({ data: harness.data })} />
  ),
  useCameraPermissions: () => [harness.permission, harness.request, harness.refresh],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colorScheme: "dark" }),
}));
vi.mock("../../components/ui/ScreenScrollView", async () => ({
  ScreenScrollView: Children,
  ScreenScrollViewBottomInset: (await import("react")).createContext(0),
}));
vi.mock("../../components/ui/KeyboardSheetBody", () => ({
  KeyboardSheetBody: ({ children, toolbar }: { children: ReactNode; toolbar: ReactNode }) => (
    <>
      {children}
      {toolbar}
    </>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
    loading,
    icon,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    loading?: boolean;
    icon?: string;
  }) => (
    <button aria-label={label} data-icon={icon} disabled={disabled || loading} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/SegmentedControl", () => ({
  SegmentedControl: ({
    options,
    onSelect,
  }: {
    options: readonly { label: string; value: string }[];
    onSelect: (key: string) => void;
  }) =>
    options.map(({ label, value }) => (
      <button key={value} aria-label={label} onClick={() => onSelect(value)}>
        {label}
      </button>
    )),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
    onSubmitEditing,
    secureTextEntry,
    editable,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
    onSubmitEditing?: () => void;
    secureTextEntry?: boolean;
    editable?: boolean;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      type={secureTextEntry ? "password" : "text"}
      disabled={editable === false}
      onChange={(event) => onChangeText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing?.();
      }}
    />
  ),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
    title,
  }: {
    children?: ReactNode;
    title: string;
    actions?: readonly { accessibilityLabel: string; disabled?: boolean; onPress?: () => void }[];
  }) => (
    <>
      <h1>{title}</h1>
      {actions?.map((action) => (
        <button
          key={action.accessibilityLabel}
          aria-label={action.accessibilityLabel}
          disabled={action.disabled}
          onClick={action.onPress}
        />
      ))}
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => harness.columns,
}));
vi.mock("../layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ openWorkspaceTab: harness.selectTab }),
}));
vi.mock("../layout/workspace/WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => ({
    dispatch: (action: WorkspaceTabsAction) => {
      tabs = workspaceTabsReducer(tabs, action);
    },
  }),
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => harness.cloud }));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: "dev",
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteConnections: () => ({
    connectedEnvironments: [],
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

const id = EnvironmentId.make("test-desktop");
const host = "https://studio.example.invalid:3783";
const link = host + "/pair#token=one-time";
const manual = "Enter address and code";
const scan = "Scan QR code";
const review = "Review address";
type Params = ComponentProps<typeof ConnectionsNewRouteScreen>["route"]["params"];

let unmount: (() => void) | undefined;
let tabs = initialWorkspaceTabsState();
beforeEach(() => {
  tabs = initialWorkspaceTabsState("usage");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__DEV__", false);
  harness.isFocused = true;
  harness.active = true;
  harness.cloud = false;
  harness.ready = false;
  harness.columns = false;
  harness.history = true;
  harness.linked = null;
  harness.preparedRoute = "";
  harness.computers.clear();
  harness.permission = { granted: true, canAskAgain: true };
  harness.request.mockImplementation(async () => harness.permission);
  harness.refresh.mockImplementation(async () => harness.permission);
  harness.settings.mockResolvedValue(undefined);
  harness.retry.mockResolvedValue(undefined);
  harness.connectPress.mockResolvedValue({ ok: true, environmentId: id });
});
afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

function form(params?: Params) {
  const container = document.createElement("div");
  const root = createRoot(container);
  unmount = () => act(() => root.unmount());
  const showRoute = (next?: Params) =>
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params: next }} />));
  showRoute(params);
  const render = () => act(() => harness.listeners.forEach((listener) => listener()));
  const find = (label: string) =>
    container.querySelector<HTMLButtonElement>('button[aria-label="' + label + '"]');
  const button = (label: string) => {
    const match = find(label);
    if (!match) throw new Error("Missing button " + label);
    return match;
  };
  const tap = (label: string) => act(async () => button(label).click());
  const field = (label: string) =>
    container.querySelector<HTMLInputElement>('input[aria-label="' + label + '"]')!;
  const enter = (label: string, value: string) => {
    const input = field(label);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const reviewLink = async () => {
    await tap(manual);
    enter("Address", link);
    await tap(review);
  };
  return { container, render, find, button, tap, field, enter, reviewLink, showRoute };
}

function showComputer(phase: string, enabled = true, awaitingApproval = false) {
  harness.ready = true;
  harness.computers.set(id, {
    entry: {
      enabled,
      target: { _tag: "BearerConnectionTarget", label: "Studio", connectionId: "saved-route" },
      profile: Option.some({ _tag: "BearerConnectionProfile", httpBaseUrl: host + "/" }),
    },
    connection: { phase, error: null, awaitingApproval },
  });
}

it("opens app links without the address or code saved by an earlier scan", async () => {
  const view = form({ mode: "direct" });
  await view.tap(scan);
  harness.data = "https://earlier.example.invalid/pair#token=previous";
  await view.tap("frame");
  await view.tap("Edit");
  expect(view.field("Address").value).toBe("https://earlier.example.invalid");
  expect(view.field("Code").value).toBe("previous");

  const params = { mode: "direct", freshPairing: "1" };
  view.showRoute(params);
  expect(view.find("Connect")).toBeNull();
  await view.tap(manual);
  expect(view.field("Address").value).toBe("");
  expect(view.field("Code").value).toBe("");
  expect(view.button(review).disabled).toBe(true);
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it("keeps development prefill separate from fresh external pairing links", async () => {
  vi.stubGlobal("__DEV__", true);
  const view = form({ mode: "direct", pairingUrl: link });
  expect(view.field("Address").value).toBe(host);
  expect(view.field("Code").value).toBe("one-time");
  view.showRoute({ mode: "direct", freshPairing: "1", pairingUrl: link });
  await view.tap(manual);
  expect(view.field("Address").value).toBe("");
  expect(view.field("Code").value).toBe("");
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it("splits a pasted pairing link and preserves the code during address edits", async () => {
  const view = form();
  await view.tap(manual);
  view.enter("Code", "manual-code");
  view.enter("Address", "  http://100.82.53.91:3783/pair#token=test-pairing-code\n");
  expect(view.field("Address").value).toBe("http://100.82.53.91:3783");
  expect(view.field("Code").value).toBe("test-pairing-code");
  view.enter("Code", "replacement-code");
  for (const value of ["", "100.82.53.92:3783", "http://100.82.53.92:3783/"]) {
    view.enter("Address", value);
    expect(view.field("Address").value).toBe(value);
    expect(view.field("Code").value).toBe("replacement-code");
  }
});

it.each([
  "https://store.example.invalid/app",
  "Example text",
  "https://host.invalid/mcp",
  " ",
  "https://host.invalid/pair#token=%20",
  "file:///pair#token=test",
  "https://host.invalid/pair?host=https%3A%2F%2F%2F#token=test",
  "https://host.invalid/pair?host=void%40test.invalid#token=test",
  "https://user@host.invalid/pair#token=test",
  "t3code://threads?pairingUrl=https%3A%2F%2Fhost.invalid%2Fpair%23token%3Dtest",
  "t3nitro-dev://pair/other?pairingUrl=https%3A%2F%2Fhost.invalid%2Fpair%23token%3Dtest",
])("rejects an unrelated scan of %s without submitting", async (value) => {
  const view = form();
  await view.tap(scan);
  harness.data = value;
  await view.tap("frame");
  expect(view.find("frame")).toBeNull();
  expect(view.find("Connect")).toBeNull();
  expect(view.container.textContent).toContain("cannot pair");
  expect(view.container.textContent).toContain("Sharing & access");
  expect(view.find("Scan again")).not.toBeNull();
  await view.tap(manual);
  expect(view.field("Address").value).toBe("");
  expect(view.field("Code").value).toBe("");
  expect(view.button(review).disabled).toBe(true);
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it.each([
  "Example text",
  "https://store.example.invalid/app?token=DOWNLOAD",
  "https://store.example.invalid/mcp#token=OTHER",
  "https://host.invalid/pair?host=#token=test",
  "https://host.invalid/pair?host=%20#token=test",
  "https://host.invalid/pair?host=one.invalid&host=two.invalid#token=test",
  "t3code://pair?pairingUrl=https%3A%2F%2Fstore.invalid%2Fapp%3Ftoken%3Ddownload",
])("keeps the draft after scanning %s and accepts a deliberate rescan", async (value) => {
  const view = form();
  await view.tap(manual);
  view.enter("Address", "studio.example.invalid");
  view.enter("Code", "manual-code");
  await view.tap(scan);
  const frame = view.button("frame");
  act(() => {
    harness.data = value;
    frame.click();
    harness.data = "https://other.example.invalid/pair#token=second";
    frame.click();
  });
  expect(view.find("frame")).toBeNull();
  expect(harness.haptics).toHaveBeenCalledOnce();
  expect(view.find("Connect")).toBeNull();
  await view.tap(manual);
  expect(view.field("Address").value).toBe("studio.example.invalid");
  expect(view.field("Code").value).toBe("manual-code");
  await view.tap(scan);
  harness.data = value;
  await view.tap("frame");
  await view.tap("Scan again");
  harness.data = "https://phone.example.invalid:3783/pair#token=rescanned";
  await view.tap("frame");
  expect(view.find("frame")).toBeNull();
  expect(view.button("Connect").disabled).toBe(false);
  expect(view.container.textContent).not.toContain("rescanned");
  await view.tap("Edit");
  expect(view.field("Address").value).toBe("https://phone.example.invalid:3783");
  expect(view.field("Code").value).toBe("rescanned");
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it.each([
  "https://studio.example.invalid/pair?token=example",
  "https://studio.example.invalid/pair/#token=example",
  "https://ui.example.invalid/pair?host=https%3A%2F%2Fstudio.example.invalid%2F#token=example",
  "t3code://pair?pairingUrl=https%3A%2F%2Fstudio.example.invalid%2Fpair%23token%3Dexample",
  "devacode://pair?pairingUrl=https%3A%2F%2Fstudio.example.invalid%2Fpair%23token%3Dexample",
])("accepts %s for review before connecting", async (value) => {
  const view = form();
  await view.tap(scan);
  harness.data = value;
  await view.tap("frame");
  expect(view.container.textContent).toContain("https://studio.example.invalid");
  expect(view.button("Connect").disabled).toBe(false);
  expect(harness.alert).not.toHaveBeenCalled();
  await view.tap("Edit");
  expect(view.field("Address").value).toBe("https://studio.example.invalid");
  expect(view.field("Code").value).toBe("example");
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it("requires both manual fields for the keyboard and the checkmark", async () => {
  const view = form();
  await view.tap(manual);
  view.enter("Address", "192.0.2.14:3783");
  view.enter("Code", "  ");
  expect(view.button(review).disabled).toBe(true);
  act(() => {
    view.field("Code").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(view.find("Connect")).toBeNull();
  view.enter("Code", "example");
  expect(view.button(review).disabled).toBe(false);
  view.enter("Address", "Example text");
  expect(view.button(review).disabled).toBe(true);
  view.enter("Address", "192.0.2.14:3783");
  await view.tap(review);
  expect(harness.connectPress).not.toHaveBeenCalled();
  await view.tap("Connect");
  expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(
    "http://192.0.2.14:3783/#token=example",
    undefined,
  );
});

it("starts on trusted Wi-Fi and waits for an explicit camera request", async () => {
  const view = form({ pairingUrl: link, autoConnect: "1" });
  expect(view.container.textContent).toContain("Settings → Sharing & access → Connect my phone");
  expect(view.container.textContent).toContain("Restart and enable");
  expect(view.container.textContent).not.toContain(host);
  expect(view.find("frame")).toBeNull();
  expect(harness.request).not.toHaveBeenCalled();
  await view.tap("Can’t find Connect my phone?");
  expect(view.container.textContent).toContain("Authorized clients");
  await view.tap("Away from home");
  expect(view.container.textContent).toContain("Tailscale HTTPS");
  expect(view.container.textContent).toContain("Cloudflare Tunnel");
  expect(view.container.textContent).toContain("Self-hosted relay");
  expect(harness.connectPress).not.toHaveBeenCalled();
});

it("keeps cloud sign-in separate from direct pairing", async () => {
  harness.cloud = true;
  const view = form();
  expect(view.find("Sign in to Deva Connect")).not.toBeNull();
  await view.tap("Away from home");
  expect(view.container.textContent).not.toContain("Self-hosted relay");
  await view.tap(manual);
  expect(view.field("Address").value).toBe("");
  expect(harness.request).not.toHaveBeenCalled();
});

it("splits a pasted link, keeps the manual code during edits and reviews on Return", async () => {
  const view = form({ routeFor: id });
  await view.tap(manual);
  expect(view.button(review).disabled).toBe(true);
  expect(view.container.textContent).toContain("Copy link or Show link");
  view.enter("Code", "manual-code");
  view.enter("Address", "  " + link + "\n");
  expect(view.field("Address").value).toBe(host);
  expect(view.field("Code").value).toBe("one-time");
  expect(view.field("Code").type).toBe("password");
  view.enter("Code", "replacement-code");
  for (const value of ["", "192.0.2.14:3783", "http://192.0.2.14:3783/"]) {
    view.enter("Address", value);
    expect(view.field("Address").value).toBe(value);
    expect(view.field("Code").value).toBe("replacement-code");
  }
  act(() => {
    view.field("Code").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(view.container.textContent).toContain("http://192.0.2.14:3783");
  expect(view.container.textContent).not.toContain("replacement-code");
  expect(view.button("Connect").dataset.icon).toBe("checkmark");
  expect(harness.connectPress).not.toHaveBeenCalled();
  await view.tap("Edit");
  view.enter("Address", "https://store.invalid/app?token=other");
  expect(view.button(review).disabled).toBe(true);
  expect(view.field("Code").value).toBe("");
  view.enter("Address", link);
  await view.tap(review);
  await view.tap("Connect");
  expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(host + "/#token=one-time", id);
  expect(view.container.textContent).toContain("Route saved");
  showComputer("connected");
  harness.preparedRoute = "other-route";
  view.render();
  expect(view.container.textContent).not.toContain("This route is active");
  harness.preparedRoute = "saved-route";
  view.render();
  expect(view.container.textContent).toContain("This route is active");
  expect(view.find("Open threads")).toBeNull();
  await view.tap("Done");
  expect(harness.leaveSettingsPage).toHaveBeenCalledExactlyOnceWith(
    harness.navigation,
    false,
    "SettingsEnvironments",
  );
});

it.each([true, false])(
  "keeps manual entry after camera denial with canAskAgain=%s",
  async (canAskAgain) => {
    harness.permission = { granted: false, canAskAgain };
    const view = form();
    await view.tap(scan);
    expect(harness.request).toHaveBeenCalledOnce();
    expect(view.find("frame")).toBeNull();
    if (canAskAgain) {
      await view.tap("Scan again");
      expect(harness.request).toHaveBeenCalledTimes(2);
    } else {
      await view.tap("Open Settings");
      expect(harness.settings).toHaveBeenCalledOnce();
    }
    await view.tap(manual);
    view.enter("Address", link);
    expect(view.button(review).disabled).toBe(false);
    expect(harness.connectPress).not.toHaveBeenCalled();
  },
);

it("keeps the manual draft across unrelated scans and processes one frame at a time", async () => {
  const view = form();
  await view.tap(manual);
  view.enter("Address", "draft.invalid");
  view.enter("Code", "original");
  await view.tap(scan);
  const frame = view.button("frame");
  act(() => {
    harness.data = "https://store.example.invalid/app?token=DOWNLOAD";
    frame.click();
    harness.data = link;
    frame.click();
  });
  expect(view.find("frame")).toBeNull();
  expect(view.container.textContent).toContain("cannot pair");
  expect(view.container.textContent).toContain("download code");
  expect(harness.haptics).toHaveBeenCalledOnce();
  await view.tap(manual);
  expect(view.field("Address").value).toBe("draft.invalid");
  expect(view.field("Code").value).toBe("original");
  await view.tap(scan);
  await view.tap("frame");
  expect(view.container.textContent).toContain(host);
  expect(harness.connectPress).not.toHaveBeenCalled();
  await view.tap("Scan again");
  harness.data = "https://next.invalid/pair#token=updated";
  await view.tap("frame");
  expect(view.container.textContent).toContain("https://next.invalid");
  await view.tap("Connect");
  expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(
    "https://next.invalid/#token=updated",
    undefined,
  );
});

it.each(["blur", "background"])("leaves scanning paused after %s", async (event) => {
  const view = form();
  await view.tap(scan);
  act(() => {
    if (event === "blur") harness.blur?.();
    else harness.stateChange?.("background");
  });
  await act(async () => {
    harness.stateChange?.("active");
  });
  expect(harness.refresh).toHaveBeenCalledOnce();
  expect(view.find("frame")).toBeNull();
  await view.tap("Scan again");
  expect(view.find("frame")).not.toBeNull();
});

it.each(["blur", "background"])("ignores a late camera grant after %s", async (event) => {
  const gate = Promise.withResolvers<typeof harness.permission>();
  harness.request.mockReturnValueOnce(gate.promise);
  const view = form();
  await view.tap(scan);
  expect(view.container.textContent).toContain("Checking camera access");
  act(() => {
    if (event === "blur") harness.blur?.();
    else harness.stateChange?.("background");
  });
  await act(async () => {
    gate.resolve(harness.permission);
    await gate.promise;
    harness.stateChange?.("active");
  });
  expect(view.find("frame")).toBeNull();
  expect(view.container.textContent).toContain("Scanning paused");
  const resume = view.button("Scan again");
  await act(async () => {
    resume.click();
    resume.click();
  });
  expect(harness.request).toHaveBeenCalledTimes(2);
  expect(view.find("frame")).not.toBeNull();
});

it("offers manual entry when the permission service is unavailable", async () => {
  harness.request.mockRejectedValueOnce(new Error("Native permission request failed"));
  const view = form();
  await view.tap(scan);
  expect(view.container.textContent).toContain("camera is unavailable");
  await view.tap(manual);
  expect(view.button(review).disabled).toBe(true);
});

it("drops Open threads and Retry if the computer disappears", async () => {
  showComputer("connected");
  const view = form({ entry: "home" });
  await view.reviewLink();
  await view.tap("Connect");
  expect(view.find("Open threads")).not.toBeNull();
  harness.computers.clear();
  view.render();
  expect(view.container.textContent).toContain("Settings → Environments");
  expect(view.find("Open threads")).toBeNull();
  expect(view.find("Retry")).toBeNull();
  expect(view.find("Done")).not.toBeNull();
});

it.each(["home", "welcome"] as const)(
  "opens Threads over a prior Usage selection only when the chosen computer connects from %s",
  async (entry) => {
    const view = form({ entry });
    harness.computers.set("another", {
      entry: { enabled: true },
      connection: { phase: "connected" },
    });
    await view.reviewLink();
    await view.tap("Connect");
    expect(view.find("Open threads")).toBeNull();
    expect(harness.leaveSettingsPage).not.toHaveBeenCalled();
    showComputer("reconnecting", true, true);
    view.render();
    expect(view.container.textContent).toContain("approve this phone");
    expect(view.find("Retry")).toBeNull();
    showComputer("offline");
    view.render();
    await view.tap("Retry");
    showComputer("connected", false);
    view.render();
    expect(view.find("Open threads")).toBeNull();
    await view.tap("Enable");
    expect(harness.retry.mock.calls).toEqual([[id], [id]]);
    expect(harness.connectPress).toHaveBeenCalledOnce();
    showComputer("connected");
    view.render();
    expect(tabs.selectedTab).toBe("usage");
    await view.tap("Open threads");
    expect(tabs.selectedTab).toBe("threads");
    expect(harness.selectTab).toHaveBeenCalledExactlyOnceWith("threads");
    expect(harness.selectTab).toHaveBeenCalledBefore(harness.leaveSettingsPage);
    expect(harness.leaveSettingsPage).toHaveBeenCalledOnce();
  },
);

it("retains a linked computer without a known host and returns to its opener", async () => {
  harness.linked = { environmentId: id, label: "Studio", host: null };
  harness.columns = true;
  const view = form({ linked: id });
  await view.reviewLink();
  expect(view.container.textContent).toContain("Studio");
  await view.tap("Connect");
  expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(host + "/#token=one-time", id);
  await view.tap("Done");
  expect(tabs.selectedTab).toBe("usage");
  expect(harness.selectTab).not.toHaveBeenCalled();
  expect(harness.leaveSettingsPage).toHaveBeenCalledExactlyOnceWith(
    harness.navigation,
    true,
    "SettingsEnvironments",
  );
});

it("never substitutes another computer when linked details are stale", async () => {
  harness.linked = { environmentId: "different", label: "Other", host: "https://other.invalid" };
  const view = form({ linked: id });
  expect(view.find("Connect")).toBeNull();
  expect(view.container.textContent).not.toContain("other.invalid");
  await view.tap("Back");
  expect(harness.navigation.goBack).toHaveBeenCalledOnce();
});

it("uses Home as the exit only if there is no history", async () => {
  harness.history = false;
  const view = form();
  await view.reviewLink();
  await view.tap("Connect");
  await view.tap("Done");
  expect(harness.navigation.dispatch).toHaveBeenCalledExactlyOnceWith({
    type: "REPLACE",
    payload: { name: "Home" },
  });
  expect(harness.leaveSettingsPage).not.toHaveBeenCalled();
});

it("keeps the address and clears a rejected code without guessing that it expired", async () => {
  const view = form();
  await view.reviewLink();
  harness.connectPress.mockResolvedValue({
    ok: false,
    error: "Code rejected",
    reason: "authentication",
    hop: "server",
  });
  await view.tap("Connect");
  expect(view.field("Address").value).toBe(host);
  expect(view.field("Code").value).toBe("");
  expect(view.container.textContent).toContain("Create a new link");
  expect(view.container.textContent).not.toMatch(/expired/i);
  expect(view.button(review).disabled).toBe(true);
  view.enter("Code", "replacement");
  expect(view.container.textContent).not.toContain("Code rejected");
  expect(view.button(review).disabled).toBe(false);
});

it("requires a deliberate retry after network failure", async () => {
  const view = form();
  await view.reviewLink();
  harness.connectPress.mockResolvedValueOnce({
    ok: false,
    error: "Cannot reach host",
    reason: "network",
  });
  await view.tap("Connect");
  expect(view.container.textContent).toContain("trusted Wi-Fi");
  expect(harness.connectPress).toHaveBeenCalledOnce();
  await view.tap("Connect");
  expect(harness.connectPress).toHaveBeenCalledTimes(2);
  expect(view.container.textContent).not.toContain("Cannot reach host");
});

it("recovers from a rejected command without showing its raw error", async () => {
  const view = form();
  await view.reviewLink();
  harness.connectPress.mockRejectedValueOnce(new Error("Failure at " + link));
  await view.tap("Connect");
  expect(view.container.textContent).toContain("Could not finish pairing");
  expect(view.container.textContent).not.toContain("#token=");
  expect(view.button("Connect").disabled).toBe(false);
  await view.tap("Edit");
  expect(view.field("Address").value).toBe(host);
  expect(view.field("Code").value).toBe("one-time");
});

it.each(["focused", "blur", "unmount", "background"])(
  "prevents duplicate submissions and limits unsupported dialogs to an active form after %s",
  async (mode) => {
    const gate = Promise.withResolvers<unknown>();
    harness.connectPress.mockReturnValue(gate.promise);
    const view = form();
    await view.reviewLink();
    const submit = view.button("Connect");
    act(() => {
      submit.click();
      submit.click();
    });
    expect(view.button("Connecting").disabled).toBe(true);
    expect(harness.connectPress).toHaveBeenCalledOnce();
    if (mode === "unmount") {
      unmount?.();
      unmount = undefined;
    }
    if (mode === "blur") harness.isFocused = false;
    if (mode === "background") harness.active = false;
    await act(async () => {
      gate.resolve({ ok: false, reason: "unsupported", error: "Update this client" });
      await gate.promise;
    });
    expect(harness.alert).toHaveBeenCalledTimes(mode === "focused" ? 1 : 0);
    expect(harness.haptics).toHaveBeenCalledTimes(mode === "focused" ? 1 : 0);
    expect(harness.navigation.dispatch).not.toHaveBeenCalled();
    expect(harness.leaveSettingsPage).not.toHaveBeenCalled();
  },
);
