import { settlePromise } from "@deva/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import {
  hasDesktopNotifications,
  hasNotificationSound,
  NOTIFICATION_MODE_LABELS,
  unlockNotificationAudio,
} from "../../threadNotifications";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useNowSecond } from "../../hooks/useNowSecond";
import { formatShortTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsWriteAllowed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const mode = useScopedSettings((settings) => settings.notificationMode);
  const updateSettings = useUpdateScopedSettings();
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [requesting, setRequesting] = useState(false);

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={
        permissionMessage ??
        gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while Deva Code is open.`
      }
      control={
        <Select
          value={mode}
          disabled={requesting}
          onValueChange={async (value) => {
            if (
              value !== "off" &&
              value !== "notifications" &&
              value !== "sound" &&
              value !== "notifications-and-sound"
            )
              return;
            setPermissionMessage(null);
            if (hasNotificationSound(value)) unlockNotificationAudio();
            if (hasDesktopNotifications(value)) {
              if (typeof Notification === "undefined" || !window.isSecureContext) {
                setPermissionMessage(
                  gt`Notifications need a supported browser over HTTPS, or the desktop app. Sound only is still available.`,
                );
                return;
              }
              setRequesting(true);
              const permission = await settlePromise(() => Notification.requestPermission());
              setRequesting(false);
              if (permission._tag === "Failure") {
                setPermissionMessage(
                  gt`Notifications are unavailable in this browser. Sound only is still available.`,
                );
                return;
              }
              if (permission.value !== "granted") {
                setPermissionMessage(
                  gt`Allow notifications in your browser or system settings, then choose this option again. Sound only is still available.`,
                );
                return;
              }
            }
            updateSettings({ notificationMode: value });
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Thread notifications`}>
            <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
              <SelectItem key={value} hideIndicator value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}

export function AwayAlertSettings() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const settings = useScopedSettings();
  const update = useUpdateScopedSettings();
  const writable = useScopedSettingsWriteAllowed();
  const toggles = [
    ["awayAlertsEnabled", gt`Send alerts while away`],
    ["awayAlertNeedsYou", gt`Needs you`],
    ["awayAlertSirkeEscalation", gt`Sirke escalations`],
    ["awayAlertFailures", gt`Failed coordinator runs`],
  ] as const;

  return (
    <SettingsSection {...setting("away-alerts")}>
      {toggles.map(([key, title]) => (
        <SettingsRow
          key={key}
          title={title}
          serverScoped
          settingKeys={[key]}
          control={
            <Switch
              aria-label={title}
              checked={settings[key]}
              disabled={!writable || (key !== "awayAlertsEnabled" && !settings.awayAlertsEnabled)}
              onCheckedChange={(checked) => update({ [key]: checked })}
            />
          }
        />
      ))}
      <AwayMuteRow writable={writable} />
      <SettingsRow
        title={gt`Welcome back digest`}
        serverScoped
        settingKeys={["welcomeDigestMinAwayMinutes"]}
        description={gt`Show a digest after this many minutes away (1 to 240).`}
        control={
          <div className="w-24">
            <Input
              key={settings.welcomeDigestMinAwayMinutes}
              type="number"
              min={1}
              max={240}
              step={1}
              disabled={!writable}
              aria-label={gt`Minutes away before the welcome back digest`}
              defaultValue={settings.welcomeDigestMinAwayMinutes}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              onBlur={(event) => {
                const input = event.currentTarget;
                const value = input.valueAsNumber;
                if (!Number.isInteger(value) || value < 1 || value > 240)
                  input.value = String(settings.welcomeDigestMinAwayMinutes);
                else if (value !== settings.welcomeDigestMinAwayMinutes)
                  update({ welcomeDigestMinAwayMinutes: value });
              }}
            />
          </div>
        }
      />
    </SettingsSection>
  );
}

function AwayMuteRow({ writable }: { readonly writable: boolean }) {
  const gt = useGT();
  const { awayAlertsMutedUntil: until, timestampFormat } = useScopedSettings();
  const update = useUpdateScopedSettings();
  const now = useNowSecond();
  const muted = until !== null && Date.parse(until) > now;
  return (
    <SettingsRow
      title={gt`Mute away alerts`}
      serverScoped
      settingKeys={["awayAlertsMutedUntil"]}
      description={
        muted
          ? gt`Muted until ${{ time: formatShortTimestamp(until, timestampFormat) }}`
          : undefined
      }
      control={
        muted ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!writable}
            onClick={() => update({ awayAlertsMutedUntil: null })}
          >
            <T>Unmute</T>
          </Button>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={!writable}
              onClick={() =>
                update({ awayAlertsMutedUntil: new Date(Date.now() + 3600000).toISOString() })
              }
            >
              <T>Mute for 1 hour</T>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!writable}
              onClick={() => {
                const tomorrow = new Date();
                tomorrow.setDate(tomorrow.getDate() + 1);
                tomorrow.setHours(8, 0, 0, 0);
                update({ awayAlertsMutedUntil: tomorrow.toISOString() });
              }}
            >
              <T>Mute until tomorrow 08:00 local</T>
            </Button>
          </div>
        )
      }
    />
  );
}
