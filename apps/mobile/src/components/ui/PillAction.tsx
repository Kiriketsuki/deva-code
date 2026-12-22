import { Pressable } from "react-native";

import { cn } from "../../lib/cn";
import { AppText as Text } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";

/** A compact pill button for a card's action row, with a full-size touch target. */
export function PillAction(props: {
  readonly label: string;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  readonly disabled?: boolean;
  readonly primary?: boolean;
  /** Set on a button that opens and folds content. */
  readonly expanded?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      disabled={props.disabled}
      accessibilityState={{ disabled: !!props.disabled, expanded: props.expanded }}
      className={cn(
        "min-h-[44px] min-w-[44px] shrink flex-row items-center justify-center gap-1.5 rounded-full px-3 active:opacity-70",
        props.primary ? "bg-primary" : "bg-secondary",
        props.disabled && "opacity-50",
      )}
      onPress={props.onPress}
    >
      {props.icon ? (
        <SymbolView
          name={props.icon}
          size={14}
          tintColorClassName={
            props.primary ? "accent-primary-foreground" : "accent-secondary-foreground"
          }
        />
      ) : null}
      <Text
        textRole="footnote"
        className={cn(
          "shrink text-center font-t3-semibold",
          props.primary ? "text-primary-foreground" : "text-secondary-foreground",
        )}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}
