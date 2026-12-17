import { createExternalThreadImportEnvironmentAtoms } from "@t3tools/client-runtime/state/externalThreadImport";

import { connectionAtomRuntime } from "../connection/runtime";

export const externalThreadImportEnvironment =
  createExternalThreadImportEnvironmentAtoms(connectionAtomRuntime);
