import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, Linking, View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import {
  shouldShowBatteryHint,
  visibleBackgroundLossHistory,
} from "../../connection/background-loss-history";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useWorkspaceEnvironments } from "../../state/workspace";
import {
  getAndroidBatterySettingsState,
  openAndroidBatterySettings,
} from "../agent-awareness/androidNotifications";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { batterySettingsHintText, formatBackgroundLossEntry } from "./backgroundConnectionStatus";
import { SettingsRow } from "./components/SettingsRow";
import { SettingsSection } from "./components/SettingsSection";

const INITIAL_VISIBLE_HISTORY = 5;

export function BackgroundConnectionHistorySection() {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const environments = useWorkspaceEnvironments();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const [expanded, setExpanded] = useState(false);
  const [battery, setBattery] = useState(getAndroidBatterySettingsState);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Refresh battery status and open-loss age when returning to foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        setBattery(getAndroidBatterySettingsState());
        setNowMs(Date.now());
      }
    });
    return () => subscription.remove();
  }, []);

  if (!AsyncResult.isSuccess(preferences)) return null;
  const entries = visibleBackgroundLossHistory(
    preferences.value.backgroundLossHistory ?? [],
    nowMs,
  );
  if (entries.length === 0) return null;

  const liveLabels = new Map(environments.map((e) => [e.environmentId, e.environmentLabel]));
  const visible = expanded ? entries : entries.slice(0, INITIAL_VISIBLE_HISTORY);
  const hiddenCount = entries.length - INITIAL_VISIBLE_HISTORY;

  const openBattery = () => {
    if (!openAndroidBatterySettings(Boolean(battery?.isXiaomi || battery?.backgroundRestricted))) {
      void Linking.openSettings().catch(() => {
        Dialog.alert(
          gt`Couldn't open Settings`,
          gt`Open Android Settings, select ${{ product: "Deva Code" }}, then set Battery to Unrestricted.`,
        );
      });
    }
  };

  return (
    <>
      {battery && shouldShowBatteryHint(entries, battery) ? (
        <SettingsSection>
          <SettingsRow
            icon="exclamationmark.triangle"
            label={gt`Battery settings`}
            value={batterySettingsHintText(battery, m)}
            onPress={openBattery}
          />
        </SettingsSection>
      ) : null}
      <SettingsSection title={gt`Connection history`}>
        {visible.map((entry) => {
          const row = formatBackgroundLossEntry(
            entry,
            entry.kind === "server-loss" ? liveLabels.get(entry.environmentId) : undefined,
            formatTime,
            nowMs,
            m,
          );
          const key =
            entry.kind === "server-loss"
              ? `loss:${entry.environmentId}:${entry.startedAt}`
              : `stop:${entry.cause}:${entry.startedAt}`;
          return (
            <View
              key={key}
              accessible
              accessibilityLabel={row.accessibilityLabel}
              className="bg-grouped-card"
            >
              <ListRowLayout
                icon={entry.kind === "server-loss" ? "wifi.slash" : "iphone"}
                label={row.title}
                description={row.subtitle}
              />
            </View>
          );
        })}
        {hiddenCount > 0 ? (
          <ListActionRow
            icon={expanded ? "chevron.up" : "chevron.down"}
            label={
              expanded
                ? gt`Show fewer`
                : gt`${plural(
                    { count: hiddenCount },
                    {
                      one: part`Show ${{ count: hiddenCount }} older entry`,
                      other: part`Show ${{ count: hiddenCount }} older entries`,
                    },
                  )}`
            }
            onPress={() => setExpanded((current) => !current)}
          />
        ) : null}
      </SettingsSection>
    </>
  );
}
