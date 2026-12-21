import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const { Children, harness } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <>{children}</>,
  harness: {
    savedPairingUrl: "",
    // The app-wide error slot other features (composer sends, branch refreshes) write to.
    pendingConnectionError: null as string | null,
    connectPress: vi.fn(),
    alert: vi.fn(),
    changePairingUrl: vi.fn(),
    frame: "",
    isFocused: true,
    navigation: {
      canGoBack: () => true,
      goBack: vi.fn(),
      dispatch: vi.fn(),
      isFocused: () => harness.isFocused,
    },
    leaveSettingsPage: vi.fn(),
    haptics: vi.fn(async () => {}),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  View: Children,
  Pressable: Children,
  Linking: { openSettings: vi.fn() },
  StyleSheet: { absoluteFill: {} },
}));
vi.mock("react-native-svg", () => ({
  default: Children,
  Defs: Children,
  RadialGradient: Children,
  Rect: () => null,
  Stop: () => null,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: vi.fn() },
  useIsFocused: () => harness.isFocused,
  useNavigation: () => harness.navigation,
  useRoute: () => ({ name: "ConnectionsNew" }),
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => null }));
vi.mock("@clerk/expo", () => ({ useAuth: () => ({ isLoaded: false, isSignedIn: false }) }));
vi.mock("expo-camera", () => ({
  CameraView: ({ onBarcodeScanned }: { onBarcodeScanned: (frame: { data: string }) => void }) => (
    <button aria-label="scan" onClick={() => onBarcodeScanned({ data: harness.frame })} />
  ),
  useCameraPermissions: () => [{ granted: true }, vi.fn()],
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: harness.haptics,
  NotificationFeedbackType: { Success: "success", Error: "error" },
}));
vi.mock("../../components/ui/ListRow", () => ({ ListRow: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: harness.alert }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: Children }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
    onSubmitEditing,
  }: {
    accessibilityLabel: string;
    value: string;
    onChangeText: (value: string) => void;
    onSubmitEditing?: () => void;
  }) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(event) => onChangeText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") onSubmitEditing?.();
      }}
    />
  ),
}));
vi.mock("../../components/ui/FrostedCutout", () => ({ FrostedCutout: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    actions,
  }: {
    children?: ReactNode;
    actions?: ReadonlyArray<{ disabled?: boolean; onPress?: () => void }>;
  }) => (
    <>
      <button
        aria-label="submit"
        disabled={actions?.[0]?.disabled}
        onClick={actions?.[0]?.onPress}
      />
      {children}
    </>
  ),
}));
vi.mock("../settings/settings-navigation", () => ({
  leaveSettingsPage: harness.leaveSettingsPage,
  openSettings: vi.fn(),
}));
vi.mock("../layout/workspace/workspace-selection-store", () => ({
  workspaceHasColumns: () => false,
}));
vi.mock("../cloud/publicConfig", () => ({ hasCloudPublicConfig: () => false }));
vi.mock("../layout/account-presentation", () => ({ openAccount: vi.fn() }));
vi.mock("./CloudEnvironmentRows", () => ({ CloudEnvironmentRows: () => null }));
vi.mock("./environmentSections", () => ({
  splitEnvironmentSections: () => ({ connectedCloudEnvironments: [] }),
}));
vi.mock("./devAutoConnect", () => ({
  autoConnectReport: () => ({ connecting: false, error: null }),
  devAutoConnectAttemptAtom: {},
  pairingLinksAllowed: () => __DEV__,
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  setPendingConnectionError: (message: string | null) => {
    harness.pendingConnectionError = message;
  },
  useRemoteConnections: () => ({
    connectionPairingUrl: harness.savedPairingUrl,
    connectedEnvironments: [],
    pairingConnectionError: harness.pendingConnectionError,
    onChangeConnectionPairingUrl: harness.changePairingUrl,
    onConnectPress: harness.connectPress,
    onSetEnvironmentEnabled: vi.fn(),
    onRemoveEnvironmentPress: vi.fn(),
  }),
}));

import { ConnectionsNewRouteScreen } from "./ConnectionsNewRouteScreen";

it("opens app links without the address or code saved by an earlier scan", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__DEV__", false);
  harness.savedPairingUrl = "https://earlier.example.invalid/pair#token=previous";
  const container = document.createElement("div");
  const root = createRoot(container);
  const field = (name: string) =>
    container.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!.value;
  try {
    const params = { mode: "direct", freshPairing: "1" };
    act(() => root.render(<ConnectionsNewRouteScreen route={{ params }} />));
    expect(field("Address")).toBe("");
    expect(field("Code")).toBe("");
    expect(
      container.querySelector<HTMLButtonElement>('button[aria-label="submit"]')!.disabled,
    ).toBe(true);
    expect(harness.connectPress).not.toHaveBeenCalled();
    act(() => root.render(<ConnectionsNewRouteScreen key="local" route={{ params: undefined }} />));
    expect(field("Address")).toBe("https://earlier.example.invalid");
    expect(field("Code")).toBe("previous");
  } finally {
    act(() => root.unmount());
    harness.savedPairingUrl = "";
    vi.unstubAllGlobals();
  }
});

