import {
  WS_METHODS,
  needsYouQuestions,
  type CoordinatorNeedsYouItem,
  type CoordinatorNeedsYouQuestion,
  type CoordinatorNeedsYouAnswer,
  type CoordinatorQueueSnapshot,
  type CoordinatorQueuesQueryInput,
  type EnvironmentId,
  type ServerConfig,
  type ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom } from "effect/reactivity";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { subscribeDynamicWithSession } from "../rpc/client.ts";
import type { RpcSession } from "../rpc/session.ts";
import { type EnvironmentCatalogState, enabledEnvironmentIds } from "./connections.ts";
import { queueSession } from "./queueSession.ts";
import { followStreamInEnvironment } from "./environmentStreams.ts";
import {
  environmentConnectionAtom,
  createEnvironmentRpcCommand,
  createEnvironmentSubscriptionAtomFamily,
  createRuntimeCommand,
} from "./runtime.ts";

// Each count stays separate. A wait is passive, so no surface may add it to the Needs You count.
export interface CoordinatorQueuesAggregateCounts {
  readonly openNeedsYou: number;
  readonly openWaits: number;
  readonly activeDecisions: number;
}

export interface CoordinatorQueuesEnvironmentSnapshot {
  readonly environmentId: EnvironmentId;
  readonly snapshot: CoordinatorQueueSnapshot;
  /** Set for a saved copy: the computer is not connected, or its new data did not arrive yet. */
  readonly stale?: boolean;
}

/** A device clock that steps back a little must not keep new data stale until the next change. */
const CLOCK_ERROR_MS = 5_000;

/**
 * True for a result that did not arrive on the present connection. `connectedSince` is the start of
 * that connection, or null without one.
 */
export function isQueueResultStale(
  result: AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>,
  connectedSince: number | null,
): boolean {
  if (connectedSince === null) return true;
  const data = AsyncResult.isFailure(result) ? Option.getOrNull(result.previousSuccess) : result;
  return (
    data !== null && AsyncResult.isSuccess(data) && data.timestamp < connectedSince - CLOCK_ERROR_MS
  );
}

const EMPTY_COORDINATOR_QUEUE_COUNTS: CoordinatorQueuesAggregateCounts = Object.freeze({
  openNeedsYou: 0,
  openWaits: 0,
  activeDecisions: 0,
});

export function aggregateCoordinatorQueueCounts(
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
): CoordinatorQueuesAggregateCounts {
  let openNeedsYou = 0;
  let openWaits = 0;
  let activeDecisions = 0;
  for (const { snapshot } of snapshots) {
    openNeedsYou += snapshot.counts.openNeedsYou;
    openWaits += snapshot.counts.openWaits;
    activeDecisions += snapshot.counts.activeDecisions;
  }
  if (openNeedsYou === 0 && openWaits === 0 && activeDecisions === 0) {
    return EMPTY_COORDINATOR_QUEUE_COUNTS;
  }
  return { openNeedsYou, openWaits, activeDecisions };
}

interface MonotonicSnapshotAccumulator {
  readonly session: RpcSession | null;
  readonly snapshot: CoordinatorQueueSnapshot | null;
}

const INITIAL_ACCUMULATOR: MonotonicSnapshotAccumulator = {
  session: null,
  snapshot: null,
};

function accumulateMonotonicSnapshot(
  current: MonotonicSnapshotAccumulator,
  frame: readonly [RpcSession, CoordinatorQueueSnapshot],
): readonly [MonotonicSnapshotAccumulator, ReadonlyArray<CoordinatorQueueSnapshot>] {
  const [session, incoming] = frame;
  if (
    current.session === session &&
    current.snapshot !== null &&
    incoming.sequence <= current.snapshot.sequence
  ) {
    return [current, []];
  }
  queueSession(session).add(incoming);
  return [{ session, snapshot: incoming }, [incoming]];
}

type QueueSnapshotOptions = Omit<CoordinatorQueuesQueryInput, "threadId">;

