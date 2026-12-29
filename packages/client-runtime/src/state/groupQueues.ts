import {
  isListedThreadLineage,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@deva/contracts";
import { copySorted } from "@deva/shared/Array";
import { DateTime } from "effect";
import { Atom } from "effect/reactivity";

import { deadlineStore } from "../clock.ts";
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "../environment/scoped.ts";
import {
  aggregateCoordinatorQueueCounts,
  type CoordinatorQueuesAggregateCounts,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "./coordinatorQueues.ts";
import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { partitionThreadList } from "./threadList.ts";
import { movedThreadCopyKeys, resolveListedAncestorThreadRef } from "./threadShell.ts";
import { buildThreadGroupTree } from "./threadTopology.ts";

/** By thread key: the group of the thread and each parent group. Other threads are left out. */
export type ThreadGroupMembership = ReadonlyMap<string, ReadonlyArray<string>>;

/** Kept apart. A wait is passive, so no surface may add it to the Needs You count (issue 152). */
export type GroupQueueCounts = Pick<CoordinatorQueuesAggregateCounts, "openNeedsYou" | "openWaits">;

const NO_COUNTS: GroupQueueCounts = Object.freeze({ openNeedsYou: 0, openWaits: 0 });

/** For a heading that never counts, so that a change of the queues does not reach it. */
export const NO_GROUP_QUEUE_COUNTS_ATOM = Atom.make(NO_COUNTS);

export interface ThreadGroupIndex {
  readonly nextSnoozeWakeAt: string | null;
  readonly membership: ThreadGroupMembership;
  /** By group id, for each group that has an unarchived thread. */
  readonly names: ReadonlyMap<string, string>;
  /** The threads with a row outside Settled, in list order. */
  readonly rows: ReadonlyArray<EnvironmentThreadShell>;
  /** The group, then each parent up to the top. */
  readonly pathOf: (groupId: string) => ReadonlyArray<string>;
}

const keyOf = (thread: Pick<EnvironmentThreadShell, "environmentId" | "id">) =>
  threadKey(scopeThreadRef(thread.environmentId, thread.id));

/** Follow only open items. A side chat has a listed ancestor, a workflow step has a run. */
export function createOpenItemTargets(
  openKeys: Atom.Atom<ReadonlySet<string>>,
  shell: (ref: ScopedThreadRef) => Atom.Atom<EnvironmentThreadShell | null>,
) {
  const targets = Atom.make((get) => {
    const rows = new Set<string>();
    const steps = new Map<EnvironmentId, Map<string, Set<string>>>();
    const lookup = (ref: ScopedThreadRef) => get(shell(ref)) ?? undefined;
    for (const key of get(openKeys)) {
      const ref = parseScopedThreadKey(key);
      if (!ref) continue;
      const owner = resolveListedAncestorThreadRef(ref, lookup);
      const thread = lookup(owner);
      if (!thread || thread.archivedAt !== null) continue;
      const origin = thread.workflowRun;
      if (thread.lineage.workflowStep && origin) {
        const runs = steps.get(origin.environmentId) ?? new Map<string, Set<string>>();
        const names = runs.get(origin.runId) ?? new Set<string>();
        names.add(origin.step);
        runs.set(origin.runId, names);
        steps.set(origin.environmentId, runs);
      } else if (isListedThreadLineage(thread.lineage)) {
        rows.add(scopedThreadKey(owner));
      }
    }
    return { rows, steps };
  });
  return {
    rows: Atom.make((get): ReadonlySet<string> => get(targets).rows).pipe(
      Atom.withEquality<ReadonlySet<string>>(
        (a, b) => a.size === b.size && [...a].every((key) => b.has(key)),
      ),
    ),
    steps: Atom.make((get) => get(targets).steps),
  };
}

/** The rows of the list outside Settled, in list order. Equal inputs in any order give one order. */
function listOrder(
  rows: ReadonlyArray<EnvironmentThreadShell>,
  openItemRows?: ReadonlySet<string>,
) {
  const sorted = copySorted(rows, (left, right) => keyOf(left).localeCompare(keyOf(right)));
  return partitionThreadList({
    threads: sorted,
    openItemRows,
    now: DateTime.formatIso(DateTime.nowUnsafe()),
  });
}

type ParentLinks = ReadonlyMap<string, string | null | undefined>;

/** The first stated parent of each group, as `buildThreadGroupTree` reads it. */
function parentLinks(threads: ReadonlyArray<EnvironmentThreadShell>): ParentLinks {
  const links = new Map<string, string | null | undefined>();
  for (const { group } of threads) {
    if (group && links.get(group.id) === undefined) links.set(group.id, group.parentGroupId);
  }
  return links;
}

/**
 * The groups that count the queue items of each thread. A thread with no row of its own, such as
 * a subagent or the copy that a moved thread left behind, has the group of the row that shows it,
 * so a closed group does not hide its items.
 */
export function resolveThreadGroupIndex(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  openItemRows?: ReadonlySet<string>,
): ThreadGroupIndex {
  // A snoozed thread counts even when its shelf is closed.
  const isCounted = (thread: EnvironmentThreadShell) =>
    thread.archivedAt === null &&
    (thread.settledOverride !== "settled" ||
      openItemRows?.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))) === true);
  const threadByKey = new Map(threads.map((thread) => [keyOf(thread), thread] as const));
  const findThread = (ref: ScopedThreadRef) => threadByKey.get(threadKey(ref));
  const listedAncestorKey = (thread: EnvironmentThreadShell) =>
    threadKey(
      resolveListedAncestorThreadRef(scopeThreadRef(thread.environmentId, thread.id), findThread),
    );
  const listed = threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      isListedThreadLineage(thread.lineage) &&
      listedAncestorKey(thread) === keyOf(thread),
  );
  const movedCopies = movedThreadCopyKeys(listed);
  const listedByKey = new Map(listed.map((thread) => [keyOf(thread), thread] as const));
  const rowOf = (thread: EnvironmentThreadShell) => {
    const visited = new Set<string>();
    let key = listedAncestorKey(thread);
    while (movedCopies.has(key) && !visited.has(key)) {
      visited.add(key);
      const handoff = listedByKey.get(key)?.handoff;
      if (handoff?.state !== "departed") return undefined;
      key = threadKey(scopeThreadRef(handoff.environmentId, handoff.threadId));
    }
    return movedCopies.has(key) ? undefined : listedByKey.get(key);
  };

  const list = listOrder(
    listed.filter((thread) => isCounted(thread) && !movedCopies.has(keyOf(thread))),
    openItemRows,
  );
  const rows = [...list.pinnedThreads, ...list.activeThreads, ...list.snoozedThreads];
  // A settled or archived thread can hold an old parent. It speaks only for a group with no row.
  const parked = copySorted(
    threads.filter((thread) => !isCounted(thread)),
    (left, right) =>
      Number(left.archivedAt !== null) - Number(right.archivedAt !== null) ||
      right.updatedAt.localeCompare(left.updatedAt) ||
      keyOf(left).localeCompare(keyOf(right)),
  );
  const links: ParentLinks = new Map([
    ...parentLinks(parked),
    ...parentLinks(rows),
    // The list cuts a cycle here, so the paths do too.
    ...buildThreadGroupTree(rows).brokenCycleGroupIds.map((id) => [id, null] as const),
  ]);
  const pathOf = (groupId: string) => {
    const path = [groupId];
    let parent = links.get(groupId);
    while (parent != null && !path.includes(parent)) {
      path.push(parent);
      parent = links.get(parent);
    }
    return path;
  };

  const names = new Map<string, string>();
  for (const { group, archivedAt } of [...rows, ...parked]) {
    if (group && archivedAt === null && !names.has(group.id)) names.set(group.id, group.name);
  }
  const membership = new Map(
    threads.filter(isCounted).flatMap((thread) => {
      const row = rowOf(thread);
      return row?.group && isCounted(row) ? [[keyOf(thread), pathOf(row.group.id)] as const] : [];
    }),
  );
  return { membership, names, rows, pathOf, nextSnoozeWakeAt: list.nextSnoozeWakeAt };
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
      membership.get(threadKey(scopeThreadRef(environmentId, item.threadId)))?.includes(groupId) ===
      true;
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
  readonly openItemRowsAtom?: Atom.Atom<ReadonlySet<string>>;
  readonly threadShellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly snapshotsAtom: Atom.Atom<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>;
}) {
  // Equal memberships keep their identity, so a thread update that moves no thread stops here.
  const indexAtom = Atom.make((get) => {
    const threads = get(input.threadShellsAtom);
    const openItemRows = input.openItemRowsAtom && get(input.openItemRowsAtom);
    let index = resolveThreadGroupIndex(threads, openItemRows);
    // Share the list's wake timer even when no shell changes at the deadline.
    while (index.nextSnoozeWakeAt !== null) {
      const deadline = index.nextSnoozeWakeAt;
      const wake = deadlineStore(Date.parse(deadline));
      get.addFinalizer(wake.subscribe(() => get.refreshSelf()));
      if (!wake.getSnapshot()) break;
      // The deadline passed while we built the tree. Find the next one.
      index = resolveThreadGroupIndex(threads, openItemRows);
      if (index.nextSnoozeWakeAt === deadline) {
        // A clock rollback can leave another subscriber holding a passed deadline.
        // Retry at wall time so this wake and later ones still update the tree.
        const now = DateTime.toEpochMillis(DateTime.nowUnsafe());
        const delay = Math.max(0, Date.parse(deadline) - now);
        // oxlint-disable-next-line effecttsgo/global-timers -- This atom owns the retry outside an Effect runtime.
        const timer = setTimeout(() => get.refreshSelf(), Math.min(delay, 2_147_483_647));
        get.addFinalizer(() => clearTimeout(timer));
        break;
      }
    }
    return index;
  });
  const membershipAtom = Atom.make((get) => get(indexAtom).membership).pipe(
    Atom.withEquality(membershipsEqual),
    Atom.withLabel("thread-group-membership"),
  );

  const countsAtom = Atom.family((groupId: string) =>
    Atom.make((get): GroupQueueCounts => {
      const snapshots = get(input.snapshotsAtom);
      const open = aggregateCoordinatorQueueCounts(snapshots);
      // Reads the threads only while an item is open.
      if (open.openNeedsYou === 0 && open.openWaits === 0) return NO_COUNTS;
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

  /** Null when no unarchived thread is in the group. */
  const groupNameAtom = Atom.family((groupId: string) =>
    Atom.make((get) => get(indexAtom).names.get(groupId) ?? null).pipe(
      Atom.withLabel(`thread-group-name:${groupId}`),
    ),
  );

  return {
    membershipAtom,
    countsAtom,
    groupNameAtom,
    openItemRowsAtom: input.openItemRowsAtom ?? Atom.make((): ReadonlySet<string> => new Set()),
  };
}
