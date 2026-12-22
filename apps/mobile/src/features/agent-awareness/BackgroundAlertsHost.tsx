import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { Platform } from "react-native";
import { useAppActive } from "../../lib/appState";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { androidBackgroundAlerts } from "./androidNotifications";
import { type BackgroundAlertsStatus, syncBackgroundAlerts } from "./backgroundAlerts";
import { notificationStatusAtom } from "./notificationStatus";

export const backgroundAlertsStatusAtom = Atom.make<BackgroundAlertsStatus>("starting").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:background-alerts"),
);

export function BackgroundAlertsHost() {
  const gt = useGT();
  const channel = gt`Background alerts`;
  const title = gt`Background alerts are on.`;
  const active = useAppActive();
  const permission = useAtomValue(notificationStatusAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const { savedConnectionsById, isLoadingSavedConnection } = useSavedRemoteConnections();
  const hasMachine = Object.keys(savedConnectionsById).length > 0;
  const setStatus = useAtomSet(backgroundAlertsStatusAtom);
  const ready =
    AsyncResult.isSuccess(preferences) && !isLoadingSavedConnection && permission !== "checking";
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.backgroundAlertsEnabled
    : undefined;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Keep the Android service in sync with permission, saved machines and visibility.
  useEffect(() => {
    if (!ready) return;
    let current = true;
    void syncBackgroundAlerts(
      {
        android: Platform.OS === "android",
        active,
        enabled,
        granted: permission === "enabled",
        hasMachine,
      },
      androidBackgroundAlerts(channel, title),
    ).then(
      (status) => {
        if (current) setStatus(status);
      },
      () => {
        if (current) setStatus("refused");
      },
    );
    return () => {
      current = false;
    };
  }, [active, channel, enabled, hasMachine, permission, ready, setStatus, title]);
  return null;
}
