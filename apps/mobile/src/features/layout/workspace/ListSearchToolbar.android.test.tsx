import { act, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => {
  const nodeModule = process.getBuiltinModule("node:module") as unknown as {
    _extensions: Record<string, (mod: { exports: unknown }) => void>;
  };
  nodeModule._extensions[".xml"] ??= (mod) => {
    mod.exports = "xml-asset";
  };
});

type NativeProps = {
  readonly children?: ReactNode;
  readonly className?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityRole?: string;
  readonly numberOfLines?: number;
  readonly style?: unknown;
  readonly onLayout?: (event: {
    readonly nativeEvent: { readonly layout: { readonly width: number; readonly height: number } };
  }) => void;
};

function flattenStyle(style: unknown): Record<string, unknown> {
  return Object.assign({}, ...[style].flat(Infinity).filter(Boolean));
}

function renderHostDiv(tag: string, props: NativeProps) {
  const flat = flattenStyle(props.style);
  return (
    <div
      data-native-tag={tag}
      data-flex={flat.flex !== undefined ? String(flat.flex) : undefined}
      data-flex-direction={
        flat.flexDirection !== undefined ? String(flat.flexDirection) : undefined
      }
      data-flex-shrink={flat.flexShrink !== undefined ? String(flat.flexShrink) : undefined}
      data-height={flat.height !== undefined ? String(flat.height) : undefined}
      data-number-of-lines={
        props.numberOfLines !== undefined ? String(props.numberOfLines) : undefined
      }
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      className={props.className}
      style={flat as CSSProperties}
    >
      {props.children}
    </div>
  );
}

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native Compose or React Native views; keep the real toolbar, app bar, connection title and shared title. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: (props: NativeProps) => renderHostDiv("View", props),
  Pressable: (props: NativeProps) => renderHostDiv("Pressable", props),
  Text: (props: NativeProps) => renderHostDiv("Text", props),
  Animated: {
    Value: class {
      constructor(public value: number) {}
    },
    timing: () => ({ start: () => {}, stop: () => {} }),
    View: (props: NativeProps) => renderHostDiv("Animated.View", props),
  },
  Keyboard: { dismiss: () => {}, isVisible: () => false },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));

