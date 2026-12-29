import type { EnvironmentId, ThreadGroup } from "@deva/contracts";
import { copySorted } from "@deva/shared/Array";

import { scopeThreadRef, scopedThreadKey } from "../environment/scoped.ts";
import { resolveThreadGroupIndex } from "./groupQueues.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadCoordinationState } from "./threadCoordination.ts";
import { threadGroupIcons, threadGroupPullRequestCount } from "./threadGroups.ts";
import { resolveProjectFolderDot, type ThreadListGroupHeading } from "./threadListLayout.ts";
import { resolveThreadRowState, threadRowStateInput } from "./threadRowState.ts";
import { resolveThreadListRowStatus, resolveThreadRequest } from "./threadStatus.ts";
import { buildThreadGroupTree } from "./threadTopology.ts";

type Threads = ReadonlyArray<EnvironmentThreadShell>;

export interface ThreadGroupRollupInput {
  /** Every thread that the client holds, without a filter, so a parked thread can name a parent. */
  readonly threads: Threads;
  /** The rows of the list outside its shelves for parked threads, by section, in list order. */
  readonly open: ReadonlyArray<Threads>;
  readonly snoozed: Threads;
  readonly settled: Threads;
  readonly coordination: ReadonlyMap<string, ThreadCoordinationState>;
  /** One path per open queue item, from its thread through the ancestors that show its badge. */
  readonly openQuestionPaths: ReadonlyArray<ReadonlyArray<string>>;
  /** One path per approval or question of a thread. Without a path, a row counts its own copy. */
  readonly requestPaths?: ReadonlyArray<ReadonlyArray<string>>;
  /** Threads with a message that still waits to reach its machine. */
  readonly pendingSyncKeys: ReadonlySet<string>;
  readonly staleEnvironmentIds: ReadonlySet<EnvironmentId>;
}

export interface ThreadGroupStateCounts {
  readonly needsYou: number;
  readonly failed: number;
  readonly working: number;
  /** Finished, and not yet seen. */
  readonly done: number;
}

export interface ThreadGroupSectionStateCounts extends ThreadGroupStateCounts {
  readonly limited: number;
  readonly offline: number;
}

export type ThreadGroupThreadState =
  | "needs-you"
  | "failed"
  | "limited"
  | "offline"
  | "working"
  | "done"
  | "quiet";

export type ThreadGroupCardPart = "needs-a-look" | "working" | "done" | "quiet";

/** A group pin promotes any member. Only threads without a role use the title prefix. */
export function threadGroupLeadRank(
  thread: Pick<EnvironmentThreadShell, "hierarchyRole" | "title" | "groupPinnedAt">,
): 0 | 1 | 2 | null {
  const role = thread.hierarchyRole;
  if (role === "owner" || (role == null && thread.title.startsWith("Owner:"))) return 0;
  if (role === "orch" || (role == null && thread.title.startsWith("Orch:"))) return 1;
  return thread.groupPinnedAt != null ? 2 : null;
}

/** Maps a thread's rollup state to the part of its group card. */
export function threadGroupCardPart(state: ThreadGroupThreadState): ThreadGroupCardPart {
  switch (state) {
    case "needs-you":
    case "failed":
    case "limited":
    case "offline":
      return "needs-a-look";
    case "working":
      return "working";
    case "done":
      return "done";
    case "quiet":
      return "quiet";
  }
}

export interface ThreadGroupTile extends ThreadGroupStateCounts {
  /** Null for the tile of the threads with no group. */
  readonly groupId: string | null;
  readonly group: ThreadGroup | null;
  /** The open threads of the group and all its sub-groups. */
  readonly count: number;
}

export interface ThreadGroupSection {
  readonly group: ThreadGroup;
  /** 1 for a sub-group of the top-level group. */
  readonly depth: number;
  readonly ancestorIds: ReadonlyArray<string>;
  /** The rows of this sub-group alone. */
  readonly threads: Threads;
  /** With all levels below. */
  readonly count: number;
  /** State counts over this sub-group and all levels below. */
  readonly stateCounts: ThreadGroupSectionStateCounts;
  readonly heading: ThreadListGroupHeading;
}

export interface ThreadGroupContent {
  readonly group: ThreadGroup | null;
  readonly heading: ThreadListGroupHeading | null;
  /** The rows of the group itself, before the rows of its sub-groups. */
  readonly threads: Threads;
  readonly sections: ReadonlyArray<ThreadGroupSection>;
  readonly settled: number;
  readonly snoozed: number;
}

