import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  describeAutonomousRequirements,
  describeMainMergePreset,
  formatOwnerMergeRuleAccessibilityLabel,
  mainMergePresetLabel,
  MERGE_RULES_COPY,
  MERGE_RULES_PRESETS,
  resolveOwnerCustomRoleMergeStatus,
  resolveOwnerMergeRule,
  resolveServerPresetSupport,
  selectFreshCachedConstitution,
} from "@deva/client-runtime/state/merge-rules";
import { runAtomCommand, squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  buildConstitutionPatch,
  constitutionDraftFrom,
  isConstitutionDraftDirty,
  isRoleSelectionChanged,
  isThreadConstitutionRevisionConflictError,
  type ConstitutionDraft,
} from "@deva/client-runtime/state/thread-constitution";
import {
  findCustomRoleDefinition,
  listSelectableRoles,
  resolveCurrentDefaultPrompt,
  selectableRoleKey,
} from "@deva/client-runtime/state/thread-governance";
import {
  renderThreadConstitutionPrompt,
  renderEffectiveAuthorityHeader,
  resolveMainMergeGrant,
  type MainMergeGrantInput,
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  type ScopedThreadRef,
  type ThreadConstitution,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useEffect, useRef, useState, type ComponentRef } from "react";
import { Platform, ScrollView, View, Switch } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { resolveMobileThreadRoleLabel, ROLE_LABELS } from "../../lib/threadRoleLabels";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectSettingsEnvironment } from "../settings/settings-environment-filter";

export type ThreadConstitutionRouteParams = ScopedThreadRef & {
  readonly focusSection?: "main-merges" | undefined;
};

const MAIN_MERGES_SCROLL_TOP_PADDING = 16;

/** Places the Main merges header under the sheet bar with the scroll view's top padding. */
export function computeMainMergesScrollY(layoutY: number, barOverlap: number): number {
  const minY = barOverlap > 0 ? -barOverlap : 0;
  return Math.max(minY, layoutY - barOverlap - MAIN_MERGES_SCROLL_TOP_PADDING);
}

export function ThreadConstitutionSheet({
  route,
}: StaticScreenProps<ThreadConstitutionRouteParams>) {
  const { environmentId, threadId, focusSection } = route.params;
  return (
    <ConstitutionEditor
      key={JSON.stringify([environmentId, threadId, focusSection ?? null])}
      environmentId={environmentId}
      threadId={threadId}
      focusSection={focusSection}
    />
  );
}

