import {
  resolveProviderSkillSourceKind,
  type ProviderSkillSourceKind,
} from "@deva/client-runtime/providerSkills";
import { MERGE_OVERRIDE_COPY } from "@deva/client-runtime/state/thread-governance";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  PullRequestContextMetadata,
  ScopedThreadRef,
  ServerProviderSkill,
  ServerProviderSlashCommand,
} from "@deva/contracts";
import type { ComposerTriggerKind } from "@deva/shared/composerTrigger";
import { formatProviderSkillDisplayName } from "@deva/shared/inlineSkills";
import { type M, type Msg, msg, useMessages } from "gt-react-native";
import { memo } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/EnvironmentMachineSymbol";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { usePreventHeaderMinimization } from "../../components/ui/useBarInset";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { ProviderIcon } from "../../components/ProviderIcon";
import type { MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import type { ModelOption } from "../../lib/modelOptions";
import { pullRequestStatus } from "../pull-requests/pullRequestStatus";
export type ComposerCommandItem =
  | {
      readonly id: string;
      readonly type: "pull-request";
      readonly pullRequest: PullRequestContextMetadata;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "path";
      readonly path: string;
      readonly kind: "file" | "directory";
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "thread";
      readonly thread: ScopedThreadRef;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "environment";
      readonly environmentId: EnvironmentId;
      readonly machine: EnvironmentMachineKind;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "slash-command";
      readonly command: string;
      readonly label: string;
      readonly description: string;
      /** Set for a command that switches something on and off. */
      readonly isOn?: boolean;
    }
  | {
      readonly id: string;
      readonly type: "provider-slash-command";
      readonly command: ServerProviderSlashCommand;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "skill";
      readonly skill: ServerProviderSkill;
      readonly label: string;
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly type: "model";
      readonly option: ModelOption;
      readonly label: string;
      readonly description: string;
    };

interface ComposerCommandPopoverProps {
  readonly items: ReadonlyArray<ComposerCommandItem>;
  readonly triggerKind: ComposerTriggerKind | null;
  readonly isLoading: boolean;
  readonly error?: string | null;
  readonly onSelect: (item: ComposerCommandItem) => void;
}

function PopoverSurface(props: { readonly children: React.ReactNode; readonly style?: ViewStyle }) {
  const baseStyle: ViewStyle = {
    flexShrink: 1,
    borderRadius: 16,
    overflow: "hidden",
    ...props.style,
  };

  return (
    <GlassSurface
      glassEffectStyle="clear"
      tintColorClassName="accent-glass-surface"
      style={baseStyle}
    >
      {props.children}
    </GlassSurface>
  );
}

const SKILL_SOURCE_SYMBOL_BY_KIND: Record<ProviderSkillSourceKind, AppSymbolName> = {
  app: "square.grid.2x2",
  repo: "folder",
  project: "folder",
  central: "doc.text",
  personal: "person.crop.circle",
  system: "gearshape",
  other: "cube",
};

const SKILL_SOURCE_LABEL_BY_KIND: Record<ProviderSkillSourceKind, string | Msg> = {
  app: msg({ context: "skill source badge" })`App`,
  repo: msg({ context: "skill source badge" })`Repo`,
  project: msg({ context: "skill source badge" })`Project`,
  central: msg({ context: "skill source badge" })`Central`,
  personal: msg({ context: "skill source badge" })`Personal`,
  system: msg({ context: "skill source badge" })`System`,
  other: msg({ context: "skill source badge" })`Native`,
};

const SKILL_UNLOCK_ON_SEND_LABEL = msg({
  context: "skill composer badge",
})`Unlock on send`;

function itemIcon(item: ComposerCommandItem, m: M): AppSymbolName | null {
  switch (item.type) {
    case "pull-request":
      return pullRequestStatus(item.pullRequest, m).icon;
    case "slash-command":
    case "provider-slash-command":
      return "terminal";
    case "skill":
      return SKILL_SOURCE_SYMBOL_BY_KIND[resolveProviderSkillSourceKind(item.skill)];
    case "path":
    case "model":
      return null;
    case "thread":
      return "text.bubble";
    case "environment":
      return ENVIRONMENT_MACHINE_SYMBOLS[item.machine];
  }
}

function groupLabel(
  triggerKind: ComposerTriggerKind | null,
  items: ReadonlyArray<ComposerCommandItem>,
  resolve: MessageResolver,
): string | null {
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg("Pull requests"));
    case "slash-command":
      return resolve(msg("Commands"));
    case "skill":
      return resolve(msg("Skills"));
    case "path":
      return items.every((item) => item.type === "path")
        ? resolve(msg("Files"))
        : resolve(msg("Mentions"));
    default:
      return null;
  }
}

function emptyText(
  triggerKind: ComposerTriggerKind | null,
  isLoading: boolean,
  resolve: MessageResolver,
): string {
  if (isLoading) {
    return triggerKind === "path" ? resolve(msg("Searching files…")) : resolve(msg("Loading…"));
  }
  switch (triggerKind) {
    case "pull-request":
      return resolve(msg("No matching pull requests."));
    case "path":
      return resolve(msg("No matching mentions."));
    case "skill":
      return resolve(msg("No skills found."));
    case "slash-command":
      return resolve(msg("No matching commands."));
    default:
      return resolve(msg("No results."));
  }
}

