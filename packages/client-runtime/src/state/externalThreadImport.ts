import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

/**
 * Environment-scoped queries and commands for importing threads from a local T3 Code
 * SQLite database or pulling threads from a linked peer machine.
 */
export function createExternalThreadImportEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    localT3Scan: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:external-import:local-t3:scan",
      tag: WS_METHODS.externalImportLocalT3Scan,
      staleTimeMs: 15_000,
    }),
    localT3ListThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:external-import:local-t3:list-threads",
      tag: WS_METHODS.externalImportLocalT3ListThreads,
      staleTimeMs: 10_000,
    }),
    localT3Import: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:external-import:local-t3:import",
      tag: WS_METHODS.externalImportLocalT3Import,
    }),
    peerListProjects: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:external-import:peer:list-projects",
      tag: WS_METHODS.externalImportPeerListProjects,
      staleTimeMs: 15_000,
    }),
    peerListThreads: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:external-import:peer:list-threads",
      tag: WS_METHODS.externalImportPeerListThreads,
      staleTimeMs: 10_000,
    }),
    peerImport: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:external-import:peer:import",
      tag: WS_METHODS.externalImportPeerImport,
    }),
  };
}
