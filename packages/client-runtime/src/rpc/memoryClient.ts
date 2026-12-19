import {
  clientRpcRequiredScopes,
  EnvironmentAuthorizationError,
  type EnvironmentId,
  type KiokuAttempt,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuGitSyncStatus,
  KiokuMemoryGraphSnapshot,
  type KiokuProblem,
  type KiokuSirkeLoop,
  type KiokuSirkeRecord,
  MEMORY_WS_METHODS,
  type MemoryFactLinkInput,
  MemoryFactLinkResult,
  type MemoryFactRetireInput,
  MemoryFactRetireResult,
  type MemoryFactUnlinkInput,
  MemoryFactUnlinkResult,
  type MemoryFactUpsertInput,
  MemoryFactUpsertResult,
  type MemoryGitSyncInput,
  MemoryGitSyncResult,
  type MemoryGraphGetInput,
  type MemoryProblemMergeInput,
  MemoryProblemMergeResult,
  type MemorySimObserveInput,
  MemorySimObserveResult,
  type MemoryWsMethod,
} from "@deva/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-i18n";

import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { MarkedText, messageFromError, translatableMessage } from "../errors/translatable.ts";
import { RpcPermissionGuard } from "./client.ts";

export class MemoryGraphError extends Schema.TaggedError<MemoryGraphError>()("MemoryGraphError", {
  code: Schema.Literals(["validation", "not_found", "self_judge", "conflict", "transport"]),
  message: Schema.String,
  i18nMessage: Schema.optionalKey(MarkedText),
}) {}

const isEnvironmentAuthorizationError = Schema.is(EnvironmentAuthorizationError);
const isMemoryGraphError = Schema.is(MemoryGraphError);

const DEFAULT_FALLBACK_GIT_SYNC: KiokuGitSyncStatus = {
  state: "unavailable",
  uncommittedCount: 0,
  behindCount: 0,
  aheadCount: 0,
};

interface FallbackMemoryStoreEntry {
  snapshot: KiokuMemoryGraphSnapshot;
  nextFactSequence: number;
}

const fallbackStores = new Map<EnvironmentId, FallbackMemoryStoreEntry>();

function cloneFact(fact: KiokuFact): KiokuFact {
  return { ...fact, tags: [...fact.tags] };
}

function cloneProblem(problem: KiokuProblem): KiokuProblem {
  return { ...problem, aliases: [...problem.aliases], tags: [...problem.tags] };
}

function cloneAttempt(attempt: KiokuAttempt): KiokuAttempt {
  return {
    ...attempt,
    ...(attempt.files === undefined ? {} : { files: [...attempt.files] }),
  };
}

function cloneFactLink(link: KiokuFactLink): KiokuFactLink {
  return { ...link };
}

function cloneSirkeLoop(loop: KiokuSirkeLoop): KiokuSirkeLoop {
  return { ...loop };
}

function cloneSirkeRecord(record: KiokuSirkeRecord): KiokuSirkeRecord {
  return {
    ...record,
    findings: [...record.findings],
    evidence: [...record.evidence],
    ...(record.scores === undefined ? {} : { scores: { ...record.scores } }),
  };
}

function cloneSnapshot(snapshot: KiokuMemoryGraphSnapshot): KiokuMemoryGraphSnapshot {
  return {
    schemaVersion: 1,
    scope: { ...snapshot.scope },
    facts: snapshot.facts.map(cloneFact),
    problems: snapshot.problems.map(cloneProblem),
    attempts: snapshot.attempts.map(cloneAttempt),
    factLinks: snapshot.factLinks.map(cloneFactLink),
    sirkeLoops: snapshot.sirkeLoops.map(cloneSirkeLoop),
    sirkeRecords: snapshot.sirkeRecords.map(cloneSirkeRecord),
    ...(snapshot.gitSync === undefined ? {} : { gitSync: { ...snapshot.gitSync } }),
    ...(snapshot.source === undefined ? {} : { source: snapshot.source }),
    ...(snapshot.generatedAt === undefined ? {} : { generatedAt: snapshot.generatedAt }),
  };
}

function nextSequenceFromFacts(facts: ReadonlyArray<KiokuFact>): number {
  let maxSeq = 0;
  for (const fact of facts) {
    const match = /^F-?(\d+)$/.exec(fact.id);
    if (match !== null) {
      const value = Number.parseInt(match[1]!, 10);
      if (Number.isFinite(value) && value > maxSeq) maxSeq = value;
    }
  }
  return maxSeq + 1;
}

