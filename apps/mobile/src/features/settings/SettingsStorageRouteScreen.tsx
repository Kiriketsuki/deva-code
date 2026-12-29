import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope, type ServerSettings } from "@deva/contracts";
import * as Equal from "effect/Equal";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentSession, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { environmentStatusText } from "../connection/environmentStatusText";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { StorageCleanup, type StorageFieldProps } from "./StorageCleanup";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { managedSettingReason, resolveMobileSettingsTargets } from "./settings-scoped-server";
import {
  endSave,
  IDLE_LOCATION_EDIT,
  observeLocation,
  showsSavedFolder,
  startSave,
  typeLocation,
  type LocationEdit,
} from "./worktree-location.logic";

export function SettingsStorageRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { environments } = useEnvironments();
  const { selectedIds } = useSettingsEnvironmentFilter();
  const shown = environments.filter(
    ({ environmentId }) => selectedIds === null || selectedIds.has(environmentId),
  );
  const content = (
    <ScreenScrollView
      automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      className="flex-1"
      contentContainerClassName="gap-6 px-5 pt-4"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
    >
      {shown.length > 0 ? (
        <>
          <Text className="px-4 text-sm text-foreground-muted">
            {gt`Folder where new worktrees are created, on any drive, such as D:\\worktrees or ~/worktrees. Enter the full path on the computer that you change. Existing worktrees stay where they are. Leave empty to use the Deva home folder.`}
            {shown.some(
              ({ serverConfig }) =>
                serverConfig?.environment.capabilities.storageCleanup &&
                serverConfig.environment.capabilities.projectWorktreeCleanup &&
                Object.values(serverConfig.settings.projectSettingsOverrides).some(
                  (override) => override.worktreeCleanup != null,
                ),
            )
              ? gt` Projects can have their own worktree cleanup rules on the web.`
              : null}
          </Text>
          {shown.map((environment) => (
            <SettingsSection key={environment.environmentId} title={environment.label}>
              <View className="gap-2.5 px-4 py-3">
                <StorageFields environment={environment} />
              </View>
            </SettingsSection>
          ))}
        </>
      ) : (
        <EmptyState
          variant="plain"
          title={gt`No connected environment`}
          detail={gt`Connect to an environment to change its storage settings.`}
        />
      )}
    </ScreenScrollView>
  );
  return (
    <SettingsScreen title={gt`Storage`} menus={[environmentMenu]}>
      {Platform.OS === "android" ? (
        // Android draws the app edge to edge, so the window does not shrink for the keyboard.
        <KeyboardAvoidingView automaticOffset behavior="padding" className="flex-1">
          {content}
        </KeyboardAvoidingView>
      ) : (
        content
      )}
    </SettingsScreen>
  );
}

