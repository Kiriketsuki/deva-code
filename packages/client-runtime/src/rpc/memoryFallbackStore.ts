import {
  isKiokuSelfJudge,
  type EnvironmentId,
  type KiokuAttempt,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuGitSyncStatus,
  type KiokuMemoryGraphSnapshot,
  type MemoryGraphProblem,
  type KiokuSirkeLoop,
  type KiokuSirkeRecord,
  type MemoryFactLinkInput,
  type MemoryFactRetireInput,
  type MemoryFactUnlinkInput,
  type MemoryFactUpsertInput,
  type MemoryGraphGetInput,
  type MemoryProblemMergeInput,
  type MemorySimObserveInput,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";

import { translatableMessage } from "../errors/translatable.ts";
import type {
  MemoryFactLinkWriteResult,
  MemoryFactUnlinkWriteResult,
  MemoryFactWriteResult,
  MemoryGitSyncWriteResult,
  MemoryMergeWriteResult,
  MemoryObserveWriteResult,
} from "./memoryWriteResults.ts";
import { MemoryGraphError } from "./memoryGraphError.ts";
import { FALLBACK_GIT_SYNC } from "./memorySampleGraph.ts";

/**
 * In-memory stand-in for a server without `memory.*` RPCs. Each write mirrors the kioku fold:
 * only explicit reactivation clears `retired`, and an observe needs a pending attempt.
 */

interface FallbackMemoryStoreEntry {
  snapshot: KiokuMemoryGraphSnapshot;
  nextFactSequence: number;
}

const fallbackStores = new Map<EnvironmentId, FallbackMemoryStoreEntry>();

const isFactRetired = (fact: KiokuFact) => fact.retired !== null;

const cloneFact = (fact: KiokuFact): KiokuFact => ({ ...fact });
const cloneProblem = (problem: MemoryGraphProblem): MemoryGraphProblem => ({
  ...problem,
  aliases: [...problem.aliases],
});
const cloneAttempt = (attempt: KiokuAttempt): KiokuAttempt => ({
  ...attempt,
  files: [...attempt.files],
  predicted: [...attempt.predicted],
  observation:
    attempt.observation === null
      ? null
      : {
          ...attempt.observation,
          fixed: [...attempt.observation.fixed],
          missed: [...attempt.observation.missed],
        },
});
const cloneFactLink = (link: KiokuFactLink): KiokuFactLink => ({ ...link });
const cloneSirkeLoop = (loop: KiokuSirkeLoop): KiokuSirkeLoop => ({ ...loop });
const cloneSirkeRecord = (record: KiokuSirkeRecord): KiokuSirkeRecord => ({
  ...record,
  findings: [...record.findings],
  evidence: [...record.evidence],
  scores: record.scores === null ? null : { ...record.scores },
});

function cloneSnapshot(snapshot: KiokuMemoryGraphSnapshot): KiokuMemoryGraphSnapshot {
  return {
    ...snapshot,
    scope: { ...snapshot.scope },
    facts: snapshot.facts.map(cloneFact),
    problems: snapshot.problems.map(cloneProblem),
    attempts: snapshot.attempts.map(cloneAttempt),
    factLinks: snapshot.factLinks.map(cloneFactLink),
    sirkeLoops: snapshot.sirkeLoops.map(cloneSirkeLoop),
    sirkeRecords: snapshot.sirkeRecords.map(cloneSirkeRecord),
    ...(snapshot.gitSync === undefined ? {} : { gitSync: { ...snapshot.gitSync } }),
  };
}

function nextSequenceFromFacts(facts: ReadonlyArray<KiokuFact>): number {
  let maxSeq = 0;
  for (const fact of facts) {
    const match = /-(\d+)$/.exec(fact.id);
    if (match !== null) maxSeq = Math.max(maxSeq, Number.parseInt(match[1]!, 10));
  }
  return maxSeq + 1;
}

function emptyFallbackSnapshot(): KiokuMemoryGraphSnapshot {
  return {
    schemaVersion: 1,
    scope: { account: null, repo: null, allScopes: true },
    facts: [],
    problems: [],
    attempts: [],
    factLinks: [],
    sirkeLoops: [],
    sirkeRecords: [],
    gitSync: { ...FALLBACK_GIT_SYNC },
    source: "fallback",
  };
}

function entryFor(environmentId: EnvironmentId): FallbackMemoryStoreEntry {
  const existing = fallbackStores.get(environmentId);
  if (existing !== undefined) return existing;
  const created = { snapshot: emptyFallbackSnapshot(), nextFactSequence: 1 };
  fallbackStores.set(environmentId, created);
  return created;
}

function markDirty(snapshot: KiokuMemoryGraphSnapshot): KiokuGitSyncStatus {
  const current = snapshot.gitSync ?? FALLBACK_GIT_SYNC;
  return current.configured ? { ...current, dirtyCount: current.dirtyCount + 1 } : { ...current };
}

const linkKey = (fromId: string, toId: string, edgeType: string) =>
  `${fromId}\u0000${toId}\u0000${edgeType}`;

export function seedFallbackMemoryGraph(
  environmentId: EnvironmentId,
  snapshot: KiokuMemoryGraphSnapshot,
): KiokuMemoryGraphSnapshot {
  const cloned = cloneSnapshot({
    ...snapshot,
    source: snapshot.source ?? "fallback",
    gitSync: snapshot.gitSync ?? { ...FALLBACK_GIT_SYNC },
  });
  fallbackStores.set(environmentId, {
    snapshot: cloned,
    nextFactSequence: nextSequenceFromFacts(cloned.facts),
  });
  return cloneSnapshot(cloned);
}

export function resetFallbackMemoryGraph(environmentId: EnvironmentId): void {
  fallbackStores.delete(environmentId);
}

const currentIsoTimestamp = Effect.fn("MemoryFallback.currentIsoTimestamp")(function* () {
  const millis = yield* Clock.currentTimeMillis;
  return DateTime.formatIso(DateTime.makeUnsafe(millis));
});

export function readFallbackMemoryGraph(
  environmentId: EnvironmentId,
  input: MemoryGraphGetInput,
): KiokuMemoryGraphSnapshot {
  const { snapshot } = entryFor(environmentId);
  const allScopes = input.allScopes ?? true;
  const accountFilter = allScopes ? "" : (input.account?.trim() ?? "");
  const repoFilter = allScopes ? "" : (input.repo?.trim() ?? "");
  const includeRetired = input.includeRetired ?? true;

  const matchesScope = (item: { readonly account: string; readonly repo: string }) =>
    (accountFilter === "" || item.account === accountFilter) &&
    (repoFilter === "" || item.repo === repoFilter);

  const facts = snapshot.facts
    .filter((fact) => matchesScope(fact) && (includeRetired || !isFactRetired(fact)))
    .map(cloneFact);
  const problems = snapshot.problems.filter(matchesScope).map(cloneProblem);
  const problemIds = new Set(problems.map((problem) => problem.id));
  const attempts = snapshot.attempts
    .filter((attempt) => allScopes || problemIds.has(attempt.problem))
    .map(cloneAttempt);
  const sirkeLoops = snapshot.sirkeLoops
    .filter(
      (loop) => matchesScope(loop) || (loop.problemId !== null && problemIds.has(loop.problemId)),
    )
    .map(cloneSirkeLoop);
  const loopIds = new Set(sirkeLoops.map((loop) => loop.id));
  const sirkeRecords = snapshot.sirkeRecords
    .filter((record) => loopIds.has(record.sirkeId))
    .map(cloneSirkeRecord);
  const endpoints = new Set<string>([...facts, ...problems].map((node) => node.id));
  const factLinks = snapshot.factLinks
    .filter(
      (link) =>
        endpoints.has(link.fromId) && endpoints.has(link.toId) && (allScopes || matchesScope(link)),
    )
    .map(cloneFactLink);

  return {
    schemaVersion: 1,
    scope: {
      account: input.account ?? snapshot.scope.account,
      repo: input.repo ?? snapshot.scope.repo,
      allScopes,
    },
    facts,
    problems,
    attempts,
    factLinks,
    sirkeLoops,
    sirkeRecords,
    gitSync: { ...(snapshot.gitSync ?? FALLBACK_GIT_SYNC) },
    source: "fallback",
    ...(snapshot.generatedAt === undefined ? {} : { generatedAt: snapshot.generatedAt }),
  };
}

export const upsertFallbackFact = Effect.fn("MemoryFallback.upsertFact")(function* (
  environmentId: EnvironmentId,
  input: MemoryFactUpsertInput,
): Effect.fn.Return<MemoryFactWriteResult, MemoryGraphError> {
  const entry = entryFor(environmentId);
  const now = yield* currentIsoTimestamp();
  const existing =
    input.id === undefined ? undefined : entry.snapshot.facts.find((fact) => fact.id === input.id);

  if (existing?.status === "retired" && !input.reactivate) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Restore the retired fact before you edit it.`),
    });
  }
  let id = input.id;
  if (id === undefined) {
    const used = new Set(entry.snapshot.facts.map((fact) => fact.id));
    do {
      id = `F-${String(entry.nextFactSequence).padStart(3, "0")}`;
      entry.nextFactSequence += 1;
    } while (used.has(id));
  }

  const saved: KiokuFact = {
    id,
    type: input.type,
    name: input.name.trim(),
    description: input.description ?? existing?.description ?? "",
    body: input.body,
    account: input.account ?? existing?.account ?? entry.snapshot.scope.account ?? "",
    repo: input.repo ?? existing?.repo ?? entry.snapshot.scope.repo ?? "",
    status: "active",
    retired: null,
    actor: input.actor ?? existing?.actor ?? "",
    created: existing?.created ?? now,
    updated: now,
  };
  entry.snapshot = {
    ...entry.snapshot,
    facts:
      existing === undefined
        ? [...entry.snapshot.facts, saved]
        : entry.snapshot.facts.map((fact) => (fact.id === saved.id ? saved : fact)),
    gitSync: markDirty(entry.snapshot),
  };
  return { fact: cloneFact(saved) };
});

export const retireFallbackFact = Effect.fn("MemoryFallback.retireFact")(function* (
  environmentId: EnvironmentId,
  input: MemoryFactRetireInput,
): Effect.fn.Return<MemoryFactWriteResult, MemoryGraphError> {
  const entry = entryFor(environmentId);
  const existing = entry.snapshot.facts.find((fact) => fact.id === input.id);
  if (existing === undefined) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Fact ${{ id: input.id }} was not found.`),
    });
  }
  const now = yield* currentIsoTimestamp();
  const updated: KiokuFact = {
    ...existing,
    status: "retired",
    retired: input.reason,
    updated: now,
  };
  entry.snapshot = {
    ...entry.snapshot,
    facts: entry.snapshot.facts.map((fact) => (fact.id === updated.id ? updated : fact)),
    gitSync: markDirty(entry.snapshot),
  };
  return { fact: cloneFact(updated) };
});

