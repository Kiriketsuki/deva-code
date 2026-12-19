// oxlint-disable effecttsgo/node-builtin-import -- Segment staging needs basename resolution for git add.
import * as NodePath from "node:path";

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
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import { KiokuMemoryError } from "./KiokuMemoryError.ts";
import {
  collectAllAnomalies,
  factLinkKey,
  makeKiokuEvent,
  resolveProblemAlias,
  type AttemptAddEvent,
  type AttemptObserveEvent,
  type FactLinkEvent,
  type FactPutEvent,
  type FactRetireEvent,
  type FactUnlinkEvent,
  type FoldedKiokuState,
  type KiokuEvent,
  type ProblemCiteEvent,
  type ProblemMergeEvent,
  type ProblemOpenEvent,
} from "./kiokuEvents.ts";
import { cleanText, observationRefusal } from "./kiokuGate.ts";
import {
  KIOKU_ANY_ID_PATTERN,
  defaultKiokuActor,
  kiokuIdPattern,
  newKiokuId,
  normalizeKiokuAccount,
  nowKiokuTs,
  slugifyKiokuName,
} from "./kiokuIds.ts";
import {
  appendEventsToLog,
  factLinksFromState,
  inspectGitSyncStatus,
  listSegmentPaths,
  queryFactsFts,
  queryProblemsFts,
  runGitCommand,
  syncIndexAndLoadState,
  unconfiguredGitSyncStatus,
} from "./kiokuStorage.ts";

const FACT_ID_RE = kiokuIdPattern("F");
const MAX_CONTEXT_INDEX_BYTES = 1600;
const GLOBAL_REPO = "*";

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
  readonly allScopes?: boolean;
  readonly maxBytes?: number;
}

export class KiokuMemoryService extends Context.Service<
  KiokuMemoryService,
  {
    readonly getGraph: (
      input?: MemoryGraphGetInput,
    ) => Effect.Effect<KiokuGraphSnapshot, KiokuMemoryError>;
    readonly upsertFact: (
      input: MemoryFactUpsertInput,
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
    readonly getGitSyncStatus: () => Effect.Effect<KiokuGitSyncStatus, KiokuMemoryError>;
    readonly syncGit: (
      input?: MemoryGitSyncInput,
    ) => Effect.Effect<KiokuGitSyncResult, KiokuMemoryError>;
    /** Internal helper shared with SirkeEngineService for atomic event writes. */
    readonly appendEvents: (
      events: ReadonlyArray<KiokuEvent>,
    ) => Effect.Effect<FoldedKiokuState, KiokuMemoryError>;
    /** Internal helper shared with SirkeEngineService for loading folded state. */
    readonly loadFoldedState: () => Effect.Effect<
      { readonly repoDir: string; readonly state: FoldedKiokuState },
      KiokuMemoryError
    >;
  }
>()("deva/memory/KiokuMemoryService") {}

function matchesScope(
  item: { readonly account: string; readonly repo: string },
  scope: {
    readonly account?: string | undefined;
    readonly repo?: string | undefined;
    readonly allScopes?: boolean | undefined;
  },
): boolean {
  if (scope.allScopes || (scope.account === undefined && scope.repo === undefined)) {
    return true;
  }
  if (scope.account !== undefined && item.account !== scope.account) {
    return false;
  }
  if (scope.repo !== undefined && item.repo !== scope.repo && item.repo !== GLOBAL_REPO) {
    return false;
  }
  return true;
}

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

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let bytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch, "utf8");
    if (bytes + chBytes > maxBytes) break;
    out += ch;
    bytes += chBytes;
  }
  return out;
}

