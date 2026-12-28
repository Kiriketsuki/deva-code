import { rolesWithSamePrompt } from "@deva/client-runtime/state/constitution-settings";
import {
  countKnownProviderSkills,
  validateTemplateDraft,
  type TemplateDraftProblem,
} from "@deva/client-runtime/state/role-draft";
import { makeNewRoleId } from "@deva/client-runtime/state/thread-governance";
import { DEFAULT_SERVER_SETTINGS, type EnvironmentId } from "@deva/contracts";
import { templatePickerDescription } from "@deva/shared/environmentTemplatesCopy";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { use, useRef, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DeleteRoleQuestion } from "./components/DeleteRoleQuestion";
import { RoleInputRow } from "./components/RoleFormRows";
import { RolePageFrame } from "./components/RolePageFrame";
import {
  RolePermissionPart,
  RolePromptPart,
  RoleRightsPart,
} from "./components/RolePermissionParts";
import { RoleToolParts } from "./components/RoleToolParts";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import {
  copyRole,
  followRole,
  hasRoleEdits,
  openRoleEditor,
  planEditorSave,
  resolveRoleChange,
  type RoleEditor,
  type RoleTarget,
} from "./role-editor";
import { useRoleLocks } from "./useRoleLocks";

export type SettingsRoleRouteParams = {
  readonly environmentId: EnvironmentId;
  readonly role: RoleTarget;
};

/** Settings -> Constitutions -> one role: its name, its rights, its prompt, its tools and skills. */
export function SettingsRoleRouteScreen({ route }: StaticScreenProps<SettingsRoleRouteParams>) {
  const { environmentId, role } = route.params;
  const gt = useGT();
  const m = useMessages();
  const { offline } = useRoleLocks(environmentId);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  // Kept after the first load, so the page stays when the settings go away with the connection.
  const [initial, setInitial] = useState(() => openRoleEditor(role, settings, m));
  if (initial === null) {
    const loaded = openRoleEditor(role, settings, m);
    if (loaded) setInitial(loaded);
    return (
      <SettingsScreen title={gt`Constitutions`}>
        <Text className="px-7 pt-4 text-foreground-muted">
          {settings === null
            ? (offline ?? gt`Loading roles…`)
            : gt`Somebody already deleted this role.`}
        </Text>
      </SettingsScreen>
    );
  }
  return <RolePage environmentId={environmentId} initial={initial} />;
}

