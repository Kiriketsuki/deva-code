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
  readonly readStop: (allowFinalize: boolean) => AndroidBackgroundStop | null;
  readonly clearStop: (startedAt: number) => void;
  readonly saveHistory: (history: ReadonlyArray<BackgroundLossEntry>) => Promise<boolean> | boolean;
  readonly isAppActive?: () => boolean;
  readonly subscribeAppActive?: (listener: () => void) => () => void;
  readonly now?: () => number;
}

const hasStop = (entries: ReadonlyArray<BackgroundLossEntry>, stop: AndroidBackgroundStop) =>
  entries.some(
    (e) => e.kind === "app-stopped" && e.startedAt === stop.startedAt && e.cause === stop.cause,
  );

export function attachBackgroundLossHistoryBridge(options: BackgroundLossHistoryBridgeOptions) {
  const now = options.now ?? Date.now;
  const tracker = createBackgroundLossTracker();
  let hydrated = false;
  let detached = false;
  let saveInFlight = false;
  let rerunAfterSave = false;
  let committedHistory: ReadonlyArray<BackgroundLossEntry> = [];
  const sync = () => {
    if (detached) return;
    if (saveInFlight) {
      rerunAfterSave = true;
      return;
    }
    if (options.loadFailedAtom && options.registry.get(options.loadFailedAtom)) return;
    const preferences = options.registry.get(options.preferencesAtom);
    if (!AsyncResult.isSuccess(preferences)) return;
    if (!hydrated) {
      hydrated = true;
      committedHistory = preferences.value.backgroundLossHistory ?? [];
    }
    const alertsActive = options.registry.get(options.alertsStatusAtom) === "running";
    const stop = options.readStop(alertsActive || (options.isAppActive?.() ?? true));
    const catalog = options.registry.get(options.catalogAtom);
    const next = tracker.reconcile(committedHistory, {
      alertsActive,
      alertsTurnedOff: preferences.value.backgroundAlertsEnabled === false,
      catalogReady: catalog.catalogReady,
      servers: catalog.servers,
      nowMs: now(),
      stop,
    });
    if (next !== committedHistory) {
      saveInFlight = true;
      rerunAfterSave = false;
      const stopSaved = stop !== null && hasStop(next, stop);
      const onDone = (saved: boolean) => {
        saveInFlight = false;
        if (saved) {
          committedHistory = next;
          if (stopSaved) options.clearStop(stop.startedAt);
        }
        if (rerunAfterSave && !detached) {
          rerunAfterSave = false;
          sync();
        }
      };
      try {
        void Promise.resolve(options.saveHistory(next)).then(onDone, () => onDone(false));
      } catch {
        onDone(false);
      }
    } else if (stop !== null && hasStop(committedHistory, stop)) {
      options.clearStop(stop.startedAt);
    }
  };
  const unsubs = [
    ...(options.loadFailedAtom ? [options.registry.subscribe(options.loadFailedAtom, sync)] : []),
    ...(options.subscribeAppActive ? [options.subscribeAppActive(sync)] : []),
    options.registry.subscribe(options.preferencesAtom, sync),
    options.registry.subscribe(options.alertsStatusAtom, sync),
    options.registry.subscribe(options.catalogAtom, sync, { immediate: true }),
  ];
  return {
    recordAlarmRetry: tracker.recordAlarmRetry,
    detach: () => {
      detached = true;
      unsubs.forEach((unsub) => unsub());
    },
  };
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