function formatCompactContextIndex(
  state: FoldedKiokuState,
  input: {
    readonly account?: string | undefined;
    readonly repo?: string | undefined;
    readonly allScopes?: boolean | undefined;
    readonly maxBytes: number;
  },
): string {
  const scopeLabel =
    input.allScopes || (input.account === undefined && input.repo === undefined)
      ? "scope=all"
      : `account=${input.account ?? "*"} repo=${input.repo ?? "*"}`;

  const activeFacts = [...state.facts.values()]
    .filter((fact) => fact.status === "active" && matchesScope(fact, input))
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const openProblems = [...state.problems.values()]
    .filter((problem) => problem.status === "open" && matchesScope(problem, input))
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
  const pendingAttempts = [...state.attempts.values()].filter(
    (attempt) => attempt.status === "pending" && matchesScope(attempt, input),
  );
  const activeSirkeLoops = [...state.sirkeLoops.values()]
    .filter(
      (loop) =>
        loop.status !== "closed" &&
        loop.status !== "go" &&
        loop.status !== "pruned" &&
        matchesScope(loop, input),
    )
    .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.sirkeId.localeCompare(b.sirkeId));

  const lines: Array<string> = [
    `[Kioku Memory Index] ${scopeLabel}`,
    `counts: facts=${activeFacts.length} open_problems=${openProblems.length} pending_attempts=${pendingAttempts.length} active_sirke=${activeSirkeLoops.length}`,
  ];

  const candidateLines: Array<string> = [];
  for (const loop of activeSirkeLoops) {
    candidateLines.push(`- ${loop.statusLine}`);
  }
  for (const problem of openProblems) {
    const name = problem.name.replace(/\s+/g, " ").trim().slice(0, 80);
    candidateLines.push(`- P ${problem.id} [${problem.repo}] ${name}`);
  }
  for (const fact of activeFacts) {
    const name = fact.name.replace(/\s+/g, " ").trim().slice(0, 80);
    candidateLines.push(`- F ${fact.id} (${fact.type}) ${name}`);
  }

  let current = lines.join("\n");
  if (Buffer.byteLength(current, "utf8") > input.maxBytes) {
    return truncateUtf8(current, input.maxBytes);
  }

  for (let i = 0; i < candidateLines.length; i += 1) {
    const nextLine = candidateLines[i]!;
    const remaining = candidateLines.length - i;
    const suffix = `\n... +${remaining} more`;
    const candidate = `${current}\n${nextLine}`;
    const remainingAfter = candidateLines.length - i - 1;
    const reserve =
      remainingAfter > 0 ? Buffer.byteLength(`\n... +${remainingAfter} more`, "utf8") : 0;
    if (Buffer.byteLength(candidate, "utf8") + reserve > input.maxBytes) {
      if (Buffer.byteLength(`${current}${suffix}`, "utf8") <= input.maxBytes) {
        current = `${current}${suffix}`;
      }
      break;
    }
    current = candidate;
  }

  return truncateUtf8(current, input.maxBytes);
}

