import type { ManagedRelaySession } from "@deva/client-runtime/relay";
import { AsyncResult, type Atom, type AtomRegistry } from "effect/reactivity";
import {
  createBackgroundLossTracker,
  type AndroidBackgroundStop,
  type BackgroundLossEntry,
} from "../../connection/background-loss-history";
import {
  createBackgroundReconnectCoordinator,
  type BackgroundReconnectAlarmEvent,
  type BackgroundReconnectDeps,
  type BackgroundServerSnapshot,
} from "../../connection/background-reconnect";
import type { Preferences } from "../../persistence/mobile-preferences";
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

export interface BackgroundLossHistoryBridgeOptions {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly alertsStatusAtom: Atom.Atom<BackgroundAlertsStatus>;
  readonly catalogAtom: Atom.Atom<{
    readonly catalogReady: boolean;
    readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  }>;
  readonly preferencesAtom: Atom.Atom<AsyncResult.AsyncResult<Preferences, unknown>>;
  readonly loadFailedAtom?: Atom.Atom<boolean>;
  readonly readStop: () => AndroidBackgroundStop | null;
  readonly clearStop: () => void;
  readonly saveHistory: (history: ReadonlyArray<BackgroundLossEntry>) => Promise<boolean> | boolean;
  readonly now?: () => number;
}

export function attachBackgroundLossHistoryBridge(
  options: BackgroundLossHistoryBridgeOptions,
): () => void {
  const now = options.now ?? Date.now;
  const tracker = createBackgroundLossTracker();
  let hydrated = false;
  let stopCleared = false;
  let stopAckInFlight = false;
  let cachedStop: AndroidBackgroundStop | null | undefined;
  let history: ReadonlyArray<BackgroundLossEntry> = [];
  const sync = () => {
    if (options.loadFailedAtom && options.registry.get(options.loadFailedAtom)) return;
    const preferences = options.registry.get(options.preferencesAtom);
    if (!AsyncResult.isSuccess(preferences)) return;
    if (!hydrated) {
      hydrated = true;
      history = preferences.value.backgroundLossHistory ?? [];
    }
    if (cachedStop === undefined) cachedStop = options.readStop();
    const stop = stopCleared || stopAckInFlight ? null : cachedStop;
    const catalog = options.registry.get(options.catalogAtom);
    const next = tracker.reconcile(history, {
      alertsActive: options.registry.get(options.alertsStatusAtom) === "running",
      alertsTurnedOff: preferences.value.backgroundAlertsEnabled === false,
      catalogReady: catalog.catalogReady,
      servers: catalog.servers,
      nowMs: now(),
      stop,
    });
    if (next !== history) {
      const previous = history;
      history = next;
      const ackingStop = stop !== null;
      if (ackingStop) stopAckInFlight = true;
      void Promise.resolve(options.saveHistory(next)).then((saved) => {
        if (!ackingStop) return;
        stopAckInFlight = false;
        if (saved) {
          stopCleared = true;
          options.clearStop();
        } else if (history === next) {
          history = previous;
        }
      });
    } else if (stop !== null) {
      stopCleared = true;
      options.clearStop();
    }
  };
  const unsubs = [
    ...(options.loadFailedAtom ? [options.registry.subscribe(options.loadFailedAtom, sync)] : []),
    options.registry.subscribe(options.preferencesAtom, sync),
    options.registry.subscribe(options.alertsStatusAtom, sync),
    options.registry.subscribe(options.catalogAtom, sync, { immediate: true }),
  ];
  return () => unsubs.forEach((unsub) => unsub());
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
