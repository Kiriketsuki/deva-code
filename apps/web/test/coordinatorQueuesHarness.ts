import {
  AVAILABLE_CONNECTION_STATE,
  type ConnectionCatalogEntry,
  EnvironmentRegistry,
  EnvironmentSupervisor,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import {
  type EnvironmentRpcUnavailableError,
  layerRemoteHttpClient,
  type RpcSession,
} from "@deva/client-runtime/rpc";
import { createAwayNotificationsEnvironmentAtoms } from "@deva/client-runtime/state/away-notifications";
import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  createGroupQueueAtoms,
  createOpenItemTargets,
} from "@deva/client-runtime/state/group-queues";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  AuthOrchestrationOperateScope,
  CoordinatorDecisionId,
  CoordinatorQueueConflictError,
  type CoordinatorQueueNotFoundError,
  CoordinatorNeedsYouId,
  CoordinatorWaitId,
  EnvironmentId,
  IsoDateTime,
  ThreadId,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type CoordinatorQueueSnapshot,
  type CoordinatorQueuesQueryInput,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { assetEnvironment } from "~/state/assets";
import { environmentSession } from "~/state/session";
import type { CoordinatorQueuesRuntimeValue } from "~/state/coordinatorQueues";

export const TARGET_THREAD_ID = ThreadId.make("thread-child-2");

export function createFixtureSnapshot(threadId: ThreadId): CoordinatorQueueSnapshot {
  return {
    sequence: 1,
    counts: { openNeedsYou: 1, openWaits: 2, activeDecisions: 2 },
    needsYou: [
      {
        id: CoordinatorNeedsYouId.make("ny-1"),
        threadId,
        projectId: null,
        title: "Choose deployment topology",
        summary: "Pick whether to ship the relay on Fly or Cloudflare.",
        category: "architecture",
        priority: "urgent",
        options: [
          {
            id: "opt-cf",
            label: "Use Cloudflare Worker",
            description: "Lowest latency edge routing",
            recommended: true,
            tone: "primary",
          },
          {
            id: "opt-fly",
            label: "Use Fly.io Node relay",
          },
        ],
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
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        resolvedAt: null,
      },
    ],
    waits: [
      {
        id: CoordinatorWaitId.make("wait-pr"),
        threadId,
        projectId: null,
        label: "Wait for PR #29 checks",
        kind: "pr",
        targetKey: "pr:29",
        targetThreadId: null,
        targetUrl: "https://github.com/org/repo/pull/29",
        summary: "CI must pass before merging.",
        status: "open",
        wakeOnResolve: true,
        resolutionSummary: null,
        resolvedByEventId: null,
        wakeStatus: "none",
        wakeError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:05:00.000Z"),
        resolvedAt: null,
      },
      {
        id: CoordinatorWaitId.make("wait-thread"),
        threadId,
        projectId: null,
        label: "Wait for child build thread",
        kind: "thread",
        targetKey: `thread:${TARGET_THREAD_ID}`,
        targetThreadId: TARGET_THREAD_ID,
        targetUrl: null,
        summary: "Phase 2 frontend build.",
        status: "open",
        wakeOnResolve: true,
        resolutionSummary: null,
        resolvedByEventId: null,
        wakeStatus: "none",
        wakeError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:04:00.000Z"),
        resolvedAt: null,
      },
    ],
    decisions: [
      {
        id: CoordinatorDecisionId.make("dec-rev"),
        threadId,
        projectId: null,
        sourceNeedsYouId: null,
        actor: "agent",
        category: "ui",
        title: "Use segmented tabs",
        chosenOption: "ToggleGroup segmented",
        rationale: "Matches existing right panel patterns.",
        alternatives: ["Underline tabs"],
        reversible: true,
        visualArtifact: null,
        status: "active",
        version: 2,
        overrideChoice: null,
        overrideNote: null,
        overriddenAt: null,
        steerStatus: "sent",
        steerDelivery: "steered",
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:10:00.000Z"),
      },
      {
        id: CoordinatorDecisionId.make("dec-irrev"),
        threadId,
        projectId: null,
        sourceNeedsYouId: null,
        actor: "user",
        category: "risk",
        title: "Drop legacy v1 table",
        chosenOption: "Drop immediately",
        rationale: "Migration 165 replaces it.",
        alternatives: ["Archive table"],
        reversible: false,
        visualArtifact: null,
        status: "active",
        version: 4,
        overrideChoice: null,
        overrideNote: null,
        overriddenAt: null,
        steerStatus: "none",
        steerDelivery: null,
        steerRunId: null,
        steerError: null,
        createdAt: IsoDateTime.make("2026-12-18T10:00:00.000Z"),
        updatedAt: IsoDateTime.make("2026-12-18T10:09:00.000Z"),
      },
    ],
  };
}

