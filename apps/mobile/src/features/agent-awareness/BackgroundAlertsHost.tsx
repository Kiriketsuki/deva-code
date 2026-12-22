import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useMemo } from "react";
import { Platform } from "react-native";
import { useAppActive } from "../../lib/appState";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import { androidBackgroundAlerts } from "./androidNotifications";
import { type BackgroundAlertsStatus, useBackgroundAlerts } from "./backgroundAlerts";
import { agentAlertChannelAtom, notificationStatusAtom } from "./notificationStatus";

export const backgroundAlertsStatusAtom = Atom.make<BackgroundAlertsStatus>("starting").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:background-alerts"),
);

export function BackgroundAlertsHost() {
  const gt = useGT();
  const channel = gt`Background alerts`;
  const title = gt`Background alerts are on.`;
  const active = useAppActive();
  const alerts = useAtomValue(agentAlertChannelAtom);
  const permission = useAtomValue(notificationStatusAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const { savedConnectionsById, isLoadingSavedConnection } = useSavedRemoteConnections();
  const hasMachine = Object.keys(savedConnectionsById).length > 0;
  const setStatus = useAtomSet(backgroundAlertsStatusAtom);
  const ready =
    AsyncResult.isSuccess(preferences) &&
    !isLoadingSavedConnection &&
    permission !== "checking" &&
    alerts !== "checking";
  const enabled = AsyncResult.isSuccess(preferences)
    ? preferences.value.backgroundAlertsEnabled
    : undefined;

  const service = useMemo(() => androidBackgroundAlerts(channel, title), [channel, title]);
  useBackgroundAlerts(
    {
      android: Platform.OS === "android",
      active,
      enabled,
      ready,
      hasMachine,
      channel: alerts === "checking" ? null : alerts,
      granted: permission === "enabled",
    },
    service,
    setStatus,
  );
  return null;
}