const CommandRow = memo(function CommandRow(props: {
  readonly item: ComposerCommandItem;
  readonly onPress: () => void;
  readonly isLast: boolean;
  readonly isSlashSkill: boolean;
}) {
  const m = useMessages();
  const iconName = itemIcon(props.item, m);
  const switchState = props.item.type === "slash-command" ? props.item.isOn : undefined;
  // Matches ListRowLayout: large text stacks the description instead of squeezing it.
  const stacked = useWindowDimensions().fontScale >= 1.5 && switchState !== undefined;
  const label = (
    <Text
      className={cn(
        "shrink-0 text-base font-t3-medium text-foreground",
        props.item.type === "thread" && "max-w-[45%]",
      )}
      numberOfLines={stacked ? undefined : 1}
    >
      {props.isSlashSkill && props.item.type === "skill" ? (
        <>
          <Text className="text-foreground-muted">skill:</Text>
          {formatProviderSkillDisplayName(props.item.skill)}
        </>
      ) : (
        props.item.label
      )}
    </Text>
  );
  const description = props.item.description ? (
    <Text
      className={cn("text-xs text-foreground-muted", !stacked && "min-w-0 flex-1")}
      numberOfLines={stacked ? undefined : switchState === undefined ? 1 : 2}
    >
      {props.item.description}
    </Text>
  ) : null;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      className="min-h-[44px] flex-row items-center gap-2.5 border-border px-3.5 py-2.5 active:opacity-60"
      style={{ borderBottomWidth: props.isLast ? 0 : StyleSheet.hairlineWidth }}
    >
      {props.item.type === "path" ? (
        <PierreEntryIcon path={props.item.path} kind={props.item.kind} size={16} />
      ) : props.item.type === "model" ? (
        <ProviderIcon
          iconUrl={props.item.option.providerIconUrl}
          provider={props.item.option.providerDriver}
          size={16}
        />
      ) : iconName ? (
        <SymbolView
          name={iconName}
          size={14}
          tintColorClassName={
            props.item.type === "pull-request"
              ? pullRequestStatus(props.item.pullRequest, m).tint
              : "accent-icon-subtle"
          }
          type="monochrome"
        />
      ) : null}
      {stacked ? (
        <View className="min-w-0 flex-1 gap-0.5">
          {label}
          {description}
        </View>
      ) : (
        <>
          {label}
          {description}
        </>
      )}
      {switchState === undefined ? null : (
        <View className="ms-auto rounded-sm bg-secondary px-1.5 py-0.5">
          <Text className="text-xs font-t3-medium text-secondary-foreground">
            {m(switchState ? MERGE_OVERRIDE_COPY.on : MERGE_OVERRIDE_COPY.off)}
          </Text>
        </View>
      )}
      {props.item.type === "skill" ? (
        <View className="ms-auto flex-row items-center gap-1.5">
          {props.item.skill.templateLocked === true ? (
            <View className="rounded-sm border border-border px-1.5 py-0.5">
              <Text className="text-3xs font-t3-medium text-foreground-muted">
                {m(SKILL_UNLOCK_ON_SEND_LABEL)}
              </Text>
            </View>
          ) : null}
          <View className="rounded-sm bg-secondary px-1.5 py-0.5">
            <Text className="text-3xs font-t3-medium text-secondary-foreground">
              {m(SKILL_SOURCE_LABEL_BY_KIND[resolveProviderSkillSourceKind(props.item.skill)])}
            </Text>
          </View>
        </View>
      ) : null}
    </Pressable>
  );
});

export const ComposerCommandPopover = memo(function ComposerCommandPopover(
  props: ComposerCommandPopoverProps,
) {
  const m = useMessages();
  // UIKit can treat the results as the screen's main scroll view and resize the menu mid-swipe.
  usePreventHeaderMinimization();
  const label = groupLabel(props.triggerKind, props.items, m);

  return (
    <PopoverSurface>
      {label ? (
        <View className="px-3.5 pt-2.5 pb-1">
          <Text className="text-3xs font-t3-bold tracking-[0.8px] uppercase text-foreground-muted">
            {label}
          </Text>
        </View>
      ) : null}
      {props.items.length > 0 ? (
        <ScrollView
          className="max-h-[180px]"
          keyboardShouldPersistTaps="always"
          showsVerticalScrollIndicator={false}
        >
          {props.items.map((item, index) => (
            <CommandRow
              key={item.id}
              item={item}
              onPress={() => props.onSelect(item)}
              isLast={index === props.items.length - 1}
              isSlashSkill={props.triggerKind === "slash-command" && item.type === "skill"}
            />
          ))}
        </ScrollView>
      ) : (
        <View className="px-3.5 py-2.5">
          <Text className="text-xs text-foreground-tertiary">
            {props.error ?? emptyText(props.triggerKind, props.isLoading, m)}
          </Text>
        </View>
      )}
    </PopoverSurface>
  );
});