function emptyFallbackSnapshot(): KiokuMemoryGraphSnapshot {
  return {
    schemaVersion: 1,
    scope: { allScopes: true },
    facts: [],
    problems: [],
    attempts: [],
    factLinks: [],
    sirkeLoops: [],
    sirkeRecords: [],
    gitSync: { ...DEFAULT_FALLBACK_GIT_SYNC },
    source: "fallback",
  };
}

function getOrCreateFallbackEntry(environmentId: EnvironmentId): FallbackMemoryStoreEntry {
  const existing = fallbackStores.get(environmentId);
  if (existing !== undefined) return existing;
  const created: FallbackMemoryStoreEntry = {
    snapshot: emptyFallbackSnapshot(),
    nextFactSequence: 1,
  };
  fallbackStores.set(environmentId, created);
  return created;
}

function bumpFallbackUncommitted(snapshot: KiokuMemoryGraphSnapshot): KiokuGitSyncStatus {
  const current = snapshot.gitSync ?? DEFAULT_FALLBACK_GIT_SYNC;
  if (current.state === "unavailable") {
    return { ...current };
  }
  return {
    ...current,
    state: "uncommitted",
    uncommittedCount: current.uncommittedCount + 1,
  };
}

function linkIdentityKey(fromId: string, toId: string, edgeType: string): string {
  return `${fromId}\u0000${toId}\u0000${edgeType}`;
}

