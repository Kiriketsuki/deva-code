import {
  type BackgroundActivityProfile,
  type BackgroundActivitySettings,
  DEFAULT_SERVER_SETTINGS,
  isManagedSettingPath,
} from "@deva/contracts";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
} from "@deva/client-runtime/state/runtime";
import {
  normalizeServerBackgroundActivitySettings,
  resolveBackgroundActivitySettings,
} from "@deva/shared/backgroundActivitySettings";
import { satisfiesSemverRange } from "@deva/shared/semver";
import { useAtomValue } from "@effect/atom-react";
import * as Duration from "effect/Duration";
import * as Equal from "effect/Equal";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { useEnvironments, type EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { environmentSession } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  activityPatch,
  matchesActivity,
  readInterval,
  type Intervals,
} from "./background-activity";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

const profiles = [
  ["balanced", msg("Balanced"), msg("Pause for idle clients, locked hosts or low power.")],
  [
    "performance",
    msg("Performance"),
    msg("Allow checks while a subscribed client stays connected."),
  ],
  [
    "battery-saver",
    msg("Battery saver"),
    msg("Also pause when the host or client runs on battery."),
  ],
] as const;
const intervals = [
  ["automaticGitFetchInterval", msg("Git fetch interval"), msg("Git fetch interval in seconds")],
  [
    "providerHealthRefreshInterval",
    msg("Provider health interval"),
    msg("Provider health interval in seconds"),
  ],
  [
    "hostPowerMonitorActiveInterval",
    msg("Host power monitor"),
    msg("Active host power interval in seconds"),
  ],
  [
    "hostPowerMonitorIdleInterval",
    msg("Idle host monitor"),
    msg("Idle host power interval in seconds"),
  ],
] as const;
const switches = [
  ["pauseWhenHostLocked", msg("Pause when host is locked")],
  ["pauseWhenHostLowPower", msg("Pause on host low power")],
  ["pauseWhenClientLowPower", msg("Pause on client low power")],
  ["pauseWhenOnBattery", msg("Pause on battery")],
] as const;

interface Edit {
  readonly before: BackgroundActivitySettings;
  readonly next: BackgroundActivitySettings;
  readonly inputs: Intervals;
  readonly status: "draft" | "saving" | "sent" | "unknown" | "failed";
  readonly error?: string;
}

