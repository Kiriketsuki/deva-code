import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { ThreadHierarchyNode } from "@deva/client-runtime/state/thread-topology";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../lib/scopedEntities";

type HierarchyLink = Pick<ThreadHierarchyNode, "parentKey" | "edgeKind">;

// The thread row badge counts open Needs You items only. A wait never adds to it, on the row or
// on an ancestor row, so a passive wait cannot show the "Needs you" label (issue 152).
// The hierarchy is read only when a question is open, so thread shell changes do not rebuild it
// while nothing needs the user.
export function countOpenQuestionsByThread(
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
  readHierarchy: () => ReadonlyMap<string, HierarchyLink>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  let hierarchy: ReadonlyMap<string, HierarchyLink> | null = null;
  for (const { environmentId, snapshot } of snapshots) {
    for (const item of snapshot.needsYou) {
      if (item.status !== "open") continue;
      hierarchy ??= readHierarchy();
      let key: string | null = scopedThreadKey(environmentId, item.threadId);
      while (key !== null) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const node = hierarchy.get(key);
        key = node?.edgeKind === "fork" ? null : (node?.parentKey ?? null);
      }
    }
  }
  return counts;
}

export function makeOpenQuestionCountsAtom(
  snapshotsAtom: Atom.Atom<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>,
  hierarchyAtom: Atom.Atom<ReadonlyMap<string, HierarchyLink>>,
): Atom.Atom<ReadonlyMap<string, number>> {
  return Atom.make((get) =>
    countOpenQuestionsByThread(get(snapshotsAtom), () => get(hierarchyAtom)),
  );
}
