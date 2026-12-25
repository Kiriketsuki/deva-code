import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderThreadId,
  ThreadId,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };

const state = vi.hoisted(() => ({
  settingsAtom: null as Atom.Atom<typeof DEFAULT_SERVER_SETTINGS | null> | null,
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, haptics, or device state. Keep the real sheet content, Button, and AppText. */
vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
    select: (options: { ios?: unknown; default?: unknown }) => options.ios ?? options.default,
  },
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Text: ({ children }: Children) => <span>{children}</span>,
  TextInput: (props: { accessibilityLabel?: string; value?: string }) => (
    <input aria-label={props.accessibilityLabel} value={props.value ?? ""} readOnly />
  ),
  Pressable: (
    props: Children & {
      accessibilityLabel?: string;
      accessibilityRole?: string;
      disabled?: boolean;
      onPress?: () => void;
    },
  ) => (
    <button
      type="button"
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("expo-haptics", () => ({
  notificationAsync: vi.fn(),
  NotificationFeedbackType: { Success: "success" },
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => state.settingsAtom!,
    updateSettings: {},
  },
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/threads", () => ({
  threadEnvironment: { mcpSignInStart: {}, mcpSignInComplete: {} },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { McpSignInSheet } from "./McpSignInSheet";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.settingsAtom = Atom.make<typeof DEFAULT_SERVER_SETTINGS | null>({
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      linear: {
        enabled: true,
        transport: { type: "http", url: "https://tracker.example/mcp", headers: [] },
      },
    },
    dismissedMcpSignIns: [],
  });
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <RegistryContext.Provider value={registry}>
        <McpSignInSheet
          environmentId={EnvironmentId.make("env-1")}
          target={{
            threadId: ThreadId.make("thread-1"),
            providerThreadId: ProviderThreadId.make("provider-thread-1"),
            server: "linear",
          }}
          onClose={vi.fn()}
        />
      </RegistryContext.Provider>,
    );
  });
  return {
    container,
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

it("includes the visible label in the opt-out button accessible name", () => {
  using screen = setup();
  const button = [...screen.container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === "Don't ask again",
  );
  expect(button).toBeDefined();
  const visibleLabel = button!.textContent?.trim() ?? "";
  const accessibleName = button!.getAttribute("aria-label") ?? "";
  expect(visibleLabel).toBe("Don't ask again");
  expect(accessibleName).toBe("Don't ask again for linear");
  expect(accessibleName).toContain(visibleLabel);
});
