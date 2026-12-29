import { AVAILABLE_CONNECTION_STATE } from "@deva/client-runtime/connection";
import { managedRelaySessionAtom, setManagedRelaySession } from "@deva/client-runtime/relay";
import { EnvironmentId } from "@deva/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { BackgroundLossEntry } from "../../connection/background-loss-history";
import type { BackgroundServerSnapshot } from "../../connection/background-reconnect";
import {
  useFirstAlertOffer,
  useBackgroundAlerts,
  type BackgroundAlertsStatus,
} from "./backgroundAlerts";
import {
  attachBackgroundLossHistoryBridge,
  attachBackgroundReconnectBridge,
} from "./backgroundReconnectBridge";
import type { Preferences } from "../../persistence/mobile-preferences";

it("offers alerts only on a first visible connection and respects an earlier choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const offer = vi.fn();
  const initial: Parameters<typeof useFirstAlertOffer>[0] = {
    android: true,
    enabled: undefined,
    catalogReady: true,
    ready: true,
    hasMachine: false,
    connected: false,
    active: true,
    granted: false,
    channel: null,
  };
  function Host(props: typeof initial) {
    useFirstAlertOffer(props, offer);
    return null;
  }
  const render = (props: Partial<typeof initial>, key = "first") =>
    act(async () => root.render(<Host key={key} {...initial} {...props} />));
  const connected = { hasMachine: true, connected: true };
  try {
    await render({ catalogReady: false });
    await render({});
    await render({ hasMachine: true });
    await render({ ...connected, active: false });
    expect(offer).not.toHaveBeenCalled();
    await render(connected);
    await render({});
    await render(connected);
    await render({ catalogReady: false }, "upgrade");
    await render(connected, "upgrade");
    await render({}, "denied");
    await render({ ...connected, channel: "enabled" }, "denied");
    await render({}, "off");
    await render({ ...connected, enabled: false }, "off");
    expect(offer).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const service = {
    confirm: vi.fn(async () => true),
    start: vi.fn(async () => true),
    stop: vi.fn(async (_forget?: boolean) => {}),
  };
  const status = vi.fn<(status: BackgroundAlertsStatus) => void>();
  function Host({ enabled, ready }: { enabled: boolean; ready: boolean }) {
    useBackgroundAlerts(
      {
        ready,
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
    render: (enabled: boolean, ready = true) =>
      act(async () => root.render(<Host enabled={enabled} ready={ready} />)),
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
    // Only "off" forgets that alerts are wanted. An unmount also comes with a swipe or a reload.
    expect(screen.stop).toHaveBeenCalledWith(...(reason === "off" ? [true] : []));
  },
);

it.each(["unmount", "off"])("queues a new start behind a pending stop after %s", async (reason) => {
  await using screen = setup();
  let running = true;
  const stopped = Promise.withResolvers<void>();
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

it("stops on off before the servers load, and says nothing else until they do", async () => {
  await using screen = setup();
  await screen.render(true, false);
  for (const call of [screen.start, screen.confirm, screen.stop, screen.status])
    expect(call).not.toHaveBeenCalled();
  await screen.render(false, false);
  expect(screen.stop).toHaveBeenCalledExactlyOnceWith(true);
  expect(screen.status).toHaveBeenLastCalledWith("off");
  expect(screen.start).not.toHaveBeenCalled();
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
  let pendingStop: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly cause: "background";
    readonly mayBeBattery: true;
  } | null = {
    startedAt: Date.UTC(2026, 11, 25, 4, 0, 0),
    endedAt: now,
    cause: "background",
    mayBeBattery: true,
  };
  const readStop = vi.fn(() => pendingStop);
  const clearStop = vi.fn(() => {
    pendingStop = null;
  });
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
  }).detach;

  // When preferences failed to load, do not read or clear the stop and do not overwrite storage.
  expect(readStop).not.toHaveBeenCalled();
  expect(clearStop).not.toHaveBeenCalled();
  expect(saveHistory).not.toHaveBeenCalled();
  detachFailed();

  const openStart = Date.UTC(2026, 11, 25, 3, 35, 0);
  registry.set(preferencesAtom, AsyncResult.initial());
  registry.set(loadFailedAtom, false);
  const bridge = attachBackgroundLossHistoryBridge({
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
  const detach = bridge.detach;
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

it("records same-process swipe stop once on reopen and saves alarm retries only when a loss ends", async () => {
  const registry = AtomRegistry.make();
  const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>("running");
  const envA = EnvironmentId.make("env-a");
  let now = Date.UTC(2026, 11, 25, 8, 40, 0);
  const catalogAtom = Atom.make<{
    readonly catalogReady: boolean;
    readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  }>({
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
          connectedSince: now - 60_000,
        },
      },
    ],
  });
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, unknown>>(
    AsyncResult.success({ backgroundAlertsEnabled: true }),
  );
  let pendingStop: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly cause: "user";
    readonly mayBeBattery: false;
  } | null = null;
  const readStop = vi.fn(() => pendingStop);
  const clearStop = vi.fn(() => {
    pendingStop = null;
  });
  const saveHistory = vi.fn(async (_history: ReadonlyArray<BackgroundLossEntry>) => true);
  let fireAppActive = () => {};

  const bridge = attachBackgroundLossHistoryBridge({
    registry,
    alertsStatusAtom,
    catalogAtom,
    preferencesAtom,
    readStop,
    clearStop,
    saveHistory,
    subscribeAppActive: (listener) => {
      fireAppActive = listener;
      return () => {
        fireAppActive = () => {};
      };
    },
    now: () => now,
  });

  // Server drops -> 1 write to open entry.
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
          phase: "backoff",
          attempt: 1,
          disconnectedSince: now,
        },
      },
    ],
  });
  expect(saveHistory).toHaveBeenCalledTimes(1);
  await Promise.resolve();

  // Two alarm retries increment in memory with zero extra writes.
  bridge.recordAlarmRetry([envA]);
  bridge.recordAlarmRetry([envA]);
  expect(saveHistory).toHaveBeenCalledTimes(1);

  // Server reconnects 20m later -> saves alarmRetries: 2.
  now += 20 * 60_000;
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
  expect(saveHistory).toHaveBeenCalledTimes(2);
  await Promise.resolve();
  expect(saveHistory.mock.calls[1]?.[0]?.[0]).toMatchObject({
    kind: "server-loss",
    alarmRetries: 2,
  });

  // Later in the SAME process: swipe recorded a pending user stop; returning to foreground records it once.
  const swipeAt = now + 60_000;
  now = swipeAt + 90_000;
  pendingStop = { startedAt: swipeAt, endedAt: now, cause: "user", mayBeBattery: false };
  fireAppActive();
  await Promise.resolve();
  expect(saveHistory).toHaveBeenCalledTimes(3);
  expect(clearStop).toHaveBeenCalledTimes(1);
  expect(saveHistory.mock.calls[2]?.[0]?.[0]).toEqual({
    kind: "app-stopped",
    startedAt: swipeAt,
    endedAt: now,
    cause: "user",
    mayBeBattery: false,
  });

  // Returning to foreground again does not duplicate the swipe stop.
  fireAppActive();
  await Promise.resolve();
  expect(saveHistory).toHaveBeenCalledTimes(3);

  // The app stopped, and the alerts did not start at the next open. Each gap makes one line.
  const stopped = { startedAt: now, endedAt: now + 60_000, cause: "system", mayBeBattery: false };
  const late = {
    ...stopped,
    startedAt: now + 60_000,
    endedAt: now + 180_000,
    cause: "not-started",
  };
  const waiting = [stopped, late];
  readStop.mockImplementation(() => (waiting[0] as never) ?? null);
  clearStop.mockImplementation(() => void waiting.shift());
  now = late.endedAt;
  fireAppActive();
  await vi.waitFor(() => expect(waiting).toEqual([]));
  expect(saveHistory).toHaveBeenCalledTimes(5);
  expect(saveHistory.mock.calls[4]?.[0]?.slice(0, 2)).toEqual([
    { kind: "app-stopped", ...late },
    { kind: "app-stopped", ...stopped },
  ]);

  bridge.detach();
});

