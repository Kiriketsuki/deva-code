import {
  type KiokuAttempt,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuFactType,
  type KiokuGitSyncResult,
  type KiokuGitSyncStatus,
  type KiokuGraphSnapshot,
  type KiokuProblem,
  type MemoryFactLinkInput,
  type MemoryFactRetireInput,
  type MemoryFactUnlinkInput,
  type MemoryFactUnlinkResult,
  type MemoryFactUpsertInput,
  type MemoryGitSyncInput,
  type MemoryGraphGetInput,
  type MemoryProblemMergeInput,
  type MemorySimCiteInput,
  type MemorySimObserveInput,
  type MemorySimPredictInput,
} from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import {
  formatCompactContextIndex,
  GLOBAL_REPO,
  matchesScope,
  type KiokuScopeFilter,
} from "./kiokuContextIndex.ts";
import {
  makeKiokuEvent,
  type AttemptAddEvent,
  type AttemptObserveEvent,
  type FactLinkEvent,
  type FactPutEvent,
  type FactRetireEvent,
  type FactUnlinkEvent,
  type KiokuEvent,
  type ProblemCiteEvent,
  type ProblemMergeEvent,
  type ProblemOpenEvent,
} from "./kiokuEvents.ts";
import { cleanText, factLinkRefusal, observationRefusal } from "./kiokuGate.ts";
import { runKiokuGitSync } from "./kiokuGitSync.ts";
import {
  KIOKU_ANY_ID_PATTERN,
  defaultKiokuActor,
  kiokuIdPattern,
  newKiokuId,
  normalizeKiokuAccount,
  nowKiokuTs,
  slugifyKiokuName,
} from "./kiokuIds.ts";
import { KIOKU_LOG_LOCK_NAME, withKiokuLock } from "./kiokuLock.ts";
import type { KiokuMetaLine } from "./kiokuMeta.ts";
import { kiokuRepoDirRefusal } from "./kiokuRepoDir.ts";
import { resolveKiokuAccount, resolveKiokuRepo, type KiokuAccountSignals } from "./kiokuScope.ts";
import { factLinkKey, resolveProblemAlias, type FoldedKiokuState } from "./kiokuState.ts";
import {
  appendEventsLocked,
  inspectGitSyncStatus,
  queryFactsFts,
  queryProblemsFts,
  syncIndexAndLoadState,
  unconfiguredGitSyncStatus,
} from "./kiokuStorage.ts";

const FACT_ID_RE = kiokuIdPattern("F");
const MAX_CONTEXT_INDEX_BYTES = 1600;

export interface KiokuFactSearchInput {
  readonly query: string;
  readonly account?: string;
  readonly repo?: string;
  readonly allScopes?: boolean;
  readonly type?: KiokuFactType;
  readonly includeRetired?: boolean;
  readonly limit?: number;
}

export interface KiokuFactListInput {
  readonly account?: string;
  readonly repo?: string;
  readonly allScopes?: boolean;
  readonly type?: KiokuFactType;
  readonly includeRetired?: boolean;
  readonly limit?: number;
}

export interface KiokuProblemSearchInput {
  readonly query?: string;
  readonly files?: ReadonlyArray<string>;
  readonly account?: string;
  readonly repo?: string;
  readonly allScopes?: boolean;
  readonly includeClosed?: boolean;
  readonly limit?: number;
}

export interface KiokuPendingAttemptsInput {
  readonly account?: string;
  readonly repo?: string;
  readonly allScopes?: boolean;
  readonly problemId?: string;
}

export interface KiokuContextIndexInput {
  readonly cwd?: string | null;
  readonly account?: string;
  readonly repo?: string;
  /** The session's `KIOKU_ACCOUNT`, else `SIM_ACCOUNT`. */
  readonly envAccount?: string | null;
  /** The session's explicit config directory, such as `CLAUDE_CONFIG_DIR`. */
  readonly configDir?: string | null;
  readonly allScopes?: boolean;
  readonly maxBytes?: number;
}

/** What identifies a session. The service turns it into an account and a repo. */
export interface KiokuSessionScopeInput extends KiokuAccountSignals {
  readonly repo?: string | undefined;
}

/** The session's own scope. `repo` is unknown when the session has no working directory. */
export interface KiokuSessionScope {
  readonly account: string;
  readonly repo: string | undefined;
}

