import {
  summarizeThreadConstitution,
  ThreadConstitutionRevisionConflictError,
  WS_METHODS,
  type EnvironmentId,
  type GovernanceRoleId,
  type OwnerScope,
  type StandingAuthority,
  type StakeholderEdge,
  type ThreadConstitutionInput,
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

export const THREAD_DOC_FILENAME = "THREAD.md";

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

export function shouldFetchThreadConstitution(
  cached: ThreadConstitution | null | undefined,
  summary: ThreadConstitutionSummary | null | undefined,
) {
  return (
    summary != null &&
    (summary.hasThreadDoc ||
      summary.threadRole !== "none" ||
      summary.customRoleId !== undefined ||
      summary.revision > 0) &&
    (cached == null || summary.revision > cached.revision)
  );
}

export function derivePersistentPromptPreview({
  cached,
  summary,
  maxLines = 3,
  maxChars = 180,
}: {
  cached: ThreadConstitution | null | undefined;
  summary: ThreadConstitutionSummary | null | undefined;
  maxLines?: number;
  maxChars?: number;
}) {
  const current = resolveThreadConstitutionSummary(cached, summary);
  const needsHydration = shouldFetchThreadConstitution(cached, summary);
  const role = current?.threadRole ?? "none";
  const customRoleId = current?.customRoleId;
  const customRoleName =
    customRoleId === summary?.customRoleId ? summary?.customRoleName : undefined;
  const hasRole = role !== "none" || customRoleId !== undefined;
  const hasDoc = current?.hasThreadDoc === true;
  // Do not pair a new role with the previous revision's prompt.
  const doc = needsHydration ? "" : (cached?.threadDoc ?? "");
  const snapshot = needsHydration ? "" : (cached?.promptSnapshot ?? "");
  const hasPromptSnapshot = snapshot.trim().length > 0;
  const source = doc.trim() ? "threadDoc" : hasPromptSnapshot ? "promptSnapshot" : "none";
  const fullText = source === "threadDoc" ? doc : hasPromptSnapshot ? snapshot : "";
  const lines = fullText
    .trim()
    .replace(/\r\n?/g, "\n")
    .replace(/\n(?:[ \t]*\n)+/g, "\n")
    .split("\n");
  const compact = lines.slice(0, maxLines).join("\n");
  const chars = Array.from(compact);
  const isTruncated = lines.length > maxLines || chars.length > maxChars;
  const previewText = isTruncated ? chars.slice(0, maxChars).join("").trimEnd() + "…" : compact;
  return {
    hasRole,
    hasDoc,
    hasPromptSnapshot,
    isConfigured: hasRole || hasDoc || hasPromptSnapshot,
    source,
    fullText,
    previewText,
    isTruncated,
    revision: current?.revision ?? 0,
    role,
    customRoleId,
    customRoleName,
    needsHydration,
  } as const;
}

export interface ConstitutionDraft {
  readonly standingAuthority: StandingAuthority;
  readonly threadRole: GovernanceRoleId;
  readonly customRoleId: string | undefined;
  readonly ownerScope: OwnerScope | null;
  readonly stakeholders: ReadonlyArray<StakeholderEdge>;
  readonly promptSnapshot: string;
  readonly threadDoc: string;
}

export function constitutionDraftFrom(constitution: ThreadConstitution | null): ConstitutionDraft {
  return {
    standingAuthority: constitution?.standingAuthority ?? "ask-first",
    threadRole: constitution?.threadRole ?? "none",
    customRoleId: constitution?.customRoleId,
    ownerScope: constitution?.ownerScope ?? null,
    stakeholders: constitution?.stakeholders ?? [],
    promptSnapshot: constitution?.promptSnapshot ?? "",
    threadDoc: constitution?.threadDoc ?? "",
  };
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

export function isRoleSelectionChanged(base: ConstitutionDraft, draft: ConstitutionDraft): boolean {
  return draft.threadRole !== base.threadRole || draft.customRoleId !== base.customRoleId;
}

/**
 * Sends only the fields that changed. A role change never sends the prompt snapshot: the server
 * then takes the new role's prompt source and its hash. A sent snapshot would keep the old text.
 */
export function buildConstitutionPatch(
  base: ConstitutionDraft,
  draft: ConstitutionDraft,
): ThreadConstitutionInput {
  const roleChanged = isRoleSelectionChanged(base, draft);
  return {
    ...(draft.standingAuthority === base.standingAuthority
      ? {}
      : { standingAuthority: draft.standingAuthority }),
    ...(roleChanged
      ? { threadRole: draft.threadRole, customRoleId: draft.customRoleId ?? null }
      : {}),
    ...(!roleChanged && draft.promptSnapshot !== base.promptSnapshot
      ? { promptSnapshot: draft.promptSnapshot }
      : {}),
    ...(sameJson(draft.ownerScope, base.ownerScope) ? {} : { ownerScope: draft.ownerScope }),
    ...(sameJson(draft.stakeholders, base.stakeholders)
      ? {}
      : { stakeholders: draft.stakeholders }),
    ...(draft.threadDoc === base.threadDoc ? {} : { threadDoc: draft.threadDoc }),
  };
}

export function isConstitutionDraftDirty(
  base: ConstitutionDraft,
  draft: ConstitutionDraft,
): boolean {
  return Object.keys(buildConstitutionPatch(base, draft)).length > 0;
}

export function answererAction(summary: ThreadConstitutionSummary | null | undefined) {
  if (summary?.threadRole === "owner" || summary?.threadRole === "orch") return "ask";
  if (summary?.threadRole === "answerer" && summary.pairedOwnerThreadId) return "handoff";
  return undefined;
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
    answerer: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:thread-answerer",
      tag: WS_METHODS.threadAnswerer,
      scheduler: commandScheduler,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => `${environmentId}:${input.threadId}:${input.action}`,
      },
    }),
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
