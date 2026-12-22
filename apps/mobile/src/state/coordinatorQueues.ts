import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import { resolveThreadHierarchy } from "@deva/client-runtime/state/thread-topology";
import type { EnvironmentId } from "@deva/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { makeOpenQuestionCountsAtom } from "./openQuestionCounts";
import { serverEnvironment } from "./server";
import { environmentThreadShells } from "./threads";
import { workspaceConnections } from "./workspace";

export const coordinatorQueuesEnvironment =
  createCoordinatorQueuesEnvironmentAtoms(connectionAtomRuntime);

export const coordinatorQueuesGlobal = createCoordinatorQueuesGlobalAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
});

const hierarchyAtom = Atom.make(
  (get) => resolveThreadHierarchy(get(environmentThreadShells.quietThreadShellsAtom)).nodesByKey,
);

export const openQuestionCountsAtom = makeOpenQuestionCountsAtom(
  coordinatorQueuesGlobal.globalSnapshotsAtom,
  hierarchyAtom,
).pipe(Atom.withLabel("mobile-open-question-counts"));

// Reads connected environments only, so this never dials a host that is not always on.
export const failedQueueEnvironmentIdsAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      get(workspaceConnections.environmentsAtom)
        .filter(
          ({ environmentId, isEnabled, connectionState }) =>
            isEnabled &&
            connectionState === "connected" &&
            AsyncResult.isFailure(
              get(coordinatorQueuesEnvironment.globalSnapshotAtom(environmentId)),
            ),
        )
        .map(({ environmentId }) => environmentId),
    ),
).pipe(Atom.withLabel("mobile-failed-queue-environment-ids"));
