import { createThreadGovernanceEnvironmentAtoms } from "@deva/client-runtime/state/thread-governance";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadGovernanceEnvironment =
  createThreadGovernanceEnvironmentAtoms(connectionAtomRuntime);
