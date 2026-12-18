import {
  createCoordinatorQueuesEnvironmentAtoms,
  createCoordinatorQueuesGlobalAtoms,
} from "@deva/client-runtime/state/coordinator-queues";
import { createContext } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { serverEnvironment } from "./server";

export const coordinatorQueuesEnvironment =
  createCoordinatorQueuesEnvironmentAtoms(connectionAtomRuntime);

export const coordinatorQueuesGlobal = createCoordinatorQueuesGlobalAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  connectionStateAtom: environmentCatalog.stateAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
  globalSnapshotAtom: coordinatorQueuesEnvironment.globalSnapshotAtom,
});

export interface CoordinatorQueuesRuntimeValue {
  readonly environment: ReturnType<typeof createCoordinatorQueuesEnvironmentAtoms>;
  readonly global: typeof coordinatorQueuesGlobal;
}

export const CoordinatorQueuesRuntimeContext = createContext<CoordinatorQueuesRuntimeValue>({
  environment: coordinatorQueuesEnvironment,
  global: coordinatorQueuesGlobal,
});
