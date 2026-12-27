import { AVAILABLE_CONNECTION_STATE } from "@deva/client-runtime/connection";
import { managedRelaySessionAtom } from "@deva/client-runtime/relay";
import { runAtomCommand } from "@deva/client-runtime/state/runtime";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AsyncResult, Atom } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useEffect, useMemo } from "react";
import { AppState, Platform } from "react-native";
import {
  emitBackgroundReconnectWakeup,
  type BackgroundServerSnapshot,
} from "../../connection/background-reconnect";
import { environmentCatalog } from "../../connection/catalog";
import { isAppActive, useAppActive } from "../../lib/appState";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  mobilePreferencesAtom,
  mobilePreferencesLoadFailedAtom,
  saveMobilePreferences,
} from "../../state/preferences";
import { useSavedRemoteConnections } from "../../state/use-remote-environment-registry";
import {
  androidBackgroundAlerts,
  clearAndroidBackgroundStop,
  finishAndroidBackgroundReconnectAttempt,
  readAndroidBackgroundStop,
  subscribeAndroidBackgroundReconnectAlarm,
  syncAndroidBackgroundReconnectAlarm,
} from "./androidNotifications";
import { type BackgroundAlertsStatus, useBackgroundAlerts } from "./backgroundAlerts";
import {
  attachBackgroundLossHistoryBridge,
  attachBackgroundReconnectBridge,
} from "./backgroundReconnectBridge";
import { agentAlertChannelAtom, notificationStatusAtom } from "./notificationStatus";

export const backgroundAlertsStatusAtom = Atom.make<BackgroundAlertsStatus>("starting").pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:background-alerts"),
);

const backgroundLossCatalogAtom = Atom.make((get) => {
  const catalog = get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return { catalogReady: false, servers: [] as BackgroundServerSnapshot[] };
  const servers: BackgroundServerSnapshot[] = [];
  for (const [environmentId, entry] of catalog.entries) {
    const state = AsyncResult.getOrElse(
      get(environmentCatalog.stateAtom(environmentId)),
      () => AVAILABLE_CONNECTION_STATE,
    );
    servers.push({
      environmentId,
      label: entry.target.label,
      enabled: entry.enabled,
      supported: entry.unsupportedReason === undefined,
      state,
    });
  }
  return { catalogReady: true, servers };
}).pipe(Atom.withLabel("mobile:background-loss-catalog"));

const backgroundServerSnapshotsAtom = Atom.make<ReadonlyArray<BackgroundServerSnapshot>>(
  (get) => get(backgroundLossCatalogAtom).servers,
).pipe(Atom.withLabel("mobile:background-reconnect-servers"));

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
    const historyBridge = attachBackgroundLossHistoryBridge({
      registry: appAtomRegistry,
      alertsStatusAtom: backgroundAlertsStatusAtom,
      catalogAtom: backgroundLossCatalogAtom,
      preferencesAtom: mobilePreferencesAtom,
      loadFailedAtom: mobilePreferencesLoadFailedAtom,
      readStop: readAndroidBackgroundStop,
      clearStop: clearAndroidBackgroundStop,
      isAppActive,
      subscribeAppActive: (listener) => {
        const sub = AppState.addEventListener("change", (next) => {
          if (next === "active") listener();
        });
        return () => sub.remove();
      },
      saveHistory: (backgroundLossHistory) =>
        runAtomCommand(appAtomRegistry, saveMobilePreferences, { backgroundLossHistory }).then(
          AsyncResult.isSuccess,
        ),
    });
    const detachReconnect = attachBackgroundReconnectBridge({
      registry: appAtomRegistry,
      alertsStatusAtom: backgroundAlertsStatusAtom,
      serversAtom: backgroundServerSnapshotsAtom,
      sessionAtom: managedRelaySessionAtom,
      syncAlarm: syncAndroidBackgroundReconnectAlarm,
      finishAttempt: finishAndroidBackgroundReconnectAttempt,
      emitRetry: emitBackgroundReconnectWakeup,
      onRetryStarted: historyBridge.recordAlarmRetry,
      subscribeAlarm: subscribeAndroidBackgroundReconnectAlarm,
    });
    return () => {
      historyBridge.detach();
      detachReconnect();
    };
  }, []);

  return null;
}
