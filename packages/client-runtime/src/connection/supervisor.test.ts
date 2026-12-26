import { EnvironmentId } from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as TestClock from "effect/testing/TestClock";

import { BearerConnectionProfile, type ConnectionCatalogEntry } from "./catalog.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import {
  BearerConnectionTarget,
  ConnectionBlockedError,
  ConnectionTransientError,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "./model.ts";
import { createEnvironmentQueryAtomFamily } from "../state/runtime.ts";
import { EnvironmentRegistry } from "./registry.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";
import type * as RpcSession from "../rpc/session.ts";

const ENVIRONMENT_ID = EnvironmentId.make("env-1");

const TARGET = new BearerConnectionTarget({
  environmentId: ENVIRONMENT_ID,
  label: "Sample host",
  connectionId: "conn-1",
});

const ENTRY: ConnectionCatalogEntry = {
  target: TARGET,
  profile: Option.some(
    new BearerConnectionProfile({
      connectionId: TARGET.connectionId,
      environmentId: TARGET.environmentId,
      label: TARGET.label,
      httpBaseUrl: "http://127.0.0.1:3783",
      wsBaseUrl: "ws://127.0.0.1:3783",
    }),
  ),
  enabled: true,
};

const PREPARED: PreparedConnection = {
  environmentId: ENVIRONMENT_ID,
  label: TARGET.label,
  httpBaseUrl: "http://127.0.0.1:3783",
  socketUrl: "ws://127.0.0.1:3783/ws",
  httpAuthorization: { _tag: "Bearer", token: "tok" },
  target: TARGET,
};

function makeFakeSession(
  closed: Deferred.Deferred<never, ConnectionTransientError>,
): RpcSession.RpcSession {
  return {
    closed: Deferred.await(closed),
    probe: Effect.void,
    initialConfig: Effect.succeed({} as never),
    inboundFrames: Effect.succeed(1),
    awaitingReply: Effect.succeed(false),
    subscribeServerConfig: () => Stream.empty,
    client: {} as never,
  } as unknown as RpcSession.RpcSession;
}

const waitForPhase = (
  stateRef: SubscriptionRef.SubscriptionRef<SupervisorConnectionState>,
  predicate: (state: SupervisorConnectionState) => boolean,
) =>
  Stream.concat(
    Stream.fromEffect(SubscriptionRef.get(stateRef)),
    SubscriptionRef.changes(stateRef),
  ).pipe(Stream.filter(predicate), Stream.runHead, Effect.map(Option.getOrThrow));

