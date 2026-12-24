import type { ReactNode } from "react";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { Pressable } from "react-native";
import { AppActivityIndicator } from "./AppActivityIndicator";
import { AppText } from "./AppText";
import { cn } from "../../lib/cn";

export interface ButtonProps {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  /** A mark that is not a system symbol, such as a provider's logo; shown in place of `icon`. */
  readonly leading?: ReactNode;
  readonly onPress: () => void;
  readonly onPressIn?: () => void;
  readonly onPressCancel?: () => void;
  readonly disabled?: boolean;
  readonly accessibilityHint?: string;
  readonly loading?: boolean;
  readonly busyAppearance?: "muted" | "active";
  readonly tone?: "primary" | "secondary" | "danger" | "text" | "contrast";
  readonly fullWidth?: boolean;
  readonly size?: "default" | "compact" | "large";
}

const TONE_CLASS_NAMES = {
  contrast: ["bg-foreground", "text-screen"],
  primary: ["bg-primary", "text-primary-foreground"],
  secondary: ["bg-secondary", "text-secondary-foreground"],
  danger: ["bg-danger", "text-danger-foreground"],
  text: ["bg-transparent", "text-primary-text"],
} as const;

export function Button(props: ButtonProps) {
  const [containerClassName, labelClassName] = TONE_CLASS_NAMES[props.tone ?? "secondary"];
  const disabled = Boolean(props.disabled || props.loading);
  const keepActiveAppearance = Boolean(props.loading && props.busyAppearance === "active");
  const mutedAppearance = disabled && !keepActiveAppearance;
  const activeAccentClassName = labelClassName.replace("text-", "accent-");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      accessibilityState={{ disabled, busy: Boolean(props.loading) }}
      disabled={disabled}
      onPress={props.onPress}
      onPressIn={props.onPressIn}
      onTouchCancel={props.onPressCancel}
      className={cn(
        "flex-row items-center justify-center gap-2 rounded-full active:opacity-70",
        props.size === "compact"
          ? "min-h-10 px-5"
          : props.size === "large"
            ? "min-h-[48px] px-5 py-2.5"
            : "min-h-[44px] px-6 android:min-h-[48px]",
        props.fullWidth ? "w-full" : "self-start",
        mutedAppearance ? "bg-subtle-strong" : containerClassName,
        props.disabled && !keepActiveAppearance && "opacity-50",
      )}
    >
      {props.loading ? (
        <AppActivityIndicator
          colorClassName={keepActiveAppearance ? activeAccentClassName : "accent-foreground-muted"}
        />
      ) : props.leading ? (
        props.leading
      ) : props.icon ? (
        <SymbolView
          name={props.icon}
          size={18}
          tintColorClassName={mutedAppearance ? "accent-foreground-muted" : activeAccentClassName}
        />
      ) : null}
      <AppText
        className={cn(
          "min-w-0 shrink text-center font-t3-medium",
          mutedAppearance ? "text-foreground-muted" : labelClassName,
        )}
      >
        {props.label}
      </AppText>
    </Pressable>
  );
}
