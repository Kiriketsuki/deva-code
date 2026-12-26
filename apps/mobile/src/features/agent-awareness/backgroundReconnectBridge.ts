import type { ManagedRelaySession } from "@deva/client-runtime/relay";
import type { Atom, AtomRegistry } from "effect/reactivity";
import {
  createBackgroundReconnectCoordinator,
  type BackgroundReconnectAlarmEvent,
  type BackgroundReconnectDeps,
  type BackgroundServerSnapshot,
} from "../../connection/background-reconnect";
import type { BackgroundAlertsStatus } from "./backgroundAlerts";

export interface BackgroundReconnectBridgeOptions extends BackgroundReconnectDeps {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly alertsStatusAtom: Atom.Atom<BackgroundAlertsStatus>;
  readonly serversAtom: Atom.Atom<ReadonlyArray<BackgroundServerSnapshot>>;
  readonly sessionAtom: Atom.Atom<ManagedRelaySession | null>;
  readonly subscribeAlarm: (
    listener: (event?: BackgroundReconnectAlarmEvent) => void,
  ) => () => void;
}

export function attachBackgroundReconnectBridge(
  options: BackgroundReconnectBridgeOptions,
): () => void {
  const coordinator = createBackgroundReconnectCoordinator(options);
  const sync = () => {
    const alertsActive = options.registry.get(options.alertsStatusAtom) === "running";
    const snapshots = options.registry.get(options.serversAtom);
    coordinator.update(alertsActive, snapshots);
  };

  let previousAccountId = options.registry.get(options.sessionAtom)?.accountId ?? null;
  const unsubscribeSession = options.registry.subscribe(options.sessionAtom, (session) => {
    const nextAccountId = session?.accountId ?? null;
    const signedOut = previousAccountId !== null && nextAccountId === null;
    const signedIn = previousAccountId === null && nextAccountId !== null;
    previousAccountId = nextAccountId;
    if (signedOut) {
      coordinator.onSignOut();
      return;
    }
    if (signedIn) {
      coordinator.onSignIn();
      sync();
    }
  });
  const unsubscribeStatus = options.registry.subscribe(options.alertsStatusAtom, sync);
  const unsubscribeServers = options.registry.subscribe(options.serversAtom, sync, {
    immediate: true,
  });
  const unsubscribeAlarm = options.subscribeAlarm((event) => {
    coordinator.onAlarmFired(event);
  });

  return () => {
    unsubscribeAlarm();
    unsubscribeServers();
    unsubscribeStatus();
    unsubscribeSession();
    coordinator.update(false, []);
  };
}