export function createSampleMemoryGraphSnapshot(scope?: {
  readonly account?: string;
  readonly repo?: string;
}): KiokuMemoryGraphSnapshot {
  const account = scope?.account?.trim() || "personal";
  const repo = scope?.repo?.trim() || "deva-code";
  const ts1 = "2026-12-18T09:00:00.000Z";
  const ts2 = "2026-12-18T14:30:00.000Z";
  const ts3 = "2026-12-19T08:15:00.000Z";

  return {
    schemaVersion: 1,
    scope: {
      account,
      repo,
      allScopes: true,
    },
    facts: [
      {
        id: "F-001",
        title: "Keep raw RPC clients inside rpc/",
        body: "UI state and screens call runtime commands instead of accessing RpcSession directly.",
        type: "decision",
        account,
        repo,
        tags: ["architecture", "rpc", "client-runtime"],
        retired: false,
        author: "arch-lead",
        source: "AGENTS.md",
        created: ts1,
        updated: ts2,
      },
      {
        id: "F-002",
        title: "Force layout must settle to 0 FPS",
        body: "Once kinetic energy and max displacement cross threshold, stop ticking until dragged or reheated.",
        type: "project",
        account,
        repo,
        tags: ["performance", "graph", "canvas"],
        retired: false,
        author: "ui-eng",
        source: "issue-47",
        created: ts1,
        updated: ts3,
      },
      {
        id: "F-003",
        title: "Independent judge invariant for SIM",
        body: "Observing an attempt requires a judge distinct from the attempt author and non-empty evidence.",
        type: "reference",
        account,
        repo,
        tags: ["sim", "verification", "circle-rule"],
        retired: false,
        author: "sim-owner",
        source: "kioku-spec",
        created: ts1,
        updated: ts2,
      },
      {
        id: "F-004",
        title: "Prefer calm neutral surfaces with semantic accents",
        body: "Reserve strong accent color for active focus, winners, and warning states.",
        type: "user",
        account,
        repo: "",
        tags: ["design", "graph"],
        retired: false,
        author: "owner",
        source: "preferences",
        created: ts1,
        updated: ts1,
      },
      {
        id: "F-005",
        title: "Separate memory write scopes from WsRpcGroup",
        body: "Check MEMORY_GUARDED_RPC_SCOPES inside clientRpcRequiredScopes until server handlers register.",
        type: "decision",
        account,
        repo,
        tags: ["rpc", "auth", "client-runtime"],
        retired: false,
        author: "arch-lead",
        source: "issue-47",
        created: ts2,
        updated: ts3,
      },
      {
        id: "F-006",
        title: "Legacy continuous requestAnimationFrame spring loop",
        body: "Superseded because un-damped continuous frames pegged 120Hz laptops.",
        type: "project",
        account,
        repo,
        tags: ["performance", "graph"],
        retired: true,
        retired_at: ts3,
        author: "ui-eng",
        source: "prototype",
        created: ts1,
        updated: ts3,
      },
    ],
    problems: [
      {
        id: "P-001",
        slug: "gpu-peg-on-large-graph",
        title: "Large memory graph pegs GPU at 120Hz",
        root_cause: "Continuous un-damped physics ticks with O(N^2) repulsion over 250 nodes.",
        status: "open",
        aliases: ["P-000"],
        account,
        repo,
        tags: ["performance", "graph"],
        created: ts1,
        updated: ts3,
      },
      {
        id: "P-002",
        slug: "read-only-write-leak",
        title: "Read-only session attempted memory mutation",
        root_cause: "Write commands lacked client-side permissionAtom and scope guard.",
        status: "resolved",
        aliases: [],
        account,
        repo,
        tags: ["auth", "rpc"],
        created: ts1,
        updated: ts2,
      },
    ],
    attempts: [
      {
        id: "A-001",
        problem_id: "P-001",
        author: "agent-alpha",
        prediction: "Throttle requestAnimationFrame to 30fps without settling",
        status: "observed",
        judge: "reviewer-beta",
        verdict: "fail",
        evidence: "Idle tab still redraws every 33ms after layout stops moving.",
        passed: 1,
        total: 3,
        score: 0.33,
        files: ["packages/client-runtime/src/state/memoryGraphLayout.ts"],
        created: ts1,
        observed_at: ts2,
      },
      {
        id: "A-002",
        problem_id: "P-002",
        author: "agent-alpha",
        prediction: "Guard memory.* write methods with AuthOrchestrationOperateScope",
        status: "observed",
        judge: "reviewer-beta",
        verdict: "pass",
        evidence: "Read-only session permissionAtom evaluates false and rejects writes.",
        passed: 4,
        total: 4,
        score: 1,
        files: ["packages/contracts/src/clientRpcPermissions.ts"],
        created: ts1,
        observed_at: ts2,
      },
      {
        id: "A-003",
        problem_id: "P-001",
        author: "agent-gamma",
        prediction: "Damped spatial-grid layout settles to 0 ticks under 240 steps for 250 nodes",
        status: "pending",
        files: ["packages/client-runtime/src/state/memoryGraphLayout.ts"],
        created: ts3,
      },
    ],
    factLinks: [
      {
        from_id: "F-002",
        to_id: "F-006",
        edge_type: "supersedes",
        note: "Damped settle replaces continuous rAF loop",
        weight: 1.2,
        account,
        repo,
        created: ts2,
        updated: ts3,
      },
      {
        from_id: "F-002",
        to_id: "P-001",
        edge_type: "belongs_to",
        note: "Design constraint for GPU peg fix",
        weight: 1.0,
        account,
        repo,
        created: ts2,
        updated: ts2,
      },
      {
        from_id: "F-005",
        to_id: "F-001",
        edge_type: "relates_to",
        note: "Keeps permission seam aligned with RPC boundary",
        weight: 1.0,
        account,
        repo,
        created: ts2,
        updated: ts2,
      },
      {
        from_id: "F-005",
        to_id: "P-002",
        edge_type: "belongs_to",
        weight: 1.0,
        account,
        repo,
        created: ts2,
        updated: ts2,
      },
    ],
    sirkeLoops: [
      {
        id: "S-001",
        slug: "graph-settle-beam",
        title: "Orthogonal beam for 250-node graph settling",
        status: "open",
        account,
        repo,
        author: "orch-1",
        summary: "Compare damping + spatial grid against pure radial tree and quadtree.",
        problem_id: "P-001",
        attempt_id: "A-003",
        max_depth: 3,
        max_depth_seen: 2,
        budget: 6,
        spoke_count: 4,
        record_count: 5,
        winner_record_id: "R-003",
        best_record_id: "R-005",
        created: ts2,
        updated: ts3,
      },
    ],
    sirkeRecords: [
      {
        id: "R-001",
        sirke_id: "S-001",
        op: "spoke",
        kind: "spoke",
        depth: 0,
        axis: "",
        axis_label: "",
        status: "no-go",
        author: "agent-alpha",
        summary: "Baseline O(N^2) pairwise repulsion without settle gate",
        findings: ["Excessive idle repaints"],
        evidence: ["250-node step cost scales quadratically"],
        problem_id: "P-001",
        attempt_id: "A-001",
        created: ts2,
      },
      {
        id: "R-002",
        sirke_id: "S-001",
        parent_record_id: "R-001",
        op: "probe",
        kind: "spoke",
        depth: 1,
        axis: "A",
        axis_label: "premise",
        status: "no-go",
        author: "probe-a",
        summary: "Static precomputed grid without spring relaxation",
        findings: ["Hides cluster topology"],
        evidence: ["Edges cross densely across unrelated clusters"],
        assumption: "Users do not need force clustering",
        scores: { readability: 0.4, speed: 1.0 },
        problem_id: "P-001",
        created: ts2,
      },
      {
        id: "R-003",
        sirke_id: "S-001",
        parent_record_id: "R-001",
        op: "probe",
        kind: "spoke",
        depth: 1,
        axis: "B",
        axis_label: "approach",
        status: "winner",
        author: "probe-b",
        summary: "Damped velocity + spatial hash grid culling (>60 nodes) + zero-tick settle",
        findings: ["Converges under 180 iterations for 250 nodes", "Zero ticks after settle"],
        evidence: ["Referential identity preserved on post-settle steps"],
        scores: { readability: 0.92, speed: 0.96 },
        problem_id: "P-001",
        attempt_id: "A-003",
        winner_record_id: "R-003",
        created: ts2,
      },
      {
        id: "R-004",
        sirke_id: "S-001",
        parent_record_id: "R-001",
        op: "probe",
        kind: "spoke",
        depth: 1,
        axis: "C",
        axis_label: "scope",
        status: "pruned",
        author: "probe-c",
        summary: "Hard-cap graph at 50 nodes",
        findings: ["Drops legitimate workspace memory"],
        evidence: ["Fails 250-node target"],
        problem_id: "P-001",
        created: ts2,
      },
      {
        id: "R-005",
        sirke_id: "S-001",
        parent_record_id: "R-003",
        op: "turn",
        kind: "turn",
        depth: 2,
        axis: "B",
        axis_label: "approach",
        status: "passed",
        author: "probe-b",
        summary: "Add viewport culling and interactive node pin/release reheat",
        findings: ["Dragging re-settles cleanly without pegging GPU"],
        evidence: ["250-node viewport culling trims off-screen nodes"],
        scores: { readability: 0.95, speed: 0.98 },
        problem_id: "P-001",
        best_record_id: "R-005",
        created: ts3,
      },
    ],
    gitSync: { ...DEFAULT_FALLBACK_GIT_SYNC },
    source: "fallback",
    generatedAt: ts3,
  };
}

