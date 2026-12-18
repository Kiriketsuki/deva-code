import {
  estimateReseedSessionTokens,
  HANDHELD_COMPACTION_CHECKLIST_CATEGORIES,
  type EnvironmentId,
  type HandheldCompactionChecklistCategory,
  type HandheldCompactionChecklistItem,
  type HandheldCompactionSession,
  type ThreadId,
  WS_METHODS,
} from "@deva/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export interface HandheldCompactionCategoryGroup {
  readonly category: HandheldCompactionChecklistCategory;
  readonly items: ReadonlyArray<HandheldCompactionChecklistItem>;
  readonly checkedCount: number;
  readonly totalCount: number;
}

export interface HandheldCompactionSavingsEstimate {
  readonly currentTokens: number;
  readonly estimatedReseedTokens: number;
  readonly savedTokens: number;
  readonly savedPercent: number;
  readonly reseedRatio: number;
}

const sameThreadSingleFlight = {
  mode: "singleFlight" as const,
  key: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId };
  }) => JSON.stringify([target.environmentId, target.input.threadId]),
};

const sameThreadSerial = {
  mode: "serial" as const,
  key: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId };
  }) => JSON.stringify([target.environmentId, target.input.threadId]),
};

/** Handheld pre-compaction & guided reseed RPC atoms for an environment runtime. */
export function createHandheldCompactionEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    get: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:handheld-compaction:get",
      tag: WS_METHODS.handheldCompactionGet,
      idleTtlMs: 0,
    }),
    session: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:handheld-compaction:session",
      tag: WS_METHODS.handheldCompactionSubscribe,
      idleTtlMs: 0,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:handheld-compaction:start",
      tag: WS_METHODS.handheldCompactionStart,
      concurrency: sameThreadSingleFlight,
    }),
    retryExtract: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:handheld-compaction:retry-extract",
      tag: WS_METHODS.handheldCompactionRetryExtract,
      concurrency: sameThreadSingleFlight,
    }),
    mutate: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:handheld-compaction:mutate",
      tag: WS_METHODS.handheldCompactionMutate,
      concurrency: sameThreadSerial,
    }),
    confirmReseed: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:handheld-compaction:confirm-reseed",
      tag: WS_METHODS.handheldCompactionConfirmReseed,
      concurrency: sameThreadSingleFlight,
    }),
    cancel: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:handheld-compaction:cancel",
      tag: WS_METHODS.handheldCompactionCancel,
      concurrency: sameThreadSingleFlight,
    }),
  };
}

export function isPausedForCompaction(
  session: HandheldCompactionSession | null | undefined,
): session is HandheldCompactionSession & { readonly status: "paused_for_compaction" } {
  return session?.status === "paused_for_compaction";
}

export function isHandheldCompactionActive(
  session: HandheldCompactionSession | null | undefined,
): session is HandheldCompactionSession {
  return session != null;
}

/** Plain composer sends are blocked while the user curates a pause or the reseed run starts. */
export function handheldCompactionClosesComposer(
  session: HandheldCompactionSession | null | undefined,
): boolean {
  return session?.status === "paused_for_compaction" || session?.status === "reseeding";
}

export function countSelectedChecklistItems(
  items: ReadonlyArray<Pick<HandheldCompactionChecklistItem, "checked">>,
): number {
  let count = 0;
  for (const item of items) {
    if (item.checked) count += 1;
  }
  return count;
}

export function groupChecklistItemsByCategory(
  items: ReadonlyArray<HandheldCompactionChecklistItem>,
): ReadonlyArray<HandheldCompactionCategoryGroup> {
  const buckets = new Map<
    HandheldCompactionChecklistCategory,
    Array<HandheldCompactionChecklistItem>
  >(HANDHELD_COMPACTION_CHECKLIST_CATEGORIES.map((category) => [category, []]));
  for (const item of items) {
    buckets.get(item.category)?.push(item);
  }
  return HANDHELD_COMPACTION_CHECKLIST_CATEGORIES.map((category) => {
    const groupItems = buckets.get(category) ?? [];
    return {
      category,
      items: groupItems,
      checkedCount: countSelectedChecklistItems(groupItems),
      totalCount: groupItems.length,
    };
  });
}

export function estimatePostReseedSavings(
  session: Pick<
    HandheldCompactionSession,
    "usage" | "items" | "sections" | "userNotes" | "estimatedReseedTokens"
  >,
): HandheldCompactionSavingsEstimate {
  const currentTokens = Math.max(0, session.usage.usedTokens);
  const estimatedReseedTokens = Math.max(
    0,
    estimateReseedSessionTokens(session.items, session.sections, session.userNotes),
  );
  const savedTokens = Math.max(0, currentTokens - estimatedReseedTokens);
  const savedPercent =
    currentTokens > 0
      ? Math.max(0, Math.min(100, Math.round((savedTokens / currentTokens) * 100)))
      : 0;
  const reseedRatio =
    currentTokens > 0 ? Math.max(0, Math.min(1, estimatedReseedTokens / currentTokens)) : 0;
  return {
    currentTokens,
    estimatedReseedTokens,
    savedTokens,
    savedPercent,
    reseedRatio,
  };
}
