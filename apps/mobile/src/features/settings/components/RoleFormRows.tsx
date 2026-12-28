import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, TextInput, useWindowDimensions, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Menu } from "../../../components/ui/Menu";
import { cn } from "../../../lib/cn";

/** Two texts beside each other, or below each other when large text needs the width. */
function PairedText(props: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 340 || fontScale >= 1.3;
  return (
    <View
      className={cn("min-w-0 flex-1", !stacked && "flex-row items-center justify-between gap-3")}
    >
      <Text
        textRole="body"
        className={cn(
          "text-foreground",
          !stacked && "shrink-0",
          props.strong && "font-t3-semibold",
        )}
      >
        {props.label}
      </Text>
      <Text
        textRole="footnote"
        className={cn("text-foreground-muted", !stacked && "shrink text-right")}
      >
        {props.value}
      </Text>
    </View>
  );
}

export function RoleNote({ children }: { readonly children: ReactNode }) {
  return (
    <Text textRole="footnote" className="px-4 pb-3 text-foreground-muted">
      {children}
    </Text>
  );
}

export function RoleInputRow(props: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (value: string) => void;
  readonly disabled: boolean;
  readonly counter?: string;
  readonly placeholder?: string | undefined;
  readonly multiline?: boolean;
  readonly literal?: boolean;
}) {
  return (
    <View className="gap-1.5 px-4 py-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
          {props.label}
        </Text>
        {props.counter === undefined ? null : (
          <Text textRole="footnote" className="text-foreground-muted">
            {props.counter}
          </Text>
        )}
      </View>
      <TextInput
        accessibilityLabel={props.label}
        value={props.value}
        editable={!props.disabled}
        multiline={props.multiline}
        textAlignVertical={props.multiline ? "top" : "center"}
        autoCapitalize={props.literal ? "none" : "sentences"}
        autoCorrect={props.literal ? false : undefined}
        placeholder={props.placeholder}
        placeholderTextColorClassName="accent-foreground-muted"
        onChangeText={props.onChangeText}
        className={cn(
          "font-sans text-base text-foreground",
          props.multiline ? "min-h-24" : "min-h-12",
          props.disabled && "opacity-55",
        )}
      />
    </View>
  );
}

export function RoleChoiceRow<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly disabled: boolean;
  readonly onSelect: (value: Value) => void;
}) {
  const gt = useGT();
  const value = props.options.find((option) => option.value === props.value)?.label ?? props.value;
  const row = (
    <>
      <PairedText label={props.label} value={value} />
      {props.disabled ? null : (
        <SymbolView name="chevron.down" size={14} tintColorClassName="accent-chevron" />
      )}
    </>
  );
  const className = "min-h-14 flex-row items-center gap-3 px-4 py-2.5";
  if (props.disabled) {
    return (
      <View accessible className={className}>
        {row}
      </View>
    );
  }
  return (
    <Menu
      actions={props.options.map((option) => ({
        id: option.value,
        title: option.label,
        state: option.value === props.value ? ("on" as const) : undefined,
      }))}
      onPressAction={({ nativeEvent }) => {
        const picked = props.options.find((option) => option.value === nativeEvent.event);
        if (picked) props.onSelect(picked.value);
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ label: props.label }}, ${{ value }}`}
        className={cn(className, "active:opacity-70")}
      >
        {row}
      </Pressable>
    </Menu>
  );
}

/** A part of a role that starts closed and says in one line what is in it. */
export function RoleFoldedPart(props: {
  readonly title: string;
  readonly summary: string;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <View className="border-t border-border-subtle">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={gt`${{ label: props.title }}, ${{ value: props.summary }}`}
        accessibilityState={{ expanded: open }}
        className="min-h-14 flex-row items-center gap-3 px-4 py-2.5 active:opacity-70"
        onPress={() => setOpen(!open)}
      >
        <PairedText strong label={props.title} value={props.summary} />
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={14}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {open ? <View className="pb-2">{props.children}</View> : null}
    </View>
  );
}