export interface ThreadGroupRollup {
  readonly tiles: ReadonlyArray<ThreadGroupTile>;
  /** False when no open thread has a group. */
  readonly hasGroups: boolean;
  /** The rows that ask for the user, in the order of the tiles. */
  readonly needsYou: Threads;
  readonly contentByGroupId: ReadonlyMap<string | null, ThreadGroupContent>;
  /** Card rows keep their badges even when another row contributes to the total. */
  readonly stateByThreadKey: ReadonlyMap<string, ThreadGroupThreadState>;
}

const EMPTY_CONTENT: ThreadGroupContent = Object.freeze({
  group: null,
  heading: null,
  threads: [],
  sections: [],
  settled: 0,
  snoozed: 0,
});

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

// Hermes on Android makes a new collator for each `localeCompare` with options, so share one.
let nameCollator: Intl.Collator | undefined;
function compareNames(left: string, right: string) {
  nameCollator ??= new Intl.Collator(undefined, { numeric: true, sensitivity: "accent" });
  return nameCollator.compare(left, right) || compareText(left, right);
}

/** The lowest key wins, and a group with a key goes before a group with none. */
function compareKeys(left: string | null, right: string | null) {
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return compareText(left, right);
}

function lowestKey(
  threads: Threads,
  keyOfThread: (thread: EnvironmentThreadShell) => string | null | undefined,
) {
  let lowest: string | null = null;
  for (const thread of threads) {
    const key = keyOfThread(thread);
    if (key != null && (lowest === null || key < lowest)) lowest = key;
  }
  return lowest;
}

function groupBy(threads: Threads, idOf: (thread: EnvironmentThreadShell) => string | null) {
  const groups = new Map<string | null, EnvironmentThreadShell[]>();
  for (const thread of threads) {
    const id = idOf(thread);
    const members = groups.get(id);
    if (members) members.push(thread);
    else groups.set(id, [thread]);
  }
  return groups;
}

/**
 * One name for each group, also when two machines give it two names. The first name in the
 * alphabet wins, so neither activity nor the order of the threads can change it. A settled or
 * archived thread can hold an old name. It speaks only for a group with no other thread.
 */
function namedGroups(threads: Threads, rows: Threads): ReadonlyMap<string, ThreadGroup> {
  const icons = threadGroupIcons(threads);
  const groups = new Map<string, ThreadGroup>();
  for (const source of [rows, threads]) {
    const named = new Set(groups.keys());
    for (const { group } of source) {
      if (!group || named.has(group.id)) continue;
      const known = groups.get(group.id);
      if (known && compareNames(known.name, group.name) <= 0) continue;
      const icon = icons.get(group.id) ?? group.icon ?? known?.icon;
      groups.set(group.id, { id: group.id, name: group.name, ...(icon ? { icon } : {}) });
    }
  }
  return groups;
}

function headingOf(
  group: ThreadGroup,
  depth: number,
  members: Threads,
  machines: Threads = members,
): ThreadListGroupHeading {
  return {
    key: `group:active:${group.id}`,
    group,
    section: "active",
    depth,
    parentGroupId: group.parentGroupId ?? null,
    count: members.length,
    partial: false,
    collapsed: false,
    active: false,
    dot: resolveProjectFolderDot(members),
    pullRequestCount: threadGroupPullRequestCount(members),
    sharedWakeAt: null,
    environmentIds: [...new Set(machines.map((thread) => thread.environmentId))].sort(),
  };
}

/**
 * The top-level groups of the phone's Home and the content of the screen behind each one. Both
 * come from this one computation, so a tile always counts the rows that its screen lists.
 */
