import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => <div>{props.children}</div>,
  Keyboard: { dismiss: () => {} },
  BackHandler: { addEventListener: () => ({ remove: () => {} }) },
}));
const useIsFocusedMock = vi.fn<() => boolean>(() => {
  throw new Error("Couldn't find a navigation object.");
});
// React Navigation throws this outside a navigator, as for the Arrange threads sheet.
vi.mock("@react-navigation/native", () => ({
  useIsFocused: () => useIsFocusedMock(),
}));
vi.mock("./AndroidScreenHeader.android", () => ({
  AndroidScreenHeader: (props: { readonly title: string; readonly titleContent?: ReactNode }) => (
    <h1>{props.titleContent ?? props.title}</h1>
  ),
}));
vi.mock("./AppText", () => ({
  AppText: (props: {
    readonly children?: ReactNode;
    readonly adjustsFontSizeToFit?: boolean;
    readonly numberOfLines?: number;
  }) => (
    <span data-lines={props.numberOfLines} data-shrink={!!props.adjustsFontSizeToFit}>
      {props.children}
    </span>
  ),
}));
vi.mock("./WorkspaceAppBar.android", () => ({
  useHasWorkspaceAppBar: () => false,
  WorkspaceAppBar: () => null,
}));
vi.mock("./AndroidAnchoredMenu.android", () => ({
  AndroidAnchoredMenu: (props: {
    readonly children?: ReactNode | ((open: () => void) => ReactNode);
  }) => (typeof props.children === "function" ? props.children(() => {}) : props.children),
}));
vi.mock("./ScreenHeaderButton.android", () => ({
  ScreenHeaderButton: (props: {
    readonly accessibilityLabel: string;
    readonly disabled?: boolean;
  }) => <button aria-label={props.accessibilityLabel} disabled={props.disabled} />,
}));
vi.mock("./SearchField", () => ({ SearchField: () => null }));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./Button", () => ({ Button: () => null }));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: false } }),
}));
vi.mock("./useToolbarLayout", () => ({
  useToolbarLayout: () => ({ height: 48, paddingTop: 0, paddingBottom: 0 }),
}));
vi.mock("../../native/StackHeader", () => ({ NativeStackScreenOptions: () => null }));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { AppBar } from "./AppBar.android";
import { BottomSheetContext } from "./BottomSheetContext";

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

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.innerHTML = "";
});

it("renders a sheet bar without search outside a navigation container", () => {
  const container = render(<AppBar sheet title="Arrange threads" />);

  expect(container.textContent).toBe("Arrange threads");
});

it("keeps a long thread title at reading size while its menu loads", () => {
  useIsFocusedMock.mockReturnValueOnce(true);
  const title = "Compare the changes to both plans and explain the differences";
  const container = render(
    <AppBar title={title} subtitle="Sample" titleMenu={{ items: [], paneWidth: 360 }} />,
  );
  const line = container.querySelector("h1 span");
  expect(line?.textContent).toBe(title);
  expect(line?.getAttribute("data-lines")).toBe("1");
  expect(line?.getAttribute("data-shrink")).toBe("false");
});

it("keeps the refresh button while searching in a bottom sheet", () => {
  useIsFocusedMock.mockReturnValueOnce(true);
  const container = render(
    <BottomSheetContext value>
      <AppBar
        sheet
        title="Branches"
        search={{ mode: "inline", placeholder: "Search", value: "", onChangeText: () => {} }}
        refresh={{ accessibilityLabel: "Refresh branches", disabled: true, onPress: () => {} }}
      />
    </BottomSheetContext>,
  );

  const refresh = container.querySelector<HTMLButtonElement>('[aria-label="Refresh branches"]');
  expect(refresh?.disabled).toBe(true);
});
