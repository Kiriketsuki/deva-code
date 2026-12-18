import { createCoordinatorQueuesEnvironmentAtoms } from "@deva/client-runtime/state/coordinator-queues";

import { connectionAtomRuntime } from "../connection/runtime";

export const coordinatorQueuesEnvironment =
  createCoordinatorQueuesEnvironmentAtoms(connectionAtomRuntime);
