import { createExternalThreadImportEnvironmentAtoms } from "@deva/client-runtime/state/externalThreadImport";

import { connectionAtomRuntime } from "../connection/runtime";

export const externalThreadImportEnvironment =
  createExternalThreadImportEnvironmentAtoms(connectionAtomRuntime);
