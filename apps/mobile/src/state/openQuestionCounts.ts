import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { resolveThreadRequest } from "@deva/client-runtime/state/thread-status";
import type { ThreadHierarchyNode } from "@deva/client-runtime/state/thread-topology";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../lib/scopedEntities";

type HierarchyLink = Pick<ThreadHierarchyNode, "parentKey" | "edgeKind"> & {
  readonly thread?: { readonly lineage: { readonly sideChat?: boolean | undefined } };
};
type Paths = ReadonlyArray<ReadonlyArray<string>>;
const NO_PATHS: Paths = [];

/** The thread, then each thread above it that shows its requests. */
function pathFrom(start: string, hierarchy: ReadonlyMap<string, HierarchyLink>) {
  const path: string[] = [];
  let key: string | null = start;
  while (key !== null) {
    path.push(key);
    const node = hierarchy.get(key);
    // A fork has its own row. A side chat is a fork that only its parent shows.
    const ownRow = node?.edgeKind === "fork" && node.thread?.lineage.sideChat !== true;
    key = ownRow ? null : (node?.parentKey ?? null);
  }
  return path;
}

// The thread row badge counts open Needs You items only. A wait never adds to it, on the row or
// on an ancestor row, so a passive wait cannot show the "Needs you" label (issue 152).
// The hierarchy is read only when a question is open, so thread shell changes do not rebuild it
// while nothing needs the user.
export function openQuestionPaths(
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
  readHierarchy: () => ReadonlyMap<string, HierarchyLink>,
) {
  const paths: string[][] = [];
  let hierarchy: ReadonlyMap<string, HierarchyLink> | null = null;
  for (const { environmentId, snapshot } of snapshots) {
    for (const item of snapshot.needsYou) {
      if (item.status !== "open") continue;
      hierarchy ??= readHierarchy();
      paths.push(pathFrom(scopedThreadKey(environmentId, item.threadId), hierarchy));
    }
  }
  return paths;
}

/** The thread that `threadShell.ts` copies a request to. A hierarchy parent gets no copy. */
function requestParentKey({ environmentId, lineage, delegatedFrom }: EnvironmentThreadShell) {
  if (lineage.relationshipToParent === "subagent" || lineage.sideChat === true) {
    return lineage.parentThreadId && scopedThreadKey(environmentId, lineage.parentThreadId);
  }
  return delegatedFrom
    ? scopedThreadKey(delegatedFrom.environmentId, delegatedFrom.threadId)
    : null;
}

/**
 * One path for each approval or question that a thread holds. The copy on a parent has no id, so
 * the path tells which request it is. Only a task from another thread can share its request with a
 * second row, so there are no paths until such a task asks.
 */
export function requestPaths(threads: ReadonlyArray<EnvironmentThreadShell>): Paths {
  if (!threads.some((thread) => thread.delegatedFrom != null && resolveThreadRequest(thread))) {
    return NO_PATHS;
  }
  const parents = new Map(
    threads.map((thread) => [
      scopedThreadKey(thread.environmentId, thread.id),
      requestParentKey(thread),
    ]),
  );
  return threads
    .filter((thread) => thread.hasPendingApprovals || thread.hasPendingUserInput)
    .map((thread) => {
      const path = new Set<string>();
      let key: string | null = scopedThreadKey(thread.environmentId, thread.id);
      while (key !== null && !path.has(key)) {
        path.add(key);
        key = parents.get(key) ?? null;
      }
      return [...path];
    });
}

/** The keys of the side chats with an open item, as text, so that equal keys draw nothing again. */
export function openSideChatKeys(
  sideChats: ReadonlyArray<EnvironmentThreadShell>,
  questionCounts: ReadonlyMap<string, number>,
) {
  return sideChats
    .map((sideChat) => scopedThreadKey(sideChat.environmentId, sideChat.id))
    .filter((key) => questionCounts.has(key))
    .join("\n");
}

/** What a side chat asks for, with the open items of the queue. */
export function sideChatRequest(sideChat: EnvironmentThreadShell, openKeys: string) {
  const key = scopedThreadKey(sideChat.environmentId, sideChat.id);
  return resolveThreadRequest(sideChat) ?? (openKeys.split("\n").includes(key) ? "input" : null);
}

export function countOpenQuestionsByThread(
  paths: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const path of paths) {
    for (const key of path) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return counts;
}

export function makeOpenQuestionPathsAtom(
  snapshotsAtom: Atom.Atom<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>,
  hierarchyAtom: Atom.Atom<ReadonlyMap<string, HierarchyLink>>,
) {
  return Atom.make((get) => openQuestionPaths(get(snapshotsAtom), () => get(hierarchyAtom)));
}