function ConstitutionEditor({
  environmentId,
  threadId,
  focusSection,
}: ThreadConstitutionRouteParams) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectSettingsEnvironment = useSelectSettingsEnvironment();
  const insets = useSafeAreaInsets();
  const barOverlap = useBarOverlap();
  const registry = use(RegistryContext);
  const scrollViewRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolledToFocusRef = useRef(false);
  const ref = scopeThreadRef(environmentId, threadId);
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(ref));
  const summary = useQuietThreadShell(ref)?.constitutionSummary;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canEdit = useAtomValue(threadConstitutionEnvironment.update.permissionAtom(environmentId));
  const update = useAtomCommand(threadConstitutionEnvironment.update, { reportFailure: false });
  const [edits, setEdits] = useState<{
    base: ThreadConstitution;
    draft: ConstitutionDraft;
    grant?: MainMergeGrantInput;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloadIndex, setReloadIndex] = useState(0);
  const [loadedIndex, setLoadedIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const loading = loadedIndex !== reloadIndex;
  const title = gt`Constitution`;
  const close = () => navigation.goBack();

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- an explicit editor open or reload requests the current server revision
  useEffect(() => {
    let active = true;
    void runAtomCommand(
      registry,
      threadConstitutionEnvironment.get,
      { environmentId, input: { threadId } },
      { reportFailure: false },
    ).then((result) => {
      if (!active) return;
      setLoadedIndex(reloadIndex);
      setLoadFailed(result._tag !== "Success");
      if (result._tag === "Success") {
        setEdits(null);
        setConflict(false);
        setError(null);
      }
    });
    return () => {
      active = false;
    };
  }, [registry, environmentId, threadId, reloadIndex]);

  // Keep the original revision while editing, even if another screen updates the cache.
  const original = edits?.base ?? cached;
  const base = constitutionDraftFrom(original);
  const draft = edits?.draft ?? base;
  const dirty = isConstitutionDraftDirty(base, draft) || edits?.grant !== undefined;
  const grant = edits?.grant
    ? resolveMainMergeGrant(edits.grant, { updatedAt: edits.base.updatedAt, updatedBy: "preview" })
    : (original?.mainMergeGrant ?? null);
  const preset = grant?.preset ?? "human_only";
  const freshSaved = selectFreshCachedConstitution(original, summary);
  const effectiveRule =
    freshSaved !== null
      ? resolveOwnerMergeRule(
          {
            savedGrant: freshSaved.mainMergeGrant,
            loading: settings === null,
            machinePaused: settings?.governanceMainAutoMergePaused ?? false,
            ...resolveOwnerCustomRoleMergeStatus(
              freshSaved.customRoleId,
              settings?.threadCustomRoles,
            ),
          },
          m,
        )
      : summary !== undefined
        ? resolveOwnerMergeRule(
            {
              preset: summary.mainMergePreset,
              serverPresetSupport: resolveServerPresetSupport(serverConfig?.environment),
              loading: settings === null,
              machinePaused: settings?.governanceMainAutoMergePaused ?? false,
              ...resolveOwnerCustomRoleMergeStatus(
                summary.customRoleId,
                settings?.threadCustomRoles,
              ),
            },
            m,
          )
        : null;
  const changeGrant = (next: MainMergeGrantInput) => {
    if (original && editable) setEdits({ base: original, draft, grant: next });
  };
  const editable = canEdit && original !== null && !loading && !saving;
  const change = (patch: Partial<ConstitutionDraft>) => {
    if (editable && original) setEdits({ ...edits, base: original, draft: { ...draft, ...patch } });
  };
  const roles = listSelectableRoles(settings);
  const roleKey = selectableRoleKey(draft.threadRole, draft.customRoleId);
  const customRole = findCustomRoleDefinition(settings, draft.customRoleId);
  const roleName = resolveMobileThreadRoleLabel({
    role: draft.threadRole,
    customRoleId: draft.customRoleId,
    customRoleName:
      draft.customRoleId === summary?.customRoleId ? summary?.customRoleName : undefined,
    settings,
    m,
  });
  const promptSnapshot = isRoleSelectionChanged(base, draft)
    ? resolveCurrentDefaultPrompt(draft, settings)
    : draft.promptSnapshot;
  const preview = {
    threadRole: draft.threadRole,
    ...(draft.customRoleId === undefined ? {} : { customRoleId: draft.customRoleId }),
    ...(draft.ownerScope === null ? {} : { ownerScope: draft.ownerScope }),
    stakeholders: draft.stakeholders,
    mainMergeGrant: grant,
    promptSnapshot,
    threadDoc: draft.threadDoc,
  };
  const rendered = renderThreadConstitutionPrompt(preview, { customRole: customRole ?? null });
  const save = async () => {
    if (!editable || !original || !dirty || conflict) return;
    setSaving(true);
    setError(null);
    const result = await update({
      environmentId,
      input: {
        threadId,
        expectedRevision: original.revision,
        ...buildConstitutionPatch(base, draft),
        ...(edits?.grant ? { mainMergeGrant: edits.grant } : {}),
      },
    });
    setSaving(false);
    if (result._tag === "Success") {
      setEdits(null);
      setLoadFailed(false);
      return;
    }
    const failure = squashAtomCommandFailure(result);
    if (isThreadConstitutionRevisionConflictError(failure)) {
      setConflict(true);
    } else {
      setError(failure instanceof Error ? failure.message : gt`Could not save the Constitution.`);
    }
  };

  const content = (
    <ScrollView
      ref={scrollViewRef}
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-3 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {!canEdit ? (
        <Text className="text-sm text-foreground-muted">{gt`This Constitution is read-only.`}</Text>
      ) : null}
      {loading ? <Text className="text-sm text-foreground-muted">{gt`Loading…`}</Text> : null}
      {original ? (
        <>
          <Text className="text-xs text-foreground-muted">{gt`Revision ${{ revision: String(original.revision) }} · ${{ bytes: String(rendered.byteLength) }} / ${{ max: String(THREAD_CONSTITUTION_HARD_MAX_BYTES) }} B`}</Text>
          {rendered.truncated ? (
            <Text
              accessibilityRole="alert"
              className="text-sm text-danger-foreground"
            >{gt`The Constitution exceeds the byte limit and will be truncated.`}</Text>
          ) : null}
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Role: ${{ role: roleName }}`}
            actions={roles.map((role) => ({
              id: role.key,
              title: role.customRoleId ? role.name : m(ROLE_LABELS[role.threadRole]),
              state: role.key === roleKey ? "on" : "off",
              attributes: { disabled: !editable },
            }))}
            onPressAction={({ nativeEvent }) => {
              const role = roles.find((item) => item.key === nativeEvent.event);
              if (role) change({ threadRole: role.threadRole, customRoleId: role.customRoleId });
            }}
          >
            <View className="min-h-12 flex-row items-center justify-between gap-3 rounded-2xl bg-grouped-card px-4">
              <Text className="text-base text-foreground">{gt`Role`}</Text>
              <Text className="shrink text-base text-foreground-muted">{roleName}</Text>
            </View>
          </Menu>
          {original.threadRole === "owner" ? (
            <View
              className="gap-3"
              onLayout={(event) => {
                // Wait until the initial fetch clears the Loading line above this section.
                if (focusSection === "main-merges" && !loading && !scrolledToFocusRef.current) {
                  scrolledToFocusRef.current = true;
                  scrollViewRef.current?.scrollTo({
                    y: computeMainMergesScrollY(event.nativeEvent.layout.y, barOverlap),
                    animated: true,
                  });
                }
              }}
            >
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Text className="font-t3-semibold text-foreground">{gt`Main merges`}</Text>
                <Button
                  size="compact"
                  tone="text"
                  label={m(MERGE_RULES_COPY.mergeRulesTitle)}
                  accessibilityLabel={gt`Open Merge rules`}
                  onPress={() => {
                    selectSettingsEnvironment?.(environmentId);
                    navigation.navigate("SettingsGovernance", { environmentId });
                  }}
                />
              </View>
              {effectiveRule ? (
                <View
                  accessible
                  accessibilityLabel={formatOwnerMergeRuleAccessibilityLabel(
                    { threadTitle: gt`Applies now`, rule: effectiveRule },
                    m,
                  )}
                  className="gap-1 rounded-2xl bg-grouped-card px-4 py-3"
                >
                  <View className="flex-row flex-wrap items-center justify-between gap-2">
                    <Text className="text-xs text-foreground-muted">{gt`Applies now`}</Text>
                    {effectiveRule.effectiveLabel.length > 0 ? (
                      <Text className="font-t3-medium text-sm text-foreground">
                        {effectiveRule.effectiveLabel}
                      </Text>
                    ) : null}
                  </View>
                  <Text className="text-sm text-foreground-muted">{effectiveRule.summary}</Text>
                  {effectiveRule.source.length > 0 ? (
                    <Text className="text-xs text-foreground-muted">{effectiveRule.source}</Text>
                  ) : null}
                </View>
              ) : null}
              <Text className="font-t3-medium text-foreground">{gt`Main merges preset`}</Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={gt`Main merges preset`}
                className={Platform.OS === "android" ? "gap-0.5" : undefined}
              >
                {MERGE_RULES_PRESETS.map((option, index) => (
                  <SelectionRow
                    key={option}
                    title={mainMergePresetLabel(option, m)}
                    subtitle={
                      option === "autonomous" && grant?.preset === "autonomous"
                        ? describeAutonomousRequirements(grant, m)
                        : describeMainMergePreset(option, m)
                    }
                    multilineSubtitle
                    keepCheckmarkClearWhenDisabled
                    selected={preset === option}
                    disabled={!editable}
                    isFirst={index === 0}
                    isLast={index === MERGE_RULES_PRESETS.length - 1}
                    onPress={() => {
                      if (option !== preset) changeGrant({ preset: option });
                    }}
                  />
                ))}
              </View>
              {grant?.preset === "autonomous" ? (
                <>
                  <Text className="text-sm text-warning-foreground">
                    {gt`Each merge targets the exact commit and appears in the audit log.`}
                  </Text>
                  {(
                    [
                      ["requireChecksPassing", gt`CI checks passing`],
                      ["requireCleanMergeable", gt`Clean & mergeable`],
                      ["requireReviewApproval", gt`Require review approval`],
                      ["requireCoverageArtifact", gt`Require coverage report`],
                    ] as const
                  ).map(([key, label]) => (
                    <View className="flex-row items-center justify-between" key={key}>
                      <Text>{label}</Text>
                      <Switch
                        accessibilityLabel={label}
                        disabled={!editable}
                        value={grant[key]}
                        onValueChange={(value) => changeGrant({ ...grant, [key]: value })}
                      />
                    </View>
                  ))}
                  {(
                    [
                      ["maxChangedLines", gt`Line limit`],
                      ["maxAutoMergesPerDay", gt`Daily merge limit`],
                    ] as const
                  ).map(([key, label]) => (
                    <View key={key}>
                      <Text>{label}</Text>
                      <TextInput
                        editable={editable}
                        accessibilityLabel={label}
                        keyboardType="number-pad"
                        placeholder={gt`Unlimited`}
                        value={String(grant[key] ?? "")}
                        onChangeText={(value) => {
                          if (/^[0-9]*$/.test(value) && Number.isSafeInteger(Number(value)))
                            changeGrant({ ...grant, [key]: value === "" ? null : Number(value) });
                        }}
                      />
                    </View>
                  ))}
                </>
              ) : null}
              <Text className="font-t3-semibold text-foreground">
                {dirty ? gt`Effective permissions after you save` : gt`Effective permissions`}
              </Text>
              <Text selectable className="text-xs text-foreground-secondary">
                {renderEffectiveAuthorityHeader(preview, customRole)}
              </Text>
            </View>
          ) : null}
          {promptSnapshot ? (
            <>
              <Text className="font-t3-semibold text-foreground">{gt`Role prompt`}</Text>
              <Text selectable className="text-sm text-foreground-secondary">
                {promptSnapshot}
              </Text>
            </>
          ) : null}
          <Text className="font-t3-semibold text-foreground">{gt`Instructions (THREAD.md)`}</Text>
          <TextInput
            accessibilityLabel={gt`Instructions (THREAD.md)`}
            editable={editable}
            multiline
            textAlignVertical="top"
            autoCorrect={false}
            autoCapitalize="none"
            className="min-h-40"
            value={draft.threadDoc}
            onChangeText={(threadDoc) => change({ threadDoc })}
          />
        </>
      ) : null}
      {conflict ? (
        <Text
          accessibilityRole="alert"
          className="text-sm text-danger-foreground"
        >{gt`The server has a newer revision. Reload to discard your edits and see the latest version.`}</Text>
      ) : null}
      {loadFailed ? (
        <Text
          accessibilityRole="alert"
          className="text-sm text-danger-foreground"
        >{gt`Could not load the Constitution.`}</Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {error}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
          label={gt`Reload`}
          disabled={loading || saving}
          onPress={() => setReloadIndex((index) => index + 1)}
        />
        {canEdit ? (
          <>
            <Button
              size="compact"
              label={gt`Revert`}
              disabled={!editable || !dirty}
              onPress={() => {
                setEdits(null);
                setError(null);
              }}
            />
            <Button
              size="compact"
              label={gt`Save`}
              tone="primary"
              disabled={!editable || !dirty || conflict}
              loading={saving}
              onPress={() => void save()}
            />
          </>
        ) : null}
      </View>
    </ScrollView>
  );
  return Platform.OS === "ios" ? (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader presentation="native" title={title} onClose={close} />
      {content}
    </View>
  ) : (
    <View collapsable={false} className="flex-1 bg-header">
      <AppBar sheet title={title} hideBottomBorder onBack={close} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