vi.mock("@expo/ui/jetpack-compose", () => ({
  Box: ({ children }: { readonly children?: ReactNode }) => <div>{children}</div>,
  Icon: () => null,
  RNHostView: ({ children }: { readonly children?: ReactNode }) => (
    <div data-native-tag="RNHostView">{children}</div>
  ),
}));
vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  size: () => ({}),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ getState: () => null }),
  useIsFocused: () => true,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => ({ _tag: "Initial" }),
}));
vi.mock("../../../../assets/icons/search.xml", () => ({ default: "search" }));
vi.mock("../../../../assets/icons/filter.xml", () => ({ default: "filter" }));
vi.mock("../../../../assets/icons/filter-filled.xml", () => ({ default: "filter-filled" }));
vi.mock(
  "../../../components/ui/AppBar",
  async () => await import("../../../components/ui/AppBar.android"),
);
vi.mock("../../../components/ui/NativeAppBar.android", () => ({
  NativeAppBar: (props: { readonly title: ReactElement }) => (
    <div data-native-tag="NativeAppBar">{props.title}</div>
  ),
}));
vi.mock("../../../components/ui/AndroidAnchoredMenu.android", () => ({
  AndroidAnchoredMenu: (props: {
    readonly children?: ReactNode | ((open: () => void) => ReactNode);
    readonly style?: unknown;
    readonly className?: string;
    readonly accessibilityLabel?: string;
  }) =>
    renderHostDiv("AndroidAnchoredMenu", {
      style: props.style,
      className: props.className,
      accessibilityLabel: props.accessibilityLabel,
      children: typeof props.children === "function" ? props.children(() => {}) : props.children,
    }),
}));
vi.mock("../../../components/ui/Menu", () => ({
  Menu: (props: { readonly children?: ReactNode; readonly style?: unknown }) =>
    renderHostDiv("Menu", { style: props.style, children: props.children }),
}));
vi.mock("../../../components/ui/AppSymbol", () => ({
  SymbolView: () => <span data-native-tag="SymbolView" />,
}));
vi.mock("../../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => null,
}));
vi.mock("../../../components/ui/useControlTheme", () => ({
  useControlTheme: () => ({ colors: { "--color-header-foreground": "#2a2d3a" } }),
}));
vi.mock("../../../components/ui/useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../../../components/ui/useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1 }),
}));
vi.mock("../../../components/ui/AndroidScreenHeader.android", () => ({
  AndroidHeaderIconButton: () => null,
  AndroidScreenHeader: () => null,
}));
vi.mock("../../../components/ui/ScreenHeaderButton.android", () => ({
  ScreenHeaderButton: () => null,
}));
vi.mock("../../../components/ui/SearchField", () => ({
  SearchField: () => null,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: () => null,
}));
vi.mock("../../../native/StackHeader", () => ({
  NativeStackScreenOptions: () => null,
}));
vi.mock("../adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("../useSidebarToggle", () => ({
  useSidebarToggle: () => null,
}));
vi.mock("../../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("../../keyboard/hardwareKeyboardCommands", () => ({
  useHardwareKeyboardCommand: () => {},
}));
vi.mock("../../pull-requests/useOpenPullRequestReference", () => ({
  useOpenPullRequestReference: () => () => false,
}));
vi.mock("../../../state/preferences", () => ({
  mobilePreferencesAtom: {},
}));
vi.mock("../../../state/threads", () => ({
  syncingThreadsEnvironmentIdsAtom: {},
}));
vi.mock("../../../state/workspace", () => ({
  useWorkspaceState: () => ({ state: { environments: [] } }),
}));
vi.mock("./useSelectWorkspaceTab", () => ({
  useSelectWorkspaceTab: () => () => {},
}));
vi.mock("./WorkspaceTabsContext", () => ({
  useWorkspaceTabControls: () => ({
    dispatch: () => {},
    getScrollOffset: () => 0,
    recordScrollOffset: () => {},
    isTabActive: () => true,
  }),
  useWorkspaceTabsSelector: () => ({ searchMode: "resting", query: "", searchEntryOffset: 0 }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import {
  WorkspaceAppBar,
  WorkspaceAppBarScope,
} from "../../../components/ui/WorkspaceAppBar.android";
import { ListSearchToolbar } from "./ListSearchToolbar.android";

const roots: Root[] = [];

function render(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(node));
  return container;
}

function isRow(el: HTMLElement): boolean {
  return el.dataset.flexDirection === "row" || el.className.split(/\s+/).includes("flex-row");
}

function hasFlexOne(el: HTMLElement): boolean {
  return el.dataset.flex === "1" || el.className.split(/\s+/).includes("flex-1");
}

function hasDefiniteHeight(el: HTMLElement, stopAt: HTMLElement): boolean {
  if (el.dataset.height !== undefined) return true;
  if (!hasFlexOne(el) || el === stopAt) return false;
  const parent = el.parentElement;
  if (!parent) return false;
  return !isRow(parent) && hasDefiniteHeight(parent, stopAt);
}

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it.each([
  ["pullRequests", "Pull requests", "Pull requests, switch list"],
  ["issues", "Issues", "Issues, switch list"],
] as const)(
  "does not collapse the %s header title under a column view with auto height",
  (tab, expectedTitle, expectedLabel) => {
    const container = render(
      <WorkspaceAppBarScope>
        <ListSearchToolbar tab={tab} />
      </WorkspaceAppBarScope>,
    );

    const host = container.querySelector<HTMLElement>('[data-native-tag="RNHostView"]')!;
    const titleNode = [...host.querySelectorAll<HTMLElement>('[data-native-tag="Text"]')].find(
      (node) => node.textContent === expectedTitle,
    );
    expect(titleNode).toBeDefined();
    expect(titleNode!.dataset.numberOfLines).toBe("1");
    expect(titleNode!.className.split(/\s+/)).toContain("shrink");

    const menuNode = host.querySelector<HTMLElement>('[data-native-tag="Menu"]')!;
    expect(menuNode.dataset.flexShrink).toBe("1");

    const button = host.querySelector<HTMLElement>('[role="button"]')!;
    expect(button.getAttribute("aria-label")).toBe(expectedLabel);

    const flexOneAncestors: HTMLElement[] = [];
    for (
      let node: HTMLElement | null = titleNode!.parentElement;
      node && node !== host;
      node = node.parentElement
    ) {
      if (!hasFlexOne(node)) continue;
      flexOneAncestors.push(node);
      const parent = node.parentElement!;
      expect(
        isRow(parent) || hasDefiniteHeight(parent, host),
        `flex: 1 element (${node.dataset.nativeTag}) sits inside an auto-height column (${parent.dataset.nativeTag})`,
      ).toBe(true);
    }
    expect(flexOneAncestors.some((node) => isRow(node.parentElement!))).toBe(true);
  },
);

it("keeps a definite height in WorkspaceAppBar for flex: 1 title content", () => {
  const container = render(
    <WorkspaceAppBar
      title="Pull requests"
      titleContent={renderHostDiv("View", { style: { flex: 1 }, children: "Pull requests" })}
    />,
  );

  const host = container.querySelector<HTMLElement>('[data-native-tag="RNHostView"]')!;
  const flexChild = [...host.querySelectorAll<HTMLElement>('[data-flex="1"]')].find(
    (node) => node.textContent === "Pull requests",
  );
  expect(flexChild).toBeDefined();
  expect(hasDefiniteHeight(flexChild!.parentElement!, host)).toBe(true);
});
