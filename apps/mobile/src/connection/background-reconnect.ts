import type { SupervisorConnectionState } from "@deva/client-runtime/connection";
import type { EnvironmentId } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

const DEFAULT_ATTEMPT_TIMEOUT_MS = 30_000;
// Matches ReconnectAlarmScheduler.INITIAL_INTERVAL_MS (8.5m) and its +75% inexact window.
export const BACKGROUND_RECONNECT_INITIAL_INTERVAL_MS = 510_000;
export const BACKGROUND_RECONNECT_FIRST_ALARM_WINDOW_MS =
  (BACKGROUND_RECONNECT_INITIAL_INTERVAL_MS * 7) / 4;

export interface BackgroundServerSnapshot {
  readonly environmentId: EnvironmentId;
  readonly label?: string;
  readonly enabled: boolean;
  readonly supported: boolean;
  readonly state: SupervisorConnectionState;
}

export function missingBackgroundServerIds(
  servers: ReadonlyArray<BackgroundServerSnapshot>,
): ReadonlyArray<EnvironmentId> {
  return servers
    .filter(
      (server) =>
        server.enabled &&
        server.supported &&
        (server.state.phase === "backoff" ||
          server.state.phase === "connecting" ||
          server.state.phase === "offline"),
    )
    .map((server) => server.environmentId)
    .sort();
}

interface PendingAttempt {
  readonly startedInPhase: "backoff" | "connecting" | "offline";
  readonly initialAttempt: number;
  sawConnecting: boolean;
}

export interface BackgroundReconnectAlarmEvent {
  readonly rescheduled?: boolean;
}

export interface BackgroundReconnectDeps {
  readonly syncAlarm: (
    alertsActive: boolean,
    missingIds: ReadonlyArray<string>,
  ) => boolean | undefined | void;
  readonly finishAttempt: () => void;
  readonly emitRetry: () => void;
  readonly onRetryStarted?: (environmentIds: ReadonlyArray<EnvironmentId>) => void;
  readonly now?: () => number;
  readonly attemptTimeoutMs?: number;
}

