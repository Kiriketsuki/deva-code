import { scopeThreadRef } from "@deva/client-runtime/environment";
import { runAtomCommand, squashAtomCommandFailure } from "@deva/client-runtime/state/runtime";
import {
  THREAD_DOC_FILENAME,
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
  THREAD_CONSTITUTION_HARD_MAX_BYTES,
  type ScopedThreadRef,
  type ThreadConstitution,
} from "@deva/contracts";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useEffect, useState } from "react";
import { Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { resolveMobileThreadRoleLabel, ROLE_LABELS } from "../../lib/threadRoleLabels";
import { useQuietThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { threadConstitutionEnvironment } from "../../state/threadConstitution";
import { useAtomCommand } from "../../state/use-atom-command";

export function ThreadConstitutionSheet({ route }: StaticScreenProps<ScopedThreadRef>) {
  const { environmentId, threadId } = route.params;
  return (
    <ConstitutionEditor
      key={JSON.stringify([environmentId, threadId])}
      environmentId={environmentId}
      threadId={threadId}
    />
  );
}

function ConstitutionEditor({ environmentId, threadId }: ScopedThreadRef) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const registry = use(RegistryContext);
  const ref = scopeThreadRef(environmentId, threadId);
  const cached = useAtomValue(threadConstitutionEnvironment.cachedAtom(ref));
  const summary = useQuietThreadShell(ref)?.constitutionSummary;
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const canEdit = useAtomValue(threadConstitutionEnvironment.update.permissionAtom(environmentId));
  const update = useAtomCommand(threadConstitutionEnvironment.update, { reportFailure: false });
  const [edits, setEdits] = useState<{ base: ThreadConstitution; draft: ConstitutionDraft } | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [reloadIndex, setReloadIndex] = useState(0);
  const [loadedIndex, setLoadedIndex] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const loading = loadedIndex !== reloadIndex;
  const title = gt`Persistent prompt`;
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
  const dirty = isConstitutionDraftDirty(base, draft);
  const editable = canEdit && original !== null && !loading && !saving;
  const change = (patch: Partial<ConstitutionDraft>) => {
    if (editable && original) setEdits({ base: original, draft: { ...draft, ...patch } });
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
  const rendered = renderThreadConstitutionPrompt(
    {
      threadRole: draft.threadRole,
      ...(draft.customRoleId === undefined ? {} : { customRoleId: draft.customRoleId }),
      ...(draft.ownerScope === null ? {} : { ownerScope: draft.ownerScope }),
      stakeholders: draft.stakeholders,
      mainMergeGrant: original?.mainMergeGrant ?? null,
      promptSnapshot,
      threadDoc: draft.threadDoc,
    },
    { customRole: customRole ?? null },
  );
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
      setError(failure instanceof Error ? failure.message : gt`Could not save persistent prompt.`);
    }
  };

  const content = (
    <ScrollView
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-3 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {!canEdit ? (
        <Text className="text-sm text-foreground-muted">{gt`This persistent prompt is read-only.`}</Text>
      ) : null}
      {loading ? <Text className="text-sm text-foreground-muted">{gt`Loading…`}</Text> : null}
      {original ? (
        <>
          <Text className="text-xs text-foreground-muted">{gt`Revision ${{ revision: String(original.revision) }} · ${{ bytes: String(rendered.byteLength) }} / ${{ max: String(THREAD_CONSTITUTION_HARD_MAX_BYTES) }} B`}</Text>
          {rendered.truncated ? (
            <Text
              accessibilityRole="alert"
              className="text-sm text-danger-foreground"
            >{gt`The prompt exceeds the byte limit and will be truncated.`}</Text>
          ) : null}
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Thread role: ${{ role: roleName }}`}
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
              <Text className="text-base text-foreground">{gt`Thread role`}</Text>
              <Text className="shrink text-base text-foreground-muted">{roleName}</Text>
            </View>
          </Menu>
          {promptSnapshot ? (
            <Text selectable className="text-sm text-foreground-secondary">
              {promptSnapshot}
            </Text>
          ) : null}
          <Text className="font-t3-semibold text-foreground">{THREAD_DOC_FILENAME}</Text>
          <TextInput
            accessibilityLabel={THREAD_DOC_FILENAME}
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
        >{gt`Could not load persistent prompt.`}</Text>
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