export function seedFallbackMemoryGraph(
  environmentId: EnvironmentId,
  snapshot: KiokuMemoryGraphSnapshot,
): KiokuMemoryGraphSnapshot {
  const cloned = cloneSnapshot({
    ...snapshot,
    source: snapshot.source ?? "fallback",
    gitSync: snapshot.gitSync ?? { ...DEFAULT_FALLBACK_GIT_SYNC },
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

const currentIsoTimestamp = Effect.fn("MemoryRpc.currentIsoTimestamp")(function* () {
  const millis = yield* Clock.currentTimeMillis;
  return DateTime.formatIso(DateTime.makeUnsafe(millis));
});

export const withMemoryPermissionGuard =
  (
    authorize: (
      environmentId: EnvironmentId,
      method: string,
      input: unknown,
    ) => Effect.Effect<void, EnvironmentAuthorizationError>,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, RpcPermissionGuard, { authorize });

const authorizeMemoryRequest = Effect.fn("MemoryRpc.authorize")(function* (
  method: MemoryWsMethod,
  input: unknown,
) {
  if (clientRpcRequiredScopes(method, input).length === 0) return;
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const guard = yield* RpcPermissionGuard;
  yield* guard.authorize(supervisor.target.environmentId, method, input);
});

const tryInvokeServerMemoryRpc = Effect.fn("MemoryRpc.tryInvokeServer")(function* <
  Input,
  S extends Schema.Top & { readonly DecodingServices: never },
>(method: MemoryWsMethod, input: Input, resultSchema: S) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const sessionOption = yield* SubscriptionRef.get(supervisor.session);
  if (Option.isNone(sessionOption)) {
    return Option.none<S["Type"]>();
  }
  const session = sessionOption.value;
  const configOption = yield* Effect.option(session.initialConfig);
  if (
    Option.isNone(configOption) ||
    configOption.value.environment.capabilities.kiokuMemory !== true
  ) {
    return Option.none<S["Type"]>();
  }
  const dynamicClient = session.client as unknown as Record<string, unknown>;
  const rpcHandler = dynamicClient[method];
  if (typeof rpcHandler !== "function") {
    return Option.none<S["Type"]>();
  }
  type DynamicMemoryRpcError = EnvironmentAuthorizationError | MemoryGraphError | Error;
  const invoke = rpcHandler as (payload: Input) => Effect.Effect<unknown, DynamicMemoryRpcError>;
  const raw = yield* invoke(input).pipe(
    Effect.mapError((error) => {
      if (isEnvironmentAuthorizationError(error) || isMemoryGraphError(error)) {
        return error;
      }
      return new MemoryGraphError({ code: "transport", ...messageFromError(error) });
    }),
  );
  const decoded = yield* Schema.decodeUnknownEffect(resultSchema)(raw).pipe(
    Effect.mapError(
      (decodeError) =>
        new MemoryGraphError({
          code: "transport",
          message: `Invalid ${method} response: ${decodeError.message}`,
        }),
    ),
  );
  return Option.some(decoded);
});

function filterFallbackSnapshot(
  snapshot: KiokuMemoryGraphSnapshot,
  input: MemoryGraphGetInput,
): KiokuMemoryGraphSnapshot {
  const allScopes = input.allScopes ?? true;
  const accountFilter = allScopes ? "" : (input.account?.trim() ?? "");
  const repoFilter = allScopes ? "" : (input.repo?.trim() ?? "");
  const includeRetired = input.includeRetired ?? true;

  const matchesScope = (item: { readonly account: string; readonly repo: string }) =>
    (accountFilter === "" || item.account === accountFilter) &&
    (repoFilter === "" || item.repo === repoFilter);

  const facts = snapshot.facts
    .filter((fact) => matchesScope(fact) && (includeRetired || !fact.retired))
    .map(cloneFact);
  const problems = snapshot.problems.filter(matchesScope).map(cloneProblem);
  const problemIds = new Set(problems.map((problem) => problem.id));
  const attempts = snapshot.attempts
    .filter((attempt) => allScopes || problemIds.has(attempt.problem_id))
    .map(cloneAttempt);
  const sirkeLoops = snapshot.sirkeLoops
    .filter(
      (loop) =>
        matchesScope(loop) || (loop.problem_id !== undefined && problemIds.has(loop.problem_id)),
    )
    .map(cloneSirkeLoop);
  const loopIds = new Set(sirkeLoops.map((loop) => loop.id));
  const sirkeRecords = snapshot.sirkeRecords
    .filter((record) => loopIds.has(record.sirke_id))
    .map(cloneSirkeRecord);

  const visibleEndpoints = new Set<string>([
    ...facts.map((fact) => fact.id),
    ...problems.map((problem) => problem.id),
  ]);
  const factLinks = snapshot.factLinks
    .filter(
      (link) =>
        visibleEndpoints.has(link.from_id) &&
        visibleEndpoints.has(link.to_id) &&
        (allScopes || matchesScope(link)),
    )
    .map(cloneFactLink);

  return {
    schemaVersion: 1,
    scope: {
      ...(input.account === undefined
        ? snapshot.scope.account === undefined
          ? {}
          : { account: snapshot.scope.account }
        : { account: input.account }),
      ...(input.repo === undefined
        ? snapshot.scope.repo === undefined
          ? {}
          : { repo: snapshot.scope.repo }
        : { repo: input.repo }),
      allScopes,
    },
    facts,
    problems,
    attempts,
    factLinks,
    sirkeLoops,
    sirkeRecords,
    gitSync: { ...(snapshot.gitSync ?? DEFAULT_FALLBACK_GIT_SYNC) },
    source: "fallback",
    ...(snapshot.generatedAt === undefined ? {} : { generatedAt: snapshot.generatedAt }),
  };
}

export const fetchMemoryGraph = Effect.fn("MemoryRpc.fetchGraph")(function* (
  input: MemoryGraphGetInput = {},
): Effect.fn.Return<
  KiokuMemoryGraphSnapshot,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.graphGet,
    input,
    KiokuMemoryGraphSnapshot,
  );
  if (Option.isSome(remote)) {
    return {
      ...remote.value,
      source: remote.value.source ?? "server",
    };
  }
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  return filterFallbackSnapshot(entry.snapshot, input);
});