it("F13: leaves an open swipe alone during background syncs at 30s and 90s until the app opens again", async () => {
  const registry = AtomRegistry.make();
  const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>("refused");
  const envA = EnvironmentId.make("env-a");
  const swipeAt = Date.UTC(2026, 11, 25, 8, 0, 0);
  let now = swipeAt;
  let appActive = false;
  let openSwipeAt: number | null = swipeAt;
  let finalizedStop: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly cause: "user";
    readonly mayBeBattery: false;
  } | null = null;
  const readStop = vi.fn((allowCloseOpenStop = true) => {
    if (allowCloseOpenStop && openSwipeAt !== null) {
      const startedAt = openSwipeAt;
      openSwipeAt = null;
      if (now - startedAt >= 60_000) {
        finalizedStop = { startedAt, endedAt: now, cause: "user", mayBeBattery: false };
      }
    }
    return finalizedStop;
  });
  const clearStop = vi.fn((startedAt?: number) => {
    if (finalizedStop && (startedAt === undefined || finalizedStop.startedAt === startedAt)) {
      finalizedStop = null;
    }
  });
  const catalogAtom = Atom.make<{
    readonly catalogReady: boolean;
    readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  }>({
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
          connectedSince: swipeAt - 60_000,
        },
      },
    ],
  });
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, unknown>>(
    AsyncResult.success({ backgroundAlertsEnabled: true }),
  );
  const saveHistory = vi.fn(async (_history: ReadonlyArray<BackgroundLossEntry>) => true);
  let fireAppActive = () => {};

  const bridge = attachBackgroundLossHistoryBridge({
    registry,
    alertsStatusAtom,
    catalogAtom,
    preferencesAtom,
    readStop,
    clearStop,
    isAppActive: () => appActive,
    saveHistory,
    subscribeAppActive: (listener) => {
      fireAppActive = listener;
      return () => {
        fireAppActive = () => {};
      };
    },
    now: () => now,
  });

  // 30s after swipe, still in background: server change must NOT delete the open swipe.
  now = swipeAt + 30_000;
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
          phase: "backoff",
          attempt: 1,
          disconnectedSince: now,
        },
      },
    ],
  });
  expect(openSwipeAt).toBe(swipeAt);
  expect(saveHistory).not.toHaveBeenCalled();

  // 90s after swipe, still in background: preference change must NOT close the open swipe early.
  now = swipeAt + 90_000;
  registry.set(preferencesAtom, AsyncResult.success({ backgroundAlertsEnabled: true }));
  expect(openSwipeAt).toBe(swipeAt);
  expect(finalizedStop).toBeNull();
  expect(saveHistory).not.toHaveBeenCalled();

  // 180s after swipe: user opens the app -> now the swipe closes with endedAt = swipeAt + 180s.
  now = swipeAt + 180_000;
  appActive = true;
  fireAppActive();
  await Promise.resolve();
  expect(saveHistory).toHaveBeenCalledTimes(1);
  expect(saveHistory.mock.calls[0]?.[0]).toEqual([
    {
      kind: "app-stopped",
      startedAt: swipeAt,
      endedAt: swipeAt + 180_000,
      cause: "user",
      mayBeBattery: false,
    },
  ]);
  expect(clearStop).toHaveBeenCalledWith(swipeAt);

  bridge.detach();
});

