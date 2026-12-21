import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import { resolveThreadHierarchy } from "@deva/client-runtime/state/thread-topology";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { countOpenQuestionsByThread } from "./openQuestionCounts";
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

export const openQuestionCountsAtom = Atom.make((get) =>
  countOpenQuestionsByThread(get(globalSnapshotsAtom), get(hierarchyAtom)),
).pipe(Atom.withLabel("mobile-open-question-counts"));
