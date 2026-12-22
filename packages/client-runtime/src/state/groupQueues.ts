import type { ScopedThreadRef, ThreadId } from "@deva/contracts";
import { Atom } from "effect/reactivity";

import { scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import {
  aggregateCoordinatorQueueCounts,
  type CoordinatorQueuesAggregateCounts,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "./coordinatorQueues.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { resolveListedAncestorThreadRef } from "./threadShell.ts";
import { buildThreadGroupTree } from "./threadTopology.ts";

type GroupQueueThread = Pick<
  EnvironmentThreadShell,
  "environmentId" | "id" | "lineage" | "delegatedFrom" | "archivedAt" | "settledOverride" | "group"
>;

/** By thread key: the group of the thread and each parent group. Other threads are left out. */
export type ThreadGroupMembership = ReadonlyMap<string, ReadonlyArray<string>>;

/** Kept apart. A wait is passive, so no surface may add it to the Needs You count (issue 152). */
export type GroupQueueCounts = Pick<CoordinatorQueuesAggregateCounts, "openNeedsYou" | "openWaits">;

export const NO_GROUP_QUEUE_COUNTS: GroupQueueCounts = Object.freeze({
  openNeedsYou: 0,
  openWaits: 0,
});

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

// A snoozed thread counts. Its shelf can be closed, and no other heading shows its question.
const isCounted = (thread: GroupQueueThread) =>
  thread.archivedAt === null && thread.settledOverride !== "settled";

/**
 * The groups that count the queue items of each thread. A thread with no row of its own, such as
 * a subagent, has the group of the row that shows it, so a closed group does not hide its items.
 */
export function resolveThreadGroupMembership(
  threads: ReadonlyArray<GroupQueueThread>,
): ThreadGroupMembership {
  const tree = buildThreadGroupTree(threads.filter((thread) => thread.archivedAt === null));
  if (tree.nodesById.size === 0) return new Map();
  const pathByGroupId = new Map(
    [...tree.nodesById].map(([id, node]) => [id, [...node.ancestorIds, id]] as const),
  );
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const findThread = (ref: ScopedThreadRef) => threadByKey.get(scopedThreadKey(ref));
  return new Map(
    threads.filter(isCounted).flatMap((thread) => {
      const row = findThread(
        resolveListedAncestorThreadRef(scopeThreadRef(thread.environmentId, thread.id), findThread),
      );
      const path = row?.group && isCounted(row) ? pathByGroupId.get(row.group.id) : undefined;
      return path ? [[keyOf(thread), path] as const] : [];
    }),
  );
}

/**
 * The queues of one group and its subgroups. The heading counts and the queue screen of a group
 * both read this, so the screen lists exactly the items that the heading counts.
 */
export function groupQueueSnapshots(
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
  membership: ThreadGroupMembership,
  groupId: string,
): ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot> {
  return snapshots.map(({ environmentId, snapshot }) => {
    const inGroup = (item: { readonly threadId: ThreadId }) =>
      membership
        .get(scopedThreadKey(scopeThreadRef(environmentId, item.threadId)))
        ?.includes(groupId) === true;
    const needsYou = snapshot.needsYou.filter(inGroup);
    const waits = snapshot.waits.filter(inGroup);
    const decisions = snapshot.decisions.filter(inGroup);
    return {
      environmentId,
      snapshot: {
        ...snapshot,
        needsYou,
        waits,
        decisions,
        counts: {
          openNeedsYou: needsYou.filter((item) => item.status === "open").length,
          openWaits: waits.filter((item) => item.status === "open").length,
          activeDecisions: decisions.filter((item) => item.status === "active").length,
        },
      },
    };
  });
}

function membershipsEqual(left: ThreadGroupMembership, right: ThreadGroupMembership): boolean {
  if (left.size !== right.size) return false;
  for (const [key, path] of left) {
    const other = right.get(key);
    if (other?.length !== path.length || !path.every((id, index) => other[index] === id)) {
      return false;
    }
  }
  return true;
}

/** `snapshotsAtom` is the list that Home counts, so a host that Home leaves out is left out here. */
export function createGroupQueueAtoms(input: {
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<GroupQueueThread>>;
  readonly snapshotsAtom: Atom.Atom<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>;
}) {
  // Equal memberships keep their identity, so a thread update that moves no thread stops here.
  const membershipAtom = Atom.make((get) =>
    resolveThreadGroupMembership(get(input.threadShellsAtom)),
  ).pipe(Atom.withEquality(membershipsEqual), Atom.withLabel("thread-group-membership"));

  const countsAtom = Atom.family((groupId: string) =>
    Atom.make((get): GroupQueueCounts => {
      const snapshots = get(input.snapshotsAtom);
      const open = aggregateCoordinatorQueueCounts(snapshots);
      // Reads the threads only while an item is open.
      if (open.openNeedsYou === 0 && open.openWaits === 0) return NO_GROUP_QUEUE_COUNTS;
      const { openNeedsYou, openWaits } = aggregateCoordinatorQueueCounts(
        groupQueueSnapshots(snapshots, get(membershipAtom), groupId),
      );
      return { openNeedsYou, openWaits };
    }).pipe(
      Atom.withEquality<GroupQueueCounts>(
        (left, right) =>
          left.openNeedsYou === right.openNeedsYou && left.openWaits === right.openWaits,
      ),
      Atom.withLabel(`group-queue-counts:${groupId}`),
    ),
  );

  return { membershipAtom, countsAtom };
}
