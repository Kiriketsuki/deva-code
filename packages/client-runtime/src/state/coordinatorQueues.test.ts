import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_QUOTA_CRUNCH_POLICY,
  AuthOrchestrationOperateScope,
  CoordinatorNeedsYouId,
  EnvironmentId,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type CoordinatorQueueSnapshot,
  type ServerConfig,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import type { ConnectionCatalogEntry } from "../connection/catalog.ts";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createPriorityQuotaAtoms } from "./priorityQuota.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  openThreadQuestions,
  reconcileQuestionDraft,
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
  aggregateCoordinatorQueueCounts,
} from "./coordinatorQueues.ts";

const ENV_PRIMARY = EnvironmentId.make("env-primary");
const ENV_LAPTOP = EnvironmentId.make("env-laptop");
const THREAD_A = ThreadId.make("thread-a");

function makeSnapshot(
  sequence: number,
  counts: {
    readonly openNeedsYou: number;
    readonly openWaits: number;
    readonly activeDecisions: number;
  },
): CoordinatorQueueSnapshot {
  return {
    sequence,
    counts,
    waits: [],
    needsYou: [],
    decisions: [],
  };
}

function makeConnectionState(phase: SupervisorConnectionState["phase"]): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase,
  };
}

function makeCatalogEntry(environmentId: EnvironmentId, enabled = true): ConnectionCatalogEntry {
  return {
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
      httpBaseUrl: `https://${environmentId}.example.test`,
      wsBaseUrl: `wss://${environmentId}.example.test`,
    }),
    profile: Option.none(),
    enabled,
    pinned: false,
  };
}

function makePrepared(environmentId: EnvironmentId): PreparedConnection {
  const target = new PrimaryConnectionTarget({
    environmentId,
    label: environmentId,
    httpBaseUrl: `https://${environmentId}.example.test`,
    wsBaseUrl: `wss://${environmentId}.example.test`,
  });
  return {
    environmentId,
    label: environmentId,
    httpBaseUrl: `https://${environmentId}.example.test`,
    socketUrl: `wss://${environmentId}.example.test/ws`,
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };
}