/**
 * The scope for a fact that does not exist yet and has no explicit account.
 * A `null` account means the session has none, so the write is refused.
 */
export interface KiokuFactFallbackScope {
  readonly account: string | null;
  readonly repo: string | undefined;
}

export interface KiokuAppendOptions {
  /** Deva-only metadata. It lands in `deva-meta.jsonl` before the events. */
  readonly meta?: ReadonlyArray<KiokuMetaLine>;
  readonly forceRebuild?: boolean;
}

/** One read-modify-write step that runs under a single `.kioku.lock`. */
export interface KiokuTransaction {
  readonly repoDir: string;
  readonly state: FoldedKiokuState;
  readonly append: (
    events: ReadonlyArray<KiokuEvent>,
    options?: KiokuAppendOptions,
  ) => Effect.Effect<FoldedKiokuState, KiokuMemoryError>;
}

export interface KiokuLoadedState {
  readonly repoDir: string;
  readonly state: FoldedKiokuState;
}

export class KiokuMemoryService extends Context.Service<
  KiokuMemoryService,
  {
    readonly getGraph: (
      input?: MemoryGraphGetInput,
    ) => Effect.Effect<KiokuGraphSnapshot, KiokuMemoryError>;
    readonly upsertFact: (
      input: MemoryFactUpsertInput,
      fallbackScope?: KiokuFactFallbackScope,
    ) => Effect.Effect<KiokuFact, KiokuMemoryError>;
    readonly retireFact: (
      input: MemoryFactRetireInput,
    ) => Effect.Effect<KiokuFact, KiokuMemoryError>;
    readonly searchFacts: (
      input: KiokuFactSearchInput,
    ) => Effect.Effect<ReadonlyArray<KiokuFact>, KiokuMemoryError>;
    readonly listFacts: (
      input?: KiokuFactListInput,
    ) => Effect.Effect<ReadonlyArray<KiokuFact>, KiokuMemoryError>;
    readonly linkFacts: (
      input: MemoryFactLinkInput,
    ) => Effect.Effect<KiokuFactLink, KiokuMemoryError>;
    readonly unlinkFacts: (
      input: MemoryFactUnlinkInput,
    ) => Effect.Effect<MemoryFactUnlinkResult, KiokuMemoryError>;
    readonly searchProblems: (
      input?: KiokuProblemSearchInput,
    ) => Effect.Effect<ReadonlyArray<KiokuProblem>, KiokuMemoryError>;
    readonly citeProblem: (
      input: MemorySimCiteInput,
    ) => Effect.Effect<KiokuProblem, KiokuMemoryError>;
    readonly predictAttempt: (
      input: MemorySimPredictInput,
    ) => Effect.Effect<KiokuAttempt, KiokuMemoryError>;
    readonly observeAttempt: (
      input: MemorySimObserveInput,
    ) => Effect.Effect<KiokuAttempt, KiokuMemoryError>;
    readonly listPendingAttempts: (
      input?: KiokuPendingAttemptsInput,
    ) => Effect.Effect<ReadonlyArray<KiokuAttempt>, KiokuMemoryError>;
    readonly mergeProblems: (
      input: MemoryProblemMergeInput,
    ) => Effect.Effect<KiokuProblem, KiokuMemoryError>;
    readonly buildContextIndex: (
      input?: KiokuContextIndexInput,
    ) => Effect.Effect<string, KiokuMemoryError>;
    /**
     * Port of `scope.py:account` and `scope.py:repo` for one session.
     * Returns `null` while memory is off or when no account resolves. A caller then reads and
     * writes nothing for that session, because a guess would cross accounts.
     */
    readonly resolveSessionScope: (
      input: KiokuSessionScopeInput,
    ) => Effect.Effect<KiokuSessionScope | null, KiokuMemoryError>;
    readonly getGitSyncStatus: () => Effect.Effect<KiokuGitSyncStatus, KiokuMemoryError>;
    readonly syncGit: (
      input?: MemoryGitSyncInput,
    ) => Effect.Effect<KiokuGitSyncResult, KiokuMemoryError>;
    /**
     * Run `run` while holding `.kioku.lock`. The state loads after the lock, so a check
     * and the append that follows it see the same log. Fails with `not_configured` when off.
     */
    readonly transact: <A>(
      operation: string,
      run: (transaction: KiokuTransaction) => Effect.Effect<A, KiokuMemoryError>,
    ) => Effect.Effect<A, KiokuMemoryError>;
    /** Read-only state. It is `null` while Kioku memory is off, and it never creates files. */
    readonly loadFoldedState: () => Effect.Effect<KiokuLoadedState | null, KiokuMemoryError>;
  }
