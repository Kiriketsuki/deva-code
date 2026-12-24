import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };

interface RecordedComposeButtonProps {
  readonly enabled?: boolean;
  readonly onClick?: () => void;
  readonly contentPadding?: { readonly top?: number; readonly bottom?: number } | undefined;
  readonly modifiers?: ReadonlyArray<unknown>;
  readonly colors?: {
    readonly containerColor?: string;
    readonly contentColor?: string;
    readonly disabledContainerColor?: string;
    readonly disabledContentColor?: string;
  };
}

interface RecordedOuterViewProps {
  readonly accessibilityState?: { readonly disabled?: boolean; readonly busy?: boolean };
  readonly onTouchStart?: () => void;
  readonly onAccessibilityAction?: () => void;
  readonly style?: unknown;
}

const captured = {
  outerView: null as RecordedOuterViewProps | null,
  composeButton: null as RecordedComposeButtonProps | null,
  spinnerColor: null as string | null,
  textStyle: null as Record<string, unknown> | null,
  textMaxLines: undefined as number | undefined,
};

const THEME_COLORS = {
  "--color-foreground": "#2a2d3a",
  "--color-screen": "#f0f1f5",
  "--color-primary": "#225ec4",
  "--color-primary-foreground": "#ffffff",
  "--color-danger": "#fce8eb",
  "--color-danger-foreground": "#a92b36",
  "--color-primary-text": "#225ec4",
  "--color-secondary": "#dcdfe8",
  "--color-secondary-foreground": "#2a2d3a",
  "--color-subtle-strong": "#dcdfe8",
  "--color-foreground-muted": "#585c72",
} as const;

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load Jetpack Compose or React Native views; the Android Button component stays real. */
vi.mock("react-native", () => ({
  View: (
    props: Children &
      RecordedOuterViewProps & {
        readonly accessible?: boolean;
        readonly accessibilityRole?: string;
      },
  ) => {
    if (props.accessibilityRole === "button") {
      captured.outerView = {
        accessibilityState: props.accessibilityState,
        onTouchStart: props.onTouchStart,
        onAccessibilityAction: props.onAccessibilityAction,
        style: props.style,
      };
    }
    return <div>{props.children}</div>;
  },
}));
vi.mock("./NativeThemeHost.android", () => ({
  NativeThemeHost: (props: Children) => <div>{props.children}</div>,
}));
vi.mock("@expo/ui/jetpack-compose", () => {
  const makeButton = () => (props: Children & RecordedComposeButtonProps) => {
    captured.composeButton = {
      enabled: props.enabled,
      onClick: props.onClick,
      contentPadding: props.contentPadding,
      modifiers: props.modifiers,
      colors: props.colors,
    };
    return <button type="button">{props.children}</button>;
  };
  return {
    Box: () => null,
    Button: makeButton(),
    FilledTonalButton: makeButton(),
    TextButton: makeButton(),
    LoadingIndicator: (props: { readonly color?: string }) => {
      captured.spinnerColor = props.color ?? null;
      return <i data-spinner="true" />;
    },
    Row: (props: Children) => <div>{props.children}</div>,
    RNHostView: (props: Children) => <div>{props.children}</div>,
    Text: (
      props: Children & {
        readonly style?: Record<string, unknown>;
        readonly maxLines?: number;
      },
    ) => {
      captured.textStyle = props.style ?? null;
      captured.textMaxLines = props.maxLines;
      return <span>{props.children}</span>;
    },
  };
});
vi.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  defaultMinSize: (opts: { readonly minHeight: number }) => ({ type: "defaultMinSize", ...opts }),
  fillMaxWidth: () => ({ type: "fillMaxWidth" }),
  size: (w: number, h: number) => ({ type: "size", w, h }),
}));
vi.mock("./AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("./useControlTheme", () => ({
  useControlTheme: () => ({ colors: THEME_COLORS, colorScheme: "light" }),
}));
vi.mock("../../features/settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ fontSize: 13, lineHeight: 18 }),
}));
vi.mock("./useAndroidControlSizing", () => ({
  useAndroidControlSizing: () => ({ scale: 1, mediumIconSize: 18 }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { Button } from "./Button.android";

function renderAndroidButton(element: ReactNode) {
  captured.outerView = null;
  captured.composeButton = null;
  captured.spinnerColor = null;
  captured.textStyle = null;
  captured.textMaxLines = undefined;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return {
    [Symbol.dispose]() {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

function hasOpacityHalf(style: unknown): boolean {
  if (!Array.isArray(style)) return false;
  return style.some(
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      "opacity" in entry &&
      (entry as { opacity: number }).opacity === 0.5,
  );
}

describe("Button.android", () => {
  it("keeps tone colors and label-colored spinner without 0.5 opacity when busyAppearance is active", () => {
    {
      using _view = renderAndroidButton(
        <Button
          label="Merging..."
          tone="primary"
          loading
          disabled
          busyAppearance="active"
          fullWidth
          size="large"
          onPress={vi.fn()}
        />,
      );
      expect(captured.composeButton?.enabled).toBe(false);
      expect(captured.outerView?.accessibilityState).toEqual({ disabled: true, busy: true });
      expect(hasOpacityHalf(captured.outerView?.style)).toBe(false);
      expect(captured.composeButton?.colors?.disabledContainerColor).toBe(
        THEME_COLORS["--color-primary"],
      );
      expect(captured.composeButton?.colors?.disabledContentColor).toBe(
        THEME_COLORS["--color-primary-foreground"],
      );
      expect(captured.spinnerColor).toBe(THEME_COLORS["--color-primary-foreground"]);
    }
    {
      using _view = renderAndroidButton(
        <Button
          label="Declining..."
          tone="danger"
          loading
          disabled
          busyAppearance="active"
          size="large"
          onPress={vi.fn()}
        />,
      );
      expect(captured.composeButton?.enabled).toBe(false);
      expect(hasOpacityHalf(captured.outerView?.style)).toBe(false);
      expect(captured.composeButton?.colors?.disabledContainerColor).toBe(
        THEME_COLORS["--color-danger"],
      );
      expect(captured.composeButton?.colors?.disabledContentColor).toBe(
        THEME_COLORS["--color-danger-foreground"],
      );
      expect(captured.spinnerColor).toBe(THEME_COLORS["--color-danger-foreground"]);
    }
  });

  it("keeps default loading and non-loading disabled buttons muted as before", () => {
    {
      using _view = renderAndroidButton(
        <Button label="Saving..." tone="primary" loading disabled onPress={vi.fn()} />,
      );
      expect(captured.composeButton?.enabled).toBe(false);
      expect(hasOpacityHalf(captured.outerView?.style)).toBe(true);
      expect(captured.composeButton?.colors?.disabledContainerColor).toBe(
        THEME_COLORS["--color-subtle-strong"],
      );
      expect(captured.composeButton?.colors?.disabledContentColor).toBe(
        THEME_COLORS["--color-foreground-muted"],
      );
      expect(captured.spinnerColor).toBe(THEME_COLORS["--color-foreground-muted"]);
    }
    {
      using _view = renderAndroidButton(
        <Button
          label="Approve and merge"
          tone="primary"
          disabled
          busyAppearance="active"
          onPress={vi.fn()}
        />,
      );
      expect(captured.composeButton?.enabled).toBe(false);
      expect(hasOpacityHalf(captured.outerView?.style)).toBe(true);
      expect(captured.composeButton?.colors?.disabledContainerColor).toBe(
        THEME_COLORS["--color-subtle-strong"],
      );
    }
  });

  it("forwards onTouchStart to onPressIn and keeps accessibility activate working with onPressCancel", () => {
    const order: string[] = [];
    const onPressIn = vi.fn(() => order.push("pressIn"));
    const onPressCancel = vi.fn(() => order.push("cancel"));
    const onPress = vi.fn(() => order.push("press"));
    {
      using _view = renderAndroidButton(
        <Button
          label="Approve and merge"
          tone="primary"
          onPressIn={onPressIn}
          onPressCancel={onPressCancel}
          onPress={onPress}
        />,
      );
      captured.outerView?.onTouchStart?.();
      expect(onPressIn).toHaveBeenCalledTimes(1);

      captured.outerView?.onAccessibilityAction?.();
      expect(order).toEqual(["pressIn", "cancel", "press"]);
    }
    {
      const disabledPressIn = vi.fn();
      const disabledPress = vi.fn();
      using _view = renderAndroidButton(
        <Button
          label="Merging..."
          tone="primary"
          loading
          onPressIn={disabledPressIn}
          onPress={disabledPress}
        />,
      );
      captured.outerView?.onTouchStart?.();
      captured.outerView?.onAccessibilityAction?.();
      expect(disabledPressIn).not.toHaveBeenCalled();
      expect(disabledPress).not.toHaveBeenCalled();
    }
  });

  it("gives size large vertical padding and centered multi-line text while leaving default size unchanged", () => {
    {
      using _view = renderAndroidButton(
        <Button label="Approve and merge" size="large" fullWidth onPress={vi.fn()} />,
      );
      expect(captured.composeButton?.modifiers).toEqual([
        { type: "defaultMinSize", minHeight: 48 },
        { type: "fillMaxWidth" },
      ]);
      expect(captured.composeButton?.contentPadding).toEqual({ top: 10, bottom: 10 });
      expect(captured.textStyle?.textAlign).toBe("center");
      expect(captured.textMaxLines).toBeUndefined();
    }
    {
      using _view = renderAndroidButton(<Button label="Save" onPress={vi.fn()} />);
      expect(captured.composeButton?.contentPadding).toBeUndefined();
      expect(captured.textStyle?.textAlign).toBeUndefined();
    }
  });
});
