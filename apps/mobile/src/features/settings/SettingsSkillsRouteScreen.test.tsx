import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type SkillsRegistryListResult,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };

const state = vi.hoisted(() => ({
  settingsAtom: null as Atom.Atom<typeof DEFAULT_SERVER_SETTINGS | null> | null,
  catalogAtom: null as Atom.Atom<AsyncResult.AsyncResult<SkillsRegistryListResult, never>> | null,
  allowAtom: null as Atom.Atom<boolean> | null,
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation, or device state. Keep the screen, SettingsSwitchRow, ListToggleRow, ThemedSwitch, Button, and AppText real. */
vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
    select: (options: { ios?: unknown; default?: unknown }) => options.ios ?? options.default,
  },
  StyleSheet: { hairlineWidth: 1, create: (styles: unknown) => styles },
  useWindowDimensions: () => ({ width: 390, height: 800, fontScale: 1 }),
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Modal: ({ visible, children }: Children & { readonly visible?: boolean }) =>
    visible ? <div>{children}</div> : null,
  Text: ({ children }: Children) => <span>{children}</span>,
  TextInput: (props: { accessibilityLabel?: string; value?: string; placeholder?: string }) => (
    <input
      aria-label={props.accessibilityLabel}
      placeholder={props.placeholder}
      value={props.value ?? ""}
      readOnly
    />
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
  Switch: (props: {
    accessibilityLabel?: string;
    value?: boolean;
    disabled?: boolean;
    onValueChange?: (value: boolean) => void;
  }) => (
    <input
      type="checkbox"
      role="switch"
      aria-label={props.accessibilityLabel}
      checked={Boolean(props.value)}
      disabled={props.disabled}
      onChange={(event) => props.onValueChange?.(event.target.checked)}
    />
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SearchField", () => ({ SearchField: () => null }));
vi.mock("../../components/ui/SegmentedControl", () => ({ SegmentedControl: () => null }));
vi.mock("./components/SettingsEnvironmentFilterHeader", () => ({
  useSettingsEnvironmentMenu: () => ({
    title: "Filter",
    icon: "line.3.horizontal.decrease.circle",
    items: [],
  }),
}));
vi.mock("./components/SettingsScreen", () => ({
  SettingsScreen: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("./components/SettingsSection", () => ({
  SettingsSection: ({ title, children }: Children & { readonly title?: string }) => (
    <section data-title={title}>{children}</section>
  ),
}));
vi.mock("./settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [{ environmentId: EnvironmentId.make("env-1"), label: "Local" }],
  }),
}));
vi.mock("../../state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => state.settingsAtom!,
    skillsRegistryCatalog: () => state.catalogAtom!,
    skillsRegistryList: { permissionAtom: () => state.allowAtom! },
    skillsRootsUpdate: { permissionAtom: () => state.allowAtom! },
    skillsRead: { permissionAtom: () => state.allowAtom! },
    updateSettings: { permissionAtom: () => state.allowAtom! },
  },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { SettingsSkillsRouteScreen } from "./SettingsSkillsRouteScreen";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.allowAtom = Atom.make(true);
  state.settingsAtom = Atom.make<typeof DEFAULT_SERVER_SETTINGS | null>({
    ...DEFAULT_SERVER_SETTINGS,
    centralSkillRoots: [
      { path: "/team/skills", enabled: true, label: "Team" },
      { path: "/extra/skills", enabled: true },
    ],
    disabledSkills: [],
  });
  state.catalogAtom = Atom.make(
    AsyncResult.success<SkillsRegistryListResult>({
      catalogHash: "hash-1",
      roots: [
        {
          path: "/team/skills",
          label: "Team",
          builtIn: false,
          enabled: true,
          exists: true,
          skillCount: 1,
        },
        {
          path: "/extra/skills",
          builtIn: false,
          enabled: true,
          exists: true,
          skillCount: 2,
        },
      ],
      skills: [],
    }),
  );
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <RegistryContext.Provider value={registry}>
        <SettingsSkillsRouteScreen />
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

it("includes the visible label in each skill root switch accessible name", () => {
  using screen = setup();
  const switches = [...screen.container.querySelectorAll<HTMLInputElement>('[role="switch"]')];
  expect(switches).toHaveLength(2);

  const labeledRow = switches[0]!.closest("div")!;
  const labeledVisible = [...labeledRow.querySelectorAll("span")].find(
    (span) => span.textContent === "Team",
  );
  expect(labeledVisible).toBeDefined();
  const labeledName = switches[0]!.getAttribute("aria-label") ?? "";
  expect(labeledName).toBe("Team: enable skill root /team/skills");
  expect(labeledName).toContain(labeledVisible!.textContent!);

  const unlabeledRow = switches[1]!.closest("div")!;
  const unlabeledVisible = [...unlabeledRow.querySelectorAll("span")].find(
    (span) => span.textContent === "/extra/skills",
  );
  expect(unlabeledVisible).toBeDefined();
  const unlabeledName = switches[1]!.getAttribute("aria-label") ?? "";
  expect(unlabeledName).toBe("Enable skill root /extra/skills");
  expect(unlabeledName).toContain(unlabeledVisible!.textContent!);
});
