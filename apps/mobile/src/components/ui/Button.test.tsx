import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs DOM substitutes for React Native primitives to inspect Button classes and props. */
vi.mock("react-native", () => ({
  Pressable: (
    props: Children & {
      className?: string;
      disabled?: boolean;
      accessibilityLabel?: string;
      onPress: () => void;
    },
  ) => (
    <button
      type="button"
      className={props.className}
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./AppActivityIndicator", () => ({
  AppActivityIndicator: (props: { colorClassName?: string }) => (
    <i data-color={props.colorClassName}>spinner</i>
  ),
}));
vi.mock("./AppText", () => ({
  AppText: (props: Children & { className?: string; numberOfLines?: number }) => (
    <span className={props.className} data-lines={props.numberOfLines ?? "unbounded"}>
      {props.children}
    </span>
  ),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { Button } from "./Button";

function renderButton(element: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return {
    button: container.querySelector("button")!,
    label: container.querySelector("span")!,
    spinner: container.querySelector("i"),
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

describe("Button sizes", () => {
  it("keeps default and compact sizes unchanged", () => {
    {
      using view = renderButton(<Button label="Save" onPress={vi.fn()} />);
      expect(view.button.className).toContain("min-h-[44px]");
      expect(view.button.className).toContain("px-6");
      expect(view.button.className).toContain("android:min-h-[48px]");
      expect(view.button.className).not.toContain("py-2.5");
    }
    {
      using view = renderButton(<Button label="Skip" size="compact" onPress={vi.fn()} />);
      expect(view.button.className).toContain("min-h-10");
      expect(view.button.className).toContain("px-5");
    }
  });

  it("renders size large with at least 48 dp height and unbounded wrapping text", () => {
    using view = renderButton(
      <Button label="Approve and merge" size="large" fullWidth tone="primary" onPress={vi.fn()} />,
    );
    expect(view.button.className).toContain("min-h-[48px]");
    expect(view.button.className).toContain("py-2.5");
    expect(view.button.className).toContain("w-full");
    expect(view.label.getAttribute("data-lines")).toBe("unbounded");
  });

  it("keeps loading buttons muted by default without busyAppearance", () => {
    using view = renderButton(
      <Button label="Saving..." tone="primary" loading disabled onPress={vi.fn()} />,
    );
    expect(view.button.disabled).toBe(true);
    expect(view.button.className).toContain("bg-subtle-strong");
    expect(view.button.className).toContain("opacity-50");
    expect(view.label.className).toContain("text-foreground-muted");
    expect(view.spinner?.getAttribute("data-color")).toBe("accent-foreground-muted");
  });

  it("keeps tone colors and label-colored spinner without opacity-50 when busyAppearance is active", () => {
    {
      using view = renderButton(
        <Button
          label="Merging..."
          tone="primary"
          loading
          disabled
          busyAppearance="active"
          onPress={vi.fn()}
        />,
      );
      expect(view.button.disabled).toBe(true);
      expect(view.button.className).toContain("bg-primary");
      expect(view.button.className).not.toContain("bg-subtle-strong");
      expect(view.button.className).not.toContain("opacity-50");
      expect(view.label.className).toContain("text-primary-foreground");
      expect(view.spinner?.getAttribute("data-color")).toBe("accent-primary-foreground");
    }
    {
      using view = renderButton(
        <Button
          label="Approve and merge"
          tone="primary"
          disabled
          busyAppearance="active"
          onPress={vi.fn()}
        />,
      );
      expect(view.button.disabled).toBe(true);
      expect(view.button.className).toContain("bg-subtle-strong");
      expect(view.button.className).toContain("opacity-50");
      expect(view.label.className).toContain("text-foreground-muted");
    }
  });
});
