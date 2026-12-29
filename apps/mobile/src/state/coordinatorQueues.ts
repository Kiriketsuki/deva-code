import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  createGroupQueueAtoms,
  createOpenItemTargets,
} from "@deva/client-runtime/state/group-queues";
import { resolveThreadHierarchy } from "@deva/client-runtime/state/thread-topology";
import { Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import {
  countOpenQuestionsByThread,
  makeOpenQuestionPathsAtom,
  requestPaths,
} from "./openQuestionCounts";
import { createQueueViewAtom } from "./queueView";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";

export const coordinatorQueuesEnvironment =
  createCoordinatorQueuesEnvironmentAtoms(connectionAtomRuntime);

export const coordinatorQueuesGlobal = createCoordinatorQueuesGlobalAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
});

export const openItemTargets = createOpenItemTargets(
  coordinatorQueuesGlobal.openNeedsYouThreadKeysAtom,
  environmentThreadShells.quietThreadShellAtom,
);

export const queueConnectedAtom = coordinatorQueuesGlobal.connectedAtom;
export const queueConnectedSinceAtom = coordinatorQueuesGlobal.connectedSinceAtom;

const hierarchyAtom = Atom.make(
  (get) => resolveThreadHierarchy(get(environmentThreadShells.quietThreadShellsAtom)).nodesByKey,
);

export const openQuestionPathsAtom = makeOpenQuestionPathsAtom(
  coordinatorQueuesGlobal.globalSnapshotsAtom,
  hierarchyAtom,
).pipe(Atom.withLabel("mobile-open-question-paths"));
export const openQuestionCountsAtom = Atom.make((get) =>
  countOpenQuestionsByThread(get(openQuestionPathsAtom)),
).pipe(
  Atom.withEquality<ReadonlyMap<string, number>>(
    (left, right) =>
      left.size === right.size && [...left].every(([key, count]) => right.get(key) === count),
  ),
  Atom.withLabel("mobile-open-question-counts"),
);
export const requestPathsAtom = Atom.make((get) =>
  requestPaths(get(environmentThreadShells.quietThreadShellsAtom)),
).pipe(
  Atom.withEquality<ReturnType<typeof requestPaths>>(
    (left, right) => left === right || JSON.stringify(left) === JSON.stringify(right),
  ),
  Atom.withLabel("mobile-request-paths"),
);

const groupQueues = createGroupQueueAtoms({
  openItemRowsAtom: openItemTargets.rows,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  snapshotsAtom: coordinatorQueuesGlobal.globalSnapshotsAtom,
});
export const groupQueueCountsAtom = groupQueues.countsAtom;
export const threadGroupNameAtom = groupQueues.groupNameAtom;

export const queueViewAtom = createQueueViewAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  groupMembershipAtom: groupQueues.membershipAtom,
  listedEnvironmentIdsAtom: coordinatorQueuesGlobal.listedEnvironmentIdsAtom,
  currentSessionAtom: coordinatorQueuesEnvironment.currentSessionAtom,
  connectedSinceAtom: queueConnectedSinceAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
  threadSnapshotAtom: coordinatorQueuesEnvironment.threadSnapshotAtom,
});