export function createPanelTestHarness(options: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canOperate?: boolean;
  readonly pictures?: ReadonlyArray<readonly [attachmentId: string, label: string]>;
  readonly deferResolveNeedsYou?: boolean;
  readonly conflictOnce?: boolean;
  readonly failDelivery?: boolean;
  /** Each answer, dismissal and retry waits until the test calls `reply`. */
  readonly holdReplies?: boolean;
  readonly onResolveNeedsYou?: (
    payload: unknown,
  ) => Effect.Effect<
    unknown,
    CoordinatorQueueConflictError | CoordinatorQueueNotFoundError | EnvironmentRpcUnavailableError
  >;
  /** The host's queues, which `publish` replaces while the subscription stays open. */
  readonly snapshot?: CoordinatorQueueSnapshot;
  /** Optional separate stream for subscriptions that include answered cards. */
  readonly resolvedSnapshot?: CoordinatorQueueSnapshot;
  /** The client lists the host, so the global queues and the group counts read it. */
  readonly listed?: boolean;
  /** The thread list that the group counts read. `setThreadShells` replaces it. */
  readonly threadShells?: ReadonlyArray<EnvironmentThreadShell>;
  /** Seeds app atoms that a larger tree reads, so the registry starts no live work for them. */
  readonly initialValues?: NonNullable<Parameters<typeof AtomRegistry.make>[0]>["initialValues"];
}) {
  const { environmentId, threadId, canOperate = true, deferResolveNeedsYou = false } = options;
  const snapshot = options.snapshot ?? createFixtureSnapshot(threadId);
  const liveSnapshot =
    options.snapshot === undefined ? null : Effect.runSync(SubscriptionRef.make(snapshot));
  const liveResolvedSnapshot =
    options.resolvedSnapshot === undefined
      ? null
      : Effect.runSync(SubscriptionRef.make(options.resolvedSnapshot));
  const ackCalls: Array<unknown> = [];
  const resolveCalls: Array<unknown> = [];
  const retryCalls: unknown[] = [];
  const dismissCalls: unknown[] = [];
  const overrideCalls: Array<unknown> = [];
  const resolveWaitCalls: Array<unknown> = [];
  type Reply = Effect.Effect<unknown, CoordinatorQueueConflictError>;
  const held: Array<(reply: Reply) => void> = [];
  const replyWith = (reply: Reply): Reply =>
    options.holdReplies ? Effect.callback((resume) => void held.push(resume)) : reply;
  let releaseResolve!: () => void;
  const resolveGate = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });

  const scopes: ReadonlyArray<AuthEnvironmentScope> = canOperate
    ? ["orchestration:read", AuthOrchestrationOperateScope]
    : ["orchestration:read"];
  const authSession: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };

  const target = new PrimaryConnectionTarget({
    environmentId,
    label: "Test host",
    httpBaseUrl: "https://host.example.test",
    wsBaseUrl: "wss://host.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://host.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };
  const entry: ConnectionCatalogEntry = {
    target,
    profile: Option.none(),
    enabled: true,
    pinned: false,
  };
  const connectedState: SupervisorConnectionState = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
  };
  const rpcSession = {
    closed: Effect.never,
    client: {
      [WS_METHODS.awayDigestAck]: (payload: unknown) => {
        ackCalls.push(payload);
        return Effect.succeed({});
      },
      [WS_METHODS.coordinatorQueuesSubscribe]: (payload?: CoordinatorQueuesQueryInput) =>
        (payload?.includeResolved || payload?.includeDecisionImages) &&
        liveResolvedSnapshot !== null
          ? SubscriptionRef.changes(liveResolvedSnapshot)
          : liveSnapshot === null
            ? Stream.make(snapshot)
            : SubscriptionRef.changes(liveSnapshot),
      [WS_METHODS.coordinatorQueuesResolveNeedsYou]: (payload: unknown) => {
        resolveCalls.push(payload);
        if (options.onResolveNeedsYou) return options.onResolveNeedsYou(payload);
        return Effect.succeed({ item: snapshot.needsYou[0]!, decision: snapshot.decisions[0]! });
      },
      [WS_METHODS.coordinatorQueuesAnswerNeedsYouBatch]: (payload: unknown) => {
        resolveCalls.push(payload);
        if (options.conflictOnce && resolveCalls.length === 1) {
          return Effect.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: "ny-2",
              reason: "Revision changed",
            }),
          );
        }
        const reply = {
          items: [
            {
              ...snapshot.needsYou[0]!,
              steerDelivery: options.failDelivery ? null : "steered",
              steerStatus: options.failDelivery ? "failed" : "sent",
            },
          ],
          decisions: snapshot.decisions,
        };
        return deferResolveNeedsYou
          ? Effect.promise(() => resolveGate).pipe(Effect.as(reply))
          : replyWith(Effect.succeed(reply));
      },
      [WS_METHODS.coordinatorQueuesDismissNeedsYou]: (payload: unknown) => {
        dismissCalls.push(payload);
        return replyWith(Effect.succeed({ item: snapshot.needsYou[0]! }));
      },
      [WS_METHODS.coordinatorQueuesOverrideDecision]: (payload: unknown) => {
        overrideCalls.push(payload);
        return Effect.succeed({ decision: snapshot.decisions[0]! });
      },
      [WS_METHODS.coordinatorQueuesResolveWait]: (payload: unknown) => {
        resolveWaitCalls.push(payload);
        return Effect.succeed({ wait: snapshot.waits[0]! });
      },
      [WS_METHODS.coordinatorQueuesRetrySteer]: (payload: unknown) => {
        retryCalls.push(payload);
        return replyWith(
          Effect.succeed({
            targetKind: "needs_you",
            item: { ...snapshot.needsYou[0]!, steerStatus: "sent", steerDelivery: "started" },
          }),
        );
      },
    },
  } as unknown as RpcSession;

  const envRegistryLayer = Layer.effect(
    EnvironmentRegistry.EnvironmentRegistry,
    Effect.gen(function* () {
      const stateRef = yield* SubscriptionRef.make(connectedState);
      const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
      const preparedRef = yield* SubscriptionRef.make(Option.some(prepared));

      const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
        target,
        state: stateRef,
        session: sessionRef,
        prepared: preparedRef,
        connect: Effect.void,
        disconnect: Effect.void,
        retryNow: Effect.void,
      } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

      const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
        _id,
        stream,
      ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
      return EnvironmentRegistry.EnvironmentRegistry.of({
        entries: yield* SubscriptionRef.make(new Map([[environmentId, entry]])),
        followStream,
        run,
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
    }),
  );

  const testRuntime = Atom.runtime(
    Layer.mergeAll(
      envRegistryLayer,
      layerRemoteHttpClient(async () => Response.json(authSession)),
    ),
  );
  const environment = createCoordinatorQueuesEnvironmentAtoms(testRuntime);
  const connectionAtom = Atom.make(AsyncResult.success(connectedState)).pipe(Atom.keepAlive);
  const global = createCoordinatorQueuesGlobalAtoms({
    catalogValueAtom: Atom.make({
      isReady: true,
      entries: new Map(options.listed ? [[environmentId, entry]] : []),
    }),
    connectionStateAtom: () => connectionAtom,
    serverConfigValueAtom: () => Atom.make(null),
    globalSnapshotAtom: environment.globalSnapshotAtom,
  });
  const threadShellsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>(
    options.threadShells ?? [],
  );
  const targets = createOpenItemTargets(global.openNeedsYouThreadKeysAtom, (ref) =>
    Atom.make(
      (get) =>
        get(threadShellsAtom).find(
          (thread) => thread.id === ref.threadId && thread.environmentId === ref.environmentId,
        ) ?? null,
    ),
  );
  const groups = createGroupQueueAtoms({
    openItemRowsAtom: targets.rows,
    threadShellsAtom,
    snapshotsAtom: global.globalSnapshotsAtom,
  });
  const runtimeValue: CoordinatorQueuesRuntimeValue = { environment, global, groups };
  const seed = <A>(atom: Atom.Atom<A>, value: A) =>
    Atom.initialValue(atom, value, { skipInitialRun: true });
  const pictures = options.pictures?.map(([attachmentId, fileName]) =>
    assetEnvironment.createUrl({
      environmentId,
      input: {
        resource: {
          _tag: "attachment",
          attachmentId,
          fileName,
          mimeType: "image/png",
          disposition: "inline",
        },
      },
    }),
  );
  const registry = AtomRegistry.make({
    initialValues: pictures
      ? [
          ...(options.initialValues ?? []),
          seed(
            environmentSession.sessionStateAtom(environmentId),
            AsyncResult.success(authSession),
          ),
          seed(
            environmentSession.preparedConnectionAtom(environmentId),
            AsyncResult.success(Option.some(prepared)),
          ),
          ...pictures.map((atom) =>
            seed(
              atom,
              AsyncResult.success({
                relativeUrl:
                  "data:image/svg+xml," +
                  encodeURIComponent(
                    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
                  ),
                expiresAt: Number.POSITIVE_INFINITY,
              }),
            ),
          ),
        ]
      : options.initialValues,
  });
  for (const atom of pictures ?? []) registry.mount(atom);

  return {
    registry,
    away: createAwayNotificationsEnvironmentAtoms(testRuntime),
    ackCalls,
    runtimeValue,
    resolveCalls,
    dismissCalls,
    retryCalls,
    overrideCalls,
    resolveWaitCalls,
    releaseResolve,
    /** Ends the oldest held command. */
    reply(reply: Reply) {
      held.shift()!(reply);
    },
    /** Data that arrived before `connectedSince` is a saved copy from an earlier connection. */
    setConnected(connected: boolean, connectedSince = 0) {
      registry.set(
        connectionAtom,
        AsyncResult.success(
          connected ? { ...connectedState, connectedSince } : AVAILABLE_CONNECTION_STATE,
        ),
      );
    },
    publish(next: CoordinatorQueueSnapshot) {
      if (liveSnapshot === null) throw new Error("Pass a snapshot to publish another one.");
      Effect.runSync(SubscriptionRef.set(liveSnapshot, next));
    },
    publishResolved(next: CoordinatorQueueSnapshot) {
      if (liveResolvedSnapshot === null) {
        throw new Error("Pass a resolvedSnapshot to publish resolved updates.");
      }
      Effect.runSync(SubscriptionRef.set(liveResolvedSnapshot, next));
    },
    setThreadShells(next: ReadonlyArray<EnvironmentThreadShell>) {
      registry.set(threadShellsAtom, next);
    },
    [Symbol.dispose]() {
      registry.dispose();
    },
  };
}
