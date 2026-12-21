import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import { resolveThreadHierarchy } from "@deva/client-runtime/state/thread-topology";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { scopedThreadKey } from "../lib/scopedEntities";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const coordinatorQueuesEnvironment =
  createCoordinatorQueuesEnvironmentAtoms(connectionAtomRuntime);

const { globalSnapshotsAtom } = createCoordinatorQueuesGlobalAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
});

const hierarchyAtom = Atom.make(
  (get) => resolveThreadHierarchy(get(environmentThreadShells.quietThreadShellsAtom)).nodesByKey,
);

export const openQuestionCountsAtom = Atom.make((get) => {
  const counts = new Map<string, number>();
  for (const { environmentId, snapshot } of get(globalSnapshotsAtom)) {
    for (const item of snapshot.needsYou) {
      if (item.status !== "open") continue;
      let key: string | null = scopedThreadKey(environmentId, item.threadId);
      const hierarchy = get(hierarchyAtom);
      while (key !== null) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        const node = hierarchy.get(key);
        key = node?.edgeKind === "fork" ? null : (node?.parentKey ?? null);
      }
    }
  }
  return counts;
}).pipe(Atom.withLabel("mobile-open-question-counts"));
