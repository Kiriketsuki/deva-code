import { Pressable, View } from "react-native";

import { cn } from "../../lib/cn";
import { AppText as Text } from "./AppText";
import { SymbolView, type AppSymbolName } from "./AppSymbol";
import { BusyMark } from "./BusyMark";

/** A compact pill button for a card's action row, with a full-size touch target. */
export function PillAction(props: {
  readonly label: string;
  readonly maxFontSizeMultiplier?: number | undefined;
  readonly accessibilityLabel?: string;
  readonly icon?: AppSymbolName;
  readonly disabled?: boolean;
  readonly primary?: boolean;
  /** Set on a button that opens and folds content. */
  readonly expanded?: boolean;
  /** Set on a button that can show that its command runs. The pill always keeps room for it. */
  readonly busyLabel?: string;
  readonly busy?: boolean;
  readonly onPress: () => void;
}) {
  const { busyLabel } = props;
  const busy = props.busy === true && busyLabel !== undefined;
  const disabled = props.disabled === true || busy;
  const textClassName = cn(
    "shrink text-center font-t3-semibold",
    props.primary ? "text-primary-foreground" : "text-secondary-foreground",
  );
  const tint = props.primary ? "accent-primary-foreground" : "accent-secondary-foreground";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={
        props.accessibilityLabel ??
        (busyLabel === undefined ? undefined : busy ? busyLabel : props.label)
      }
      disabled={disabled}
      accessibilityState={{ disabled, busy, expanded: props.expanded }}
      className={cn(
        "min-h-[44px] min-w-[44px] shrink items-center justify-center rounded-full px-3 active:opacity-70",
        props.primary ? "bg-primary" : "bg-secondary",
        disabled && !busy && "opacity-50",
      )}
      onPress={props.onPress}
    >
      <View className={cn("flex-row items-center justify-center gap-1.5", busy && "opacity-0")}>
        {props.icon ? <SymbolView name={props.icon} size={14} tintColorClassName={tint} /> : null}
        <Text
          textRole="footnote"
          maxFontSizeMultiplier={props.maxFontSizeMultiplier}
          className={textClassName}
        >
          {props.label}
        </Text>
      </View>
      {busyLabel !== undefined ? (
        // Holds the width of the busy text before the tap, so the row never moves.
        <View className="h-0 flex-row gap-1.5 overflow-hidden opacity-0">
          <View className="w-5" />
          <Text
            textRole="footnote"
            maxFontSizeMultiplier={props.maxFontSizeMultiplier}
            className={textClassName}
          >
            {busyLabel}
          </Text>
        </View>
      ) : null}
      {busy ? (
        <View className="absolute inset-0 flex-row items-center justify-center gap-1.5 px-3">
          <BusyMark colorClassName={tint} />
          {/* The mark takes room from the text, and a wrap would split its one word. */}
          <Text
            textRole="footnote"
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.85}
            maxFontSizeMultiplier={props.maxFontSizeMultiplier}
            className={textClassName}
          >
            {busyLabel}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}
