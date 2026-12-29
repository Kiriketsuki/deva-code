import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import { EnvironmentId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";
import type { BackgroundServerSnapshot } from "./background-reconnect";
import {
  createBackgroundLossTracker,
  decodeBackgroundLossHistory,
  MAX_BACKGROUND_LOSS_AGE_MS,
  MAX_BACKGROUND_LOSS_ENTRIES,
  MIN_BACKGROUND_LOSS_MS,
  shouldShowBatteryHint,
  visibleBackgroundLossHistory,
  type BackgroundLossEntry,
} from "./background-loss-history";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const MINUTE = 60_000;
const DAY = 24 * 60 * 60 * 1_000;

function connectionState(overrides: Partial<SupervisorConnectionState>): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    ...overrides,
  };
}

function server(
  environmentId: EnvironmentId,
  label: string,
  overrides: Partial<BackgroundServerSnapshot> = {},
): BackgroundServerSnapshot {
  return {
    environmentId,
    label,
    enabled: true,
    supported: true,
    state: connectionState({ phase: "connected", attempt: 1, connectedSince: 1_000 }),
    ...overrides,
  };
}

describe("background loss history", () => {
  it("counts a swipe once across retries and keeps losses outside the swipe", () => {
    const tracker = createBackgroundLossTracker();
    const start = 2 * MINUTE;
    const end = start + 2 * MINUTE;
    const loss = (environmentId: EnvironmentId, startedAt: number) =>
      server(environmentId, "Office", {
        state: connectionState({ phase: "backoff", disconnectedSince: startedAt }),
      });
    const input = {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [loss(ENV_A, start - 1), loss(ENV_B, start)],
      nowMs: end,
    };
    const before = tracker.reconcile([], input);
    const stop = { cause: "user", startedAt: start, endedAt: end, mayBeBattery: false } as const;
    const after = tracker.reconcile(before, { ...input, stop });
    const visible = [{ kind: "app-stopped", ...stop }, before[1]];
    expect(visibleBackgroundLossHistory(after, end)).toEqual(visible);
    expect(tracker.reconcile(after, input)).toBe(after);
    tracker.recordAlarmRetry([ENV_B]);
    const closed = tracker.reconcile(after, {
      ...input,
      servers: [
        input.servers[0]!,
        server(ENV_B, "Office", {
          state: connectionState({ phase: "connected", connectedSince: end + MINUTE }),
        }),
      ],
      nowMs: end + MINUTE,
    });
    expect(closed[0]).toMatchObject({ startedAt: end, alarmRetries: 1 });
    const reconnected = tracker.reconcile(before, {
      ...input,
      servers: [
        input.servers[0]!,
        server(ENV_B, "Office", {
          state: connectionState({ phase: "connected", connectedSince: end }),
        }),
      ],
    });
    expect(
      visibleBackgroundLossHistory(tracker.reconcile(reconnected, { ...input, stop }), end),
    ).toEqual(visible);
    const prolonged = tracker.reconcile(after, { ...input, nowMs: end + MINUTE });
    expect(prolonged[0]).toMatchObject({ kind: "server-loss", startedAt: end });
    const later = tracker.reconcile([], {
      stop,
      ...input,
      servers: [input.servers[0]!, loss(ENV_B, end)],
    });
    expect(later[0]).toMatchObject({ kind: "server-loss", startedAt: end });
  });

  it("records start and end of a server loss without writing on intermediate retries", () => {
    const tracker = createBackgroundLossTracker();
    let history: ReadonlyArray<BackgroundLossEntry> = [];
    const connectedAt = Date.UTC(2026, 11, 25, 3, 0, 0);

    let next = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connected", connectedSince: connectedAt }),
        }),
      ],
      nowMs: connectedAt,
    });
    expect(next).toBe(history);

    const lossStart = Date.UTC(2026, 11, 25, 3, 35, 0);
    next = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", attempt: 1, disconnectedSince: lossStart }),
        }),
      ],
      nowMs: lossStart,
    });
    expect(next).not.toBe(history);
    expect(next).toEqual([
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: lossStart,
        endedAt: null,
      },
    ]);
    history = next;

    // Retrying while still disconnected returns the exact reference (no write).
    next = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connecting", attempt: 2, disconnectedSince: lossStart }),
        }),
      ],
      nowMs: lossStart + 2 * MINUTE,
    });
    expect(next).toBe(history);

    const lossEnd = Date.UTC(2026, 11, 25, 9, 39, 0);
    next = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connected", attempt: 3, connectedSince: lossEnd }),
        }),
      ],
      nowMs: lossEnd,
    });
    expect(next).toEqual([
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: lossStart,
        endedAt: lossEnd,
        alarmRetries: 0,
      },
    ]);
  });

  it("drops server losses under 60 seconds and keeps losses of 60 seconds or more", () => {
    const tracker = createBackgroundLossTracker();
    const start = Date.UTC(2026, 11, 25, 4, 0, 0);

    let history = tracker.reconcile([], {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", disconnectedSince: start }),
        }),
      ],
      nowMs: start,
    });
    expect(visibleBackgroundLossHistory(history, start + MIN_BACKGROUND_LOSS_MS - 1)).toEqual([]);

    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({
            phase: "connected",
            connectedSince: start + MIN_BACKGROUND_LOSS_MS - 1,
          }),
        }),
      ],
      nowMs: start + MIN_BACKGROUND_LOSS_MS - 1,
    });
    expect(history).toEqual([]);

    const start2 = start + 5 * MINUTE;
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", disconnectedSince: start2 }),
        }),
      ],
      nowMs: start2,
    });
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({
            phase: "connected",
            connectedSince: start2 + MIN_BACKGROUND_LOSS_MS,
          }),
        }),
      ],
      nowMs: start2 + MIN_BACKGROUND_LOSS_MS,
    });
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      kind: "server-loss",
      startedAt: start2,
      endedAt: start2 + MIN_BACKGROUND_LOSS_MS,
    });
  });

  it("keeps at most 20 entries and drops entries older than 14 days", () => {
    const tracker = createBackgroundLossTracker();
    let history: ReadonlyArray<BackgroundLossEntry> = [];
    const base = Date.UTC(2026, 11, 10, 0, 0, 0);

    for (let i = 0; i < 25; i++) {
      const start = base + i * 60 * MINUTE;
      const end = start + 2 * MINUTE;
      history = tracker.reconcile(history, {
        alertsActive: true,
        alertsTurnedOff: false,
        catalogReady: true,
        servers: [
          server(ENV_A, "Sample Alpha", {
            state: connectionState({ phase: "backoff", disconnectedSince: start }),
          }),
        ],
        nowMs: start,
      });
      history = tracker.reconcile(history, {
        alertsActive: true,
        alertsTurnedOff: false,
        catalogReady: true,
        servers: [
          server(ENV_A, "Sample Alpha", {
            state: connectionState({ phase: "connected", connectedSince: end }),
          }),
        ],
        nowMs: end,
      });
    }

    expect(history).toHaveLength(MAX_BACKGROUND_LOSS_ENTRIES);
    expect(history[0]?.startedAt).toBe(base + 24 * 60 * MINUTE);
    expect(history[19]?.startedAt).toBe(base + 5 * 60 * MINUTE);

    const cutoffNow = base + 10 * 60 * MINUTE + 2 * MINUTE + MAX_BACKGROUND_LOSS_AGE_MS + 1;
    expect(visibleBackgroundLossHistory(history, cutoffNow)).toHaveLength(14);
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [server(ENV_A, "Sample Alpha")],
      nowMs: cutoffNow,
    });
    expect(history).toHaveLength(14);
    expect(history[history.length - 1]?.startedAt).toBe(base + 11 * 60 * MINUTE);
    expect(visibleBackgroundLossHistory(history, base + 40 * DAY)).toEqual([]);
  });

  it("removes a server's entries when removed and treats turned-off servers and alerts as no loss", () => {
    const tracker = createBackgroundLossTracker();
    const t0 = Date.UTC(2026, 11, 25, 1, 0, 0);
    let history: ReadonlyArray<BackgroundLossEntry> = [
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: t0 + 30 * MINUTE,
        endedAt: null,
      },
      {
        kind: "server-loss",
        environmentId: ENV_B,
        serverLabel: "Sample Beta",
        startedAt: t0 + 10 * MINUTE,
        endedAt: t0 + 15 * MINUTE,
      },
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: t0,
        endedAt: t0 + 5 * MINUTE,
      },
    ];

    // Turning server A off clears its open loss while preserving completed history.
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          enabled: false,
          state: connectionState({ phase: "available", desired: false }),
        }),
        server(ENV_B, "Sample Beta"),
      ],
      nowMs: t0 + 35 * MINUTE,
    });
    expect(history).toHaveLength(2);
    expect(history.every((entry) => entry.endedAt !== null)).toBe(true);

    // Removing server A removes A's completed entries while keeping B.
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [server(ENV_B, "Sample Beta")],
      nowMs: t0 + 36 * MINUTE,
    });
    expect(
      history.map((entry) => (entry.kind === "server-loss" ? entry.environmentId : entry.cause)),
    ).toEqual([ENV_B]);

    // Turning alerts off ignores drops and re-enabling does not backfill an old disconnect.
    const dropWhileOff = t0 + 40 * MINUTE;
    history = tracker.reconcile(history, {
      alertsActive: false,
      alertsTurnedOff: true,
      catalogReady: true,
      servers: [
        server(ENV_B, "Sample Beta", {
          state: connectionState({ phase: "backoff", disconnectedSince: dropWhileOff }),
        }),
      ],
      nowMs: dropWhileOff,
    });
    expect(history).toHaveLength(1);

    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_B, "Sample Beta", {
          state: connectionState({ phase: "backoff", disconnectedSince: dropWhileOff }),
        }),
      ],
      nowMs: dropWhileOff + 2 * MINUTE,
    });
    expect(history).toHaveLength(1);
  });

  it("keeps an open loss across an app restart until the server reconnects", () => {
    const start = Date.UTC(2026, 11, 25, 3, 35, 0);
    const persisted: ReadonlyArray<BackgroundLossEntry> = [
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: start,
        endedAt: null,
      },
    ];

    const restartedTracker = createBackgroundLossTracker();
    const restartAt = Date.UTC(2026, 11, 25, 9, 39, 0);
    let history = restartedTracker.reconcile(persisted, {
      alertsActive: false,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connecting", attempt: 1 }),
        }),
      ],
      nowMs: restartAt,
    });
    expect(history).toBe(persisted);
    expect(visibleBackgroundLossHistory(history, restartAt)).toEqual(persisted);

    const connectedAt = restartAt + 10_000;
    history = restartedTracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connected", connectedSince: connectedAt }),
        }),
      ],
      nowMs: connectedAt,
    });
    expect(history).toEqual([
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Sample Alpha",
        startedAt: start,
        endedAt: connectedAt,
      },
    ]);
  });

  it("returns an empty history when the stored value is damaged or from an old shape", () => {
    expect(decodeBackgroundLossHistory(null)).toEqual([]);
    expect(decodeBackgroundLossHistory("corrupted")).toEqual([]);
    expect(decodeBackgroundLossHistory(42)).toEqual([]);
    expect(decodeBackgroundLossHistory({ version: 0, entries: [] })).toEqual([]);
    expect(
      decodeBackgroundLossHistory([
        {
          kind: "server-loss",
          environmentId: "env-a",
          serverLabel: "Inverted",
          startedAt: 500,
          endedAt: 100,
        },
      ]),
    ).toEqual([]);
    expect(
      decodeBackgroundLossHistory([
        {
          kind: "server-loss",
          environmentId: "env-a",
          serverLabel: "OutOfRange",
          startedAt: 1e20,
          endedAt: 1e20,
        },
      ]),
    ).toEqual([]);
    expect(
      decodeBackgroundLossHistory([
        {
          kind: "server-loss",
          environmentId: "env-a",
          serverLabel: "Good",
          startedAt: 1_000,
          endedAt: 70_000,
        },
      ]),
    ).toEqual([
      {
        kind: "server-loss",
        environmentId: ENV_A,
        serverLabel: "Good",
        startedAt: 1_000,
        endedAt: 70_000,
      },
    ]);
  });

  it("records app stops in the same list, keeps them on server removal, and gates the battery hint", () => {
    const tracker = createBackgroundLossTracker();
    const start = Date.UTC(2026, 11, 25, 4, 0, 0);
    const end = Date.UTC(2026, 11, 25, 9, 39, 0);
    const restricted = {
      ignoringBatteryOptimizations: false,
      backgroundRestricted: false,
      isXiaomi: false,
    };
    const unrestricted = {
      ignoringBatteryOptimizations: true,
      backgroundRestricted: false,
      isXiaomi: false,
    };
    const xiaomiUnrestricted = {
      ignoringBatteryOptimizations: true,
      backgroundRestricted: false,
      isXiaomi: true,
    };

    expect(shouldShowBatteryHint([], restricted)).toBe(false);

    let history = tracker.reconcile([], {
      alertsActive: false,
      alertsTurnedOff: false,
      catalogReady: false,
      servers: [],
      nowMs: end,
      stop: { startedAt: start, endedAt: end, cause: "system", mayBeBattery: true },
    });
    expect(history).toEqual([
      { kind: "app-stopped", startedAt: start, endedAt: end, cause: "system", mayBeBattery: true },
    ]);

    // Duplicate stop is ignored and removing all servers preserves app-stopped entries.
    const deduped = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [],
      nowMs: end,
      stop: { startedAt: start, endedAt: end, cause: "system", mayBeBattery: true },
    });
    expect(deduped).toBe(history);

    expect(shouldShowBatteryHint(history, restricted)).toBe(true);
    expect(shouldShowBatteryHint(history, unrestricted)).toBe(false);
    expect(shouldShowBatteryHint(history, xiaomiUnrestricted)).toBe(false);

    // Alerts that did not start at the next open are no stop, so the hint stays.
    const missed = {
      kind: "app-stopped",
      startedAt: end,
      endedAt: end + MINUTE,
      cause: "not-started",
      mayBeBattery: false,
    } as const;
    expect(shouldShowBatteryHint([missed, ...history], restricted)).toBe(true);

    // Newer user stop (Force stop / Recents) does not blame battery.
    const userStopEnd = end + 5 * MINUTE;
    history = tracker.reconcile(history, {
      alertsActive: false,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [],
      nowMs: userStopEnd,
      stop: { startedAt: end + MINUTE, endedAt: userStopEnd, cause: "user", mayBeBattery: false },
    });
    expect(shouldShowBatteryHint(history, restricted)).toBe(false);
  });

  it("does not let a short disconnect evict a completed entry or reopen a loss older than 14 days", () => {
    const tracker = createBackgroundLossTracker();
    const base = Date.UTC(2026, 11, 20, 0, 0, 0);
    let history: ReadonlyArray<BackgroundLossEntry> = Array.from({ length: 20 }, (_, i) => ({
      kind: "server-loss" as const,
      environmentId: ENV_A,
      serverLabel: "Sample Alpha",
      startedAt: base + i * 10 * MINUTE,
      endedAt: base + i * 10 * MINUTE + 2 * MINUTE,
    })).reverse();
    const oldestStart = history[19]!.startedAt;

    const shortStart = base + 25 * 10 * MINUTE;
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", disconnectedSince: shortStart }),
        }),
      ],
      nowMs: shortStart,
    });
    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connected", connectedSince: shortStart + 5_000 }),
        }),
      ],
      nowMs: shortStart + 5_000,
    });
    expect(history).toHaveLength(20);
    expect(history[19]?.startedAt).toBe(oldestStart);

    const staleDisconnectedAt = shortStart - MAX_BACKGROUND_LOSS_AGE_MS - 1_000;
    const afterStale = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", disconnectedSince: staleDisconnectedAt }),
        }),
      ],
      nowMs: shortStart + 10_000,
    });
    expect(afterStale).toBe(history);
  });

  it("counts alarm retries in memory per open loss and saves the count only when the loss ends", () => {
    const tracker = createBackgroundLossTracker();
    const start = Date.UTC(2026, 11, 25, 8, 40, 0);
    const end = Date.UTC(2026, 11, 25, 11, 3, 0);

    let history = tracker.reconcile([], {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", disconnectedSince: start }),
        }),
        server(ENV_B, "Sample Beta", {
          state: connectionState({ phase: "backoff", disconnectedSince: start }),
        }),
      ],
      nowMs: start,
    });
    expect(history).toHaveLength(2);

    // 5 alarm retries for ENV_A only; ENV_B gets 0 retries.
    for (let i = 0; i < 5; i++) {
      tracker.recordAlarmRetry([ENV_A]);
    }
    // Reconciling while still disconnected does not write.
    const unchanged = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "backoff", attempt: 6, disconnectedSince: start }),
        }),
        server(ENV_B, "Sample Beta", {
          state: connectionState({ phase: "backoff", attempt: 1, disconnectedSince: start }),
        }),
      ],
      nowMs: start + 20 * MINUTE,
    });
    expect(unchanged).toBe(history);

    history = tracker.reconcile(history, {
      alertsActive: true,
      alertsTurnedOff: false,
      catalogReady: true,
      servers: [
        server(ENV_A, "Sample Alpha", {
          state: connectionState({ phase: "connected", connectedSince: end }),
        }),
        server(ENV_B, "Sample Beta", {
          state: connectionState({ phase: "connected", connectedSince: end }),
        }),
      ],
      nowMs: end,
    });
    const entryA = history.find((e) => e.kind === "server-loss" && e.environmentId === ENV_A);
    const entryB = history.find((e) => e.kind === "server-loss" && e.environmentId === ENV_B);
    expect(entryA).toMatchObject({ alarmRetries: 5 });
    expect(entryB).toMatchObject({ alarmRetries: 0 });

    // Older store without alarmRetries decodes cleanly; negative or fractional retries fail decode.
    expect(
      decodeBackgroundLossHistory([
        {
          kind: "server-loss",
          environmentId: "env-a",
          serverLabel: "Old",
          startedAt: start,
          endedAt: end,
        },
      ]),
    ).toHaveLength(1);
    expect(
      decodeBackgroundLossHistory([
        {
          kind: "server-loss",
          environmentId: "env-a",
          serverLabel: "Bad",
          startedAt: start,
          endedAt: end,
          alarmRetries: -1,
        },
      ]),
    ).toEqual([]);
  });
});