>()("deva/memory/KiokuMemoryService") {}

function findProblemByIdentOrSlug(
  state: FoldedKiokuState,
  ident: string,
  account: string,
  repo: string,
): KiokuProblem | null {
  const trimmed = ident.trim();
  if (!trimmed) return null;
  const resolvedId = resolveProblemAlias(state.aliases, trimmed);
  const direct = state.problems.get(resolvedId);
  if (direct) return direct;

  const lower = trimmed.toLowerCase();
  const candidates = [...state.problems.values()]
    .filter(
      (problem) =>
        problem.status === "open" &&
        problem.account === account &&
        (problem.repo === repo || problem.repo === GLOBAL_REPO) &&
        (problem.slug.trim().toLowerCase() === lower ||
          problem.name.trim().toLowerCase() === lower),
    )
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  return candidates[0] ?? null;
}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  /** `null` while the feature is off or no directory is set. A bad directory is an error. */
  const getConfiguredRepoDir = Effect.fn("KiokuMemoryService.getConfiguredRepoDir")(function* (
    operation: string,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new KiokuMemoryError({
            code: "storage",
            operation: "readSettings",
            reason: "Failed to read server settings for Kioku configuration.",
            cause,
          }),
      ),
    );
    if (settings.kiokuMemoryEnabled === false) return { enabled: false as const, repoDir: null };
    const repoDir = settings.kiokuRepoDir?.trim() ?? "";
    if (repoDir.length === 0) return { enabled: true as const, repoDir: null };
    const refusal = kiokuRepoDirRefusal(
      repoDir,
      yield* HostProcess.HomeDirectory,
      yield* HostProcess.Platform,
    );
    if (refusal !== null) {
      return yield* new KiokuMemoryError({ code: "validation", operation, reason: refusal });
    }
    return { enabled: true as const, repoDir };
  });

  const requireConfiguredRepoDir = Effect.fn("KiokuMemoryService.requireConfiguredRepoDir")(
    function* (operation: string) {
      const configured = yield* getConfiguredRepoDir(operation);
      if (!configured.enabled) {
        return yield* new KiokuMemoryError({
          code: "not_configured",
          operation,
          reason: "Kioku memory is turned off.",
        });
      }
      if (configured.repoDir === null) {
        return yield* new KiokuMemoryError({
          code: "not_configured",
          operation,
          reason: "Kioku repository directory is not configured.",
        });
      }
      return configured.repoDir;
    },
  );

  const transact = Effect.fn("KiokuMemoryService.transact")(function* <A>(
    operation: string,
    run: (transaction: KiokuTransaction) => Effect.Effect<A, KiokuMemoryError>,
  ) {
    const repoDir = yield* requireConfiguredRepoDir(operation);
    return yield* withKiokuLock(
      repoDir,
      KIOKU_LOG_LOCK_NAME,
      operation,
      Effect.gen(function* () {
        const state = yield* syncIndexAndLoadState(repoDir);
        return yield* run({
          repoDir,
          state,
          append: (events, options = {}) =>
            appendEventsLocked(repoDir, events, options.meta ?? []).pipe(
              Effect.andThen(
                syncIndexAndLoadState(
                  repoDir,
                  options.forceRebuild === true ? { forceRebuild: true } : {},
                ),
              ),
            ),
        });
      }),
    );
  });

  const loadFoldedState: KiokuMemoryService["Service"]["loadFoldedState"] = Effect.fn(
    "KiokuMemoryService.loadFoldedState",
  )(function* () {
    const configured = yield* getConfiguredRepoDir("loadFoldedState");
    if (!configured.enabled) return null;
    if (configured.repoDir === null) {
      return yield* new KiokuMemoryError({
        code: "not_configured",
        operation: "loadFoldedState",
        reason: "Kioku repository directory is not configured.",
      });
    }
    const state = yield* syncIndexAndLoadState(configured.repoDir);
    return { repoDir: configured.repoDir, state };
  });

  const missing = (operation: string, entityId: string, reason: string) =>
    new KiokuMemoryError({ code: "storage", operation, entityId, reason });

  const getGitSyncStatus: KiokuMemoryService["Service"]["getGitSyncStatus"] = Effect.fn(
    "KiokuMemoryService.getGitSyncStatus",
  )(function* () {
    const configured = yield* getConfiguredRepoDir("getGitSyncStatus");
    if (configured.repoDir === null) return unconfiguredGitSyncStatus();
    return yield* inspectGitSyncStatus(configured.repoDir);
  });

  const getGraph: KiokuMemoryService["Service"]["getGraph"] = Effect.fn(
    "KiokuMemoryService.getGraph",
  )(function* (input = {}) {
    const configured = yield* getConfiguredRepoDir("getGraph");
    const scope = {
      account: input.account ?? null,
      repo: input.repo ?? null,
      allScopes: input.allScopes ?? false,
    };
    if (configured.repoDir === null) {
      return {
        schemaVersion: 1 as const,
        configured: false,
        repoDir: null,
        scope,
        facts: [],
        problems: [],
        attempts: [],
        factLinks: [],
        sirkeLoops: [],
        sirkeRecords: [],
        anomalies: [],
        brokenLines: [],
        gitSync: unconfiguredGitSyncStatus(),
      } satisfies KiokuGraphSnapshot;
    }
    const repoDir = configured.repoDir;

    const state = yield* syncIndexAndLoadState(repoDir);
    const gitSync = yield* inspectGitSyncStatus(repoDir);
    const includeRetired = input.includeRetired ?? false;

    const facts = [...state.facts.values()]
      .filter((fact) => (includeRetired || fact.status === "active") && matchesScope(fact, input))
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    const visibleFactIds = new Set(facts.map((fact) => fact.id));
    const factLinks = [...state.factLinks.values()]
      .filter(
        (link) =>
          matchesScope(link, input) &&
          (includeRetired || (visibleFactIds.has(link.fromId) && visibleFactIds.has(link.toId))),
      )
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.fromId.localeCompare(b.fromId));
    const problems = [...state.problems.values()]
      .filter((problem) => matchesScope(problem, input))
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    const attempts = [...state.attempts.values()]
      .filter((attempt) => matchesScope(attempt, input))
      .toSorted((a, b) => b.created.localeCompare(a.created) || a.id.localeCompare(b.id));
    const sirkeLoops = [...state.sirkeLoops.values()]
      .filter((loop) => matchesScope(loop, input))
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.sirkeId.localeCompare(b.sirkeId));
    const sirkeRecords = [...state.sirkeRecords.values()]
      .filter((record) => matchesScope(record, input))
      .toSorted((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));

    return {
      schemaVersion: 1 as const,
      configured: true,
      repoDir,
      scope,
      facts,
      problems,
      attempts,
      factLinks,
      sirkeLoops,
      sirkeRecords,
      anomalies: [...state.anomalies],
      brokenLines: [...state.broken],
      gitSync,
    } satisfies KiokuGraphSnapshot;
  });

  const upsertFact: KiokuMemoryService["Service"]["upsertFact"] = (input, fallbackScope) =>
    transact("upsertFact", ({ state, append }) =>
      Effect.gen(function* () {
        const factId = input.id?.trim() || newKiokuId("F");
        if (!FACT_ID_RE.test(factId)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "upsertFact",
            entityId: factId,
            reason: "Fact ID must match '<host>.F-<16 Crockford B32 chars>'.",
          });
        }
        const name = input.name.trim();
        if (!cleanText(name)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "upsertFact",
            entityId: factId,
            reason: "Fact name must not be blank.",
          });
        }

        const existing = state.facts.get(factId);
        // A put clears the retirement. An update must not revive a retired fact by accident.
        if (existing !== undefined && existing.status === "retired" && input.reactivate !== true) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "upsertFact",
            entityId: factId,
            reason: "Fact is retired. Set reactivate to bring it back.",
          });
        }

        // An update that omits the scope keeps the scope that the fact already has.
        // A new fact takes the caller's fallback scope, never the server default account.
        let account: string;
        if (input.account) {
          account = normalizeKiokuAccount(input.account);
        } else if (existing !== undefined) {
          account = existing.account;
        } else if (fallbackScope === undefined) {
          account = normalizeKiokuAccount();
        } else if (fallbackScope.account !== null) {
          account = fallbackScope.account;
        } else {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "upsertFact",
            entityId: factId,
            reason: "No account resolves for this session. Pass account.",
          });
        }
        const repo = input.repo?.trim() || existing?.repo || fallbackScope?.repo || GLOBAL_REPO;
        const description = input.description ?? existing?.description;
        const actor = input.actor?.trim() || defaultKiokuActor();

        // Python kioku has no decision type. A decision is stored as a project fact plus a local marker.
        const event = makeKiokuEvent<FactPutEvent>(
          "fact.put",
          { actor, account, repo },
          {
            id: factId,
            type: input.type === "decision" ? "project" : input.type,
            name,
            ...(description !== undefined ? { description } : {}),
            body: input.body,
          },
        );
        const meta: ReadonlyArray<KiokuMetaLine> =
          input.type === "decision"
            ? [{ v: 1, kind: "fact_type", id: factId, ts: event.ts, fact_type: "decision" }]
            : [];

        const next = yield* append([event], { meta });
        const created = next.facts.get(factId);
        if (!created) {
          return yield* missing(
            "upsertFact",
            factId,
            "Fact did not materialize in folded state after append.",
          );
        }
        return created;
      }),
    );

  const retireFact: KiokuMemoryService["Service"]["retireFact"] = (input) =>
    transact("retireFact", ({ state, append }) =>
      Effect.gen(function* () {
        const existing = state.facts.get(input.id);
        if (!existing) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "retireFact",
            entityId: input.id,
            reason: "Fact was not found.",
          });
        }
        if (!cleanText(input.reason)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "retireFact",
            entityId: input.id,
            reason: "Retirement reason must not be blank.",
          });
        }

        const event = makeKiokuEvent<FactRetireEvent>(
          "fact.retire",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : existing.account,
            repo: input.repo?.trim() || existing.repo,
          },
          { id: existing.id, reason: input.reason.trim() },
        );

        const next = yield* append([event]);
        const retired = next.facts.get(existing.id);
        if (!retired) {
          return yield* missing(
            "retireFact",
            existing.id,
            "Retired fact was missing after state fold.",
          );
        }
        return retired;
      }),
    );

  const searchFacts: KiokuMemoryService["Service"]["searchFacts"] = Effect.fn(
    "KiokuMemoryService.searchFacts",
  )(function* (input) {
    const loaded = yield* loadFoldedState();
    if (loaded === null) return [];
    return yield* Effect.try({
      try: () => queryFactsFts(loaded.repoDir, loaded.state, input),
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "searchFacts",
          reason: "Failed to query Kioku facts FTS5 index.",
          cause,
        }),
    });
  });

  const listFacts: KiokuMemoryService["Service"]["listFacts"] = Effect.fn(
    "KiokuMemoryService.listFacts",
  )(function* (input = {}) {
    const loaded = yield* loadFoldedState();
    if (loaded === null) return [];
    const includeRetired = input.includeRetired ?? false;
    const filtered = [...loaded.state.facts.values()]
      .filter(
        (fact) =>
          (includeRetired || fact.status === "active") &&
          (input.type === undefined || fact.type === input.type) &&
          matchesScope(fact, input),
      )
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    return input.limit !== undefined ? filtered.slice(0, Math.max(0, input.limit)) : filtered;
  });

  const linkFacts: KiokuMemoryService["Service"]["linkFacts"] = (input) =>
    transact("linkFacts", ({ state, append }) =>
      Effect.gen(function* () {
        const refusal = factLinkRefusal(input.fromId, input.toId);
        if (refusal !== null) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "linkFacts",
            entityId: input.fromId,
            reason: `Fact link refused: ${refusal}.`,
          });
        }
        const fromFact = state.facts.get(input.fromId);
        if (!fromFact) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "linkFacts",
            entityId: input.fromId,
            reason: "Source fact was not found.",
          });
        }
        if (!state.facts.has(input.toId)) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "linkFacts",
            entityId: input.toId,
            reason: "Target fact was not found.",
          });
        }

        const event = makeKiokuEvent<FactLinkEvent>(
          "fact.link",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : fromFact.account,
            repo: input.repo?.trim() || fromFact.repo,
          },
          {
            from_id: input.fromId,
            to_id: input.toId,
            edge_type: input.edgeType,
            ...(input.note !== undefined ? { note: input.note } : {}),
            weight: input.weight ?? 1.0,
          },
        );

        const next = yield* append([event]);
        const link = next.factLinks.get(factLinkKey(input.fromId, input.toId, input.edgeType));
        if (!link) {
          return yield* missing(
            "linkFacts",
            input.fromId,
            "Fact link did not materialize in folded state after append.",
          );
        }
        return link;
      }),
    );

  const unlinkFacts: KiokuMemoryService["Service"]["unlinkFacts"] = (input) =>
    transact("unlinkFacts", ({ state, append }) =>
      Effect.gen(function* () {
        const existing = state.factLinks.get(factLinkKey(input.fromId, input.toId, input.edgeType));
        const event = makeKiokuEvent<FactUnlinkEvent>(
          "fact.unlink",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account
              ? normalizeKiokuAccount(input.account)
              : (existing?.account ?? normalizeKiokuAccount()),
            repo: input.repo?.trim() || existing?.repo || GLOBAL_REPO,
          },
          {
            from_id: input.fromId,
            to_id: input.toId,
            edge_type: input.edgeType,
            ...(input.reason !== undefined ? { reason: input.reason } : {}),
          },
        );
        yield* append([event]);
        return {
          removed: existing !== undefined,
          fromId: input.fromId,
          toId: input.toId,
          edgeType: input.edgeType,
        } satisfies MemoryFactUnlinkResult;
      }),
    );

  const searchProblems: KiokuMemoryService["Service"]["searchProblems"] = Effect.fn(
    "KiokuMemoryService.searchProblems",
  )(function* (input = {}) {
    const loaded = yield* loadFoldedState();
    if (loaded === null) return [];
    return yield* Effect.try({
      try: () => queryProblemsFts(loaded.repoDir, loaded.state, input),
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "searchProblems",
          reason: "Failed to query Kioku problems FTS5 index.",
          cause,
        }),
    });
  });

  const citeProblem: KiokuMemoryService["Service"]["citeProblem"] = (input) =>
    transact("citeProblem", ({ state, append }) =>
      Effect.gen(function* () {
        const account = normalizeKiokuAccount(input.account);
        const repo = input.repo?.trim() || GLOBAL_REPO;
        const problem = findProblemByIdentOrSlug(state, input.problem, account, repo);
        if (!problem) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "citeProblem",
            entityId: input.problem,
            reason: "Problem was not found.",
          });
        }

        const event = makeKiokuEvent<ProblemCiteEvent>(
          "problem.cite",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? account : problem.account,
            repo: input.repo?.trim() || problem.repo,
          },
          {
            problem: problem.id,
            ...(input.note !== undefined ? { note: input.note } : {}),
          },
        );

        const next = yield* append([event]);
        const updated = next.problems.get(problem.id);
        if (!updated) {
          return yield* missing("citeProblem", problem.id, "Problem was missing after cite fold.");
        }
        return updated;
      }),
    );

  const predictAttempt: KiokuMemoryService["Service"]["predictAttempt"] = (input) =>
    transact("predictAttempt", ({ state, append }) =>
      Effect.gen(function* () {
        if (!cleanText(input.author)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "predictAttempt",
            reason: "Attempt author must not be blank.",
          });
        }
        if (!cleanText(input.what)) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "predictAttempt",
            reason: "Attempt description 'what' must not be blank.",
          });
        }

        const account = normalizeKiokuAccount(input.account);
        const repo = input.repo?.trim() || GLOBAL_REPO;
        const actor = input.actor?.trim() || defaultKiokuActor();
        const round = input.round?.trim() || nowKiokuTs().slice(0, 10);
        const domain = input.domain?.trim() || repo;

        const existing = findProblemByIdentOrSlug(state, input.problem, account, repo);
        if (existing !== null && input.newProblemName !== undefined) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "predictAttempt",
            entityId: existing.id,
            reason: "Cannot combine an existing problem reference with newProblemName.",
          });
        }
        if (existing === null && KIOKU_ANY_ID_PATTERN.test(input.problem.trim())) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "predictAttempt",
            entityId: input.problem,
            reason: "Referenced problem ID does not exist.",
          });
        }

        const eventsToAppend: Array<KiokuEvent> = [];
        let problemId: string;
        if (existing !== null) {
          problemId = existing.id;
        } else {
          problemId = newKiokuId("P");
          const problemName = input.newProblemName?.trim() || input.problem.trim();
          const slug = slugifyKiokuName(input.problem.trim());
          eventsToAppend.push(
            makeKiokuEvent<ProblemOpenEvent>(
              "problem.open",
              { actor, account, repo },
              {
                id: problemId,
                name: problemName,
                ...(slug ? { slug } : {}),
                ...(input.newProblemNotes !== undefined ? { notes: input.newProblemNotes } : {}),
                domain,
                opened_round: round,
              },
            ),
          );
        }

        const attemptId = newKiokuId("A");
        eventsToAppend.push(
          makeKiokuEvent<AttemptAddEvent>(
            "attempt.add",
            {
              actor,
              account: existing ? existing.account : account,
              repo: existing ? existing.repo : repo,
            },
            {
              id: attemptId,
              problem: problemId,
              author: input.author.trim(),
              round,
              ...(input.sample !== undefined ? { sample: input.sample } : {}),
              accepted: input.accepted ?? false,
              backfilled: input.backfilled ?? false,
              what: input.what.trim(),
              files: [...(input.files ?? [])],
              predicted: [...(input.predicted ?? [])],
              domain,
              ...(input.axis !== undefined ? { axis: input.axis } : {}),
              ...(input.assumption !== undefined ? { assumption: input.assumption } : {}),
            },
          ),
        );

        const next = yield* append(eventsToAppend);
        const created = next.attempts.get(attemptId);
        if (!created) {
          return yield* missing(
            "predictAttempt",
            attemptId,
            "Attempt did not materialize in folded state after append.",
          );
        }
        return created;
      }),
    );

  const observeAttempt: KiokuMemoryService["Service"]["observeAttempt"] = (input) =>
    transact("observeAttempt", ({ state, append }) =>
      Effect.gen(function* () {
        const attempt = state.attempts.get(input.attempt);
        if (!attempt) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "observeAttempt",
            entityId: input.attempt,
            reason: "Attempt was not found.",
          });
        }
        const refusal = observationRefusal(attempt.author, input.judge, input.evidence);
        if (refusal !== null) {
          return yield* new KiokuMemoryError({
            code: "gate_refused",
            operation: "observeAttempt",
            entityId: attempt.id,
            reason: refusal,
          });
        }
        if (attempt.observation !== null) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "observeAttempt",
            entityId: attempt.id,
            reason: "Attempt already has a recorded observation.",
          });
        }

        const event = makeKiokuEvent<AttemptObserveEvent>(
          "attempt.observe",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : attempt.account,
            repo: input.repo?.trim() || attempt.repo,
          },
          {
            attempt: attempt.id,
            judge: input.judge.trim(),
            evidence: input.evidence.trim(),
            fixed: [...(input.fixed ?? [])],
            missed: [...(input.missed ?? [])],
            passed: input.passed,
            total: input.total,
          },
        );

        const next = yield* append([event]);
        const observed = next.attempts.get(attempt.id);
        if (!observed || observed.observation === null) {
          return yield* missing(
            "observeAttempt",
            attempt.id,
            "Observation did not materialize in folded state after append.",
          );
        }
        return observed;
      }),
    );

  const listPendingAttempts: KiokuMemoryService["Service"]["listPendingAttempts"] = Effect.fn(
    "KiokuMemoryService.listPendingAttempts",
  )(function* (input = {}) {
    const loaded = yield* loadFoldedState();
    if (loaded === null) return [];
    const { state } = loaded;
    const targetProblem =
      input.problemId !== undefined
        ? resolveProblemAlias(state.aliases, input.problemId.trim())
        : undefined;
    return [...state.attempts.values()]
      .filter(
        (attempt) =>
          attempt.status === "pending" &&
          matchesScope(attempt, input) &&
          (targetProblem === undefined ||
            resolveProblemAlias(state.aliases, attempt.problem) === targetProblem),
      )
      .toSorted((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
  });

  const mergeProblems: KiokuMemoryService["Service"]["mergeProblems"] = (input) =>
    transact("mergeProblems", ({ state, append }) =>
      Effect.gen(function* () {
        const resolvedFrom = resolveProblemAlias(state.aliases, input.from.trim());
        const resolvedInto = resolveProblemAlias(state.aliases, input.into.trim());
        const fromProblem = state.problems.get(resolvedFrom);
        if (!fromProblem) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "mergeProblems",
            entityId: input.from,
            reason: "Source problem was not found.",
          });
        }
        const intoProblem = state.problems.get(resolvedInto);
        if (!intoProblem) {
          return yield* new KiokuMemoryError({
            code: "not_found",
            operation: "mergeProblems",
            entityId: input.into,
            reason: "Target problem was not found.",
          });
        }
        if (resolvedFrom === resolvedInto) {
          return yield* new KiokuMemoryError({
            code: "validation",
            operation: "mergeProblems",
            entityId: resolvedFrom,
            reason: "Cannot merge a problem into itself.",
          });
        }

        const event = makeKiokuEvent<ProblemMergeEvent>(
          "problem.merge",
          {
            actor: input.actor?.trim() || defaultKiokuActor(),
            account: input.account ? normalizeKiokuAccount(input.account) : intoProblem.account,
            repo: input.repo?.trim() || intoProblem.repo,
          },
          { from: resolvedFrom, into: resolvedInto },
        );

        const next = yield* append([event], { forceRebuild: true });
        const mergedTarget = next.problems.get(resolvedInto);
        if (!mergedTarget) {
          return yield* missing(
            "mergeProblems",
            resolvedInto,
            "Target problem was missing after merge.",
          );
        }
        return mergedTarget;
      }),
    );

  const sessionScopeIn = Effect.fn("KiokuMemoryService.sessionScopeIn")(function* (
    repoDir: string,
    input: KiokuSessionScopeInput,
  ) {
    const cwd = input.cwd?.trim() ?? "";
    const account = yield* resolveKiokuAccount(repoDir, {
      account: input.account,
      envAccount: input.envAccount,
      configDir: input.configDir,
      cwd: cwd.length > 0 ? cwd : null,
    });
    if (account === null) return null;
    const repo = input.repo?.trim() || (cwd.length > 0 ? yield* resolveKiokuRepo(cwd) : undefined);
    return { account, repo } satisfies KiokuSessionScope;
  });

  const resolveSessionScope: KiokuMemoryService["Service"]["resolveSessionScope"] = Effect.fn(
    "KiokuMemoryService.resolveSessionScope",
  )(function* (input) {
    const configured = yield* getConfiguredRepoDir("resolveSessionScope");
    if (!configured.enabled || configured.repoDir === null) return null;
    return yield* sessionScopeIn(configured.repoDir, input);
  });

  /**
   * The index lists facts for the session's own account and repo only.
   * With no resolved account, an unscoped list would show another account's facts, so it is empty.
   */
  const buildContextIndex: KiokuMemoryService["Service"]["buildContextIndex"] = Effect.fn(
    "KiokuMemoryService.buildContextIndex",
  )(function* (input = {}) {
    const loaded = yield* loadFoldedState();
    if (loaded === null) return "";
    const maxBytes = Math.min(
      MAX_CONTEXT_INDEX_BYTES,
      Math.max(64, input.maxBytes ?? MAX_CONTEXT_INDEX_BYTES),
    );

    let scope: KiokuScopeFilter;
    if (input.allScopes === true) {
      scope = { allScopes: true };
    } else {
      const session = yield* sessionScopeIn(loaded.repoDir, input);
      if (session === null || session.repo === undefined) return "";
      scope = { account: session.account, repo: session.repo };
    }
    return formatCompactContextIndex(loaded.state, { ...scope, maxBytes });
  });

  const syncGit: KiokuMemoryService["Service"]["syncGit"] = Effect.fn("KiokuMemoryService.syncGit")(
    function* (input = {}) {
      const repoDir = yield* requireConfiguredRepoDir("syncGit");
      return yield* withKiokuLock(
        repoDir,
        KIOKU_LOG_LOCK_NAME,
        "syncGit",
        runKiokuGitSync(repoDir, input),
      );
    },
  );

  return KiokuMemoryService.of({
    getGraph,
    upsertFact,
    retireFact,
    searchFacts,
    listFacts,
    linkFacts,
    unlinkFacts,
    searchProblems,
    citeProblem,
    predictAttempt,
    observeAttempt,
    listPendingAttempts,
    mergeProblems,
    buildContextIndex,
    resolveSessionScope,
    getGitSyncStatus,
    syncGit,
    transact,
    loadFoldedState,
  });
});

export const layer = Layer.effect(KiokuMemoryService, make);
