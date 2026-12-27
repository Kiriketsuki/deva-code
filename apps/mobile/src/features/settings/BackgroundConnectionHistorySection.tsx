import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { AppState, View } from "react-native";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { visibleBackgroundLossHistory } from "../../connection/background-loss-history";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useWorkspaceEnvironments } from "../../state/workspace";
import { useMessageTimeFormatter } from "../threads/useMessageTimeFormatter";
import { formatBackgroundLossEntry } from "./backgroundConnectionStatus";
import { SettingsSection } from "./components/SettingsSection";

const INITIAL_VISIBLE_HISTORY = 5;

export function BackgroundConnectionHistorySection() {
  const gt = useGT();
  const m = useMessages();
  const formatTime = useMessageTimeFormatter();
  const environments = useWorkspaceEnvironments();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const [expanded, setExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Refresh open-loss age and dates when returning to foreground.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") setNowMs(Date.now());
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

  return (
    <SettingsSection title={gt`Connection history`}>
      {visible.map((entry) => {
        const row = formatBackgroundLossEntry(
          entry,
          liveLabels.get(entry.environmentId),
          formatTime,
          nowMs,
          m,
        );
        return (
          <View
            key={`loss:${entry.environmentId}:${entry.startedAt}`}
            accessible
            accessibilityLabel={row.accessibilityLabel}
            className="bg-grouped-card"
          >
            <ListRowLayout icon="wifi.slash" label={row.title} description={row.subtitle} />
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
  );
}
