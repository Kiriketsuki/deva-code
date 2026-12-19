import {
  type EnvironmentId,
  MEMORY_WS_METHODS,
  type MemoryFactLinkInput,
  type MemoryFactRetireInput,
  type MemoryFactUnlinkInput,
  type MemoryFactUpsertInput,
  type MemoryGitSyncInput,
  type MemoryGraphGetInput,
  type MemoryGuardedRpcTag,
  type MemoryProblemMergeInput,
  type MemorySimObserveInput,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import type * as EnvironmentSupervisor from "../connection/supervisor.ts";
import {
  createSampleMemoryGraphSnapshot,
  fetchMemoryGraph,
  linkMemoryFacts,
  MemoryGraphError,
  mergeMemoryProblems,
  observeMemoryAttempt,
  resetFallbackMemoryGraph,
  retireMemoryFact,
  seedFallbackMemoryGraph,
  syncMemoryGit,
  unlinkMemoryFacts,
  upsertMemoryFact,
  withMemoryPermissionGuard,
} from "../rpc/memoryClient.ts";
import { createCommandPermissions } from "./commandPermissions.ts";
import {
  type AtomCommandScheduler,
  createAtomCommandScheduler,
  createEnvironmentCommand,
  createEnvironmentQueryAtomFamily,
} from "./runtime.ts";

export {
  createMemoryLayoutState,
  cullMemoryLayoutViewport,
  pinMemoryLayoutNode,
  reheatMemoryLayout,
  releaseMemoryLayoutNode,
  runMemoryLayoutToConvergence,
  stepMemoryLayout,
  type MemoryCulledViewport,
  type MemoryLayoutNode,
  type MemoryLayoutOptions,
  type MemoryLayoutState,
  type MemoryViewportRect,
} from "./memoryGraphLayout.ts";

export {
  buildMemoryGraphViewModel,
  getMemoryNodeNeighborhood,
  isMemoryFactRetired,
  memoryAttemptLabel,
  memoryAttemptState,
  memoryFactLabel,
  memoryProblemLabel,
  memoryWriteScope,
  type MemoryGraphEdge,
  type MemoryGraphEdgeKind,
  type MemoryGraphFilter,
  type MemoryGraphLayer,
  type MemoryGraphNode,
  type MemoryGraphNodeKind,
  type MemoryGraphStats,
  type MemoryGraphViewModel,
  type MemoryNeighborhood,
} from "./memoryGraphViewModel.ts";

export {
  createSampleMemoryGraphSnapshot,
  MemoryGraphError,
  resetFallbackMemoryGraph,
  seedFallbackMemoryGraph,
};

export interface MemoryGraphQueryTarget {
  readonly environmentId: EnvironmentId;
  readonly input: MemoryGraphGetInput;
}

export interface LoadSampleMemoryGraphInput {
  readonly account?: string;
  readonly repo?: string;
}

function createGuardedMemoryCommand<R, ER, Input, Output, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, ER>,
  options: {
    readonly label: string;
    readonly method: MemoryGuardedRpcTag;
    readonly scheduler: AtomCommandScheduler;
    readonly execute: (
      input: Input,
    ) => Effect.Effect<Output, E, EnvironmentSupervisor.EnvironmentSupervisor>;
    readonly onSuccess: (
      environmentId: EnvironmentId,
      registry: AtomRegistry.AtomRegistry,
    ) => Effect.Effect<void>;
  },
) {
  const permissions = createCommandPermissions(runtime, options.method);
  const command = createEnvironmentCommand(runtime, {
    label: options.label,
    scheduler: options.scheduler,
    concurrency: {
      mode: "serial",
      key: ({ environmentId }: { readonly environmentId: EnvironmentId; readonly input: Input }) =>
        environmentId,
    },
    execute: (input: Input, registry, environmentId) =>
      permissions.authorize(registry, environmentId, input).pipe(
        Effect.andThen(() => options.execute(input)),
        withMemoryPermissionGuard((id, method, payload) =>
          createCommandPermissions(runtime, method).authorize(registry, id, payload),
        ),
        Effect.tap(() => options.onSuccess(environmentId, registry)),
      ),
  });
  return {
    ...command,
    requiredScopes: permissions.requiredScopes,
    permissionAtom: permissions.permissionAtom,
  };
}

export function createMemoryGraphState<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const revisionAtom = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.withLabel(`environment-data:memory:revision:${environmentId}`)),
  );
  const bumpRevision = (environmentId: EnvironmentId, registry: AtomRegistry.AtomRegistry) =>
    Effect.sync(() => {
      const atom = revisionAtom(environmentId);
      registry.set(atom, registry.get(atom) + 1);
    });

  const graph = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:memory:graph",
    staleTimeMs: 30_000,
    refreshTrigger: ({ environmentId }) => revisionAtom(environmentId),
    execute: (input: MemoryGraphGetInput) => fetchMemoryGraph(input),
  });

  return {
    graph,
    refreshGraph: (registry: AtomRegistry.AtomRegistry, target: MemoryGraphQueryTarget) => {
      registry.refresh(graph(target));
    },
    upsertFact: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:fact-upsert",
      method: MEMORY_WS_METHODS.factUpsert,
      scheduler,
      execute: (input: MemoryFactUpsertInput) => upsertMemoryFact(input),
      onSuccess: bumpRevision,
    }),
    retireFact: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:fact-retire",
      method: MEMORY_WS_METHODS.factRetire,
      scheduler,
      execute: (input: MemoryFactRetireInput) => retireMemoryFact(input),
      onSuccess: bumpRevision,
    }),
    linkFacts: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:fact-link",
      method: MEMORY_WS_METHODS.factLink,
      scheduler,
      execute: (input: MemoryFactLinkInput) => linkMemoryFacts(input),
      onSuccess: bumpRevision,
    }),
    unlinkFacts: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:fact-unlink",
      method: MEMORY_WS_METHODS.factUnlink,
      scheduler,
      execute: (input: MemoryFactUnlinkInput) => unlinkMemoryFacts(input),
      onSuccess: bumpRevision,
    }),
    observeAttempt: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:sim-observe",
      method: MEMORY_WS_METHODS.simObserve,
      scheduler,
      execute: (input: MemorySimObserveInput) => observeMemoryAttempt(input),
      onSuccess: bumpRevision,
    }),
    mergeProblems: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:problem-merge",
      method: MEMORY_WS_METHODS.problemMerge,
      scheduler,
      execute: (input: MemoryProblemMergeInput) => mergeMemoryProblems(input),
      onSuccess: bumpRevision,
    }),
    syncGit: createGuardedMemoryCommand(runtime, {
      label: "environment-data:memory:git-sync",
      method: MEMORY_WS_METHODS.gitSync,
      scheduler,
      execute: (input: MemoryGitSyncInput) => syncMemoryGit(input),
      onSuccess: bumpRevision,
    }),
    loadSampleGraph: createEnvironmentCommand(runtime, {
      label: "environment-data:memory:load-sample",
      scheduler,
      concurrency: {
        mode: "serial",
        key: ({
          environmentId,
        }: {
          readonly environmentId: EnvironmentId;
          readonly input: LoadSampleMemoryGraphInput;
        }) => environmentId,
      },
      execute: (input: LoadSampleMemoryGraphInput, registry, environmentId) =>
        Effect.sync(() =>
          seedFallbackMemoryGraph(environmentId, createSampleMemoryGraphSnapshot(input)),
        ).pipe(Effect.tap(() => bumpRevision(environmentId, registry))),
    }),
  };
}