const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const getConfiguredRepoDir = Effect.fn("KiokuMemoryService.getConfiguredRepoDir")(function* () {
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
    const repoDir = settings.kiokuRepoDir?.trim() ?? "";
    return repoDir.length > 0 ? repoDir : null;
  });

  const requireConfiguredRepoDir = Effect.fn("KiokuMemoryService.requireConfiguredRepoDir")(
    function* (operation: string) {
      const repoDir = yield* getConfiguredRepoDir();
      if (repoDir === null) {
        return yield* new KiokuMemoryError({
          code: "not_configured",
          operation,
          reason: "Kioku repository directory is not configured.",
        });
      }
      return repoDir;
    },
  );

  const loadFoldedState: KiokuMemoryService["Service"]["loadFoldedState"] = Effect.fn(
    "KiokuMemoryService.loadFoldedState",
  )(function* () {
    const repoDir = yield* requireConfiguredRepoDir("loadFoldedState");
    const state = yield* syncIndexAndLoadState(repoDir);
    return { repoDir, state };
  });

  const appendEvents: KiokuMemoryService["Service"]["appendEvents"] = Effect.fn(
    "KiokuMemoryService.appendEvents",
  )(function* (events) {
    const repoDir = yield* requireConfiguredRepoDir("appendEvents");
    yield* appendEventsToLog(repoDir, events);
    return yield* syncIndexAndLoadState(repoDir);
  });

  const getGitSyncStatus: KiokuMemoryService["Service"]["getGitSyncStatus"] = Effect.fn(
    "KiokuMemoryService.getGitSyncStatus",
  )(function* () {
    const repoDir = yield* getConfiguredRepoDir();
    if (repoDir === null) {
      return unconfiguredGitSyncStatus();
    }
    return yield* inspectGitSyncStatus(repoDir);
  });

  const getGraph: KiokuMemoryService["Service"]["getGraph"] = Effect.fn(
    "KiokuMemoryService.getGraph",
  )(function* (input = {}) {
    const repoDir = yield* getConfiguredRepoDir();
    const scope = {
      account: input.account ?? null,
      repo: input.repo ?? null,
      allScopes: input.allScopes ?? false,
    };
    if (repoDir === null) {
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

    const state = yield* syncIndexAndLoadState(repoDir);
    const gitSync = yield* inspectGitSyncStatus(repoDir);
    const includeRetired = input.includeRetired ?? false;

    const facts = [...state.facts.values()]
      .filter((fact) => (includeRetired || fact.status === "active") && matchesScope(fact, input))
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    const visibleFactIds = new Set(facts.map((fact) => fact.id));
    const factLinks = factLinksFromState(state)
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
      .toSorted((a, b) => a.at.localeCompare(b.at) || a.eid.localeCompare(b.eid));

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
      anomalies: [...collectAllAnomalies(state)],
      brokenLines: [...state.broken],
      gitSync,
    } satisfies KiokuGraphSnapshot;
  });

  const upsertFact: KiokuMemoryService["Service"]["upsertFact"] = Effect.fn(
    "KiokuMemoryService.upsertFact",
  )(function* (input) {
    const repoDir = yield* requireConfiguredRepoDir("upsertFact");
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

    const account = normalizeKiokuAccount(input.account);
    const repo = input.repo?.trim() || GLOBAL_REPO;
    const actor = input.actor?.trim() || defaultKiokuActor();

    const event = makeKiokuEvent<FactPutEvent>(
      "fact.put",
      { actor, account, repo },
      {
        id: factId,
        type: input.type,
        name,
        ...(input.description !== undefined ? { description: input.description } : {}),
        body: input.body,
      },
    );

    yield* appendEventsToLog(repoDir, [event]);
    const state = yield* syncIndexAndLoadState(repoDir);
    const created = state.facts.get(factId);
    if (!created) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "upsertFact",
        entityId: factId,
        reason: "Fact did not materialize in folded state after append.",
      });
    }
    return created;
  });

  const retireFact: KiokuMemoryService["Service"]["retireFact"] = Effect.fn(
    "KiokuMemoryService.retireFact",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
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
      {
        id: existing.id,
        reason: input.reason.trim(),
      },
    );

    yield* appendEventsToLog(repoDir, [event]);
    const nextState = yield* syncIndexAndLoadState(repoDir);
    const retired = nextState.facts.get(existing.id);
    if (!retired) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "retireFact",
        entityId: existing.id,
        reason: "Retired fact was missing after state fold.",
      });
    }
    return retired;
  });

  const searchFacts: KiokuMemoryService["Service"]["searchFacts"] = Effect.fn(
    "KiokuMemoryService.searchFacts",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
    return yield* Effect.try({
      try: () => queryFactsFts(repoDir, state, input),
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
    const { state } = yield* loadFoldedState();
    const includeRetired = input.includeRetired ?? false;
    const filtered = [...state.facts.values()]
      .filter(
        (fact) =>
          (includeRetired || fact.status === "active") &&
          (input.type === undefined || fact.type === input.type) &&
          matchesScope(fact, input),
      )
      .toSorted((a, b) => b.updated.localeCompare(a.updated) || a.id.localeCompare(b.id));
    return input.limit !== undefined ? filtered.slice(0, Math.max(0, input.limit)) : filtered;
  });

  const linkFacts: KiokuMemoryService["Service"]["linkFacts"] = Effect.fn(
    "KiokuMemoryService.linkFacts",
  )(function* (input) {
    if (input.fromId === input.toId) {
      return yield* new KiokuMemoryError({
        code: "validation",
        operation: "linkFacts",
        entityId: input.fromId,
        reason: "A fact cannot link to itself.",
      });
    }
    const { repoDir, state } = yield* loadFoldedState();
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

    yield* appendEventsToLog(repoDir, [event]);
    const nextState = yield* syncIndexAndLoadState(repoDir);
    const link = nextState.factLinks.get(factLinkKey(input.fromId, input.toId, input.edgeType));
    if (!link) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "linkFacts",
        entityId: input.fromId,
        reason: "Fact link did not materialize in folded state after append.",
      });
    }
    return link;
  });

  const unlinkFacts: KiokuMemoryService["Service"]["unlinkFacts"] = Effect.fn(
    "KiokuMemoryService.unlinkFacts",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
    const key = factLinkKey(input.fromId, input.toId, input.edgeType);
    const existing = state.factLinks.get(key);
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
    yield* appendEventsToLog(repoDir, [event]);
    yield* syncIndexAndLoadState(repoDir);
    return {
      removed: existing !== undefined,
      fromId: input.fromId,
      toId: input.toId,
      edgeType: input.edgeType,
    } satisfies MemoryFactUnlinkResult;
  });

  const searchProblems: KiokuMemoryService["Service"]["searchProblems"] = Effect.fn(
    "KiokuMemoryService.searchProblems",
  )(function* (input = {}) {
    const { repoDir, state } = yield* loadFoldedState();
    return yield* Effect.try({
      try: () => queryProblemsFts(repoDir, state, input),
      catch: (cause) =>
        new KiokuMemoryError({
          code: "storage",
          operation: "searchProblems",
          reason: "Failed to query Kioku problems FTS5 index.",
          cause,
        }),
    });
  });

  const citeProblem: KiokuMemoryService["Service"]["citeProblem"] = Effect.fn(
    "KiokuMemoryService.citeProblem",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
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

    yield* appendEventsToLog(repoDir, [event]);
    const nextState = yield* syncIndexAndLoadState(repoDir);
    const updated = nextState.problems.get(problem.id);
    if (!updated) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "citeProblem",
        entityId: problem.id,
        reason: "Problem was missing after cite fold.",
      });
    }
    return updated;
  });

  const predictAttempt: KiokuMemoryService["Service"]["predictAttempt"] = Effect.fn(
    "KiokuMemoryService.predictAttempt",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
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

    yield* appendEventsToLog(repoDir, eventsToAppend);
    const nextState = yield* syncIndexAndLoadState(repoDir);
    const created = nextState.attempts.get(attemptId);
    if (!created) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "predictAttempt",
        entityId: attemptId,
        reason: "Attempt did not materialize in folded state after append.",
      });
    }
    return created;
  });

  const observeAttempt: KiokuMemoryService["Service"]["observeAttempt"] = Effect.fn(
    "KiokuMemoryService.observeAttempt",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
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

    yield* appendEventsToLog(repoDir, [event]);
    const nextState = yield* syncIndexAndLoadState(repoDir);
    const observed = nextState.attempts.get(attempt.id);
    if (!observed || observed.observation === null) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "observeAttempt",
        entityId: attempt.id,
        reason: "Observation did not materialize in folded state after append.",
      });
    }
    return observed;
  });

  const listPendingAttempts: KiokuMemoryService["Service"]["listPendingAttempts"] = Effect.fn(
    "KiokuMemoryService.listPendingAttempts",
  )(function* (input = {}) {
    const { state } = yield* loadFoldedState();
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

  const mergeProblems: KiokuMemoryService["Service"]["mergeProblems"] = Effect.fn(
    "KiokuMemoryService.mergeProblems",
  )(function* (input) {
    const { repoDir, state } = yield* loadFoldedState();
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
      {
        from: resolvedFrom,
        into: resolvedInto,
      },
    );

    yield* appendEventsToLog(repoDir, [event]);
    const nextState = yield* syncIndexAndLoadState(repoDir, { forceRebuild: true });
    const mergedTarget = nextState.problems.get(resolvedInto);
    if (!mergedTarget) {
      return yield* new KiokuMemoryError({
        code: "storage",
        operation: "mergeProblems",
        entityId: resolvedInto,
        reason: "Target problem was missing after merge.",
      });
    }
    return mergedTarget;
  });

  const buildContextIndex: KiokuMemoryService["Service"]["buildContextIndex"] = Effect.fn(
    "KiokuMemoryService.buildContextIndex",
  )(function* (input = {}) {
    const { state } = yield* loadFoldedState();
    const maxBytes = Math.min(
      MAX_CONTEXT_INDEX_BYTES,
      Math.max(64, input.maxBytes ?? MAX_CONTEXT_INDEX_BYTES),
    );
    const trimmedCwd = input.cwd?.trim().replace(/[\\/]+$/, "") ?? "";
    const resolvedRepo =
      input.repo ??
      (trimmedCwd.length > 0 ? NodePath.basename(trimmedCwd) || undefined : undefined);
    return formatCompactContextIndex(state, {
      account: input.account,
      repo: resolvedRepo,
      allScopes: input.allScopes,
      maxBytes,
    });
  });

  const syncGit: KiokuMemoryService["Service"]["syncGit"] = Effect.fn("KiokuMemoryService.syncGit")(
    function* (input = {}) {
      const repoDir = yield* requireConfiguredRepoDir("syncGit");
      const initialStatus = yield* inspectGitSyncStatus(repoDir);
      if (!initialStatus.isGitRepo) {
        return yield* new KiokuMemoryError({
          code: "git",
          operation: "syncGit",
          reason: "Configured Kioku directory is not a git repository.",
        });
      }

      let committed = false;
      let pulled = false;
      let pushed = false;
      let commitSha: string | null = null;

      const segmentNames = listSegmentPaths(repoDir).map((filePath) => NodePath.basename(filePath));
      if (segmentNames.length > 0) {
        const addRes = yield* runGitCommand(repoDir, ["add", "--", ...segmentNames]);
        if (addRes.exitCode !== 0) {
          return yield* new KiokuMemoryError({
            code: "git",
            operation: "syncGit",
            reason: "Failed to stage Kioku event segments.",
          });
        }
      }

      const diffCached = yield* runGitCommand(repoDir, ["diff", "--cached", "--quiet"]);
      if (diffCached.exitCode === 1) {
        const message = input.commitMessage?.trim() || "kioku: sync memory log";
        const commitRes = yield* runGitCommand(repoDir, ["commit", "-m", message]);
        if (commitRes.exitCode !== 0) {
          return yield* new KiokuMemoryError({
            code: "git",
            operation: "syncGit",
            reason: "Failed to commit Kioku event log changes.",
          });
        }
        committed = true;
        const shaRes = yield* runGitCommand(repoDir, ["rev-parse", "HEAD"], { readOnly: true });
        if (shaRes.exitCode === 0) {
          commitSha = shaRes.stdout.trim() || null;
        }
      }

      if (initialStatus.hasRemote) {
        const upstreamRes = yield* runGitCommand(
          repoDir,
          ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
          { readOnly: true },
        );
        const hasUpstream = upstreamRes.exitCode === 0 && upstreamRes.stdout.trim().length > 0;
        const branch = initialStatus.branch;

        if (hasUpstream) {
          const pullRes = yield* runGitCommand(repoDir, ["pull", "--no-edit"]);
          if (pullRes.exitCode !== 0) {
            return yield* new KiokuMemoryError({
              code: "git",
              operation: "syncGit",
              reason: "Failed to pull updates from Kioku git upstream.",
            });
          }
          pulled = true;
        } else if (branch && branch !== "HEAD") {
          const remoteBranch = yield* runGitCommand(
            repoDir,
            ["ls-remote", "--heads", "origin", branch],
            { readOnly: true },
          );
          if (remoteBranch.exitCode === 0 && remoteBranch.stdout.trim().length > 0) {
            const pullRes = yield* runGitCommand(repoDir, ["pull", "--no-edit", "origin", branch]);
            if (pullRes.exitCode !== 0) {
              return yield* new KiokuMemoryError({
                code: "git",
                operation: "syncGit",
                reason: "Failed to pull Kioku branch from origin.",
              });
            }
            pulled = true;
          }
        }

        if (pulled) {
          yield* syncIndexAndLoadState(repoDir, { forceRebuild: true });
        }

        if (input.push !== false) {
          const pushArgs = hasUpstream
            ? ["push"]
            : branch && branch !== "HEAD"
              ? ["push", "-u", "origin", branch]
              : ["push"];
          const pushRes = yield* runGitCommand(repoDir, pushArgs);
          if (pushRes.exitCode !== 0) {
            return yield* new KiokuMemoryError({
              code: "git",
              operation: "syncGit",
              reason: "Failed to push Kioku event log to remote.",
            });
          }
          pushed = true;
        }
      }

      const finalStatus = yield* inspectGitSyncStatus(repoDir);
      return {
        committed,
        pulled,
        pushed,
        commitSha,
        status: finalStatus,
      } satisfies KiokuGitSyncResult;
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
    getGitSyncStatus,
    syncGit,
    appendEvents,
    loadFoldedState,
  });
});

export const layer = Layer.effect(KiokuMemoryService, make);