describe("EnvironmentSupervisor scheduled-retry and connection timestamps", () => {
  it.effect(
    "starts one attempt at once on scheduled-retry while in backoff and no second attempt while connecting",
    () =>
      Effect.gen(function* () {
        const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
        let connectCalls = 0;
        const secondAttemptGate = yield* Deferred.make<void>();
        const secondAttemptStarted = yield* Deferred.make<void>();
        const sessionClosed = yield* Deferred.make<never, ConnectionTransientError>();

        const driver = ConnectionDriver.ConnectionDriver.of({
          preflight: () => Effect.succeed("ready"),
          checkHost: () => Effect.succeed("answered"),
          connect: (_entry, onProgress) =>
            Effect.gen(function* () {
              connectCalls += 1;
              const call = connectCalls;
              yield* onProgress({ stage: "opening", prepared: PREPARED });
              if (call === 1) {
                return yield* new ConnectionTransientError({
                  reason: "network",
                  detail: "Host unreachable.",
                });
              }
              yield* Deferred.succeed(secondAttemptStarted, undefined);
              yield* Deferred.await(secondAttemptGate);
              return {
                prepared: PREPARED,
                session: makeFakeSession(sessionClosed),
                refusedRouteIds: [],
              };
            }),
        });

        const supervisor = yield* EnvironmentSupervisor.make(ENTRY, {
          initiallyDesired: true,
        }).pipe(
          Effect.provideService(
            Connectivity.Connectivity,
            Connectivity.Connectivity.of({
              status: Effect.succeed("online"),
              changes: Stream.empty,
            }),
          ),
          Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
          Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
          Effect.provideService(
            ConnectionWakeups.ConnectionWakeups,
            ConnectionWakeups.ConnectionWakeups.of({
              changes: Stream.fromQueue(wakeups),
            }),
          ),
        );

        // First attempt fails immediately and parks in backoff. Never connected, so no loss time yet.
        const backoffState = yield* waitForPhase(supervisor.state, (s) => s.phase === "backoff");
        expect(connectCalls).toBe(1);
        expect(backoffState.disconnectedSince).toBeUndefined();
        expect(backoffState.connectedSince).toBeUndefined();

        // Without advancing TestClock (simulating stalled uptime clock), scheduled-retry wakes backoff at once.
        yield* Queue.offer(wakeups, "scheduled-retry");
        yield* Deferred.await(secondAttemptStarted);
        expect(connectCalls).toBe(2);

        // A second scheduled-retry while already connecting starts no second attempt.
        yield* Queue.offer(wakeups, "scheduled-retry");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(connectCalls).toBe(2);

        // Completing the in-flight attempt connects and records connectedSince.
        yield* TestClock.setTime(10_000);
        yield* Deferred.succeed(secondAttemptGate, undefined);
        const connectedState = yield* waitForPhase(
          supervisor.state,
          (s) => s.phase === "connected",
        );
        expect(connectedState.connectedSince).toBe(10_000);
        expect(connectedState.disconnectedSince).toBeUndefined();
        expect(connectCalls).toBe(2);
      }),
  );

  it.effect("keeps disconnectedSince fixed across retries after a live drop until reconnect", () =>
    Effect.gen(function* () {
      const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
      let connectCalls = 0;
      const firstClosed = yield* Deferred.make<never, ConnectionTransientError>();
      const secondClosed = yield* Deferred.make<never, ConnectionTransientError>();

      const driver = ConnectionDriver.ConnectionDriver.of({
        preflight: () => Effect.succeed("ready"),
        checkHost: () => Effect.succeed("answered"),
        connect: (_entry, onProgress) =>
          Effect.gen(function* () {
            connectCalls += 1;
            yield* onProgress({ stage: "opening", prepared: PREPARED });
            if (connectCalls === 1) {
              return {
                prepared: PREPARED,
                session: makeFakeSession(firstClosed),
                refusedRouteIds: [],
              };
            }
            if (connectCalls === 2) {
              return yield* new ConnectionTransientError({
                reason: "network",
                detail: "Still restarting.",
              });
            }
            return {
              prepared: PREPARED,
              session: makeFakeSession(secondClosed),
              refusedRouteIds: [],
            };
          }),
      });

      yield* TestClock.setTime(1_000);
      const supervisor = yield* EnvironmentSupervisor.make(ENTRY, { initiallyDesired: true }).pipe(
        Effect.provideService(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            status: Effect.succeed("online"),
            changes: Stream.empty,
          }),
        ),
        Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
        Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
        Effect.provideService(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({
            changes: Stream.fromQueue(wakeups),
          }),
        ),
      );

      const firstConnected = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
      expect(firstConnected.connectedSince).toBe(1_000);

      // Connection drops at t = 5_000.
      yield* TestClock.setTime(5_000);
      yield* Deferred.fail(
        firstClosed,
        new ConnectionTransientError({ reason: "transport", detail: "Server restarted." }),
      );
      const firstBackoff = yield* waitForPhase(supervisor.state, (s) => s.phase === "backoff");
      expect(firstBackoff.disconnectedSince).toBe(5_000);
      expect(firstBackoff.connectedSince).toBeUndefined();

      // Failed retry via scheduled-retry before the firstLoss timer expires keeps the original loss time (5_000).
      yield* TestClock.setTime(5_050);
      yield* Queue.offer(wakeups, "scheduled-retry");
      const secondBackoff = yield* waitForPhase(
        supervisor.state,
        (s) => s.phase === "backoff" && s.attempt === 2,
      );
      expect(secondBackoff.disconnectedSince).toBe(5_000);

      // Reconnect via scheduled-retry clears disconnectedSince and sets connectedSince.
      yield* TestClock.setTime(6_000);
      yield* Queue.offer(wakeups, "scheduled-retry");
      const reconnected = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
      expect(reconnected.connectedSince).toBe(6_000);
      expect(reconnected.disconnectedSince).toBeUndefined();
    }),
  );

  it.effect("does not wake a blocked supervisor on scheduled-retry", () =>
    Effect.gen(function* () {
      const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
      let connectCalls = 0;

      const driver = ConnectionDriver.ConnectionDriver.of({
        preflight: () => Effect.succeed("ready"),
        checkHost: () => Effect.succeed("answered"),
        connect: () =>
          Effect.suspend(() => {
            connectCalls += 1;
            return Effect.fail(
              new ConnectionBlockedError({
                reason: "authentication",
                detail: "Sign in required.",
              }),
            );
          }),
      });

      const supervisor = yield* EnvironmentSupervisor.make(ENTRY, { initiallyDesired: true }).pipe(
        Effect.provideService(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            status: Effect.succeed("online"),
            changes: Stream.empty,
          }),
        ),
        Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
        Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
        Effect.provideService(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({
            changes: Stream.fromQueue(wakeups),
          }),
        ),
      );

      yield* waitForPhase(supervisor.state, (s) => s.phase === "blocked");
      expect(connectCalls).toBe(1);
      yield* Queue.offer(wakeups, "scheduled-retry");
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(connectCalls).toBe(1);
    }),
  );

  it.effect(
    "wakes offline on scheduled-retry, refreshes network status, makes one attempt, and returns to offline if still unreachable",
    () =>
      Effect.gen(function* () {
        const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
        let currentNetwork: "offline" | "online" = "offline";
        let statusReads = 0;
        let connectCalls = 0;
        const sessionClosed = yield* Deferred.make<never, ConnectionTransientError>();

        const driver = ConnectionDriver.ConnectionDriver.of({
          preflight: () => Effect.succeed("ready"),
          checkHost: () => Effect.succeed("answered"),
          connect: (_entry, onProgress) =>
            Effect.gen(function* () {
              connectCalls += 1;
              yield* onProgress({ stage: "opening", prepared: PREPARED });
              if (connectCalls === 1) {
                return yield* new ConnectionTransientError({
                  reason: "network",
                  detail: "Still offline.",
                });
              }
              return {
                prepared: PREPARED,
                session: makeFakeSession(sessionClosed),
                refusedRouteIds: [],
              };
            }),
        });

        const supervisor = yield* EnvironmentSupervisor.make(ENTRY, {
          initiallyDesired: true,
        }).pipe(
          Effect.provideService(
            Connectivity.Connectivity,
            Connectivity.Connectivity.of({
              status: Effect.sync(() => {
                statusReads += 1;
                return currentNetwork;
              }),
              changes: Stream.empty,
            }),
          ),
          Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
          Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
          Effect.provideService(
            ConnectionWakeups.ConnectionWakeups,
            ConnectionWakeups.ConnectionWakeups.of({
              changes: Stream.fromQueue(wakeups),
            }),
          ),
        );

        // Parks in offline without a loss timestamp because it never connected yet.
        const initialOffline = yield* waitForPhase(
          supervisor.state,
          (s) => s.phase === "offline" && s.attempt === 1,
        );
        expect(connectCalls).toBe(0);
        expect(initialOffline.disconnectedSince).toBeUndefined();
        const readsBeforeAlarm = statusReads;

        // Alarm fires while still offline: re-reads network status, makes one attempt, returns to offline with incremented attempt.
        yield* Queue.offer(wakeups, "scheduled-retry");
        const secondOffline = yield* waitForPhase(
          supervisor.state,
          (s) => s.phase === "offline" && s.attempt > initialOffline.attempt,
        );
        expect(statusReads).toBeGreaterThan(readsBeforeAlarm);
        expect(connectCalls).toBe(1);
        expect(secondOffline.disconnectedSince).toBeUndefined();

        // No second attempt runs on its own while still offline.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(connectCalls).toBe(1);

        // Network came back during sleep without firing connectivity.changes; next alarm refreshes status and connects.
        currentNetwork = "online";
        yield* TestClock.setTime(20_000);
        yield* Queue.offer(wakeups, "scheduled-retry");
        const connected = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
        expect(connectCalls).toBe(2);
        expect(connected.network).toBe("online");
        expect(connected.connectedSince).toBe(20_000);
        expect(connected.disconnectedSince).toBeUndefined();
      }),
  );

  it.effect("does not wake an available (turned off) supervisor on scheduled-retry", () =>
    Effect.gen(function* () {
      const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
      let connectCalls = 0;

      const driver = ConnectionDriver.ConnectionDriver.of({
        preflight: () => Effect.succeed("ready"),
        checkHost: () => Effect.succeed("answered"),
        connect: () =>
          Effect.suspend(() => {
            connectCalls += 1;
            return Effect.fail(new ConnectionTransientError({ reason: "network", detail: "no" }));
          }),
      });

      const supervisor = yield* EnvironmentSupervisor.make(ENTRY, { initiallyDesired: false }).pipe(
        Effect.provideService(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            status: Effect.succeed("online"),
            changes: Stream.empty,
          }),
        ),
        Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
        Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
        Effect.provideService(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({
            changes: Stream.fromQueue(wakeups),
          }),
        ),
      );

      yield* waitForPhase(supervisor.state, (s) => s.phase === "available");
      yield* Queue.offer(wakeups, "scheduled-retry");
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(connectCalls).toBe(0);
    }),
  );

  it.effect(
    "records loss on a non-seamless silent-socket gap and updates connectedSince on replacement success",
    () =>
      Effect.gen(function* () {
        const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
        let connectCalls = 0;
        const firstClosed = yield* Deferred.make<never, ConnectionTransientError>();
        const firstProbe = yield* Deferred.make<void>();
        const secondAttemptGate = yield* Deferred.make<void>();
        const secondAttemptStarted = yield* Deferred.make<void>();
        const secondClosed = yield* Deferred.make<never, ConnectionTransientError>();
        const thirdClosed = yield* Deferred.make<never, ConnectionTransientError>();

        const driver = ConnectionDriver.ConnectionDriver.of({
          preflight: () => Effect.succeed("ready"),
          checkHost: () => Effect.succeed("answered"),
          connect: (_entry, onProgress) =>
            Effect.gen(function* () {
              connectCalls += 1;
              yield* onProgress({ stage: "opening", prepared: PREPARED });
              if (connectCalls === 1) {
                return {
                  prepared: PREPARED,
                  session: {
                    ...makeFakeSession(firstClosed),
                    probe: Deferred.await(firstProbe),
                  } as unknown as RpcSession.RpcSession,
                  refusedRouteIds: [],
                };
              }
              if (connectCalls === 2) {
                yield* Deferred.succeed(secondAttemptStarted, undefined);
                yield* Deferred.await(secondAttemptGate);
                return yield* new ConnectionTransientError({
                  reason: "network",
                  detail: "Replacement failed.",
                });
              }
              return {
                prepared: PREPARED,
                session: makeFakeSession(connectCalls === 3 ? secondClosed : thirdClosed),
                refusedRouteIds: [],
              };
            }),
        });

        yield* TestClock.setTime(1_000);
        const supervisor = yield* EnvironmentSupervisor.make(ENTRY, {
          initiallyDesired: true,
        }).pipe(
          Effect.provideService(
            Connectivity.Connectivity,
            Connectivity.Connectivity.of({
              status: Effect.succeed("online"),
              changes: Stream.empty,
            }),
          ),
          Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
          Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
          Effect.provideService(
            ConnectionWakeups.ConnectionWakeups,
            ConnectionWakeups.ConnectionWakeups.of({
              changes: Stream.fromQueue(wakeups),
            }),
          ),
        );

        const initialConnected = yield* waitForPhase(
          supervisor.state,
          (s) => s.phase === "connected",
        );
        expect(initialConnected.connectedSince).toBe(1_000);

        // Trigger a network-changed health probe whose socket stays silent while checkHost answers.
        // Loopback answers quickly, so SocketSilent fires at SILENT_SOCKET_CHECK_AFTER (500ms),
        // well before the 3s probe timeout -> Interrupted(resetRetry=true) with replacementReady=false.
        yield* TestClock.setTime(5_000);
        yield* Queue.offer(wakeups, "network-changed");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("500 millis");
        yield* Deferred.await(secondAttemptStarted);

        // Replacement attempt started after a real gap (no ready replacement): connectedSince cleared, disconnectedSince recorded at gap time (5_500).
        const gapState = yield* SubscriptionRef.get(supervisor.state);
        expect(gapState.phase).toBe("connecting");
        expect(gapState.connectedSince).toBeUndefined();
        expect(gapState.disconnectedSince).toBe(5_500);

        // Replacement attempt fails later at t = 6_000 -> keeps original gap timestamp (5_500), not 6_000.
        yield* TestClock.setTime(6_000);
        yield* Deferred.succeed(secondAttemptGate, undefined);
        const failedState = yield* waitForPhase(supervisor.state, (s) => s.phase === "backoff");
        expect(failedState.disconnectedSince).toBe(5_500);

        // Next attempt connects via scheduled-retry -> records NEW connectedSince (6_100), not 1_000.
        yield* TestClock.setTime(6_100);
        yield* Queue.offer(wakeups, "scheduled-retry");
        const reconnected = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
        expect(reconnected.connectedSince).toBe(6_100);
        expect(reconnected.disconnectedSince).toBeUndefined();
      }),
  );

  it.effect(
    "updates connectedSince when a non-seamless silent-socket replacement connects immediately",
    () =>
      Effect.gen(function* () {
        const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
        let connectCalls = 0;
        const firstClosed = yield* Deferred.make<never, ConnectionTransientError>();
        const firstProbe = yield* Deferred.make<void>();
        const secondClosed = yield* Deferred.make<never, ConnectionTransientError>();

        const driver = ConnectionDriver.ConnectionDriver.of({
          preflight: () => Effect.succeed("ready"),
          checkHost: () => Effect.succeed("answered"),
          connect: (_entry, onProgress) =>
            Effect.gen(function* () {
              connectCalls += 1;
              yield* onProgress({ stage: "opening", prepared: PREPARED });
              if (connectCalls === 1) {
                return {
                  prepared: PREPARED,
                  session: {
                    ...makeFakeSession(firstClosed),
                    probe: Deferred.await(firstProbe),
                  } as unknown as RpcSession.RpcSession,
                  refusedRouteIds: [],
                };
              }
              return {
                prepared: PREPARED,
                session: makeFakeSession(secondClosed),
                refusedRouteIds: [],
              };
            }),
        });

        yield* TestClock.setTime(1_000);
        const supervisor = yield* EnvironmentSupervisor.make(ENTRY, {
          initiallyDesired: true,
        }).pipe(
          Effect.provideService(
            Connectivity.Connectivity,
            Connectivity.Connectivity.of({
              status: Effect.succeed("online"),
              changes: Stream.empty,
            }),
          ),
          Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
          Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
          Effect.provideService(
            ConnectionWakeups.ConnectionWakeups,
            ConnectionWakeups.ConnectionWakeups.of({
              changes: Stream.fromQueue(wakeups),
            }),
          ),
        );

        const initial = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
        expect(initial.connectedSince).toBe(1_000);

        yield* TestClock.setTime(5_000);
        yield* Queue.offer(wakeups, "network-changed");
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("500 millis");
        const replaced = yield* waitForPhase(
          supervisor.state,
          (s) => s.phase === "connected" && s.generation === 2,
        );
        expect(replaced.connectedSince).toBe(5_500);
        expect(replaced.disconnectedSince).toBeUndefined();
      }),
  );

  it.effect("preserves connectedSince across a truly seamless replacement handover", () =>
    Effect.gen(function* () {
      const wakeups = yield* Queue.unbounded<ConnectionWakeups.ConnectionWakeup>();
      let connectCalls = 0;
      const firstClosed = yield* Deferred.make<never, ConnectionTransientError>();
      const firstProbe = yield* Deferred.make<void>();
      const secondClosed = yield* Deferred.make<never, ConnectionTransientError>();

      const driver = ConnectionDriver.ConnectionDriver.of({
        preflight: () => Effect.succeed("ready"),
        checkHost: () => Effect.succeed("answered"),
        connect: (_entry, onProgress) =>
          Effect.gen(function* () {
            connectCalls += 1;
            yield* onProgress({ stage: "opening", prepared: PREPARED });
            if (connectCalls === 1) {
              return {
                prepared: PREPARED,
                session: {
                  ...makeFakeSession(firstClosed),
                  probe: Deferred.await(firstProbe),
                } as unknown as RpcSession.RpcSession,
                refusedRouteIds: [],
              };
            }
            return {
              prepared: PREPARED,
              session: makeFakeSession(secondClosed),
              refusedRouteIds: [],
            };
          }),
      });

      yield* TestClock.setTime(2_000);
      const supervisor = yield* EnvironmentSupervisor.make(ENTRY, { initiallyDesired: true }).pipe(
        Effect.provideService(
          Connectivity.Connectivity,
          Connectivity.Connectivity.of({
            status: Effect.succeed("online"),
            changes: Stream.empty,
          }),
        ),
        Effect.provideService(ConnectionDriver.ConnectionDriver, driver),
        Effect.provideService(ConnectionDriver.ConnectionRouteOrder, "saved"),
        Effect.provideService(
          ConnectionWakeups.ConnectionWakeups,
          ConnectionWakeups.ConnectionWakeups.of({
            changes: Stream.fromQueue(wakeups),
          }),
        ),
      );

      const first = yield* waitForPhase(supervisor.state, (s) => s.phase === "connected");
      expect(first.connectedSince).toBe(2_000);
      expect(first.generation).toBe(1);

      const run: EnvironmentRegistry["Service"]["run"] = (_, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const followStream: EnvironmentRegistry["Service"]["followStream"] = (_, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const runtime = Atom.runtime(
        Layer.succeed(EnvironmentRegistry, { run, followStream } as EnvironmentRegistry["Service"]),
      );
      let reads = 0;
      const query = createEnvironmentQueryAtomFamily(runtime, {
        label: "handover",
        execute: () => Effect.sync(() => ++reads),
      })({ environmentId: ENVIRONMENT_ID, input: undefined });
      const registry = AtomRegistry.make();
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
      yield* AtomRegistry.mount(registry, query);
      expect(yield* AtomRegistry.getResult(registry, query)).toBe(1);

      // Long resume arms a parallel replacement after 150ms; it connects immediately and hands over seamlessly.
      yield* TestClock.setTime(10_000);
      yield* Queue.offer(wakeups, "application-active-long");
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* TestClock.adjust("200 millis");
      const handedOver = yield* waitForPhase(
        supervisor.state,
        (s) => s.phase === "connected" && s.generation === 2,
      );
      expect(handedOver.connectedSince).toBe(2_000);
      expect(handedOver.disconnectedSince).toBeUndefined();
      yield* Effect.yieldNow;
      expect(reads).toBe(2);
    }),
  );
});
