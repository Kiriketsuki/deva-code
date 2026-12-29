import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import {
  createGroupQueueAtoms,
  createOpenItemTargets,
} from "@deva/client-runtime/state/group-queues";
import { createContext } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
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

// The thread list and the global snapshots that the mobile app reads, so a group heading and its
// sheet count the same items on every client.
const coordinatorQueuesGroups = createGroupQueueAtoms({
  openItemRowsAtom: openItemTargets.rows,
  threadShellsAtom: environmentThreadShells.quietThreadShellsAtom,
  snapshotsAtom: coordinatorQueuesGlobal.globalSnapshotsAtom,
});

export interface CoordinatorQueuesRuntimeValue {
  readonly environment: ReturnType<typeof createCoordinatorQueuesEnvironmentAtoms>;
  readonly global: typeof coordinatorQueuesGlobal;
  readonly groups: typeof coordinatorQueuesGroups;
}

export const CoordinatorQueuesRuntimeContext = createContext<CoordinatorQueuesRuntimeValue>({
  environment: coordinatorQueuesEnvironment,
  global: coordinatorQueuesGlobal,
  groups: coordinatorQueuesGroups,
});
