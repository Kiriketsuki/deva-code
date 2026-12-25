import { AVAILABLE_CONNECTION_STATE } from "@deva/client-runtime/connection";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect, useMemo } from "react";
import { Platform } from "react-native";
import {
  createBackgroundReconnectCoordinator,
  emitBackgroundReconnectWakeup,
  type BackgroundServerSnapshot,
} from "../../connection/background-reconnect";
import { environmentCatalog } from "../../connection/catalog";
import { useAppActive } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  androidBackgroundAlerts,
  finishAndroidBackgroundReconnectAttempt,
  subscribeAndroidBackgroundReconnectAlarm,
  syncAndroidBackgroundReconnectAlarm,
} from "./androidNotifications";
import { type BackgroundAlertsStatus, useBackgroundAlerts } from "./backgroundAlerts";
import { agentAlertChannelAtom, notificationStatusAtom } from "./notificationStatus";

export const backgroundAlertsStatusAtom = Atom.make<BackgroundAlertsStatus>("starting").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:background-alerts"),
);

const backgroundServerSnapshotsAtom = Atom.make<ReadonlyArray<BackgroundServerSnapshot>>((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return [];
  const snapshots: BackgroundServerSnapshot[] = [];
  for (const [environmentId, entry] of catalog.entries) {
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    snapshots.push({
      environmentId,
      enabled: entry.enabled,
      supported: entry.unsupportedReason === undefined,
      state,
    });
  }
  return snapshots;
}).pipe(Atom.withLabel("mobile:background-reconnect-servers"));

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

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Bridge native Android reconnect alarms and supervisor state outside React renders so background drops update immediately.
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const coordinator = createBackgroundReconnectCoordinator({
      syncAlarm: syncAndroidBackgroundReconnectAlarm,
      finishAttempt: finishAndroidBackgroundReconnectAttempt,
      emitRetry: emitBackgroundReconnectWakeup,
    });
    const sync = () => {
      const alertsActive = appAtomRegistry.get(backgroundAlertsStatusAtom) === "running";
      const snapshots = appAtomRegistry.get(backgroundServerSnapshotsAtom);
      coordinator.update(alertsActive, snapshots);
    };
    const unsubscribeStatus = appAtomRegistry.subscribe(backgroundAlertsStatusAtom, sync);
    const unsubscribeServers = appAtomRegistry.subscribe(backgroundServerSnapshotsAtom, sync, {
      immediate: true,
    });
    const unsubscribeAlarm = subscribeAndroidBackgroundReconnectAlarm(() => {
      coordinator.onAlarmFired();
    });
    return () => {
      unsubscribeAlarm();
      unsubscribeServers();
      unsubscribeStatus();
      coordinator.update(false, []);
    };
  }, []);

  return null;
}