export const linkFallbackFacts = Effect.fn("MemoryFallback.linkFacts")(function* (
  environmentId: EnvironmentId,
  input: MemoryFactLinkInput,
): Effect.fn.Return<MemoryFactLinkWriteResult, MemoryGraphError> {
  if (input.fromId === input.toId) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Cannot link a memory node to itself.`),
    });
  }
  const entry = entryFor(environmentId);
  const endpoints = new Set<string>([
    ...entry.snapshot.facts.map((fact) => fact.id),
    ...entry.snapshot.problems.map((problem) => problem.id),
  ]);
  if (!endpoints.has(input.fromId) || !endpoints.has(input.toId)) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Both link endpoints must exist in the memory graph.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const key = linkKey(input.fromId, input.toId, input.edgeType);
  const existing = entry.snapshot.factLinks.find(
    (link) => linkKey(link.fromId, link.toId, link.edgeType) === key,
  );
  const saved: KiokuFactLink = {
    fromId: input.fromId,
    toId: input.toId,
    edgeType: input.edgeType,
    actor: input.actor ?? existing?.actor ?? "",
    note: input.note ?? existing?.note ?? "",
    weight: input.weight ?? existing?.weight ?? 1.0,
    account: input.account ?? existing?.account ?? entry.snapshot.scope.account ?? "",
    repo: input.repo ?? existing?.repo ?? entry.snapshot.scope.repo ?? "",
    created: existing?.created ?? now,
    updated: now,
  };
  entry.snapshot = {
    ...entry.snapshot,
    factLinks:
      existing === undefined
        ? [...entry.snapshot.factLinks, saved]
        : entry.snapshot.factLinks.map((link) =>
            linkKey(link.fromId, link.toId, link.edgeType) === key ? saved : link,
          ),
    gitSync: markDirty(entry.snapshot),
  };
  return { link: cloneFactLink(saved) };
});

export const unlinkFallbackFacts = (
  environmentId: EnvironmentId,
  input: MemoryFactUnlinkInput,
): Effect.Effect<MemoryFactUnlinkWriteResult, MemoryGraphError> =>
  Effect.sync(() => {
    const entry = entryFor(environmentId);
    const key = linkKey(input.fromId, input.toId, input.edgeType);
    const remaining = entry.snapshot.factLinks.filter(
      (link) => linkKey(link.fromId, link.toId, link.edgeType) !== key,
    );
    const removed = remaining.length !== entry.snapshot.factLinks.length;
    if (removed) {
      entry.snapshot = {
        ...entry.snapshot,
        factLinks: remaining,
        gitSync: markDirty(entry.snapshot),
      };
    }
    return { removed };
  });

export const observeFallbackAttempt = Effect.fn("MemoryFallback.observeAttempt")(function* (
  environmentId: EnvironmentId,
  input: MemorySimObserveInput,
): Effect.fn.Return<MemoryObserveWriteResult, MemoryGraphError> {
  const entry = entryFor(environmentId);
  const existing = entry.snapshot.attempts.find((attempt) => attempt.id === input.attempt);
  if (existing === undefined) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Attempt ${{ id: input.attempt }} was not found.`),
    });
  }
  if (existing.observation !== null || existing.backfilled === true) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Attempt ${{ id: input.attempt }} already has an observation.`),
    });
  }
  const judge = input.judge.trim();
  const evidence = input.evidence.trim();
  if (judge.length === 0 || evidence.length === 0) {
    return yield* new MemoryGraphError({
      code: "validation",
      ...translatableMessage(msg`A judge and non-empty evidence are required.`),
    });
  }
  if (isKiokuSelfJudge(existing.author, judge)) {
    return yield* new MemoryGraphError({
      code: "self_judge",
      ...translatableMessage(msg`The judge cannot be the same as the attempt author.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const updated: KiokuAttempt = {
    ...existing,
    observation: {
      judge,
      evidence,
      fixed: [...(input.fixed ?? [])],
      missed: [...(input.missed ?? [])],
      passed: input.passed,
      total: input.total,
      ts: now,
      eid: "",
    },
    status: "observed",
  };
  entry.snapshot = {
    ...entry.snapshot,
    attempts: entry.snapshot.attempts.map((attempt) =>
      attempt.id === updated.id ? updated : attempt,
    ),
    gitSync: markDirty(entry.snapshot),
  };
  return { attempt: cloneAttempt(updated) };
});

