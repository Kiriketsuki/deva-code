import {
  AuthSettingsWriteScope,
  ENVIRONMENT_MACHINE_KINDS,
  ENVIRONMENT_NAME_MAX_LENGTH,
  isEnvironmentMachineKind,
  isManagedSettingPath,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type ServerConfig,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Equal from "effect/Equal";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import {
  ENVIRONMENT_MACHINE_KIND_LABELS,
  ENVIRONMENT_MACHINE_SYMBOLS,
} from "../../components/EnvironmentMachineSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { useStableCallback } from "../../lib/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { environmentSession, useEnvironmentScopeDenied } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { endSave, IDLE_LOCATION_EDIT, observeLocation, startSave } from "./worktree-location.logic";

interface IdentityProps {
  readonly environmentId: EnvironmentId;
  readonly config: ServerConfig | null;
  readonly connected: boolean;
}

function useIdentityField(
  { environmentId, config, connected }: IdentityProps,
  field: "environmentName" | "environmentIcon",
  blocked: boolean,
) {
  const gt = useGT();
  const m = useMessages();
  const [edit, setEdit] = useState(IDLE_LOCATION_EDIT);
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const saved = config?.settings[field] ?? "";
  const { attempt } = edit;
  if (connected && attempt?.state === "sent" && saved === attempt.value) {
    setEdit(observeLocation(edit, saved));
  }
  const policy = config?.managedPolicy;
  const managed = policy && isManagedSettingPath(policy, field);
  const supported = config?.environment.capabilities[field] === true;
  const saving = attempt?.state === "saving";
  const disabled = !connected || !supported || blocked || managed || saving;
  const save = useStableCallback(async (next: string) => {
    if (disabled || next === saved) return;
    if (field === "environmentIcon" && next && !isEnvironmentMachineKind(next)) return;
    setEdit(startSave(edit, saved, next));
    const result = await update({
      environmentId,
      input: {
        patch:
          field === "environmentName"
            ? { environmentName: next }
            : { environmentIcon: isEnvironmentMachineKind(next) ? next : null },
      },
    });
    setEdit((current) => endSave(current, result, m));
  });
  const message = managed
    ? gt`Managed by ${{ organization: policy.organization }}.`
    : !connected
      ? null
      : saving
        ? gt`Saving…`
        : attempt?.state === "failed"
          ? attempt.reason
          : attempt?.state === "unknown"
            ? gt`No answer. Check the current value before you save again.`
            : attempt?.state === "sent" && saved === attempt.before
              ? gt`Waiting for the computer to show the new value…`
              : attempt?.state === "confirmed" && saved === attempt.value
                ? gt({ context: "status, the setting is saved" })`Saved`
                : null;
  return {
    saved,
    supported,
    disabled,
    save,
    text: edit.draft ?? saved,
    change: (draft: string) => setEdit({ draft, attempt: null }),
    status: message ? (
      <Text accessibilityLiveRegion="polite" className="px-4 pb-2 text-sm text-foreground-muted">
        {message}
      </Text>
    ) : null,
  };
}

export function EnvironmentIdentity(props: IdentityProps) {
  const { environmentId, config, connected } = props;
  const gt = useGT();
  const m = useMessages();
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthSettingsWriteScope);
  const first = useAtomValue(environmentSession.initialConfigValueAtom(environmentId));
  // On reconnect the connection can be live while the page still has the old settings.
  const [previous, setPrevious] = useState<ServerConfig | null>(null);
  if (!connected && previous !== config) setPrevious(config);
  const ready =
    connected &&
    config !== null &&
    (config !== previous ||
      (first?.settings.environmentName === config.settings.environmentName &&
        first.settings.environmentIcon === config.settings.environmentIcon &&
        Equal.equals(first.environment.capabilities, config.environment.capabilities) &&
        Equal.equals(first.managedPolicy, config.managedPolicy)));
  const target = { ...props, connected: ready };
  const name = useIdentityField(target, "environmentName", denied || !allowed);
  const icon = useIdentityField(target, "environmentIcon", denied || !allowed);
  const trimmed = name.text.trim();
  const canSave =
    !name.disabled &&
    trimmed !== name.saved &&
    trimmed !== config?.environment.label &&
    trimmed.length <= ENVIRONMENT_NAME_MAX_LENGTH;
  const detected = config?.environment.platform.machine ?? "server";
  const kind = resolveEnvironmentMachineKind(config);
  const iconLabel = m(ENVIRONMENT_MACHINE_KIND_LABELS[kind]);
  const select = useStableCallback((key: string) => {
    if (isEnvironmentMachineKind(key)) void icon.save(key === detected ? "" : key);
  });
  const iconRow = (
    <ListRowLayout
      label={gt`Icon`}
      icon={ENVIRONMENT_MACHINE_SYMBOLS[kind]}
      detail={iconLabel}
      disabled={icon.disabled}
      accessory={
        icon.disabled ? null : (
          <SymbolView name="chevron.down" size={14} tintColorClassName="accent-chevron" />
        )
      }
    />
  );
  const notice = !connected
    ? null
    : !ready
      ? gt`Loading settings…`
      : denied
        ? gt`This connection cannot change the computer’s settings.`
        : !allowed
          ? gt`The app cannot check your access now. Try again later.`
          : !name.supported || !icon.supported
            ? gt`Update this computer to change both its name and icon.`
            : null;
  return (
    <>
      {name.supported ? (
        <>
          <View className="min-h-14 flex-row items-center gap-3 px-4 py-2">
            <Text className="text-base text-foreground">{gt`Name`}</Text>
            <AppTextInput
              accessibilityLabel={gt`Computer name`}
              value={name.text}
              placeholder={name.saved ? gt`Machine name` : config?.environment.label}
              maxLength={ENVIRONMENT_NAME_MAX_LENGTH}
              editable={!name.disabled}
              onChangeText={name.change}
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="done"
              className="min-h-11 min-w-0 flex-1 rounded-xl bg-subtle px-3 text-base text-foreground"
            />
            <Button
              size="compact"
              tone="primary"
              label={gt`Save`}
              accessibilityLabel={gt`Save computer name`}
              disabled={!canSave}
              onPress={() => canSave && void name.save(trimmed)}
            />
          </View>
          {name.status}
        </>
      ) : null}
      {icon.supported ? (
        <>
          {icon.disabled ? (
            iconRow
          ) : (
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={gt`Icon, ${{ icon: iconLabel }}`}
              actions={ENVIRONMENT_MACHINE_KINDS.map((id) => ({
                id,
                title: m(ENVIRONMENT_MACHINE_KIND_LABELS[id]),
                image: ENVIRONMENT_MACHINE_SYMBOLS[id],
                state: id === icon.saved ? "on" : "off",
                ...(id === detected
                  ? { subtitle: config?.environment.platform.machine ? gt`Detected` : gt`Default` }
                  : {}),
              }))}
              onPressAction={({ nativeEvent }) => select(nativeEvent.event)}
            >
              {iconRow}
            </Menu>
          )}
          {icon.status}
        </>
      ) : null}
      {notice ? <Text className="px-4 pb-2 text-sm text-foreground-muted">{notice}</Text> : null}
    </>
  );
}