it("F6: serializes saves, keeps pending stop after two failed saves, and ignores late ack for an older stop", async () => {
  const registry = AtomRegistry.make();
  const alertsStatusAtom = Atom.make<BackgroundAlertsStatus>("running");
  const envA = EnvironmentId.make("env-a");
  let now = Date.UTC(2026, 11, 25, 9, 0, 0);
  const stop1 = {
    startedAt: Date.UTC(2026, 11, 25, 8, 0, 0),
    endedAt: now,
    cause: "background" as const,
    mayBeBattery: true as const,
  };
  let pendingStop: {
    readonly startedAt: number;
    readonly endedAt: number;
    readonly cause: "background" | "user";
    readonly mayBeBattery: boolean;
  } | null = stop1;
  const readStop = vi.fn(() => pendingStop);
  const clearStop = vi.fn((startedAt: number) => {
    if (pendingStop?.startedAt === startedAt) pendingStop = null;
  });
  const catalogAtom = Atom.make<{
    readonly catalogReady: boolean;
    readonly servers: ReadonlyArray<BackgroundServerSnapshot>;
  }>({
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
          connectedSince: now - 60_000,
        },
      },
    ],
  });
  const preferencesAtom = Atom.make<AsyncResult.AsyncResult<Preferences, unknown>>(
    AsyncResult.success({ backgroundAlertsEnabled: true }),
  );
  const savePromises = [
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
    Promise.withResolvers<boolean>(),
  ];
  let saveIndex = 0;
  const saveHistory = vi.fn(
    (_history: ReadonlyArray<BackgroundLossEntry>) => savePromises[saveIndex++]!.promise,
  );

  let fireAppActive = () => {};
  const bridge = attachBackgroundLossHistoryBridge({
    registry,
    alertsStatusAtom,
    catalogAtom,
    preferencesAtom,
    readStop,
    clearStop,
    subscribeAppActive: (listener) => {
      fireAppActive = listener;
      return () => {
        fireAppActive = () => {};
      };
    },
    saveHistory,
    now: () => now,
  });

  // Save #1 starts with stop1.
  expect(saveHistory).toHaveBeenCalledTimes(1);

  // While Save #1 is in flight, a server drop updates in-memory history without starting a concurrent save.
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
          phase: "backoff",
          attempt: 1,
          disconnectedSince: now,
        },
      },
    ],
  });
  expect(saveHistory).toHaveBeenCalledTimes(1);

  // Save #1 fails -> starts no automatic retry; history keeps stop1 and open loss until the next real event.
  savePromises[0]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(clearStop).not.toHaveBeenCalled();
  expect(saveHistory).toHaveBeenCalledTimes(1);

  // Next real event starts Save #2 with stop1 and the open loss; Save #2 also fails.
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
          attempt: 2,
          disconnectedSince: now,
        },
      },
    ],
  });
  expect(saveHistory).toHaveBeenCalledTimes(2);
  expect(
    saveHistory.mock.calls[1]?.[0]?.some(
      (e) => e.kind === "app-stopped" && e.startedAt === stop1.startedAt,
    ),
  ).toBe(true);
  savePromises[1]!.resolve(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(clearStop).not.toHaveBeenCalled();
  expect(pendingStop).toEqual(stop1);

  // Save #3 succeeds (triggered by reconnect) -> saves BOTH the closed loss and stop1, then clears stop1.
  now += 120_000;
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
  expect(
    saveHistory.mock.calls[2]?.[0]?.some(
      (e) => e.kind === "app-stopped" && e.startedAt === stop1.startedAt,
    ),
  ).toBe(true);
  expect(
    saveHistory.mock.calls[2]?.[0]?.some((e) => e.kind === "server-loss" && e.endedAt === now),
  ).toBe(true);
  savePromises[2]!.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(clearStop).toHaveBeenCalledWith(stop1.startedAt);
  expect(pendingStop).toBeNull();

  // Newer stop arrives while a save for an older stop is in flight -> late ack for older stop does not clear newer stop.
  const stop2 = {
    startedAt: now + 60_000,
    endedAt: now + 180_000,
    cause: "background" as const,
    mayBeBattery: true as const,
  };
  const stop3 = {
    startedAt: now + 240_000,
    endedAt: now + 360_000,
    cause: "user" as const,
    mayBeBattery: false as const,
  };
  now += 180_000;
  pendingStop = stop2;
  fireAppActive();
  expect(saveHistory).toHaveBeenCalledTimes(4);

  // Before Save #4 completes, stop3 replaces pendingStop and a real foreground event arrives.
  now = stop3.endedAt;
  pendingStop = stop3;
  fireAppActive();
  expect(saveHistory).toHaveBeenCalledTimes(4);

  // Save #4 succeeds -> clears only stop2.startedAt (does NOT delete stop3), then Save #5 saves and clears stop3.
  savePromises[3]!.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(clearStop).toHaveBeenCalledWith(stop2.startedAt);
  expect(pendingStop).toEqual(stop3);
  expect(saveHistory).toHaveBeenCalledTimes(5);
  expect(
    saveHistory.mock.calls[4]?.[0]?.some(
      (e) => e.kind === "app-stopped" && e.startedAt === stop3.startedAt,
    ),
  ).toBe(true);

  savePromises[4]!.resolve(true);
  await Promise.resolve();
  await Promise.resolve();
  expect(clearStop).toHaveBeenCalledWith(stop3.startedAt);
  expect(pendingStop).toBeNull();

  bridge.detach();
});
