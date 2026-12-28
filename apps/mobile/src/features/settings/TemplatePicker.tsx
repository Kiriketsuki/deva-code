import {
  isBuiltInEnvironmentTemplateId,
  type BuiltInEnvironmentTemplateId,
  type EnvironmentTemplate,
} from "@deva/contracts";
import { groupTemplateTiles } from "@deva/client-runtime/state/constitution-role";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import * as Haptics from "expo-haptics";
import { useMessages } from "gt-react-native";
import { Pressable, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { cn } from "../../lib/cn";

export const roleIcons = {
  default: "line.3.horizontal",
  minimal: "bubble.left",
  owner: "crown",
  orchestrator: "flowchart",
  answerer: "questionmark.bubble",
  coder: "chevron.left.forwardslash.chevron.right",
  fix: "wrench.and.screwdriver",
  review: "checkmark",
  plan: "doc.text",
  research: "magnifyingglass",
  "browser-qa": "macwindow",
} satisfies Record<BuiltInEnvironmentTemplateId, AppSymbolName>;

export function TemplatePickerRow(props: {
  readonly label: string;
  readonly value: string;
  readonly onPress: () => void;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stacked = width < 340 || fontScale >= 1.3;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[props.label, props.value].join(", ")}
      className="min-h-[48px] flex-row items-center gap-2 px-4 py-2.5 active:opacity-60"
      onPress={props.onPress}
    >
      <View className={cn("flex-1", !stacked && "flex-row items-center justify-between gap-2")}>
        <Text textRole="body" className="text-foreground">
          {props.label}
        </Text>
        <Text
          textRole="body"
          className={cn("text-foreground-muted", !stacked && "shrink text-right")}
        >
          {props.value}
        </Text>
      </View>
      <SymbolView name="chevron.right" size={14} tintColorClassName="accent-chevron" />
    </Pressable>
  );
}

export function TemplatePicker(props: {
  readonly templates: readonly EnvironmentTemplate[];
  readonly selectedId: string | null;
  readonly disabledReason?: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly onBack: () => void;
}) {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const singleColumn = width < 340 || fontScale >= 1.3;
  const disabled = props.disabledReason !== undefined;
  return (
    <ScreenScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-3.5 pt-3.5 gap-3.5"
      contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
    >
      {disabled ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {props.disabledReason}
        </Text>
      ) : null}
      {groupTemplateTiles(props.templates).map((group) => (
        <View key={group.templates[0]!.id} className="gap-[7px]">
          <Text
            accessibilityRole="header"
            textRole="label"
            className="pl-1.5 font-t3-semibold text-foreground-muted"
          >
            {m(group.title)}
          </Text>
          <View className="flex-row flex-wrap justify-between gap-y-[9px]">
            {group.templates.map((template) => {
              const preset =
                template.builtIn && isBuiltInEnvironmentTemplateId(template.id)
                  ? template.id
                  : null;
              const owner = preset === "owner";
              const checked = template.id === props.selectedId;
              const description = templatePickerDescription(template, m);
              return (
                <Pressable
                  key={template.id}
                  accessibilityRole="radio"
                  accessibilityLabel={template.name}
                  accessibilityHint={description || undefined}
                  accessibilityState={{ checked, disabled }}
                  disabled={disabled}
                  onPress={() => {
                    if (disabled) return;
                    void Haptics.selectionAsync();
                    props.onSelect(template.id);
                    props.onBack();
                  }}
                  className={cn(
                    "rounded-2xl border-[1.5px] px-[13px] py-3 active:opacity-60",
                    owner || singleColumn ? "w-full" : "w-[48.7%]",
                    owner ? "min-h-16 flex-row items-center gap-3" : "min-h-[98px] gap-[7px]",
                    checked
                      ? "border-primary-text bg-primary/15"
                      : "border-transparent bg-grouped-card",
                    disabled && "opacity-60",
                  )}
                >
                  <SymbolView
                    name={preset ? roleIcons[preset] : "square.grid.2x2"}
                    size={owner ? 25 : 21}
                    tintColorClassName={checked ? "accent-primary-text" : "accent-icon-muted"}
                  />
                  <View className={owner ? "flex-1" : undefined}>
                    <Text textRole="body">{template.name}</Text>
                    {description ? (
                      <Text
                        textRole="label"
                        className="text-foreground-muted"
                        numberOfLines={fontScale > 1 ? undefined : 2}
                      >
                        {description}
                      </Text>
                    ) : null}
                  </View>
                  {checked ? (
                    <View className={owner ? undefined : "absolute right-[11px] top-[11px]"}>
                      <SymbolView
                        name="checkmark.circle.fill"
                        size={21}
                        tintColorClassName="accent-primary-text"
                      />
                    </View>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}
    </ScreenScrollView>
  );
}
