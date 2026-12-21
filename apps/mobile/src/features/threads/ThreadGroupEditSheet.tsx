import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  editedThreadGroup,
  groupIconNames,
  groupIconSvg,
  groupIconColorLabels,
} from "@deva/client-runtime/thread-group-editor";
import { ProjectIconColor, type ProjectIconOverride, type ThreadGroup } from "@deva/contracts";
import { PROJECT_ICON_COLORS } from "@deva/shared/mobileTheme";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { ProjectIconGlyphView } from "../../components/ProjectFavicon";
import { AppText, AppTextInput } from "../../components/ui/AppText";
import { canNestThreadGroup } from "@deva/client-runtime/state/thread-topology";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { environmentThreadShells } from "../../state/threads";
import { Button } from "../../components/ui/Button";
import { FitSheet } from "../../components/ui/FitSheet";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { mobilePreferencesAtom } from "../../state/preferences";
import { THREAD_LIST_GROUP_INSETS } from "./thread-list-row-appearance";
import { editThreadGroup, threadGroupDraft } from "./threadGroupActions";

export function ThreadGroupTint(props: {
  readonly color: ProjectIconColor;
  readonly heading?: boolean;
  readonly end: boolean;
}) {
  const { colorScheme } = useControlTheme();
  const enabled = useAtomValue(
    mobilePreferencesAtom,
    (prefs) => AsyncResult.isSuccess(prefs) && prefs.value.sidebarThreadGroupTint === true,
  );
  return enabled ? (
    <View
      pointerEvents="none"
      className="absolute inset-y-0"
      style={{
        opacity: colorScheme === "dark" ? 0.1 : 0.08,
        left: 8 - THREAD_LIST_GROUP_INSETS.marginLeft,
        right: props.heading ? 8 : 8 - THREAD_LIST_GROUP_INSETS.marginLeft,
        backgroundColor: PROJECT_ICON_COLORS[props.color],
        borderTopLeftRadius: props.heading ? 10 : 0,
        borderTopRightRadius: props.heading ? 10 : 0,
        borderBottomLeftRadius: props.end ? 10 : 0,
        borderBottomRightRadius: props.end ? 10 : 0,
      }}
    />
  ) : null;
}

export function ThreadGroupIcon({ icon, size }: { icon: ProjectIconOverride; size: number }) {
  return icon.kind === "lucide" ? (
    <SvgXml xml={groupIconSvg(icon)} width={size} height={size} />
  ) : (
    <ProjectIconGlyphView glyph={icon} size={size} />
  );
}

