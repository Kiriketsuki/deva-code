import { createHierarchyEnvironmentAtoms } from "@deva/client-runtime/state/hierarchy";
import { connectionAtomRuntime } from "../connection/runtime";

export const hierarchyEnvironment = createHierarchyEnvironmentAtoms(connectionAtomRuntime);
