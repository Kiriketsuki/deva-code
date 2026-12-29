import {
  enabledEnvironmentIds,
  type EnvironmentCatalogState,
} from "@deva/client-runtime/state/connections";
import {
  isQueueResultStale,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  groupQueueSnapshots,
  type ThreadGroupMembership,
} from "@deva/client-runtime/state/group-queues";
import type {
  CoordinatorQueueSnapshot,
  EnvironmentId,
  ScopedThreadRef,
  ThreadId,
} from "@deva/contracts";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

export type QueueSession = Pick<WeakSet<object>, "has"> | null;

export function isFreshResult(
  result: AsyncResult.AsyncResult<object, unknown>,
  session: QueueSession,
) {
  return session !== null && AsyncResult.isSuccess(result) && session.has(result.value);
}

export interface QueueView {
  readonly snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  /** The same queries before the group filter, to tell a moved item from a closed one. */
  readonly unfilteredSnapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>;
  /** The hosts whose items this view may show. */
  readonly listed: ReadonlyArray<EnvironmentId>;
  /** The current session supplied the exact snapshot on screen, including a fallback. */
  readonly fresh: ReadonlySet<EnvironmentId>;
  /** Environments that answered the requested query. */
  readonly loaded: ReadonlySet<EnvironmentId>;
  /** Environments whose query on screen failed. */
  readonly failed: ReadonlySet<EnvironmentId>;
}

type SnapshotAtom = Atom.Atom<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, unknown>>;
type SnapshotOptions = { readonly includeResolved?: boolean };

/** The queues of every listed host, of one thread or of one group, for one setting of Show resolved. */
export function createQueueViewAtom(input: {
  readonly catalogValueAtom: Atom.Atom<EnvironmentCatalogState>;
  readonly listedEnvironmentIdsAtom: Atom.Atom<ReadonlyArray<EnvironmentId>>;
  readonly currentSessionAtom: (environmentId: EnvironmentId) => Atom.Atom<QueueSession>;
  readonly connectedSinceAtom: (environmentId: EnvironmentId) => Atom.Atom<number | null>;
  readonly groupMembershipAtom: Atom.Atom<ThreadGroupMembership>;
  readonly globalSnapshotAtom: (
    environmentId: EnvironmentId,
    options?: SnapshotOptions,
  ) => SnapshotAtom;
  readonly threadSnapshotAtom: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    options?: SnapshotOptions,
  ) => SnapshotAtom;
}) {
  const family = Atom.family((key: string) => {
    const { thread, groupId, includeResolved } = JSON.parse(key) as {
      readonly thread: ScopedThreadRef | null;
      readonly groupId: string | null;
      readonly includeResolved: boolean;
    };
    const query = (environmentId: EnvironmentId, resolved: boolean) => {
      const options = resolved ? { includeResolved: true } : undefined;
      return thread
        ? input.threadSnapshotAtom(environmentId, thread.threadId, options)
        : input.globalSnapshotAtom(environmentId, options);
    };
    return Atom.make((get): QueueView => {
      const snapshots: CoordinatorQueuesEnvironmentSnapshot[] = [];
      const fresh = new Set<EnvironmentId>();
      const loaded = new Set<EnvironmentId>();
      const failed = new Set<EnvironmentId>();
      // Keep a sleeping computer only in a view that already showed its cards.
      const previous = Option.getOrUndefined(get.self<QueueView>());
      const visible = new Set(get(input.listedEnvironmentIdsAtom));
      for (const { environmentId } of previous?.unfilteredSnapshots ?? [])
        visible.add(environmentId);
      const listed = Array.from(enabledEnvironmentIds(get(input.catalogValueAtom))).filter(
        (id) => visible.has(id) && (thread === null || id === thread.environmentId),
      );
      for (const environmentId of listed) {
        let result = get(query(environmentId, includeResolved));
        if (AsyncResult.isFailure(result)) failed.add(environmentId);
        let snapshot = AsyncResult.getOrElse(result, () => null);
        if (snapshot !== null) loaded.add(environmentId);
        // Keeps the open cards, and the text in them, until the resolved items arrive.
        else if (includeResolved) {
          result = get(query(environmentId, false));
          snapshot = AsyncResult.getOrElse(result, () => null);
        }
        if (snapshot !== null) {
          const stale = isQueueResultStale(result, get(input.connectedSinceAtom(environmentId)));
          if (isFreshResult(result, get(input.currentSessionAtom(environmentId))))
            fresh.add(environmentId);
          snapshots.push({ environmentId, snapshot, stale });
        }
      }
      return {
        snapshots:
          groupId === null
            ? snapshots
            : groupQueueSnapshots(snapshots, get(input.groupMembershipAtom), groupId),
        unfilteredSnapshots: snapshots,
        listed,
        fresh,
        loaded,
        failed,
      };
    }).pipe(Atom.withLabel(`mobile-queue-view:${key}`));
  });
  return (
    thread: ScopedThreadRef | null,
    includeResolved: boolean,
    groupId: string | null = null,
  ) =>
    family(
      JSON.stringify({
        thread: thread && { environmentId: thread.environmentId, threadId: thread.threadId },
        groupId,
        includeResolved,
      }),
    );
}
