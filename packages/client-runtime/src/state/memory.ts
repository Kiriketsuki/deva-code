import { type EnvironmentId, type SirkeLoop, WS_METHODS } from "@deva/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { request } from "../rpc/client.ts";
import {
  createEnvironmentQueryAtomFamily,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "./runtime.ts";

const INACTIVE_SIRKE_STATUSES = new Set(["closed", "pruned", "parked"]);

function normalizeRepoToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\.git$/u, "");
}

function repoMatches(loopRepo: string, candidateRepo: string | null | undefined): boolean {
  if (!candidateRepo) return false;
  const normalizedLoop = normalizeRepoToken(loopRepo);
  const normalizedCandidate = normalizeRepoToken(candidateRepo);
  if (normalizedLoop.length === 0 || normalizedCandidate.length === 0) return false;
  if (normalizedLoop === normalizedCandidate) return true;
  const loopLeaf = normalizedLoop.split("/").at(-1);
  const candidateLeaf = normalizedCandidate.split("/").at(-1);
  return Boolean(loopLeaf && candidateLeaf && loopLeaf === candidateLeaf);
}

function slugMatches(slug: string, candidates: ReadonlyArray<string | null | undefined>): boolean {
  const normalizedSlug = slug.trim().toLowerCase();
  if (normalizedSlug.length === 0) return false;
  return candidates.some((candidate) => {
    const normalized = candidate?.trim().toLowerCase();
    return Boolean(normalized && normalized.includes(normalizedSlug));
  });
}

function compareLoopsByPriority(left: SirkeLoop, right: SirkeLoop): number {
  const leftSettled = left.winnerRecordId !== null || left.status === "go" ? 1 : 0;
  const rightSettled = right.winnerRecordId !== null || right.status === "go" ? 1 : 0;
  if (leftSettled !== rightSettled) return leftSettled - rightSettled;
  return right.updated.localeCompare(left.updated);
}

/**
 * Picks the most relevant active Sirke loop for a chat thread, preferring direct thread links
 * (loop or spoke `threadId`) before falling back to repo or slug matches.
 */
export function pickActiveSirkeLoopForThread(
  loops: ReadonlyArray<SirkeLoop>,
  context: {
    readonly threadId: string;
    readonly repoName?: string | null | undefined;
    readonly branch?: string | null | undefined;
    readonly threadTitle?: string | null | undefined;
  },
): SirkeLoop | null {
  const active = loops.filter((loop) => !INACTIVE_SIRKE_STATUSES.has(loop.status));
  if (active.length === 0) return null;

  const directMatches = active
    .filter(
      (loop) =>
        loop.threadId === context.threadId ||
        loop.spokes.some((spoke) => spoke.threadId === context.threadId),
    )
    .sort(compareLoopsByPriority);
  if (directMatches[0] !== undefined) return directMatches[0];

  const fallbackMatches = active
    .filter(
      (loop) =>
        repoMatches(loop.repo, context.repoName) ||
        slugMatches(loop.slug, [context.branch, context.threadTitle]),
    )
    .sort(compareLoopsByPriority);
  return fallbackMatches[0] ?? null;
}

export function createMemoryEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const memoryGitStatus = createEnvironmentQueryAtomFamily(runtime, {
    label: "environment-data:memory:git-status",
    staleTimeMs: 15_000,
    execute: (_input: Record<string, never>) => request(WS_METHODS.memoryGitStatus, undefined),
  });

  const memoryGraphGet = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:memory:graph-get",
    tag: WS_METHODS.memoryGraphGet,
    staleTimeMs: 15_000,
  });

  const memorySirkeList = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:memory:sirke-list",
    tag: WS_METHODS.memorySirkeList,
    staleTimeMs: 10_000,
    refreshIntervalMs: 15_000,
  });

  const memorySirkeGet = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:memory:sirke-get",
    tag: WS_METHODS.memorySirkeGet,
    staleTimeMs: 10_000,
  });

  const refreshGitStatus = (
    registry: Parameters<typeof memoryGitStatus>[0] extends never
      ? never
      : { readonly refresh: (atom: ReturnType<typeof memoryGitStatus>) => void },
    environmentId: EnvironmentId,
  ) =>
    Effect.sync(() => {
      registry.refresh(memoryGitStatus({ environmentId, input: {} }));
    });

  return {
    memoryGraphGet,
    memoryGitStatus,
    memoryGitSync: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:git-sync",
      tag: WS_METHODS.memoryGitSync,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId }) => environmentId,
      },
      onSuccess: ({ environmentId }, registry) => refreshGitStatus(registry, environmentId),
    }),
    memoryFactUpsert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:fact-upsert",
      tag: WS_METHODS.memoryFactUpsert,
    }),
    memoryFactRetire: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:fact-retire",
      tag: WS_METHODS.memoryFactRetire,
    }),
    memoryFactLink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:fact-link",
      tag: WS_METHODS.memoryFactLink,
    }),
    memoryFactUnlink: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:fact-unlink",
      tag: WS_METHODS.memoryFactUnlink,
    }),
    memorySimCite: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sim-cite",
      tag: WS_METHODS.memorySimCite,
    }),
    memorySimPredict: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sim-predict",
      tag: WS_METHODS.memorySimPredict,
    }),
    memorySimObserve: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sim-observe",
      tag: WS_METHODS.memorySimObserve,
    }),
    memoryProblemMerge: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:problem-merge",
      tag: WS_METHODS.memoryProblemMerge,
    }),
    memorySirkeList,
    memorySirkeGet,
    memorySirkeOpen: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-open",
      tag: WS_METHODS.memorySirkeOpen,
    }),
    memorySirkeVerdict: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-verdict",
      tag: WS_METHODS.memorySirkeVerdict,
    }),
    memorySirkeSpoke: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-spoke",
      tag: WS_METHODS.memorySirkeSpoke,
    }),
    memorySirkeCompare: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-compare",
      tag: WS_METHODS.memorySirkeCompare,
    }),
    memorySirkeDecide: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-decide",
      tag: WS_METHODS.memorySirkeDecide,
    }),
    memorySirkeEscalate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:memory:sirke-escalate",
      tag: WS_METHODS.memorySirkeEscalate,
    }),
  };
}
