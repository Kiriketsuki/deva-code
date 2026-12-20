import type { ServerSettingsPatch } from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useDeadlinePassed } from "../../lib/clock";
import { serverEnvironment } from "../../state/server";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  resolveMobileSettingsTargets,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";
import { awayMuteUntil } from "./awayMute";

export function AwayAlertSettings() {
  const gt = useGT();
  const { selectedTargets } = useSettingsEnvironmentFilter();
  const targets = resolveMobileSettingsTargets(selectedTargets, null);
  if (!targets.length)
    return (
      <SettingsSection
        title={gt`Away alerts`}
        footer={gt`Select a connected environment to edit away alerts.`}
      >
        {null}
      </SettingsSection>
    );
  return (
    <>
      {targets.map((target) => (
        <EnvironmentAlerts key={target.environment.environmentId} target={target} />
      ))}
    </>
  );
}

function EnvironmentAlerts({ target }: { target: ScopedMobileSettingsTarget }) {
  const gt = useGT();
  const m = useMessages();
  const {
    environment: { environmentId, label },
    settings,
  } = target;
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const writeSettings = useSettingsWriter();
  const [saving, setSaving] = useState(false);
  const update = async (patch: ServerSettingsPatch) => {
    setSaving(true);
    await writeSettings([target], [{ environmentId, patch }]);
    setSaving(false);
  };
  const toggles = [
    ["awayAlertsEnabled", gt`Send alerts while away`],
    ["awayAlertNeedsYou", gt`Needs you`],
    ["awayAlertSirkeEscalation", gt`Sirke escalations`],
    ["awayAlertFailures", gt`Failed coordinator runs`],
  ] as const;
  const until = settings.awayAlertsMutedUntil;
  const expired = useDeadlinePassed(until ? Date.parse(until) : null);
  const disabled = (key: string) =>
    !allowed || saving || !!managedSettingReason([target], [key], m);
  const muteDisabled = disabled("awayAlertsMutedUntil");
  const mute = (preset: "hour" | "tomorrow") =>
    void update({ awayAlertsMutedUntil: awayMuteUntil(preset, Date.now()) });
  return (
    <SettingsSection title={gt`Away alerts · ${{ environment: label }}`}>
      {toggles.map(([key, title]) => (
        <SettingsSwitchRow
          key={key}
          label={title}
          disabled={disabled(key) || (key !== "awayAlertsEnabled" && !settings.awayAlertsEnabled)}
          value={settings[key]}
          onValueChange={(enabled) => void update({ [key]: enabled })}
        />
      ))}
      <View className="gap-2 px-4 py-3">
        {until && !expired ? (
          <>
            <Text className="text-foreground-muted">{gt`Muted until ${{ time: new Date(until).toLocaleString() }}`}</Text>
            <Button
              label={gt`Unmute`}
              disabled={muteDisabled}
              onPress={() => void update({ awayAlertsMutedUntil: null })}
              size="compact"
            />
          </>
        ) : (
          <>
            <Button
              label={gt`Mute 1 hour`}
              disabled={muteDisabled}
              onPress={() => mute("hour")}
              size="compact"
            />
            <Button
              label={gt`Mute until tomorrow 08:00`}
              disabled={muteDisabled}
              onPress={() => mute("tomorrow")}
              size="compact"
            />
          </>
        )}
      </View>
      <DigestMinutes
        key={settings.welcomeDigestMinAwayMinutes}
        saved={settings.welcomeDigestMinAwayMinutes}
        disabled={disabled("welcomeDigestMinAwayMinutes")}
        save={(minutes) => void update({ welcomeDigestMinAwayMinutes: minutes })}
      />
    </SettingsSection>
  );
}

function DigestMinutes({
  saved,
  disabled,
  save,
}: {
  saved: number;
  disabled: boolean;
  save: (minutes: number) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(String(saved));
  const value = Number(draft);
  const valid = /^\d+$/.test(draft) && value >= 1 && value <= 240;
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="text-foreground">{gt`Show a digest after this many minutes away (1 to 240).`}</Text>
      <View className="flex-row items-center gap-3">
        <AppTextInput
          className="flex-1"
          accessibilityLabel={gt`Minutes away before the welcome back digest`}
          keyboardType="number-pad"
          maxLength={3}
          value={draft}
          onChangeText={setDraft}
          editable={!disabled}
        />
        <Button
          label={gt`Save`}
          size="compact"
          disabled={disabled || !valid || value === saved}
          onPress={() => save(value)}
        />
      </View>
    </View>
  );
}