export function createCoordinatorQueuesEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const currentSessionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const connection = AsyncResult.getOrElse(
        get(environmentConnectionAtom(runtime, environmentId)),
        () => null,
      );
      if (connection?.[0].phase !== "connected" || Option.isNone(connection[1])) return null;
      return queueSession(connection[1].value);
    }),
  );
  const snapshotFamily = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-data:coordinator-queues:snapshot",
    idleTtlMs: 30_000,
    subscribe: (input: CoordinatorQueuesQueryInput) =>
      subscribeDynamicWithSession(WS_METHODS.coordinatorQueuesSubscribe, () =>
        Effect.succeed(input),
      ).pipe(Stream.mapAccum(() => INITIAL_ACCUMULATOR, accumulateMonotonicSnapshot)),
  });

  const globalSnapshotAtom = (environmentId: EnvironmentId, options?: QueueSnapshotOptions) =>
    snapshotFamily({
      environmentId,
      input: options ?? {},
    });

  const threadSnapshotAtom = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    options?: QueueSnapshotOptions,
  ) =>
    snapshotFamily({
      environmentId,
      input: { ...options, threadId },
    });

  return {
    currentSessionAtom,
    globalSnapshotAtom,
    threadSnapshotAtom,
    /**
     * Reads the queues of one thread, with the resolved items, until `until` returns true. It
     * subscribes again on each connection, so it also waits through a time without one. It ends when
     * the environment is not in the registry.
     */
    followThreadQueue: createRuntimeCommand(runtime, {
      label: "environment-data:coordinator-queues:follow-thread",
      execute: (input: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        readonly until: (snapshot: CoordinatorQueueSnapshot) => boolean;
      }) =>
        followStreamInEnvironment(
          input.environmentId,
          subscribeDynamicWithSession(WS_METHODS.coordinatorQueuesSubscribe, () =>
            Effect.succeed({ threadId: input.threadId, includeResolved: true }),
          ),
        ).pipe(
          Stream.takeUntil(([, snapshot]) => input.until(snapshot)),
          Stream.interruptWhen(
            EnvironmentRegistry.pipe(
              Effect.flatMap((registry) =>
                // The first value is the current map, so this also sees an earlier removal.
                SubscriptionRef.changes(registry.entries).pipe(
                  Stream.filter((entries) => !entries.has(input.environmentId)),
                  Stream.runHead,
                ),
              ),
            ),
          ),
          Stream.runDrain,
        ),
    }),
    answerNeedsYouBatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:answer-needs-you-batch",
      tag: WS_METHODS.coordinatorQueuesAnswerNeedsYouBatch,
    }),
    resolveNeedsYou: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:resolve-needs-you",
      tag: WS_METHODS.coordinatorQueuesResolveNeedsYou,
    }),
    dismissNeedsYou: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:dismiss-needs-you",
      tag: WS_METHODS.coordinatorQueuesDismissNeedsYou,
    }),
    overrideDecision: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:override-decision",
      tag: WS_METHODS.coordinatorQueuesOverrideDecision,
    }),
    resolveWait: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:resolve-wait",
      tag: WS_METHODS.coordinatorQueuesResolveWait,
    }),
    retrySteer: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:coordinator-queues:retry-steer",
      tag: WS_METHODS.coordinatorQueuesRetrySteer,
    }),
  };
}

const EMPTY_SNAPSHOTS: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> = Object.freeze([]);

function shouldSkipOfflineIntermittentHost(
  alwaysOn: boolean | undefined,
  connection: SupervisorConnectionState,
): boolean {
  return alwaysOn === false && connection.phase !== "connected";
}