function StorageFields({ environment }: { readonly environment: EnvironmentPresentation }) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, connection, label, serverConfig } = environment;
  const capabilities = serverConfig?.environment.capabilities;
  const linked = connection.phase === "connected";
  const settings = serverConfig?.settings ?? null;
  const first = useAtomValue(environmentSession.initialConfigValueAtom(environmentId));
  // The connection can return a moment before the settings of the new session replace the old ones.
  const [oldSettings, setOldSettings] = useState<ServerSettings | null>(null);
  if (!linked && settings !== oldSettings) setOldSettings(settings);
  const connected =
    linked &&
    settings !== null &&
    (settings !== oldSettings ||
      (first?.settings.worktreesDirectory === settings.worktreesDirectory &&
        (serverConfig?.environment.capabilities.storageCleanup !== true ||
          (Equal.equals(first.settings.storageCleanup, settings.storageCleanup) &&
            Equal.equals(first.settings.worktreeCleanup, settings.worktreeCleanup) &&
            Equal.equals(first.managedPolicy, serverConfig.managedPolicy) &&
            Equal.equals(first.environment.capabilities, serverConfig.environment.capabilities)))));
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthSettingsWriteScope);
  const blocked = denied
    ? gt`This connection cannot change settings on ${{ environment: label }}.`
    : allowed
      ? null
      : gt`The app cannot check your access now. Try again later.`;
  const fields = serverConfig && {
    target: { ...environment, serverConfig },
    connected,
    readOnly: blocked !== null,
  };
  return (
    <>
      <Text className="text-base font-t3-medium text-foreground">{gt`Worktree location`}</Text>
      {connected ? null : linked ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Loading the settings of ${{ environment: label }}…`}
        </Text>
      ) : (
        <Text className="text-sm text-foreground">
          {gt`Not connected to ${{ environment: label }}. Reconnect to change storage settings.`}
          {connection.phase === "available" ? null : `\n${environmentStatusText(connection, m)}`}
        </Text>
      )}
      {connected && blocked ? (
        <Text className="text-sm text-foreground-muted">{blocked}</Text>
      ) : null}
      {fields && capabilities?.worktreesDirectory ? (
        <WorktreeLocationField {...fields} />
      ) : connected ? (
        <Text className="text-sm text-foreground-muted">
          {gt`Update Deva Code on ${{ environment: label }} to choose the folder for new worktrees.`}
        </Text>
      ) : null}
      {fields && capabilities?.storageCleanup ? <StorageCleanup {...fields} /> : null}
    </>
  );
}

/** Lives as long as the page does, so typed text survives a lost connection. */
function WorktreeLocationField({ target, connected, readOnly }: StorageFieldProps) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label } = target;
  const saved = target.serverConfig.settings.worktreesDirectory;
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [edit, setEdit] = useState(IDLE_LOCATION_EDIT);
  const observed = connected ? observeLocation(edit, saved) : edit;
  if (observed !== edit) setEdit(observed);

  const managed = managedSettingReason(
    resolveMobileSettingsTargets([target], null),
    ["worktreesDirectory"],
    m,
  );
  const saving = edit.attempt?.state === "saving";
  const disabled = !connected || readOnly || managed !== undefined || saving;
  const text = edit.draft ?? saved;

  const save = async (value: string) => {
    if (disabled) return;
    setEdit((current) => startSave(current, saved, value));
    const result = await updateSettings({
      environmentId,
      input: { patch: { worktreesDirectory: value } },
    });
    setEdit((current) => endSave(current, result, m));
  };

  const path = saved === "" ? gt`Default` : saved;
  return (
    <>
      {connected ? null : (
        <Text className="text-sm text-foreground">
          {gt`Last known folder, possibly out of date: ${{ path }}`}
        </Text>
      )}
      {connected && managed !== undefined ? (
        <Text className="text-sm text-foreground-muted">{managed}</Text>
      ) : null}
      {connected || edit.draft !== null ? (
        <AppTextInput
          accessibilityLabel={gt`Worktree location on ${{ environment: label }}`}
          value={text}
          onChangeText={(next) => setEdit((current) => typeLocation(current, saved, next))}
          placeholder={gt`Default`}
          editable={!disabled}
          multiline
          // With the default rule, Android measures one line less than it draws for a long path.
          textBreakStrategy="simple"
          submitBehavior="blurAndSubmit"
          returnKeyType="done"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect={false}
          smartInsertDelete={false}
          spellCheck={false}
          className="min-h-10 rounded-xl px-3 py-2 text-base text-foreground"
        />
      ) : null}
      {connected && edit.attempt?.state === "failed" ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {edit.attempt.reason}
        </Text>
      ) : null}
      {connected ? (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            size="compact"
            tone="primary"
            label={gt`Save`}
            accessibilityLabel={gt`Save the worktree location on ${{ environment: label }}`}
            loading={saving}
            disabled={disabled || text.trim() === saved}
            onPress={() => void save(text.trim())}
          />
          <Button
            size="compact"
            tone="secondary"
            label={gt`Reset to default`}
            accessibilityLabel={gt`Reset the worktree location on ${{ environment: label }} to default`}
            disabled={disabled || (saved === "" && !edit.draft)}
            onPress={() => (saved === "" ? setEdit(IDLE_LOCATION_EDIT) : void save(""))}
          />
        </View>
      ) : null}
      {/* Below the buttons, so that Save does not move while the person types. */}
      {connected ? <AttemptMessage edit={edit} saved={saved} label={label} /> : null}
      {connected && showsSavedFolder(edit, saved) ? (
        <Text className="text-sm text-foreground">{gt`Current folder: ${{ path }}`}</Text>
      ) : null}
    </>
  );
}

function AttemptMessage({
  edit: { attempt },
  saved,
  label,
}: {
  readonly edit: LocationEdit;
  readonly saved: string;
  readonly label: string;
}) {
  const gt = useGT();
  if (attempt === null) return null;
  const message =
    attempt.state === "confirmed" && saved === attempt.value
      ? gt({ context: "status, the setting is saved" })`Saved`
      : attempt.state === "unknown"
        ? gt`No answer from ${{ environment: label }}. Compare the current folder before you save again.`
        : attempt.state === "sent" && saved === attempt.before
          ? gt`Waiting for ${{ environment: label }} to show the new folder…`
          : null;
  return message === null ? null : (
    <Text accessibilityLiveRegion="polite" className="text-sm text-foreground">
      {message}
    </Text>
  );
}