export const upsertMemoryFact = Effect.fn("MemoryRpc.upsertFact")(function* (
  input: MemoryFactUpsertInput,
): Effect.fn.Return<
  MemoryFactUpsertResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.factUpsert, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.factUpsert,
    input,
    MemoryFactUpsertResult,
  );
  if (Option.isSome(remote)) return remote.value;

  const trimmedTitle = input.title.trim();
  if (trimmedTitle.length === 0) {
    return yield* new MemoryGraphError({
      code: "validation",
      ...translatableMessage(msg`Fact title is required.`),
    });
  }
  if (input.id !== undefined && !/^F.+/.test(input.id.trim())) {
    return yield* new MemoryGraphError({
      code: "validation",
      ...translatableMessage(msg`Fact ID must start with F.`),
    });
  }

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const now = yield* currentIsoTimestamp();
  const normalizedTags = [...new Set(input.tags.map((tag) => tag.trim()).filter(Boolean))];
  const existingIndex =
    input.id === undefined ? -1 : entry.snapshot.facts.findIndex((fact) => fact.id === input.id);

  let saved: KiokuFact;
  let nextFacts: ReadonlyArray<KiokuFact>;
  if (existingIndex >= 0) {
    const existing = entry.snapshot.facts[existingIndex]!;
    saved = {
      ...existing,
      title: trimmedTitle,
      body: input.body,
      type: input.type,
      account: input.account,
      repo: input.repo,
      tags: normalizedTags,
      updated: now,
    };
    nextFacts = entry.snapshot.facts.map((fact, idx) => (idx === existingIndex ? saved : fact));
  } else {
    let nextId = input.id?.trim();
    if (nextId === undefined) {
      const existingIds = new Set(entry.snapshot.facts.map((fact) => fact.id));
      do {
        nextId = `F-${String(entry.nextFactSequence).padStart(3, "0")}`;
        entry.nextFactSequence += 1;
      } while (existingIds.has(nextId));
    }
    saved = {
      id: nextId,
      title: trimmedTitle,
      body: input.body,
      type: input.type,
      account: input.account,
      repo: input.repo,
      tags: normalizedTags,
      retired: false,
      created: now,
      updated: now,
    };
    nextFacts = [...entry.snapshot.facts, saved];
  }

  entry.snapshot = {
    ...entry.snapshot,
    facts: nextFacts,
    gitSync: bumpFallbackUncommitted(entry.snapshot),
  };
  return { fact: cloneFact(saved) };
});

