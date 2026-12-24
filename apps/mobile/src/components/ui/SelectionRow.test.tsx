import { act, type CSSProperties, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

const platform = vi.hoisted(() => ({ OS: "ios" as "ios" | "android" }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs DOM substitutes for React Native primitives to inspect SelectionRow on iOS and Android. */
vi.mock("react-native", () => ({
  Platform: platform,
  View: (props: { readonly children?: ReactNode; readonly className?: string }) => (
    <div className={props.className}>{props.children}</div>
  ),
  Pressable: (props: {
    readonly children?: ReactNode;
    readonly className?: string;
    readonly style?: CSSProperties;
    readonly disabled?: boolean;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: { readonly checked?: boolean; readonly disabled?: boolean };
    readonly onPress: () => void;
  }) => (
    <button
      type="button"
      role={props.accessibilityRole}
      aria-label={props.accessibilityLabel}
      data-a11y-state={JSON.stringify(props.accessibilityState ?? {})}
      className={props.className}
      style={props.style}
      disabled={props.disabled}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("./AppSymbol", () => ({
  SymbolView: (props: { readonly name: string }) => <span data-symbol={props.name} />,
}));
vi.mock("./AppText", () => ({
  AppText: (props: {
    readonly children?: ReactNode;
    readonly className?: string;
    readonly numberOfLines?: number;
  }) => (
    <span className={props.className} data-lines={props.numberOfLines ?? "unbounded"}>
      {props.children}
    </span>
  ),
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));
vi.mock("./useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ smallIconSize: 16 }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { SelectionRow } from "./SelectionRow";

function renderRow(os: "ios" | "android", element: ReactNode) {
  platform.OS = os;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  const button = container.querySelector("button")!;
  const checkmark = button.querySelector('[data-symbol="checkmark"]');
  const spans = [...button.querySelectorAll("span")];
  return {
    container,
    button,
    checkmark,
    title: spans[0],
    subtitle: spans[1],
    a11yState: JSON.parse(button.getAttribute("data-a11y-state") ?? "{}") as {
      checked?: boolean;
      disabled?: boolean;
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

describe("SelectionRow", () => {
  it("preserves the default disabled row look and accessibilityState on iOS and Android", () => {
    {
      using row = renderRow(
        "ios",
        <SelectionRow
          title="Standard"
          subtitle="Default rule"
          selected
          disabled
          onPress={() => {}}
        />,
      );
      expect(row.button.style.opacity).toBe("0.45");
      expect(row.button.querySelector(".opacity-45")).toBeNull();
      expect(row.a11yState).toEqual({ checked: true });
      expect(row.subtitle?.getAttribute("data-lines")).toBe("1");
      expect(row.checkmark).not.toBeNull();
    }

    {
      using row = renderRow(
        "android",
        <SelectionRow
          title="Standard"
          subtitle="Default rule"
          selected
          disabled
          onPress={() => {}}
        />,
      );
      expect(row.button.className).toContain("opacity-45");
      expect(row.button.querySelector(".opacity-45")).toBeNull();
      expect(row.a11yState).toEqual({ checked: true });
      expect(row.subtitle?.getAttribute("data-lines")).toBe("2");
      expect(row.checkmark).not.toBeNull();
    }
  });

  it("keeps the checkmark clear and reports disabled state when keepCheckmarkClearWhenDisabled is set on iOS and Android", () => {
    for (const os of ["ios", "android"] as const) {
      using row = renderRow(
        os,
        <SelectionRow
          title="Standard"
          subtitle="Full description"
          multilineSubtitle
          keepCheckmarkClearWhenDisabled
          selected
          disabled
          onPress={() => {}}
        />,
      );
      expect(row.button.style.opacity).toBe("");
      expect(row.button.className).not.toContain("opacity-45");
      expect(row.title?.closest(".opacity-45")).not.toBeNull();
      expect(row.checkmark).not.toBeNull();
      expect(row.checkmark?.closest(".opacity-45")).toBeNull();
      expect(row.a11yState).toEqual({ checked: true, disabled: true });
      expect(row.subtitle?.getAttribute("data-lines")).toBe("unbounded");
    }
  });
});
