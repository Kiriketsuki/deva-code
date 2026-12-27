import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import { createGroupQueueAtoms } from "@deva/client-runtime/state/group-queues";
import { resolveThreadHierarchy } from "@deva/client-runtime/state/thread-topology";
import type { EnvironmentId } from "@deva/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { countOpenQuestionsByThread, makeOpenQuestionPathsAtom } from "./openQuestionCounts";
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

/** False while the client has no connection to the host. */
export const queueConnectedAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const state = get(environmentCatalog.stateAtom(environmentId));
    return AsyncResult.isSuccess(state) && state.value.phase === "connected";
  }).pipe(Atom.withLabel("mobile-queue-connected")),
);

const hierarchyAtom = Atom.make(
  (get) => resolveThreadHierarchy(get(environmentThreadShells.quietThreadShellsAtom)).nodesByKey,
);

export const openQuestionPathsAtom = makeOpenQuestionPathsAtom(
  coordinatorQueuesGlobal.globalSnapshotsAtom,
  hierarchyAtom,
).pipe(Atom.withLabel("mobile-open-question-paths"));
export const openQuestionCountsAtom = Atom.make((get) =>
  countOpenQuestionsByThread(get(openQuestionPathsAtom)),
).pipe(Atom.withLabel("mobile-open-question-counts"));

const groupQueues = createGroupQueueAtoms({
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  snapshotsAtom: coordinatorQueuesGlobal.globalSnapshotsAtom,
});
export const groupQueueCountsAtom = groupQueues.countsAtom;
export const threadGroupNameAtom = groupQueues.groupNameAtom;

export const queueViewAtom = createQueueViewAtom({
  groupMembershipAtom: groupQueues.membershipAtom,
  listedEnvironmentIdsAtom: coordinatorQueuesGlobal.listedEnvironmentIdsAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
  threadSnapshotAtom: coordinatorQueuesEnvironment.threadSnapshotAtom,
});
