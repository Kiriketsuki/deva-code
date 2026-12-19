import {
  summarizeThreadConstitution,
  ThreadConstitutionRevisionConflictError,
  WS_METHODS,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadConstitution,
  type ThreadConstitutionSummary,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Atom, type AtomRegistry } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { scopedThreadKey, scopeThreadRef } from "../environment/index.ts";
import { createAtomCommandScheduler, createEnvironmentRpcCommand } from "./runtime.ts";

const CACHE_IDLE_TTL_MS = 5 * 60_000;

export const isThreadConstitutionRevisionConflictError = Schema.is(
  ThreadConstitutionRevisionConflictError,
);

/**
 * Picks the fresher constitution summary between the local cached document (which updates
 * immediately on save) and the shell summary (which updates from server/MCP edits).
 */
export function resolveThreadConstitutionSummary(
  cached: ThreadConstitution | null | undefined,
  shellSummary: ThreadConstitutionSummary | null | undefined,
): ThreadConstitutionSummary | null {
  if (cached == null) return shellSummary ?? null;
  if (shellSummary == null || cached.revision >= shellSummary.revision) {
    return summarizeThreadConstitution(cached);
  }
  return shellSummary;
}

export function createThreadConstitutionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const commandScheduler = createAtomCommandScheduler();
  const cachedByKey = Atom.family((key: string) =>
    Atom.make<ThreadConstitution | null>(null).pipe(
      Atom.setIdleTTL(CACHE_IDLE_TTL_MS),
      Atom.withLabel(`thread-constitution:cached:${key}`),
    ),
  );

  const cachedAtom = (ref: ScopedThreadRef) => cachedByKey(scopedThreadKey(ref));

  const commitCached = (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    next: ThreadConstitution,
    authoritative: boolean,
  ) => {
    const atom = cachedAtom(scopeThreadRef(environmentId, next.threadId));
    const current = registry.get(atom);
    if (
      !authoritative &&
      current !== null &&
      (next.revision < current.revision ||
        (next.revision === current.revision && next.updatedAt < current.updatedAt))
    ) {
      return;
    }
    registry.set(atom, next);
  };

  return {
    cachedAtom,
    get: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:thread-constitution:get",
      tag: WS_METHODS.threadConstitutionGet,
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}`,
      },
      onSuccess: (target, registry, result) =>
        Effect.sync(() => commitCached(registry, target.environmentId, result.constitution, false)),
    }),
    update: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:thread-constitution:update",
      tag: WS_METHODS.threadConstitutionUpdate,
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}`,
      },
      onSuccess: (target, registry, result) =>
        Effect.sync(() => commitCached(registry, target.environmentId, result.constitution, true)),
    }),
    syncDefault: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:thread-constitution:sync-default",
      tag: WS_METHODS.threadConstitutionSyncDefault,
      scheduler: commandScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}`,
      },
      onSuccess: (target, registry, result) =>
        Effect.sync(() => commitCached(registry, target.environmentId, result.constitution, true)),
    }),
  };
}