export function rollUpThreadGroups(input: ThreadGroupRollupInput): ThreadGroupRollup {
  const { threads } = input;
  const open = input.open.flat();
  const openKeys = new Set(open.map(keyOf));
  const index = resolveThreadGroupIndex(threads, openKeys);
  const groups = namedGroups(threads, index.rows);
  const pathCache = new Map<string, ReadonlyArray<string>>();
  // A parent that nothing names cannot have a tile, so the path ends below it.
  const pathOf = (groupId: string) => {
    let path = pathCache.get(groupId);
    if (path === undefined) {
      const full = index.pathOf(groupId);
      const unnamed = full.findIndex((id) => !groups.has(id));
      path = unnamed < 0 ? full : full.slice(0, unnamed);
      pathCache.set(groupId, path);
    }
    return path;
  };
  const rootOf = (thread: EnvironmentThreadShell) =>
    thread.group ? pathOf(thread.group.id).at(-1)! : null;

  const badgeKeys = new Set<string>();
  const questionOwners = new Set<string>();
  for (const path of input.openQuestionPaths) {
    for (const key of path) badgeKeys.add(key);
    const owner = path.find((key) => openKeys.has(key));
    if (owner !== undefined) questionOwners.add(owner);
  }
  const requestOwners = new Set<string>();
  const requestCopies = new Set<string>();
  const requestPaths = input.requestPaths ?? [];
  // A row that does not ask yet cannot count for the rows above it.
  const askingKeys = new Set(
    requestPaths.length ? open.filter(resolveThreadRequest).map(keyOf) : [],
  );
  for (const path of requestPaths) {
    const [owner, ...copies] = path.filter((key) => askingKeys.has(key));
    if (owner !== undefined) requestOwners.add(owner);
    for (const key of copies) requestCopies.add(key);
  }
  const classifyState = (thread: EnvironmentThreadShell, key: string): ThreadGroupThreadState => {
    const coordination = input.coordination.get(key);
    const state = resolveThreadRowState({
      ...threadRowStateInput({
        thread,
        coordination,
        openQuestionCount: questionOwners.has(key) ? 1 : 0,
        pendingSync: input.pendingSyncKeys.has(key),
        syncing: input.staleEnvironmentIds.has(thread.environmentId),
      }),
      snoozed: false,
      woke: false,
    });
    if (state?.kind === "needs-you") return "needs-you";
    if (state?.kind === "failed") return "failed";
    if (state?.kind === "limited") return "limited";
    if (state?.kind === "connection" && state.status === "offline") return "offline";
    if (state?.kind === "working") return "working";
    if (state?.kind === "done") return "done";
    return "quiet";
  };
  const stateByThreadKey = new Map<string, ThreadGroupThreadState>();
  const totalStateByThreadKey = new Map<string, ThreadGroupThreadState>();
  for (const row of open) {
    const key = keyOf(row);
    // Each request behind the copy on this row already counts on a row nearer to it.
    const copyOnly =
      row.pendingSubagentRequest != null && requestCopies.has(key) && !requestOwners.has(key);
    const thread = copyOnly ? { ...row, pendingSubagentRequest: null } : row;
    const own = classifyState(thread, key);
    const status = resolveThreadListRowStatus(thread);
    const asks = status === "approval" || status === "input" || status === "action";
    const total = asks ? "needs-you" : own;
    // A row in the total must never stand in the quiet fold.
    stateByThreadKey.set(key, copyOnly || badgeKeys.has(key) ? "needs-you" : total);
    totalStateByThreadKey.set(key, total);
  }
  const countSectionStates = (members: Threads): ThreadGroupSectionStateCounts => {
    let needsYouCount = 0;
    let failedCount = 0;
    let limitedCount = 0;
    let offlineCount = 0;
    let workingCount = 0;
    let doneCount = 0;
    for (const thread of members) {
      switch (totalStateByThreadKey.get(keyOf(thread))) {
        case "needs-you":
          needsYouCount += 1;
          break;
        case "failed":
          failedCount += 1;
          break;
        case "limited":
          limitedCount += 1;
          break;
        case "offline":
          offlineCount += 1;
          break;
        case "working":
          workingCount += 1;
          break;
        case "done":
          doneCount += 1;
          break;
      }
    }
    return {
      needsYou: needsYouCount,
      failed: failedCount,
      limited: limitedCount,
      offline: offlineCount,
      working: workingCount,
      done: doneCount,
    };
  };
  const openByRoot = groupBy(open, rootOf);
  const openGroupIds = new Set(open.flatMap(({ group }) => (group ? [group.id] : [])));
  // The tree joins a group to its nearest ancestor with an open thread, so a level between with
  // only parked threads neither breaks the tree nor shows an empty section.
  const tree = buildThreadGroupTree(
    open.flatMap((thread) => {
      const { group } = thread;
      if (!group) return [];
      const parentGroupId = pathOf(group.id)
        .slice(1)
        .find((id) => openGroupIds.has(id));
      return [
        {
          thread,
          groupPinnedAt: thread.groupPinnedAt,
          pinnedAt: thread.pinnedAt,
          pinOrderKey: thread.pinOrderKey,
          group: {
            id: group.id,
            name: groups.get(group.id)!.name,
            ...(parentGroupId ? { parentGroupId } : {}),
            ...(group.pinned ? { pinned: true } : {}),
          },
        },
      ];
    }),
  );
  const groupOf = (groupId: string): ThreadGroup => {
    const parentGroupId = index.pathOf(groupId)[1];
    return {
      ...groups.get(groupId)!,
      ...(parentGroupId ? { parentGroupId } : {}),
      ...(tree.nodesById.get(groupId)?.pinned ? { pinned: true } : {}),
    };
  };

  const snoozedByRoot = groupBy(input.snoozed, rootOf);
  const settledByRoot = groupBy(input.settled, rootOf);
  const contentByGroupId = new Map<string | null, ThreadGroupContent>();
  for (const id of new Set([
    ...openByRoot.keys(),
    ...snoozedByRoot.keys(),
    ...settledByRoot.keys(),
    // A link can name a group whose threads are all archived or on a hidden machine.
    ...[...groups.keys()].filter((groupId) => pathOf(groupId).length === 1),
  ])) {
    const members = openByRoot.get(id) ?? [];
    const snoozed = snoozedByRoot.get(id) ?? [];
    const settled = settledByRoot.get(id) ?? [];
    const parked = { settled: settled.length, snoozed: snoozed.length };
    if (id === null) {
      contentByGroupId.set(id, { ...EMPTY_CONTENT, threads: members, ...parked });
      continue;
    }
    const group = groupOf(id);
    // The level of the top-level group is 0, also when it has no open thread of its own.
    const lift = openGroupIds.has(id) ? 0 : 1;
    const sectionIds = tree.rootGroupIds.flatMap((rootId) => {
      if (pathOf(rootId).at(-1) !== id) return [];
      const below = tree.nodesById.get(rootId)!.descendantGroupIds;
      return rootId === id ? below : [rootId, ...below];
    });
    contentByGroupId.set(id, {
      group,
      heading: headingOf(group, 0, members, [...members, ...snoozed, ...settled]),
      threads: tree.nodesById.get(id)?.directMembers.map(({ thread }) => thread) ?? [],
      sections: sectionIds.map((groupId): ThreadGroupSection => {
        const node = tree.nodesById.get(groupId)!;
        const section = groupOf(groupId);
        const depth = node.depth + lift;
        const all = node.allMembers.map(({ thread }) => thread);
        return {
          group: section,
          depth,
          ancestorIds: node.ancestorIds,
          threads: node.directMembers.map(({ thread }) => thread),
          count: all.length,
          stateCounts: countSectionStates(all),
          heading: headingOf(section, depth, all),
        };
      }),
      ...parked,
    });
  }

  // A sub-group has a tile only until a thread names its parent. Its open screen then shows the
  // top-level group, not an empty state.
  for (const id of groups.keys()) {
    const content = contentByGroupId.get(pathOf(id).at(-1)!);
    if (content && !contentByGroupId.has(id)) contentByGroupId.set(id, content);
  }

  // The order must not follow activity or a late load, so it reads only a pin, an order that the
  // user set, and the name. The server drops the first two when a thread settles.
  const rowsByRoot = groupBy(index.rows, rootOf);
  const tileIds = copySorted(
    [...openByRoot.keys()]
      .filter((id) => id !== null)
      .map((id) => {
        const rows = rowsByRoot.get(id) ?? [];
        const pins = rows.filter((thread) => thread.pinnedAt != null);
        return {
          id,
          name: groups.get(id)!.name,
          pinned: pins.length > 0,
          key: pins.length
            ? lowestKey(pins, (thread) => thread.pinOrderKey)
            : lowestKey(rows, (thread) => thread.activeOrderKey),
        };
      }),
    (left, right) =>
      Number(right.pinned) - Number(left.pinned) ||
      compareKeys(left.key, right.key) ||
      compareNames(left.name.toLowerCase(), right.name.toLowerCase()) ||
      compareText(left.id, right.id),
  ).map(({ id }) => id);

  const needsYou: EnvironmentThreadShell[] = [];
  const tiles = [...tileIds, ...(openByRoot.has(null) ? [null] : [])].map(
    (groupId): ThreadGroupTile => {
      const members = openByRoot.get(groupId)!;
      const counts = countSectionStates(members);
      needsYou.push(
        ...members.filter((thread) => totalStateByThreadKey.get(keyOf(thread)) === "needs-you"),
      );
      return {
        groupId,
        group: contentByGroupId.get(groupId)?.group ?? null,
        count: members.length,
        needsYou: counts.needsYou,
        failed: counts.failed,
        working: counts.working,
        done: counts.done,
      };
    },
  );
  return { tiles, hasGroups: tileIds.length > 0, needsYou, contentByGroupId, stateByThreadKey };
}

/** The screen of a group. A group that the client does not know has an empty one. */
export function threadGroupContent(
  rollup: ThreadGroupRollup,
  groupId: string | null,
): ThreadGroupContent {
  return rollup.contentByGroupId.get(groupId) ?? EMPTY_CONTENT;
}