function sameIds(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function attemptFinished(
  pending: PendingAttempt,
  snapshot: BackgroundServerSnapshot | undefined,
): boolean {
  if (snapshot === undefined || !snapshot.enabled || !snapshot.supported) return true;
  const { phase, attempt } = snapshot.state;
  if (phase === "connected" || phase === "blocked" || phase === "available") {
    return true;
  }
  if (phase === "connecting") {
    pending.sawConnecting = true;
    return false;
  }
  if (pending.startedInPhase === "connecting" || pending.sawConnecting) {
    return true;
  }
  if (pending.startedInPhase === "offline" && phase === "backoff") {
    return true;
  }
  return attempt > pending.initialAttempt;
}

export function createBackgroundReconnectCoordinator(deps: BackgroundReconnectDeps) {
  const now = deps.now ?? Date.now;
  const attemptTimeoutMs = deps.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  let lastAlertsActive: boolean | null = null;
  let lastMissingIds: ReadonlyArray<string> = [];
  let alarmSyncSatisfied = true;
  let latestAlertsActive = false;
  let latestById = new Map<EnvironmentId, BackgroundServerSnapshot>();
  let pendingById: Map<EnvironmentId, PendingAttempt> | null = null;
  let attemptStartedAtMs: number | null = null;
  let suppressedMissingIds: ReadonlySet<string> | null = null;

  const clearPending = () => {
    pendingById = null;
    attemptStartedAtMs = null;
  };

  const expireStalePending = () => {
    if (
      pendingById !== null &&
      attemptStartedAtMs !== null &&
      now() - attemptStartedAtMs >= attemptTimeoutMs
    ) {
      clearPending();
    }
  };

  const syncIfChanged = (alertsActive: boolean, missingIds: ReadonlyArray<string>) => {
    const effectiveIds = alertsActive ? missingIds : [];
    if (
      alarmSyncSatisfied &&
      lastAlertsActive === alertsActive &&
      sameIds(lastMissingIds, effectiveIds)
    ) {
      return;
    }
    lastAlertsActive = alertsActive;
    lastMissingIds = effectiveIds;
    try {
      alarmSyncSatisfied = deps.syncAlarm(alertsActive, effectiveIds) !== false;
    } catch {
      alarmSyncSatisfied = false;
    }
  };

  const update = (alertsActive: boolean, servers: ReadonlyArray<BackgroundServerSnapshot>) => {
    latestAlertsActive = alertsActive;
    const nextById = new Map<EnvironmentId, BackgroundServerSnapshot>();
    for (const server of servers) {
      nextById.set(server.environmentId, server);
    }
    latestById = nextById;
    const missingIds = missingBackgroundServerIds(servers);

    if (suppressedMissingIds !== null) {
      const hasNewLoss = missingIds.some((id) => !suppressedMissingIds!.has(id));
      if (!alertsActive || missingIds.length === 0 || hasNewLoss) {
        suppressedMissingIds = null;
        syncIfChanged(alertsActive, missingIds);
      } else {
        // Prune recovered or removed IDs so a later drop of those servers rearms.
        suppressedMissingIds = new Set(missingIds);
      }
    } else {
      syncIfChanged(alertsActive, missingIds);
    }

    expireStalePending();
    if (pendingById === null) return;
    if (!alertsActive) {
      clearPending();
      deps.finishAttempt();
      return;
    }
    for (const [id, pending] of pendingById) {
      if (attemptFinished(pending, nextById.get(id))) {
        pendingById.delete(id);
      }
    }
    if (pendingById.size === 0) {
      clearPending();
      deps.finishAttempt();
    }
  };

  const onAlarmFired = (event?: BackgroundReconnectAlarmEvent) => {
    if (event?.rescheduled === false) {
      alarmSyncSatisfied = false;
    }
    if (!latestAlertsActive || suppressedMissingIds !== null) {
      clearPending();
      deps.finishAttempt();
      return;
    }
    expireStalePending();
    if (pendingById !== null) return;

    const waiters = new Map<EnvironmentId, PendingAttempt>();
    const connecting = new Map<EnvironmentId, PendingAttempt>();
    for (const server of latestById.values()) {
      if (!server.enabled || !server.supported) continue;
      if (server.state.phase === "backoff" || server.state.phase === "offline") {
        waiters.set(server.environmentId, {
          startedInPhase: server.state.phase,
          initialAttempt: server.state.attempt,
          sawConnecting: false,
        });
      } else if (server.state.phase === "connecting") {
        connecting.set(server.environmentId, {
          startedInPhase: "connecting",
          initialAttempt: server.state.attempt,
          sawConnecting: true,
        });
      }
    }
    // Prefer waiters that scheduled-retry actually wakes so a long-connecting server
    // does not hold the wake lock past another server's finished retry attempt.
    const tracked = waiters.size > 0 ? waiters : connecting;
    if (tracked.size === 0) {
      deps.finishAttempt();
      return;
    }
    pendingById = tracked;
    attemptStartedAtMs = now();
    if (waiters.size > 0) {
      deps.onRetryStarted?.(Array.from(waiters.keys()));
    }
    deps.emitRetry();
  };

  const onSignOut = () => {
    const missingNow = missingBackgroundServerIds(Array.from(latestById.values()));
    suppressedMissingIds = missingNow.length > 0 ? new Set(missingNow) : null;
    clearPending();
    lastAlertsActive = false;
    lastMissingIds = [];
    try {
      alarmSyncSatisfied = deps.syncAlarm(false, []) !== false;
    } catch {
      alarmSyncSatisfied = false;
    }
    deps.finishAttempt();
  };

  const onSignIn = () => {
    suppressedMissingIds = null;
  };

  return { update, onAlarmFired, onSignOut, onSignIn };
}

const wakeupListeners = new Set<() => void>();

export function emitBackgroundReconnectWakeup(): void {
  for (const listener of Array.from(wakeupListeners)) {
    listener();
  }
}

export const backgroundReconnectWakeups: Stream.Stream<"scheduled-retry"> = Stream.callback(
  (queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const listener = () => {
          Queue.offerUnsafe(queue, "scheduled-retry");
        };
        wakeupListeners.add(listener);
        return listener;
      }),
      (listener) =>
        Effect.sync(() => {
          wakeupListeners.delete(listener);
        }),
    ).pipe(Effect.asVoid),
);