it("splits a pasted pairing link and preserves the code during address edits", () => {
  const { root, address, code } = renderForm();
  try {
    enter(code, "manual-code");
    enter(address, "  http://100.82.53.91:3783/pair#token=test-pairing-code\n");
    expect(address.value).toBe("http://100.82.53.91:3783");
    expect(code.value).toBe("test-pairing-code");

    enter(code, "replacement-code");
    for (const value of ["", "100.82.53.92:3783", "http://100.82.53.92:3783/"]) {
      enter(address, value);
      expect(address.value).toBe(value);
      expect(code.value).toBe("replacement-code");
    }
  } finally {
    act(() => root.unmount());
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
])("rejects an unrelated scan of %s without submitting", (value) => {
  const { root, address, code, submit, camera, scan } = renderForm();
  try {
    scan(value);
    expect(address.value).toBe("");
    expect(code.value).toBe("");
    expect(submit.disabled).toBe(true);
    expect(camera()).toBeNull();
    expect(harness.alert).toHaveBeenCalledExactlyOnceWith(
      "Invalid QR code",
      expect.stringContaining("Sharing & access"),
      expect.any(Array),
    );
    expect(harness.changePairingUrl).not.toHaveBeenCalled();
    expect(harness.connectPress).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it.each([
  "Example text",
  "https://store.example.invalid/app?token=DOWNLOAD",
  "https://store.example.invalid/mcp#token=OTHER",
  "https://host.invalid/pair?host=#token=test",
  "https://host.invalid/pair?host=%20#token=test",
  "https://host.invalid/pair?host=one.invalid&host=two.invalid#token=test",
  "t3code://pair?pairingUrl=https%3A%2F%2Fstore.invalid%2Fapp%3Ftoken%3Ddownload",
])("keeps the draft after scanning %s and accepts a deliberate rescan", (value) => {
  const { root, address, code, submit, camera, scan } = renderForm();
  try {
    enter(address, "studio.example.invalid");
    enter(code, "manual-code");
    const frame = camera()!;
    act(() => {
      harness.frame = value;
      frame.click();
      harness.frame = "https://other.example.invalid/pair#token=second";
      frame.click();
    });
    expect(address.value).toBe("studio.example.invalid");
    expect(code.value).toBe("manual-code");
    expect(harness.alert).toHaveBeenCalledTimes(1);
    expect(harness.changePairingUrl).not.toHaveBeenCalled();
    const choices = harness.alert.mock.calls[0]![2] as { text: string; onPress?: () => void }[];
    expect(choices.map((choice) => choice.text)).toContain("Scan again");
    act(() => choices.find((choice) => choice.text === "Scan again")!.onPress!());
    scan("https://phone.example.invalid:3773/pair#token=rescanned");
    expect(camera()).toBeNull();
    expect(address.value).toBe("https://phone.example.invalid:3773");
    expect(code.value).toBe("rescanned");
    expect(submit.disabled).toBe(false);
    expect(harness.connectPress).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it.each([
  "https://studio.example.invalid/pair?token=example",
  "https://studio.example.invalid/pair/#token=example",
  "https://ui.example.invalid/pair?host=https%3A%2F%2Fstudio.example.invalid%2F#token=example",
  "t3code://pair?pairingUrl=https%3A%2F%2Fstudio.example.invalid%2Fpair%23token%3Dexample",
])("accepts %s for review before connecting", (value) => {
  const { root, scan, address, code, submit } = renderForm();
  try {
    scan(value);
    expect(address.value).toBe("https://studio.example.invalid");
    expect(code.value).toBe("example");
    expect(submit.disabled).toBe(false);
    expect(harness.alert).not.toHaveBeenCalled();
    expect(harness.connectPress).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});

it("requires both manual fields for the keyboard and the checkmark", async () => {
  const { root, address, code, submit } = renderForm();
  harness.connectPress.mockResolvedValue({ ok: true, error: null });
  try {
    enter(address, "192.0.2.14:3773");
    enter(code, "  ");
    expect(submit.disabled).toBe(true);
    act(() => code.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(harness.connectPress).not.toHaveBeenCalled();
    enter(code, "example");
    expect(submit.disabled).toBe(false);
    enter(address, "Example text");
    expect(submit.disabled).toBe(true);
    enter(address, "192.0.2.14:3773");
    await act(async () => submit.click());
    expect(harness.connectPress).toHaveBeenCalledExactlyOnceWith(
      "http://192.0.2.14:3773/#token=example",
      undefined,
    );
  } finally {
    act(() => root.unmount());
  }
});

function renderForm() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("__DEV__", false);
  harness.pendingConnectionError = null;
  const container = document.createElement("div");
  const root = createRoot(container);

  act(() => root.render(<ConnectionsNewRouteScreen route={{ params: undefined }} />));
  const address = container.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
  const code = container.querySelector<HTMLInputElement>('input[aria-label="Code"]')!;
  const submit = container.querySelector<HTMLButtonElement>('button[aria-label="submit"]')!;
  const camera = () => container.querySelector<HTMLButtonElement>('button[aria-label="scan"]');
  const scan = (value: string) => {
    harness.frame = value;
    act(() => camera()!.click());
  };
  return { root, address, code, submit, camera, scan };
}

function enter(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
