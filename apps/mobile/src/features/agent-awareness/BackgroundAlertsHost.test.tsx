import { AVAILABLE_CONNECTION_STATE } from "@deva/client-runtime/connection";
import { managedRelaySessionAtom, setManagedRelaySession } from "@deva/client-runtime/relay";
import { EnvironmentId } from "@deva/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { BackgroundLossEntry } from "../../connection/background-loss-history";
import type { BackgroundServerSnapshot } from "../../connection/background-reconnect";
import { useBackgroundAlerts, type BackgroundAlertsStatus } from "./backgroundAlerts";
import {
  attachBackgroundLossHistoryBridge,
  attachBackgroundReconnectBridge,
} from "./backgroundReconnectBridge";
import type { Preferences } from "../../persistence/mobile-preferences";

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const service = {
    running: vi.fn(() => false),
    start: vi.fn(async () => true),
    stop: vi.fn(async () => {}),
  };
  const status = vi.fn<(status: BackgroundAlertsStatus) => void>();
  function Host({ enabled }: { enabled: boolean }) {
    useBackgroundAlerts(
      {
        ready: true,
        android: true,
        active: true,
        enabled,
        hasMachine: true,
        granted: true,
        channel: null,
      },
      service,
      status,
    );
    return null;
  }
  return {
    ...service,
    status,
    render: (enabled: boolean) => act(async () => root.render(<Host enabled={enabled} />)),
    hide: () => act(async () => root.render(null)),
    async [Symbol.asyncDispose]() {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

it.each(["unmount", "off"])(
  "cancels an outstanding start on %s and ignores the old result after restart",
  async (reason) => {
    const pending = Promise.withResolvers<boolean>();
    await using screen = setup();
    screen.start.mockReturnValueOnce(pending.promise);
    await screen.render(true);
    expect(screen.start).toHaveBeenCalledOnce();
    if (reason === "off") await screen.render(false);
    else await screen.hide();
    expect(screen.stop).toHaveBeenCalledOnce();
    await screen.render(true);
    await act(async () => pending.resolve(false));
    expect(screen.start).toHaveBeenCalledTimes(2);
    expect(screen.status).toHaveBeenLastCalledWith("running");
  },
);

it.each(["unmount", "off"])("queues a new start behind a pending stop after %s", async (reason) => {
  await using screen = setup();
  let running = true;
  const stopped = Promise.withResolvers<void>();
  screen.running.mockImplementation(() => running);
  screen.stop.mockImplementation(() =>
    stopped.promise.then(() => {
      running = false;
    }),
  );
  screen.start.mockImplementation(async () => {
    if (screen.stop.mock.calls.length) await stopped.promise;
    running = true;
    return true;
  });
  await screen.render(true);
  if (reason === "off") await screen.render(false);
  else await screen.hide();
  expect(screen.stop).toHaveBeenCalledOnce();
  await screen.render(true);
  await act(async () => stopped.resolve());
  expect(running).toBe(true);
  expect(screen.status).toHaveBeenLastCalledWith("running");
});

it("cancels alarm and releases lock on sign-out even with a missing independently paired server, while preserving local-only operation", () => {
  const registry = AtomRegistry.make();
  const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>("running");
  const localEnv = EnvironmentId.make("local-env");
  const missingLocal: ReadonlyArray<BackgroundServerSnapshot> = [
    {
      environmentId: localEnv,
      enabled: true,
      supported: true,
      state: {
        ...AVAILABLE_CONNECTION_STATE,
        desired: true,
        network: "online",
        phase: "backoff",
        attempt: 2,
      },
    },
  ];
  const serversAtom = Atom.make<ReadonlyArray<BackgroundServerSnapshot>>(missingLocal);
  const syncAlarm = vi.fn();
  const finishAttempt = vi.fn();
  const emitRetry = vi.fn();
  const alarm = { fire: () => {} };

  // Local-only user (never signed in): managedRelaySessionAtom starts null -> normal alarm operation.
  const detachLocal = attachBackgroundReconnectBridge({
    registry,
    alertsStatusAtom,
    serversAtom,
    sessionAtom: managedRelaySessionAtom,
    syncAlarm,
    finishAttempt,
    emitRetry,
    subscribeAlarm: (listener) => {
      alarm.fire = listener;
      return () => {
        alarm.fire = () => {};
      };
    },
  });
  expect(syncAlarm).toHaveBeenLastCalledWith(true, [localEnv]);
  alarm.fire();
  expect(emitRetry).toHaveBeenCalledTimes(1);
  detachLocal();

  // Signed-in user with the same missing independently paired server -> signs out -> cancels alarm and releases lock.
  syncAlarm.mockClear();
  finishAttempt.mockClear();
  emitRetry.mockClear();
  setManagedRelaySession(registry, {
    accountId: "acct-1",
    readClerkToken: async () => "tok",
  });
  const detachSignedIn = attachBackgroundReconnectBridge({
    registry,
    alertsStatusAtom,
    serversAtom,
    sessionAtom: managedRelaySessionAtom,
    syncAlarm,
    finishAttempt,
    emitRetry,
    subscribeAlarm: (listener) => {
      alarm.fire = listener;
      return () => {
        alarm.fire = () => {};
      };
    },
  });
  expect(syncAlarm).toHaveBeenLastCalledWith(true, [localEnv]);
  alarm.fire();
  expect(emitRetry).toHaveBeenCalledTimes(1);

  setManagedRelaySession(registry, null);
  expect(syncAlarm).toHaveBeenLastCalledWith(false, []);
  expect(finishAttempt).toHaveBeenCalledTimes(1);

  // Unchanged missing local server emission after sign-out does not re-arm the old alarm.
  const callsAfterSignOut = syncAlarm.mock.calls.length;
  registry.set(serversAtom, [...missingLocal]);
  expect(syncAlarm).toHaveBeenCalledTimes(callsAfterSignOut);

  detachSignedIn();
});

it("hydrates loss history, acknowledges a pending stop only after save succeeds, and skips when preferences failed to load", async () => {
  const registry = AtomRegistry.make();
  const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>("running");
  const envA = EnvironmentId.make("env-a");
  const catalogAtom = Atom.make<{
    readonly catalogReady: boolean;
    readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  }>({
    catalogReady: false,
    servers: [],
  });
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, unknown>>(
    AsyncResult.success({ backgroundAlertsEnabled: true }),
  );
  const loadFailedAtom = Atom.make(true);
  let now = Date.UTC(2026, 11, 25, 9, 39, 0);
  const pendingStop = {
    startedAt: Date.UTC(2026, 11, 25, 4, 0, 0),
    endedAt: now,
    cause: "background" as const,
    mayBeBattery: true,
  };
  const readStop = vi.fn(() => pendingStop);
  const clearStop = vi.fn();
  const saveResults = [
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
  ];
  let saveCall = 0;
  const saveHistory = vi.fn(
    (_history: ReadonlyArray<BackgroundLossEntry>) => saveResults[saveCall++]!.promise,
  );

  const detachFailed = attachBackgroundLossHistoryBridge({
    registry,
    alertsStatusAtom,
    catalogAtom,
    preferencesAtom,
    loadFailedAtom,
    readStop,
    clearStop,
    saveHistory,
    now: () => now,
  });

  // When preferences failed to load, do not read or clear the stop and do not overwrite storage.
  expect(readStop).not.toHaveBeenCalled();
  expect(clearStop).not.toHaveBeenCalled();
  expect(saveHistory).not.toHaveBeenCalled();
  detachFailed();

  const openStart = Date.UTC(2026, 11, 25, 3, 35, 0);
  registry.set(preferencesAtom, AsyncResult.initial());
  registry.set(loadFailedAtom, false);
  const detach = attachBackgroundLossHistoryBridge({
    registry,
    alertsStatusAtom,
    catalogAtom,
    preferencesAtom,
    loadFailedAtom,
    readStop,
    clearStop,
    saveHistory,
    now: () => now,
  });
  expect(readStop).not.toHaveBeenCalled();

  registry.set(
    preferencesAtom,
    AsyncResult.success({
      backgroundAlertsEnabled: true,
      backgroundLossHistory: [
        {
          kind: "server-loss",
          environmentId: envA,
          serverLabel: "Sample Alpha",
          startedAt: openStart,
          endedAt: null,
        },
      ],
    }),
  );
  expect(readStop).toHaveBeenCalledTimes(1);
  expect(saveHistory).toHaveBeenCalledTimes(1);
  expect(clearStop).not.toHaveBeenCalled();

  // A failed save keeps the pending stop unacknowledged.
  saveResults[0]!.resolve(false);
  await Promise.resolve();
  expect(clearStop).not.toHaveBeenCalled();

  // Next sync retries saving the stop and clears it once the save succeeds.
  registry.set(catalogAtom, {
    catalogReady: true,
    servers: [
      {
        environmentId: envA,
        label: "Sample Alpha",
        enabled: true,
        supported: true,
        state: {
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "connecting",
        },
      },
    ],
  });
  expect(saveHistory).toHaveBeenCalledTimes(2);
  saveResults[1]!.resolve(true);
  await Promise.resolve();
  expect(clearStop).toHaveBeenCalledTimes(1);

  now += 10_000;
  registry.set(catalogAtom, {
    catalogReady: true,
    servers: [
      {
        environmentId: envA,
        label: "Sample Alpha",
        enabled: true,
        supported: true,
        state: {
          ...AVAILABLE_CONNECTION_STATE,
          desired: true,
          network: "online",
          phase: "connected",
          connectedSince: now,
        },
      },
    ],
  });
  expect(saveHistory).toHaveBeenCalledTimes(3);
  saveResults[2]!.resolve(true);
  await Promise.resolve();
  expect(saveHistory.mock.calls[2]?.[0]).toEqual([
    {
      kind: "app-stopped",
      startedAt: Date.UTC(2026, 11, 25, 4, 0, 0),
      endedAt: Date.UTC(2026, 11, 25, 9, 39, 0),
      cause: "background",
      mayBeBattery: true,
    },
    {
      kind: "server-loss",
      environmentId: envA,
      serverLabel: "Sample Alpha",
      startedAt: openStart,
      endedAt: now,
    },
  ]);

  detach();
});