export const retireMemoryFact = Effect.fn("MemoryRpc.retireFact")(function* (
  input: MemoryFactRetireInput,
): Effect.fn.Return<
  MemoryFactRetireResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.factRetire, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.factRetire,
    input,
    MemoryFactRetireResult,
  );
  if (Option.isSome(remote)) return remote.value;

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const existingIndex = entry.snapshot.facts.findIndex((fact) => fact.id === input.id);
  if (existingIndex < 0) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Fact ${{ id: input.id }} was not found.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const existing = entry.snapshot.facts[existingIndex]!;
  const { retired_at: _previousRetiredAt, ...baseFact } = existing;
  const updatedFact: KiokuFact = input.retired
    ? { ...baseFact, retired: true, retired_at: now, updated: now }
    : { ...baseFact, retired: false, updated: now };

  entry.snapshot = {
    ...entry.snapshot,
    facts: entry.snapshot.facts.map((fact, idx) => (idx === existingIndex ? updatedFact : fact)),
    gitSync: bumpFallbackUncommitted(entry.snapshot),
  };
  return { fact: cloneFact(updatedFact) };
});

export const linkMemoryFacts = Effect.fn("MemoryRpc.linkFacts")(function* (
  input: MemoryFactLinkInput,
): Effect.fn.Return<
  MemoryFactLinkResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.factLink, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.factLink,
    input,
    MemoryFactLinkResult,
  );
  if (Option.isSome(remote)) return remote.value;

  if (input.from_id === input.to_id) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Cannot link a memory node to itself.`),
    });
  }

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const validEndpoints = new Set<string>([
    ...entry.snapshot.facts.map((fact) => fact.id),
    ...entry.snapshot.problems.map((problem) => problem.id),
  ]);
  if (!validEndpoints.has(input.from_id) || !validEndpoints.has(input.to_id)) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Both link endpoints must exist in the memory graph.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const targetKey = linkIdentityKey(input.from_id, input.to_id, input.edge_type);
  const existingIndex = entry.snapshot.factLinks.findIndex(
    (link) => linkIdentityKey(link.from_id, link.to_id, link.edge_type) === targetKey,
  );

  let saved: KiokuFactLink;
  let nextLinks: ReadonlyArray<KiokuFactLink>;
  if (existingIndex >= 0) {
    const existing = entry.snapshot.factLinks[existingIndex]!;
    saved = {
      ...existing,
      ...(input.note === undefined ? {} : { note: input.note }),
      weight: input.weight ?? existing.weight,
      account: input.account ?? existing.account,
      repo: input.repo ?? existing.repo,
      updated: now,
    };
    nextLinks = entry.snapshot.factLinks.map((link, idx) => (idx === existingIndex ? saved : link));
  } else {
    saved = {
      from_id: input.from_id,
      to_id: input.to_id,
      edge_type: input.edge_type,
      ...(input.note === undefined ? {} : { note: input.note }),
      weight: input.weight ?? 1.0,
      account: input.account ?? entry.snapshot.scope.account ?? "",
      repo: input.repo ?? entry.snapshot.scope.repo ?? "",
      created: now,
      updated: now,
    };
    nextLinks = [...entry.snapshot.factLinks, saved];
  }

  entry.snapshot = {
    ...entry.snapshot,
    factLinks: nextLinks,
    gitSync: bumpFallbackUncommitted(entry.snapshot),
  };
  return { link: cloneFactLink(saved) };
});

export const unlinkMemoryFacts = Effect.fn("MemoryRpc.unlinkFacts")(function* (
  input: MemoryFactUnlinkInput,
): Effect.fn.Return<
  MemoryFactUnlinkResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.factUnlink, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.factUnlink,
    input,
    MemoryFactUnlinkResult,
  );
  if (Option.isSome(remote)) return remote.value;

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const targetKey = linkIdentityKey(input.from_id, input.to_id, input.edge_type);
  const remaining = entry.snapshot.factLinks.filter(
    (link) => linkIdentityKey(link.from_id, link.to_id, link.edge_type) !== targetKey,
  );
  const removed = remaining.length !== entry.snapshot.factLinks.length;
  if (removed) {
    entry.snapshot = {
      ...entry.snapshot,
      factLinks: remaining,
      gitSync: bumpFallbackUncommitted(entry.snapshot),
    };
  }
  return { removed };
});

export const observeMemoryAttempt = Effect.fn("MemoryRpc.observeAttempt")(function* (
  input: MemorySimObserveInput,
): Effect.fn.Return<
  MemorySimObserveResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.simObserve, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.simObserve,
    input,
    MemorySimObserveResult,
  );
  if (Option.isSome(remote)) return remote.value;

  const trimmedJudge = input.judge.trim();
  const trimmedEvidence = input.evidence.trim();
  if (trimmedJudge.length === 0) {
    return yield* new MemoryGraphError({
      code: "validation",
      ...translatableMessage(msg`An independent judge name is required.`),
    });
  }
  if (trimmedEvidence.length === 0) {
    return yield* new MemoryGraphError({
      code: "validation",
      ...translatableMessage(msg`Observation evidence cannot be empty.`),
    });
  }

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const attemptIndex = entry.snapshot.attempts.findIndex(
    (attempt) => attempt.id === input.attempt_id,
  );
  if (attemptIndex < 0) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Attempt ${{ id: input.attempt_id }} was not found.`),
    });
  }

  const existing = entry.snapshot.attempts[attemptIndex]!;
  if (trimmedJudge.toLowerCase() === existing.author.trim().toLowerCase()) {
    return yield* new MemoryGraphError({
      code: "self_judge",
      ...translatableMessage(msg`The judge cannot be the same as the attempt author.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const score =
    input.passed !== undefined && input.total !== undefined && input.total > 0
      ? input.passed / input.total
      : existing.score;

  const updatedAttempt: KiokuAttempt = {
    ...existing,
    status: "observed",
    judge: trimmedJudge,
    verdict: input.verdict,
    evidence: trimmedEvidence,
    ...(input.passed === undefined ? {} : { passed: input.passed }),
    ...(input.total === undefined ? {} : { total: input.total }),
    ...(score === undefined ? {} : { score }),
    observed_at: now,
  };

  entry.snapshot = {
    ...entry.snapshot,
    attempts: entry.snapshot.attempts.map((attempt, idx) =>
      idx === attemptIndex ? updatedAttempt : attempt,
    ),
    gitSync: bumpFallbackUncommitted(entry.snapshot),
  };
  return { attempt: cloneAttempt(updatedAttempt) };
});

export const mergeMemoryProblems = Effect.fn("MemoryRpc.mergeProblems")(function* (
  input: MemoryProblemMergeInput,
): Effect.fn.Return<
  MemoryProblemMergeResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.problemMerge, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.problemMerge,
    input,
    MemoryProblemMergeResult,
  );
  if (Option.isSome(remote)) return remote.value;

  if (input.source_problem_id === input.target_problem_id) {
    return yield* new MemoryGraphError({
      code: "conflict",
      ...translatableMessage(msg`Cannot merge a problem into itself.`),
    });
  }

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const sourceProblem = entry.snapshot.problems.find(
    (problem) => problem.id === input.source_problem_id,
  );
  const targetProblem = entry.snapshot.problems.find(
    (problem) => problem.id === input.target_problem_id,
  );
  if (sourceProblem === undefined || targetProblem === undefined) {
    return yield* new MemoryGraphError({
      code: "not_found",
      ...translatableMessage(msg`Both source and target problems must exist to merge.`),
    });
  }

  const now = yield* currentIsoTimestamp();
  const mergedAliases = [
    ...new Set([...targetProblem.aliases, sourceProblem.id, ...sourceProblem.aliases]),
  ].filter((alias) => alias !== targetProblem.id);
  const mergedTags = [...new Set([...targetProblem.tags, ...sourceProblem.tags])];

  const updatedTarget: KiokuProblem = {
    ...targetProblem,
    aliases: mergedAliases,
    tags: mergedTags,
    updated: now,
  };

  const nextProblems = entry.snapshot.problems
    .filter((problem) => problem.id !== sourceProblem.id)
    .map((problem) => (problem.id === targetProblem.id ? updatedTarget : problem));

  const nextAttempts = entry.snapshot.attempts.map((attempt) =>
    attempt.problem_id === sourceProblem.id
      ? { ...attempt, problem_id: targetProblem.id }
      : attempt,
  );

  const nextSirkeLoops = entry.snapshot.sirkeLoops.map((loop) =>
    loop.problem_id === sourceProblem.id ? { ...loop, problem_id: targetProblem.id } : loop,
  );

  const nextSirkeRecords = entry.snapshot.sirkeRecords.map((record) =>
    record.problem_id === sourceProblem.id ? { ...record, problem_id: targetProblem.id } : record,
  );

  const dedupedLinks = new Map<string, KiokuFactLink>();
  for (const link of entry.snapshot.factLinks) {
    const fromId = link.from_id === sourceProblem.id ? targetProblem.id : link.from_id;
    const toId = link.to_id === sourceProblem.id ? targetProblem.id : link.to_id;
    if (fromId === toId) continue;
    const key = linkIdentityKey(fromId, toId, link.edge_type);
    if (!dedupedLinks.has(key)) {
      dedupedLinks.set(key, {
        ...link,
        from_id: fromId,
        to_id: toId,
        updated: fromId !== link.from_id || toId !== link.to_id ? now : link.updated,
      });
    }
  }

  entry.snapshot = {
    ...entry.snapshot,
    problems: nextProblems,
    attempts: nextAttempts,
    sirkeLoops: nextSirkeLoops,
    sirkeRecords: nextSirkeRecords,
    factLinks: [...dedupedLinks.values()],
    gitSync: bumpFallbackUncommitted(entry.snapshot),
  };

  return {
    targetProblem: cloneProblem(updatedTarget),
    mergedProblemId: sourceProblem.id,
  };
});

export const syncMemoryGit = Effect.fn("MemoryRpc.syncGit")(function* (
  input: MemoryGitSyncInput = {},
): Effect.fn.Return<
  MemoryGitSyncResult,
  MemoryGraphError | EnvironmentAuthorizationError,
  EnvironmentSupervisor.EnvironmentSupervisor
> {
  yield* authorizeMemoryRequest(MEMORY_WS_METHODS.gitSync, input);
  const remote = yield* tryInvokeServerMemoryRpc(
    MEMORY_WS_METHODS.gitSync,
    input,
    MemoryGitSyncResult,
  );
  if (Option.isSome(remote)) return remote.value;

  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const entry = getOrCreateFallbackEntry(supervisor.target.environmentId);
  const now = yield* currentIsoTimestamp();
  const nextGitSync: KiokuGitSyncStatus = {
    state: "clean",
    branch: entry.snapshot.gitSync?.branch ?? "local-preview",
    uncommittedCount: 0,
    behindCount: 0,
    aheadCount: 0,
    lastSyncedAt: now,
  };
  entry.snapshot = {
    ...entry.snapshot,
    gitSync: nextGitSync,
  };
  return { gitSync: { ...nextGitSync } };
});