function RolePage({
  environmentId,
  initial,
}: {
  readonly environmentId: EnvironmentId;
  readonly initial: RoleEditor;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const locks = useRoleLocks(environmentId);
  const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
  const settings = useAtomValue(settingsAtom);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const save = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [stored, setEditor] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // A save can reach the server while its reply is lost. A retry with the same ID makes no second role.
  const [newRoleNames, setNewRoleNames] = useState({ uuid: uuidv4(), id: "" });
  // Set once the save or the delete lands, so that the question below lets the page close.
  const done = useRef(false);

  const followed = saving
    ? { editor: stored, change: { kind: "none" as const } }
    : followRole(stored, settings);
  const { editor, change } = followed;
  if (editor !== stored) {
    setEditor(editor);
    setFailure(null);
  }

  const { opened, draft, permissions } = editor;
  const builtIn = opened && "template" in opened ? opened : null;
  const own = opened && !("template" in opened) ? opened : null;
  // The ID of such a role fits only one of its two records, so only a copy can change it.
  const oldId = own !== null && !own.canComplete;
  const reason = builtIn ? locks.promptLockedReason : locks.lockedReason;
  const readOnly = builtIn !== null || oldId || reason !== undefined;
  const edited = hasRoleEdits(editor);
  const savable = builtIn ? reason === undefined && builtIn.hasPrompt : !readOnly;
  const canSave =
    savable &&
    (builtIn === null || edited) &&
    locks.offline === undefined &&
    change.kind === "none";
  // The note about a change stands at the top, which can be out of sight.
  const blocked =
    locks.offline ??
    (change.kind === "none" ? null : gt`Save is off. Read the note at the top of the page.`);
  const known = settings ?? DEFAULT_SERVER_SETTINGS;

  usePreventRemove(edited || saving, ({ data }) => {
    if (done.current) {
      navigation.dispatch(data.action);
      return;
    }
    Dialog.alert(gt`Discard changes?`, gt`Your unsaved changes will be lost.`, [
      { text: gt`Keep editing`, style: "cancel" },
      {
        text: gt`Discard changes`,
        style: "destructive",
        onPress: () => navigation.dispatch(data.action),
      },
    ]);
  });

  const update = (next: {
    readonly draft?: Partial<RoleEditor["draft"]>;
    readonly permissions?: Partial<RoleEditor["permissions"]>;
  }) => {
    setFailure(null);
    setEditor((current) => ({
      ...current,
      draft: { ...current.draft, ...next.draft },
      permissions: { ...current.permissions, ...next.permissions },
    }));
  };
  const close = () => {
    // Under another page this one stays, and it then shows the role as the server has it.
    setSaving(false);
    if (!navigation.isFocused()) return;
    done.current = true;
    navigation.goBack();
  };
  const refusals = {
    "prompt-too-long": gt`Use a role prompt of up to 8,000 characters. Nothing was saved.`,
    "not-loaded": gt`The settings of this machine are not loaded yet. Nothing was saved. Try again in a moment.`,
    deleted: gt`Somebody deleted this role while it was open. Nothing was saved.`,
    invalid: gt`The server cannot store this role. Nothing was saved.`,
  };
  const problems: Readonly<Record<TemplateDraftProblem["field"], string>> = {
    name: draft.name.trim()
      ? gt`Role name must be 80 characters or fewer.`
      : gt`Enter a role name.`,
    description: gt`Description must be 500 characters or fewer.`,
    titlePrefix: gt`Title prefix must be 32 characters or fewer.`,
    titlePattern: gt`Title pattern must be 120 characters or fewer.`,
    starterPrompt: gt`Starter prompt must be 2,000 characters or fewer.`,
  };
  const submit = async () => {
    // Without a change there is nothing to send. An old half still gets its other record.
    if (own?.tools && own.permissions && !edited) {
      close();
      return;
    }
    const problem = builtIn ? undefined : validateTemplateDraft(draft);
    if (problem) {
      setFailure(problems[problem.field]);
      return;
    }
    const id = newRoleNames.id || makeNewRoleId(draft.name.trim(), newRoleNames.uuid);
    setNewRoleNames({ ...newRoleNames, id });
    // The patch replaces the whole list of own roles, so it needs the list of this server now.
    const now = registry.get(settingsAtom);
    if (followRole(editor, now).change.kind !== "none") return;
    const plan = planEditorSave(editor, now, id);
    if ("refused" in plan) {
      setFailure(refusals[plan.refused]);
      return;
    }
    setSaving(true);
    setFailure(null);
    setEditor({ ...editor, sent: plan.sent });
    const result = await save({ environmentId, input: { patch: plan.patch } });
    if (result._tag === "Success") {
      close();
      return;
    }
    setSaving(false);
    setFailure(formatEnvironmentQueryError(result.cause, m));
  };
  const makeCopy = () => {
    setFailure(null);
    setNewRoleNames({ uuid: uuidv4(), id: "" });
    setEditor(copyRole(editor, m));
  };

  if (deleting && own) {
    return (
      <DeleteRoleQuestion
        environmentId={environmentId}
        role={own}
        blocked={locks.offline}
        onCancel={() => setDeleting(false)}
        onDeleted={close}
      />
    );
  }

  const description = builtIn
    ? templatePickerDescription(builtIn.template, m)
    : oldId
      ? gt`This role has an old ID. Make a copy to change it.`
      : own?.tools && !own.permissions
        ? gt`This role has no permissions yet. Check them and save.`
        : own && !own.tools
          ? gt`This role has no tools yet. Check them and save.`
          : editor.kind === "copy"
            ? gt`The new role starts with the prompt, the permissions and the tools of its source.`
            : gt`One role sets the prompt, the permissions, the tools and the skills of a thread.`;
  const cancel = (
    <Button
      key="cancel"
      label={savable ? gt`Cancel` : gt`Close`}
      size="large"
      fullWidth
      disabled={saving}
      onPress={() => navigation.goBack()}
    />
  );

  return (
    <SettingsScreen
      title={
        editor.kind === "new"
          ? gt`New role`
          : editor.kind === "copy"
            ? gt`Save as my own role`
            : (own?.name ?? draft.name)
      }
      // Native Back pops before removal guards. A bar action lets the guard run first.
      guardBack={edited || saving}
    >
      <RolePageFrame
        message={failure ?? (savable ? blocked : null)}
        failed={failure !== null}
        buttons={
          savable
            ? [
                cancel,
                <Button
                  key="save"
                  label={gt`Save`}
                  size="large"
                  tone="primary"
                  fullWidth
                  loading={saving}
                  disabled={!canSave}
                  onPress={() => void submit()}
                />,
              ]
            : [cancel]
        }
      >
        <View className="gap-2 px-4">
          <Text textRole="footnote" className="text-foreground-muted">
            {description}
          </Text>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Changes here apply to ${{ environment: locks.label }} only.`}
          </Text>
          {reason ? (
            <Text textRole="footnote" className="text-foreground">
              {reason}
            </Text>
          ) : null}
        </View>
        {change.kind === "none" ? null : (
          <SettingsSection>
            <View className="gap-3 bg-warning/15 px-4 py-4">
              <Text accessibilityRole="alert" className="text-foreground">
                {change.kind === "deleted"
                  ? gt`Somebody deleted this role while it was open. Your text is still here. Make a copy to keep it.`
                  : gt`Somebody changed this role while it was open. Your text is still here.`}
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {change.kind === "deleted" ? (
                  <Button label={gt`Make a copy`} onPress={makeCopy} />
                ) : (
                  <>
                    <Button
                      label={gt`Use the new version`}
                      onPress={() => setEditor(resolveRoleChange(editor, change.role, "theirs"))}
                    />
                    <Button
                      label={gt`Keep my text`}
                      onPress={() => setEditor(resolveRoleChange(editor, change.role, "mine"))}
                    />
                  </>
                )}
              </View>
            </View>
          </SettingsSection>
        )}
        {builtIn ? null : (
          <SettingsSection>
            <RoleInputRow
              label={gt`Name`}
              placeholder={gt`e.g. Release helper`}
              value={draft.name}
              disabled={readOnly || saving}
              onChangeText={(name) => update({ draft: { name } })}
            />
          </SettingsSection>
        )}
        {builtIn ? (
          <RoleRightsPart role={builtIn} />
        ) : oldId && !own.permissions ? null : (
          <RolePermissionPart
            value={permissions}
            disabled={readOnly || saving}
            onChange={(next) => update({ permissions: next })}
          />
        )}
        {oldId && !own.permissions ? null : (
          <RolePromptPart
            value={permissions}
            disabled={saving || (builtIn ? reason !== undefined : readOnly)}
            builtIn={builtIn}
            sharedWith={builtIn ? rolesWithSamePrompt(known, builtIn) : []}
            onChange={(next) => update({ permissions: next })}
          />
        )}
        {oldId && !own.tools ? null : (
          <RoleToolParts
            draft={draft}
            disabled={readOnly || saving}
            settings={known}
            knownSkillCount={countKnownProviderSkills(providers)}
            roleId={own?.id ?? null}
            onChange={(next) => update({ draft: next })}
          />
        )}
        {opened && locks.lockedReason === undefined && change.kind !== "deleted" ? (
          <View className="flex-row flex-wrap gap-3">
            <Button
              label={builtIn ? gt`Save as my own role` : gt`Make a copy`}
              icon="doc.on.doc"
              disabled={saving}
              onPress={makeCopy}
            />
            {own ? (
              <Button
                label={gt`Delete`}
                icon="trash"
                tone="danger"
                disabled={saving}
                onPress={() => setDeleting(true)}
              />
            ) : null}
          </View>
        ) : null}
      </RolePageFrame>
    </SettingsScreen>
  );
}