export function createCoordinatorQueuesGlobalAtoms<ESnap, EConn>(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly connectionStateAtom: (
    environmentId: EnvironmentId,
  ) => Atom.Atom<AsyncResult.AsyncResult<SupervisorConnectionState, EConn>>;
  readonly serverConfigValueAtom: (environmentId: EnvironmentId) => Atom.Atom<ServerConfig | null>;
  readonly globalSnapshotAtom: (
    environmentId: EnvironmentId,
    options?: QueueSnapshotOptions,
  ) => Atom.Atom<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, ESnap>>;
}) {
  /** False while the client has no connection to the host. */
  const connectedAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = get(input.connectionStateAtom(environmentId));
      return AsyncResult.isSuccess(state) && state.value.phase === "connected";
    }).pipe(Atom.withLabel("coordinator-queues-connected")),
  );

  /** The start of the present connection, for `isQueueResultStale`. Null without one. */
  const connectedSinceAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => {
      const state = AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      );
      return state.phase === "connected" ? (state.connectedSince ?? 0) : null;
    }).pipe(Atom.withLabel("coordinator-queues-connected-since")),
  );

  const alwaysOnAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make((get) => get(input.serverConfigValueAtom(environmentId))?.environment.alwaysOn),
  );

  // The hosts whose items a surface may show. Every queue read of a client goes through this list.
  const listedEnvironmentIdsAtom = Atom.make((get): ReadonlyArray<EnvironmentId> =>
    [...enabledEnvironmentIds(get(input.catalogValueAtom))].filter((environmentId) => {
      const connection = AsyncResult.getOrElse(
        get(input.connectionStateAtom(environmentId)),
        () => AVAILABLE_CONNECTION_STATE,
      );
      return !shouldSkipOfflineIntermittentHost(get(alwaysOnAtom(environmentId)), connection);
    }),
  ).pipe(Atom.withLabel("coordinator-queues-listed-environment-ids"));

  const snapshotsForOptions = (options?: QueueSnapshotOptions) =>
    Atom.make((get): ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> => {
      const next: Array<CoordinatorQueuesEnvironmentSnapshot> = [];
      for (const environmentId of get(listedEnvironmentIdsAtom)) {
        const result = get(input.globalSnapshotAtom(environmentId, options));
        const snapshot = AsyncResult.getOrElse(result, () => null);
        if (snapshot !== null) {
          const stale = isQueueResultStale(result, get(connectedSinceAtom(environmentId)));
          next.push({ environmentId, snapshot, stale });
        }
      }
      if (next.length === 0) return EMPTY_SNAPSHOTS;
      const previous = Option.getOrNull(
        get.self<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>(),
      );
      if (
        previous !== null &&
        previous.length === next.length &&
        next.every(
          (entry, index) =>
            previous[index]!.environmentId === entry.environmentId &&
            previous[index]!.snapshot === entry.snapshot &&
            previous[index]!.stale === entry.stale,
        )
      ) {
        return previous;
      }
      return next;
    }).pipe(
      Atom.withLabel(
        options?.includeResolved
          ? "coordinator-queues-global-snapshots:all"
          : options?.includeDecisionImages
            ? "coordinator-queues-global-snapshots:decisions"
            : "coordinator-queues-global-snapshots:open",
      ),
    );

  const globalSnapshotsAtom = snapshotsForOptions();
  const globalSnapshotsWithResolvedAtom = snapshotsForOptions({ includeResolved: true });
  const globalDecisionSnapshotsAtom = snapshotsForOptions({ includeDecisionImages: true });

  const globalCountsAtom = Atom.make((get): CoordinatorQueuesAggregateCounts => {
    const next = aggregateCoordinatorQueueCounts(get(globalSnapshotsAtom));
    if (next === EMPTY_COORDINATOR_QUEUE_COUNTS) return next;
    const previous = Option.getOrNull(get.self<CoordinatorQueuesAggregateCounts>());
    if (
      previous !== null &&
      previous.openNeedsYou === next.openNeedsYou &&
      previous.openWaits === next.openWaits &&
      previous.activeDecisions === next.activeDecisions
    ) {
      return previous;
    }
    return next;
  }).pipe(Atom.withLabel("coordinator-queues-global-counts"));

  const openNeedsYouThreadKeysAtom = Atom.make((get): ReadonlySet<string> => {
    const keys = new Set<string>();
    for (const { environmentId, snapshot } of get(globalSnapshotsAtom)) {
      for (const item of snapshot.needsYou) {
        if (item.status === "open")
          keys.add(scopedThreadKey(scopeThreadRef(environmentId, item.threadId)));
      }
    }
    const previous = Option.getOrNull(get.self<ReadonlySet<string>>());
    return previous && previous.size === keys.size && [...keys].every((key) => previous.has(key))
      ? previous
      : keys;
  }).pipe(Atom.withLabel("coordinator-queues-open-thread-keys"));

  return {
    connectedAtom,
    connectedSinceAtom,
    listedEnvironmentIdsAtom,
    openNeedsYouThreadKeysAtom,
    globalSnapshotsAtom,
    globalSnapshotsWithResolvedAtom,
    globalDecisionSnapshotsAtom,
    globalCountsAtom,
  };
}

export function openThreadQuestions(items: readonly CoordinatorNeedsYouItem[], threadId: ThreadId) {
  return items
    .filter(
      (item) =>
        item.threadId === threadId &&
        item.status === "open" &&
        !item.id.startsWith("bot-decision:"),
    )
    .map((item) => ({
      ...item,
      revision: item.revision ?? 1,
      questions: needsYouQuestions(item),
    }));
}

export interface QuestionDraft {
  readonly id: CoordinatorNeedsYouItem["id"];
  readonly expectedRevision: number;
  readonly answers: readonly CoordinatorNeedsYouAnswer[];
}

export function reconcileQuestionDraft(
  item: {
    readonly id: CoordinatorNeedsYouItem["id"];
    readonly revision: number;
    readonly questions: readonly CoordinatorNeedsYouQuestion[];
  },
  previous?: QuestionDraft,
): QuestionDraft {
  return {
    id: item.id,
    expectedRevision: item.revision,
    answers: item.questions.map((question) => {
      const prior =
        previous?.id === item.id
          ? previous.answers.find((answer) => answer.questionId === question.id)
          : undefined;
      const selected =
        prior?.optionIds.filter((id) => question.options.some((option) => option.id === id)) ?? [];
      return {
        questionId: question.id,
        optionIds: question.multiSelect || selected.length <= 1 ? selected : [],
        ...(question.allowCustomAnswer !== false && prior?.customText !== undefined
          ? { customText: prior.customText }
          : {}),
      };
    }),
  };
}
