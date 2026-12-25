import type { SupervisorConnectionState } from "@deva/client-runtime/connection";
import type { EnvironmentId } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

export interface BackgroundServerSnapshot {
  readonly environmentId: EnvironmentId;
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

export interface BackgroundReconnectDeps {
  readonly syncAlarm: (alertsActive: boolean, missingIds: ReadonlyArray<string>) => void;
  readonly finishAttempt: () => void;
  readonly emitRetry: () => void;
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
  let lastAlertsActive: boolean | null = null;
  let lastMissingIds: ReadonlyArray<string> = [];
  let latestAlertsActive = false;
  let latestById = new Map<string, BackgroundServerSnapshot>();
  let pendingById: Map<string, PendingAttempt> | null = null;

  const syncIfChanged = (alertsActive: boolean, missingIds: ReadonlyArray<string>) => {
    const effectiveIds = alertsActive ? missingIds : [];
    if (lastAlertsActive === alertsActive && sameIds(lastMissingIds, effectiveIds)) return;
    lastAlertsActive = alertsActive;
    lastMissingIds = effectiveIds;
    deps.syncAlarm(alertsActive, effectiveIds);
  };

  const update = (alertsActive: boolean, servers: ReadonlyArray<BackgroundServerSnapshot>) => {
    latestAlertsActive = alertsActive;
    const nextById = new Map<string, BackgroundServerSnapshot>();
    for (const server of servers) {
      nextById.set(server.environmentId, server);
    }
    latestById = nextById;
    const missingIds = missingBackgroundServerIds(servers);
    syncIfChanged(alertsActive, missingIds);

    if (pendingById === null) return;
    if (!alertsActive) {
      pendingById = null;
      deps.finishAttempt();
      return;
    }
    for (const [id, pending] of pendingById) {
      if (attemptFinished(pending, nextById.get(id))) {
        pendingById.delete(id);
      }
    }
    if (pendingById.size === 0) {
      pendingById = null;
      deps.finishAttempt();
    }
  };

  const onAlarmFired = () => {
    if (!latestAlertsActive) {
      deps.finishAttempt();
      return;
    }
    if (pendingById !== null) return;

    const tracked = new Map<string, PendingAttempt>();
    for (const server of latestById.values()) {
      if (!server.enabled || !server.supported) continue;
      if (
        server.state.phase === "backoff" ||
        server.state.phase === "connecting" ||
        server.state.phase === "offline"
      ) {
        tracked.set(server.environmentId, {
          startedInPhase: server.state.phase,
          initialAttempt: server.state.attempt,
          sawConnecting: server.state.phase === "connecting",
        });
      }
    }
    if (tracked.size === 0) {
      deps.finishAttempt();
      return;
    }
    pendingById = tracked;
    deps.emitRetry();
  };

  return { update, onAlarmFired };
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