export function BackgroundActivitySection({
  writable,
}: {
  readonly writable: ReadonlySet<string>;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const { selectedIds } = useSettingsEnvironmentFilter();
  const shown = environments.filter(
    (e) => selectedIds === null || selectedIds.has(e.environmentId),
  );
  if (!shown.length) return null;
  return (
    <SettingsSection title={gt`Background activity`}>
      {shown.map((environment) => (
        <ActivityRow
          key={environment.environmentId}
          environment={environment}
          writable={writable.has(environment.environmentId)}
        />
      ))}
    </SettingsSection>
  );
}

function ActivityRow({
  environment,
  writable,
}: {
  readonly environment: EnvironmentPresentation;
  readonly writable: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, label, serverConfig, connection } = environment;
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const first = useAtomValue(environmentSession.initialConfigValueAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [confirmed, setConfirmed] = useState<{
    value: BackgroundActivitySettings;
    reply: boolean;
  } | null>(null);
  const [previous, setPrevious] = useState<typeof serverConfig>(null);
  const connected = connection.phase === "connected";
  if (!connected && previous !== serverConfig) setPrevious(serverConfig);
  const settings = serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS;
  const saved = normalizeServerBackgroundActivitySettings(settings);
  const current = edit?.next ?? saved;
  const resolved = resolveBackgroundActivitySettings(current);
  const policy = serverConfig?.managedPolicy;
  const patch = activityPatch(current);
  const managed = policy && Object.keys(patch).some((key) => isManagedSettingPath(policy, key));
  const ready =
    connected &&
    serverConfig !== null &&
    (previous !== serverConfig ||
      (first &&
        Equal.equals(normalizeServerBackgroundActivitySettings(first.settings), saved) &&
        Equal.equals(first.managedPolicy, policy)));
  const stale = edit !== null && !Equal.equals(edit.before, saved);
  const saving = edit?.status === "saving";
  const waiting = edit?.status === "sent";
  const matches = matchesActivity(settings, patch);
  if (ready && (waiting || edit?.status === "unknown") && matches) {
    setConfirmed({ value: patch.backgroundActivity, reply: waiting });
    setEdit(null);
  }
  if (confirmed && ready && !matchesActivity(settings, activityPatch(confirmed.value)))
    setConfirmed(null);
  // The change that added profiles still reported 0.0.30. Older replies decode with defaults.
  const blocked = !connected
    ? gt`Reconnect to change background activity.`
    : !ready
      ? gt`Loading settings…`
      : !satisfiesSemverRange(serverConfig.environment.serverVersion, ">=0.0.31")
        ? gt`Update this computer to change background activity.`
        : managed
          ? gt`Managed by ${{ organization: policy.organization }}.`
          : !allowed || !writable
            ? gt`This connection cannot change settings on ${{ environment: label }}.`
            : null;
  const disabled = blocked !== null || saving || waiting || stale;
  const invalid = intervals.some(
    ([key]) => edit?.inputs[key] !== undefined && !readInterval(edit.inputs[key], key),
  );
  const canSave = !!edit && !disabled && !invalid && !matches;
  const confirmation = !confirmed
    ? null
    : confirmed.reply
      ? gt({ context: "status, the setting is saved" })`Saved`
      : gt`No reply. The computer’s settings match your changes.`;
  const message =
    blocked ??
    (saving
      ? gt`Saving…`
      : stale
        ? gt`Settings changed. Cancel this edit to see the new values.`
        : waiting
          ? gt`Waiting for the computer to show the new value…`
          : invalid
            ? gt`Enter whole seconds. Power monitors need at least 5.`
            : (edit?.error ?? confirmation));
  function change(next: BackgroundActivitySettings, inputs: Intervals = {}) {
    if (disabled) return;
    setConfirmed(null);
    setEdit({ before: saved, next, inputs, status: "draft" });
  }
  function choose(profile: BackgroundActivityProfile) {
    if (advanced) change({ ...current, profile: "custom", baseProfile: profile }, edit?.inputs);
    else change({ schemaVersion: 1, profile, overrides: {} });
  }
  function customize(overrides: BackgroundActivitySettings["overrides"], inputs?: Intervals) {
    change(
      {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: resolved.profile,
        overrides: { ...current.overrides, ...overrides },
      },
      inputs ?? edit?.inputs,
    );
  }
  async function save() {
    if (!canSave) return;
    setEdit({ ...edit, status: "saving" });
    const result = await update({ environmentId, input: { patch } });
    if (result._tag === "Success") setEdit({ ...edit, status: "sent" });
    else if (isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result))
      setEdit({
        ...edit,
        status: "unknown",
        error: gt`No answer. Check the current value before you save again.`,
      });
    else setEdit({ ...edit, status: "failed", error: atomCommandFailureMessage(result, m) });
  }
  const summary =
    !open && edit && !matches
      ? gt`Unsaved changes`
      : current.profile === "custom"
        ? gt`Advanced`
        : m(profiles.find(([id]) => id === current.profile)![1]);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={gt`Background activity on ${{ environment: label }}`}
        accessibilityValue={{ text: summary }}
        onPress={() => setOpen(!open)}
        className="min-h-14 flex-row items-center gap-3 px-4 py-3"
      >
        <Text className="flex-1 text-base font-t3-medium text-foreground">{label}</Text>
        <Text className="shrink text-base text-foreground-muted">
          {serverConfig ? summary : gt`Offline`}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={14}
          tintColorClassName="accent-chevron"
        />
      </Pressable>
      {open && serverConfig ? (
        <>
          {advanced ? (
            <Text className="px-4 text-sm text-foreground-muted">{gt`Shared policy`}</Text>
          ) : current.profile === "custom" ? (
            <Text className="px-4 text-sm text-foreground-muted">{gt`A preset replaces your custom settings.`}</Text>
          ) : null}
          {profiles.map(([id, title, description]) => (
            <ListChoiceRow
              key={id}
              label={m(title)}
              description={advanced ? undefined : m(description)}
              selected={advanced ? resolved.profile === id : current.profile === id}
              disabled={disabled}
              onPress={() => choose(id)}
            />
          ))}
          <Button
            size="compact"
            tone="text"
            label={advanced ? gt`Hide advanced settings` : gt`Advanced`}
            onPress={() => setAdvanced(!advanced)}
          />
          {advanced ? (
            <>
              <Text className="px-4 py-2 text-sm text-foreground-muted">{gt`Seconds. Use 0 to stop Git or provider checks. Power monitors need at least 5.`}</Text>
              {intervals.map(([key, title, accessibility]) => (
                <View key={key} className="min-h-14 flex-row items-center gap-3 px-4 py-1">
                  <Text className="flex-1 text-base text-foreground">{m(title)}</Text>
                  <AppTextInput
                    keyboardType="number-pad"
                    accessibilityLabel={m(accessibility)}
                    editable={!disabled}
                    className="min-h-11 w-24 rounded-xl bg-subtle px-3 text-right text-base text-foreground"
                    value={
                      edit?.inputs[key] ?? String(Math.round(Duration.toSeconds(resolved[key])))
                    }
                    onChangeText={(text) => {
                      const duration = readInterval(text, key);
                      customize(duration ? { [key]: duration } : {}, {
                        ...edit?.inputs,
                        [key]: text,
                      });
                    }}
                  />
                </View>
              ))}
              {switches.map(([key, title]) => (
                <SettingsSwitchRow
                  key={key}
                  label={m(title)}
                  disabled={disabled}
                  value={resolved[key]}
                  onValueChange={(value) => customize({ [key]: value })}
                />
              ))}
            </>
          ) : null}
          <View className="flex-row flex-wrap items-center justify-end gap-2 px-3 py-3">
            <Button
              size="compact"
              tone="text"
              label={gt`Reset all`}
              disabled={disabled}
              onPress={() => change(DEFAULT_SERVER_SETTINGS.backgroundActivity)}
            />
            {edit ? (
              <Button
                size="compact"
                label={gt`Cancel`}
                disabled={saving}
                onPress={() => setEdit(null)}
              />
            ) : null}
            <Button
              size="compact"
              label={gt`Save`}
              tone="primary"
              disabled={!canSave}
              onPress={() => void save()}
            />
          </View>
        </>
      ) : null}
      {message ? (
        <Text accessibilityLiveRegion="polite" className="px-4 pb-2 text-sm text-foreground-muted">
          {message}
        </Text>
      ) : null}
    </View>
  );
}