export const mergeFallbackProblems = Effect.fn("MemoryFallback.mergeProblems")(function* (
  environmentId: EnvironmentId,
  input: MemoryProblemMergeInput,
): Effect.fn.Return<MemoryMergeWriteResult, MemoryGraphError> {
  if (input.from === input.into) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Cannot merge a problem into itself.`),
    });
  }
  const entry = entryFor(environmentId);
  const source = entry.snapshot.problems.find((problem) => problem.id === input.from);
  const target = entry.snapshot.problems.find((problem) => problem.id === input.into);
  if (source === undefined || target === undefined) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Both source and target problems must exist to merge.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const updatedTarget: MemoryGraphProblem = {
    ...target,
    aliases: [...new Set([...target.aliases, source.id, ...source.aliases])].filter(
      (alias) => alias !== target.id,
    ),
    updated: now,
  };
  const repoint = <T extends { readonly [key: string]: unknown }>(item: T, field: keyof T) =>
    item[field] === source.id ? { ...item, [field]: target.id } : item;

  const dedupedLinks = new Map<string, KiokuFactLink>();
  for (const link of entry.snapshot.factLinks) {
    const fromId = link.fromId === source.id ? target.id : link.fromId;
    const toId = link.toId === source.id ? target.id : link.toId;
    const key = linkKey(fromId, toId, link.edgeType);
    if (fromId === toId || dedupedLinks.has(key)) continue;
    const moved = fromId !== link.fromId || toId !== link.toId;
    dedupedLinks.set(key, { ...link, fromId, toId, updated: moved ? now : link.updated });
  }

  entry.snapshot = {
    ...entry.snapshot,
    problems: entry.snapshot.problems
      .filter((problem) => problem.id !== source.id)
      .map((problem) => (problem.id === target.id ? updatedTarget : problem)),
    attempts: entry.snapshot.attempts.map((attempt) => repoint(attempt, "problem")),
    sirkeLoops: entry.snapshot.sirkeLoops.map((loop) => repoint(loop, "problemId")),
    sirkeRecords: entry.snapshot.sirkeRecords.map((record) => repoint(record, "problemId")),
    factLinks: [...dedupedLinks.values()],
    gitSync: markDirty(entry.snapshot),
  };
  return { targetProblem: cloneProblem(updatedTarget), mergedProblemId: source.id };
});

export const syncFallbackGit = Effect.fn("MemoryFallback.syncGit")(function* (
  environmentId: EnvironmentId,
): Effect.fn.Return<MemoryGitSyncWriteResult, MemoryGraphError> {
  const entry = entryFor(environmentId);
  const current = entry.snapshot.gitSync ?? FALLBACK_GIT_SYNC;
  if (!current.configured) {
    return yield* new MemoryGraphError({
      code: "not_configured",
      ...translatableMessage(msg`No Kioku git repository is configured for this environment.`),
    });
  }
  const next: KiokuGitSyncStatus = { ...current, dirtyCount: 0, aheadCount: 0, behindCount: 0 };
  entry.snapshot = { ...entry.snapshot, gitSync: next };
  return { gitSync: { ...next } };
});