export function ThreadGroupEditSheet({ route }: StaticScreenProps<ThreadGroup>) {
  const group = route.params;
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState(() => threadGroupDraft(group));
  const [search, setSearch] = useState("");
  const groups = useAtomValue(environmentThreadShells.listedThreadGroupsAtom);
  // The server checks depth and cycles too. This list offers only parents it accepts.
  const parents = groups.filter(
    (candidate) => candidate.id !== group.id && canNestThreadGroup(group.id, candidate.id, groups),
  );
  const parent = groups.find((candidate) => candidate.id === draft.parentGroupId);
  const invalidParent =
    draft.parentGroupId !== draft.originalParentGroupId &&
    draft.parentGroupId !== null &&
    !parents.some((candidate) => candidate.id === draft.parentGroupId);
  const next = invalidParent ? null : editedThreadGroup(draft);
  const parentLabel = parent?.name ?? draft.parentGroupId ?? gt`No parent`;
  const modes = [
    { value: "lucide", label: gt`Icon` },
    { value: "emoji", label: gt`Emoji` },
    { value: "monogram", label: gt`Monogram` },
  ] as const;
  const field = draft.mode === "emoji" ? "emoji" : "letters";
  const inputLabel =
    draft.mode === "lucide" ? gt`Search` : draft.mode === "emoji" ? gt`Emoji` : gt`Letters`;
  const inputStyle = "min-h-12 rounded-xl bg-subtle px-4 text-base";
  const names = draft.mode === "lucide" ? groupIconNames(search) : [];
  return (
    <FitSheet
      avoidsKeyboard
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      header={
        <SheetHeader
          title={gt`Edit group`}
          onCancel={() => navigation.goBack()}
          confirm={{
            label: gt`Save`,
            disabled: !next,
            onPress: () => {
              if (!next) return;
              editThreadGroup(draft, m);
              navigation.goBack();
            },
          }}
        />
      }
      footer={
        draft.mode !== "lucide" || draft.iconName ? (
          <Button
            fullWidth
            tone="text"
            label={gt`Remove icon`}
            onPress={() => setDraft({ ...draft, mode: "lucide", iconName: undefined })}
          />
        ) : null
      }
    >
      <View className="flex-row items-center gap-3">
        {next?.icon ? <ThreadGroupIcon icon={next.icon} size={28} /> : null}
        <AppTextInput
          className={`${inputStyle} flex-1`}
          accessibilityLabel={gt`Group name`}
          placeholder={gt`Group name`}
          maxLength={80}
          value={draft.name}
          onChangeText={(name) => setDraft({ ...draft, name })}
        />
      </View>
      {parents.length > 0 || draft.parentGroupId ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={gt`Parent group: ${{ name: parentLabel }}`}
          actions={[{ id: "", name: gt`No parent` }, ...parents].map((candidate) => ({
            id: "parent:" + candidate.id,
            title: candidate.name,
            state: candidate.id === (draft.parentGroupId ?? "") ? "on" : "off",
          }))}
          onPressAction={({ nativeEvent }) => {
            const id = nativeEvent.event.slice("parent:".length);
            if (!id || parents.some((candidate) => candidate.id === id))
              setDraft({ ...draft, parentGroupId: id || null });
          }}
        >
          <View className="min-h-12 flex-row items-center gap-3 rounded-xl bg-subtle px-4">
            <AppText className="text-base text-foreground">{gt`Parent group`}</AppText>
            <AppText
              className="flex-1 text-right text-base text-foreground-muted"
              numberOfLines={1}
            >
              {parentLabel}
            </AppText>
            <SymbolView
              name="chevron.down"
              size={14}
              tintColorClassName="accent-foreground-muted"
            />
          </View>
        </Menu>
      ) : null}
      <SegmentedControl
        options={modes}
        selected={draft.mode}
        onSelect={(mode) => setDraft({ ...draft, mode })}
      />
      <AppTextInput
        key={draft.mode}
        className={inputStyle}
        autoCorrect={false}
        autoCapitalize="none"
        accessibilityLabel={inputLabel}
        placeholder={inputLabel}
        value={draft.mode === "lucide" ? search : draft[field]}
        onChangeText={(value) =>
          draft.mode === "lucide" ? setSearch(value) : setDraft({ ...draft, [field]: value })
        }
      />
      {draft.mode !== "emoji" ? (
        <View className="flex-row flex-wrap">
          {ProjectIconColor.literals.map((color) => (
            <Pressable
              key={color}
              accessibilityRole="button"
              accessibilityLabel={m(groupIconColorLabels[color])}
              accessibilityState={{ selected: draft.color === color }}
              className="size-[44px] items-center justify-center"
              onPress={() =>
                setDraft({ ...draft, color, iconName: draft.iconName ?? "folder-code" })
              }
            >
              <View
                className="size-8 items-center justify-center rounded-full"
                style={{
                  borderColor: PROJECT_ICON_COLORS[color],
                  borderWidth: draft.color === color ? 2 : 0,
                }}
              >
                <View
                  className="size-6 rounded-full"
                  style={{ backgroundColor: PROJECT_ICON_COLORS[color] }}
                />
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
      {draft.mode === "lucide" ? (
        <View className="flex-row flex-wrap">
          {names.length === 0 ? (
            <AppText className="text-sm text-foreground-muted">{gt`No results`}</AppText>
          ) : null}
          {names.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityLabel={name}
              accessibilityState={{ selected: draft.iconName === name }}
              className={
                draft.iconName === name
                  ? "size-[44px] items-center justify-center rounded-xl bg-subtle"
                  : "size-[44px] items-center justify-center"
              }
              onPress={() => setDraft({ ...draft, iconName: name })}
            >
              <ThreadGroupIcon icon={{ kind: "lucide", name, color: draft.color }} size={22} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </FitSheet>
  );
}