function makeAuthSession(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

function makeServerConfig(alwaysOn?: boolean): ServerConfig {
  return {
    environment: {
      environmentId: ENV_LAPTOP,
      label: "Laptop",
      ...(alwaysOn === undefined ? {} : { alwaysOn }),
    },
  } as unknown as ServerConfig;
}

describe("coordinatorQueues client-runtime state", () => {
  describe("aggregateCoordinatorQueueCounts", () => {
    const snapshotsWith = (
      ...counts: ReadonlyArray<{
        readonly openNeedsYou: number;
        readonly openWaits: number;
        readonly activeDecisions: number;
      }>
    ) =>
      counts.map((entry, index) => ({
        environmentId: index === 0 ? ENV_PRIMARY : ENV_LAPTOP,
        snapshot: makeSnapshot(index + 1, entry),
      }));

    it("keeps waits out of the Needs You count", () => {
      const counts = aggregateCoordinatorQueueCounts(
        snapshotsWith(
          { openNeedsYou: 0, openWaits: 2, activeDecisions: 0 },
          { openNeedsYou: 0, openWaits: 3, activeDecisions: 0 },
        ),
      );
      expect(counts).toEqual({ openNeedsYou: 0, openWaits: 5, activeDecisions: 0 });
      expect(counts).not.toHaveProperty("attentionTotal");
    });

    it("keeps Needs You items out of the wait count", () => {
      expect(
        aggregateCoordinatorQueueCounts(
          snapshotsWith({ openNeedsYou: 3, openWaits: 0, activeDecisions: 1 }),
        ),
      ).toEqual({ openNeedsYou: 3, openWaits: 0, activeDecisions: 1 });
    });

    it("sums each count on its own when both are open", () => {
      expect(
        aggregateCoordinatorQueueCounts(
          snapshotsWith(
            { openNeedsYou: 1, openWaits: 2, activeDecisions: 0 },
            { openNeedsYou: 4, openWaits: 1, activeDecisions: 2 },
          ),
        ),
      ).toEqual({ openNeedsYou: 5, openWaits: 3, activeDecisions: 2 });
    });

    it("returns one shared empty value when nothing is open", () => {
      const none = aggregateCoordinatorQueueCounts([]);
      expect(none).toEqual({ openNeedsYou: 0, openWaits: 0, activeDecisions: 0 });
      expect(
        aggregateCoordinatorQueueCounts(
          snapshotsWith({ openNeedsYou: 0, openWaits: 0, activeDecisions: 0 }),
        ),
      ).toBe(none);
    });
  });

  it.effect("subscribes per-environment and per-thread with a monotonic sequence guard", () =>
    Effect.gen(function* () {
      const globalPubSub = yield* PubSub.unbounded<CoordinatorQueueSnapshot>();
      const threadPubSub = yield* PubSub.unbounded<CoordinatorQueueSnapshot>();
      const subscribeInputs: Array<unknown> = [];

      const makeSession = (): RpcSession =>
        ({
          closed: Effect.never,
          client: {
            [WS_METHODS.coordinatorQueuesSubscribe]: (input: { threadId?: ThreadId }) => {
              subscribeInputs.push(input);
              return input.threadId === undefined
                ? Stream.fromPubSub(globalPubSub)
                : Stream.fromPubSub(threadPubSub);
            },
          },
        }) as unknown as RpcSession;

      const sessionRef = yield* SubscriptionRef.make(Option.some(makeSession()));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: makeCatalogEntry(ENV_PRIMARY).target,
        state: yield* SubscriptionRef.make(makeConnectionState("connected")),
        session: sessionRef,
        prepared: yield* SubscriptionRef.make(Option.some(makePrepared(ENV_PRIMARY))),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _environmentId,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
        _environmentId,
        effect,
      ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
        followStream,
        run,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      const runtime = Atom.runtime(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
      );
      const queues = createCoordinatorQueuesEnvironmentAtoms(runtime);
      const atoms = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
        Effect.sync(() => reg.dispose()),
      );

      const current = queues.currentSessionAtom(ENV_PRIMARY);
      const stop = atoms.mount(current);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      const globalResults = yield* Queue.unbounded<CoordinatorQueueSnapshot>();
      const globalAtom = queues.globalSnapshotAtom(ENV_PRIMARY);
      const unsubGlobal = atoms.subscribe(
        globalAtom,
        (result) => {
          if (AsyncResult.isSuccess(result)) Queue.offerUnsafe(globalResults, result.value);
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubGlobal));

      const threadResults = yield* Queue.unbounded<CoordinatorQueueSnapshot>();
      const threadAtom = queues.threadSnapshotAtom(ENV_PRIMARY, THREAD_A);
      const unsubThread = atoms.subscribe(
        threadAtom,
        (result) => {
          if (AsyncResult.isSuccess(result)) Queue.offerUnsafe(threadResults, result.value);
        },
        { immediate: true },
      );
      yield* Effect.addFinalizer(() => Effect.sync(unsubThread));

      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      expect(subscribeInputs).toEqual([{}, { threadId: THREAD_A }]);

      // Emit sequence 2, then stale 1, then duplicate 2, then newer 3.
      yield* PubSub.publish(
        globalPubSub,
        makeSnapshot(2, { openNeedsYou: 2, openWaits: 1, activeDecisions: 0 }),
      );
      expect((yield* Queue.take(globalResults)).sequence).toBe(2);

      yield* PubSub.publish(
        globalPubSub,
        makeSnapshot(1, { openNeedsYou: 99, openWaits: 99, activeDecisions: 99 }),
      );
      yield* PubSub.publish(
        globalPubSub,
        makeSnapshot(2, { openNeedsYou: 88, openWaits: 88, activeDecisions: 88 }),
      );
      yield* PubSub.publish(
        globalPubSub,
        makeSnapshot(3, { openNeedsYou: 1, openWaits: 0, activeDecisions: 1 }),
      );
      const nextGlobal = yield* Queue.take(globalResults);
      expect(nextGlobal.sequence).toBe(3);
      expect(nextGlobal.counts).toEqual({ openNeedsYou: 1, openWaits: 0, activeDecisions: 1 });

      // Thread stream also enforces monotonic sequence.
      yield* PubSub.publish(
        threadPubSub,
        makeSnapshot(5, { openNeedsYou: 1, openWaits: 2, activeDecisions: 3 }),
      );
      expect((yield* Queue.take(threadResults)).sequence).toBe(5);

      yield* PubSub.publish(
        threadPubSub,
        makeSnapshot(4, { openNeedsYou: 0, openWaits: 0, activeDecisions: 0 }),
      );
      yield* PubSub.publish(
        threadPubSub,
        makeSnapshot(6, { openNeedsYou: 0, openWaits: 1, activeDecisions: 4 }),
      );
      expect((yield* Queue.take(threadResults)).sequence).toBe(6);

      // Reconnecting with a fresh session resets sequence tracking cleanly.
      yield* SubscriptionRef.set(sessionRef, Option.some(makeSession()));
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* PubSub.publish(
        globalPubSub,
        makeSnapshot(0, { openNeedsYou: 0, openWaits: 0, activeDecisions: 2 }),
      );
      const restarted = yield* Queue.take(globalResults);
      expect(restarted.sequence).toBe(0);
      expect(restarted.counts.activeDecisions).toBe(2);
      expect(atoms.get(current)?.has(restarted)).toBe(true);
      expect(atoms.get(current)?.has(nextGlobal)).toBe(false);

      // No server change or clock advance between reconnects.
      const changes = yield* Queue.unbounded<Pick<WeakSet<object>, "has"> | null>();
      const stopChanges = atoms.subscribe(current, (value) => Queue.offerUnsafe(changes, value));
      yield* Effect.addFinalizer(() => Effect.sync(stopChanges));
      for (let i = 0; i < 3; i++) {
        yield* SubscriptionRef.set(sessionRef, Option.none());
        expect(yield* Queue.take(changes)).toBeNull();
        const cached = atoms.get(globalAtom);
        yield* SubscriptionRef.set(sessionRef, Option.some(makeSession()));
        const next = yield* Queue.take(changes);
        if (!AsyncResult.isSuccess(cached)) throw new Error("Missing saved list");
        expect(next?.has(cached.value)).toBe(false);
        yield* PubSub.publish(globalPubSub, { ...restarted });
        const fresh = yield* Queue.take(globalResults);
        expect(atoms.get(current)?.has(fresh)).toBe(true);
      }
    }),
  );

  it.effect(
    "follows the queue of a thread through a new session until the reader has its answer",
    () =>
      Effect.gen(function* () {
        const inputs: Array<unknown> = [];
        const session = (sequence: number) =>
          ({
            closed: Effect.never,
            client: {
              [WS_METHODS.coordinatorQueuesSubscribe]: (input: unknown) => {
                inputs.push(input);
                return Stream.concat(
                  Stream.make(
                    makeSnapshot(sequence, { openNeedsYou: 0, openWaits: 0, activeDecisions: 0 }),
                  ),
                  Stream.never,
                );
              },
            },
          }) as unknown as RpcSession;
        const sessionRef = yield* SubscriptionRef.make(Option.none<RpcSession>());
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: makeCatalogEntry(ENV_PRIMARY).target,
          state: yield* SubscriptionRef.make(makeConnectionState("backoff")),
          session: sessionRef,
          prepared: yield* SubscriptionRef.make(Option.some(makePrepared(ENV_PRIMARY))),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
        const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
          _environmentId,
          stream,
        ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
        const entries = yield* SubscriptionRef.make<
          ReadonlyMap<EnvironmentId, ConnectionCatalogEntry>
        >(new Map([[ENV_PRIMARY, makeCatalogEntry(ENV_PRIMARY)]]));
        const queues = createCoordinatorQueuesEnvironmentAtoms(
          Atom.runtime(
            Layer.succeed(
              EnvironmentRegistry.EnvironmentRegistry,
              EnvironmentRegistry.EnvironmentRegistry.of({
                followStream,
                entries,
              } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]),
            ),
          ),
        );
        const atoms = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
          Effect.sync(() => reg.dispose()),
        );
        const read = yield* Queue.unbounded<number>();
        const following = yield* queues.followThreadQueue
          .run(atoms, {
            environmentId: ENV_PRIMARY,
            threadId: THREAD_A,
            until: ({ sequence }) => {
              Queue.offerUnsafe(read, sequence);
              return sequence === 1;
            },
          })
          .pipe(Effect.forkChild);
        yield* SubscriptionRef.set(sessionRef, Option.some(session(7)));
        expect(yield* Queue.take(read)).toBe(7);
        yield* SubscriptionRef.set(sessionRef, Option.none());
        yield* SubscriptionRef.set(sessionRef, Option.some(session(1)));
        expect(yield* Queue.take(read)).toBe(1);
        yield* Fiber.join(following);
        expect(inputs).toEqual([
          { threadId: THREAD_A, includeResolved: true },
          { threadId: THREAD_A, includeResolved: true },
        ]);

        // A removed environment never answers, so the reader must not wait for it.
        const waiting = yield* queues.followThreadQueue
          .run(atoms, {
            environmentId: ENV_PRIMARY,
            threadId: THREAD_A,
            until: ({ sequence }) => {
              Queue.offerUnsafe(read, sequence);
              return false;
            },
          })
          .pipe(Effect.forkChild);
        expect(yield* Queue.take(read)).toBe(1);
        yield* SubscriptionRef.set(entries, new Map());
        yield* Fiber.join(waiting);

        // The user can remove it before the check starts.
        yield* queues.followThreadQueue.run(atoms, {
          environmentId: ENV_PRIMARY,
          threadId: THREAD_A,
          until: () => false,
        });
      }),
  );

  it.effect(
    "aggregates global counts across enabled environments and skips offline alwaysOn: false hosts",
    () =>
      Effect.gen(function* () {
        const subscribedEnvIds: Array<EnvironmentId> = [];
        const primarySnapshotAtom = Atom.make<
          AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
        >(
          AsyncResult.success(
            makeSnapshot(1, { openNeedsYou: 2, openWaits: 3, activeDecisions: 4 }),
          ),
        );
        const laptopSnapshotAtom = Atom.make<
          AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>
        >(
          AsyncResult.success(
            makeSnapshot(1, { openNeedsYou: 5, openWaits: 1, activeDecisions: 2 }),
          ),
        );

        const catalogAtom = Atom.make<EnvironmentCatalogState>({
          isReady: true,
          entries: new Map([
            [ENV_PRIMARY, makeCatalogEntry(ENV_PRIMARY, true)],
            [ENV_LAPTOP, makeCatalogEntry(ENV_LAPTOP, true)],
          ]),
        });
        const primaryConnectionAtom = Atom.make<
          AsyncResult.AsyncResult<SupervisorConnectionState, never>
        >(AsyncResult.success(makeConnectionState("connected")));
        const laptopConnectionAtom = Atom.make<
          AsyncResult.AsyncResult<SupervisorConnectionState, never>
        >(AsyncResult.success(makeConnectionState("backoff")));

        const primaryConfigAtom = Atom.make<ServerConfig | null>(makeServerConfig(true));
        const laptopConfigAtom = Atom.make<ServerConfig | null>(makeServerConfig(false));

        const globalAtoms = createCoordinatorQueuesGlobalAtoms({
          catalogValueAtom: catalogAtom,
          connectionStateAtom: (id) =>
            id === ENV_PRIMARY ? primaryConnectionAtom : laptopConnectionAtom,
          serverConfigValueAtom: (id) =>
            id === ENV_PRIMARY ? primaryConfigAtom : laptopConfigAtom,
          globalSnapshotAtom: (id) => {
            subscribedEnvIds.push(id);
            return id === ENV_PRIMARY ? primarySnapshotAtom : laptopSnapshotAtom;
          },
        });

        const atoms = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
          Effect.sync(() => reg.dispose()),
        );

        const unmount = atoms.mount(globalAtoms.globalCountsAtom);
        yield* Effect.addFinalizer(() => Effect.sync(unmount));

        // Disconnected alwaysOn: false host is skipped completely.
        expect(atoms.get(globalAtoms.globalCountsAtom)).toEqual({
          openNeedsYou: 2,
          openWaits: 3,
          activeDecisions: 4,
        });
        expect(subscribedEnvIds).toEqual([ENV_PRIMARY]);

        // Once the alwaysOn: false host connects, its counts are included.
        atoms.set(laptopConnectionAtom, AsyncResult.success(makeConnectionState("connected")));
        expect(atoms.get(globalAtoms.globalCountsAtom)).toEqual({
          openNeedsYou: 7,
          openWaits: 4,
          activeDecisions: 6,
        });
        expect(subscribedEnvIds).toContain(ENV_LAPTOP);
      }),
  );

  it.effect("streams quota state and gates queue and quota mutations on orchestration access", () =>
    Effect.gen(function* () {
      let currentSession = makeAuthSession(["orchestration:read"]);
      let resolveCalls = 0;
      const snapshot = {
        crunchActive: false,
        crunchPolicy: DEFAULT_QUOTA_CRUNCH_POLICY,
        groupPriorities: [],
        providers: [],
        recentReroutes: [],
        updatedAt: "2026-06-20T00:00:00.000Z",
      };
      const calls: string[] = [];
      const quotaMutation = (method: string) => () =>
        Effect.sync(() => {
          calls.push(method);
          return snapshot;
        });

      const rpcSession = {
        closed: Effect.never,
        client: {
          [WS_METHODS.priorityQuotaSubscribe]: () =>
            Stream.concat(Stream.make(snapshot), Stream.never),
          [WS_METHODS.priorityQuotaSetGroupPriority]: quotaMutation("group"),
          [WS_METHODS.priorityQuotaApplyReroute]: quotaMutation("apply"),
          [WS_METHODS.priorityQuotaDismissReroute]: quotaMutation("dismiss"),
          [WS_METHODS.coordinatorQueuesResolveNeedsYou]: () => {
            resolveCalls += 1;
            return Effect.succeed({} as never);
          },
        },
      } as unknown as RpcSession;

      const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target: makeCatalogEntry(ENV_PRIMARY).target,
        state: yield* SubscriptionRef.make(makeConnectionState("connected")),
        session: sessionRef,
        prepared: yield* SubscriptionRef.make(Option.some(makePrepared(ENV_PRIMARY))),
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _environmentId,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
        _environmentId,
        effect,
      ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
        followStream,
        run,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

      const runtime = Atom.runtime(
        Layer.mergeAll(
          Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
          RpcHttp.layerRemoteHttpClient(async () => Response.json(currentSession)),
          Layer.succeed(Clock.Clock, yield* Clock.Clock),
        ),
      );

      const queues = createCoordinatorQueuesEnvironmentAtoms(runtime);
      const atoms = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
        Effect.sync(() => reg.dispose()),
      );

      const quota = createPriorityQuotaAtoms(
        runtime,
        Atom.make<EnvironmentCatalogState>({
          isReady: true,
          entries: new Map([[ENV_PRIMARY, makeCatalogEntry(ENV_PRIMARY)]]),
        }),
        () => Atom.make(new Map()),
      );
      const snapshotAtom = quota.snapshotAtom(ENV_PRIMARY);
      const loaded = yield* AtomRegistry.toStream(atoms, snapshotAtom).pipe(
        Stream.filter((value) => value !== null),
        Stream.runHead,
      );
      expect(Option.getOrNull(loaded)).toEqual(snapshot);
      const event = { environmentId: ENV_PRIMARY, input: { eventId: "event-1" } };
      const group = {
        environmentId: ENV_PRIMARY,
        input: { scopeKind: "group" as const, scopeId: "group-1", priority: null },
      };
      const mutate = () =>
        Effect.all([
          quota.setGroupPriority.run(atoms, group).pipe(Effect.exit),
          quota.applyReroute.run(atoms, event).pipe(Effect.exit),
          quota.dismissReroute.run(atoms, event).pipe(Effect.exit),
        ]);
      expect((yield* mutate()).map((exit) => exit._tag)).toEqual(["Failure", "Failure", "Failure"]);
      expect(calls).toEqual([]);
      expect(queues.answerNeedsYouBatch.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(queues.resolveNeedsYou.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(queues.dismissNeedsYou.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(queues.overrideDecision.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(queues.resolveWait.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(queues.retrySteer.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);

      const permAtom = queues.resolveNeedsYou.permissionAtom(ENV_PRIMARY);
      const permQueue = yield* Queue.unbounded<boolean>();
      const unsub = atoms.subscribe(permAtom, (allowed) => Queue.offerUnsafe(permQueue, allowed), {
        immediate: true,
      });
      yield* Effect.addFinalizer(() => Effect.sync(unsub));

      // Initially false while read-only session is active.
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(atoms.get(permAtom)).toBe(false);

      // Executing command while denied fails without calling the RPC client.
      const deniedExit = yield* queues.resolveNeedsYou
        .run(atoms, {
          environmentId: ENV_PRIMARY,
          input: { id: CoordinatorNeedsYouId.make("ny-1") },
        })
        .pipe(Effect.exit);
      expect(deniedExit._tag).toBe("Failure");
      expect(resolveCalls).toBe(0);

      // Granting orchestration:operate on reconnect flips permissionAtom to true.
      currentSession = makeAuthSession(["orchestration:read", AuthOrchestrationOperateScope]);
      yield* SubscriptionRef.set(sessionRef, Option.some(rpcSession));
      let granted = false;
      while (!granted) {
        granted = yield* Queue.take(permQueue);
      }
      expect(atoms.get(permAtom)).toBe(true);
      expect((yield* mutate()).map((exit) => exit._tag)).toEqual(["Success", "Success", "Success"]);
      expect(calls).toEqual(["group", "apply", "dismiss"]);
    }),
  );
});

it("normalizes legacy questions and keeps only compatible selections across revisions", () => {
  const item = {
    id: CoordinatorNeedsYouId.make("ny:1"),
    threadId: THREAD_A,
    projectId: null,
    title: "Format",
    summary: "Choose one",
    category: "other",
    priority: "normal",
    options: [{ id: "csv", label: "CSV" }],
    allowCustomAnswer: true,
    defaultTaken: null,
    visualArtifact: null,
    status: "open",
    chosenOptionId: null,
    humanNote: null,
    steerStatus: "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    resolvedAt: null,
  } as const;
  const open = openThreadQuestions(
    [
      item,
      { ...item, id: CoordinatorNeedsYouId.make("bot-decision:sample") },
      { ...item, status: "resolved" },
      { ...item, threadId: ThreadId.make("other") },
    ],
    THREAD_A,
  );
  expect(open).toHaveLength(1);
  const legacy = open[0]!;
  expect(legacy.questions).toEqual([
    { id: item.id, prompt: item.title, options: item.options, allowCustomAnswer: true },
  ]);
  const draft = reconcileQuestionDraft(legacy);
  expect(draft.expectedRevision).toBe(1);
  const revised = {
    ...legacy,
    revision: 2,
    questions: [{ ...legacy.questions[0]!, allowCustomAnswer: false }],
  };
  expect(
    reconcileQuestionDraft(revised, {
      ...draft,
      answers: [{ questionId: item.id, optionIds: ["old", "csv"], customText: "other" }],
    }),
  ).toEqual({
    id: item.id,
    expectedRevision: 2,
    answers: [{ questionId: item.id, optionIds: ["csv"] }],
  });
});
