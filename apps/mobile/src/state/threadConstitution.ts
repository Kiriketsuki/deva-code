import { createThreadConstitutionEnvironmentAtoms } from "@deva/client-runtime/state/thread-constitution";

import { connectionAtomRuntime } from "../connection/runtime";

export const threadConstitutionEnvironment =
  createThreadConstitutionEnvironmentAtoms(connectionAtomRuntime);
