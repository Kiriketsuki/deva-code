import {
  type AuthEnvironmentScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  EnvironmentId,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuMemoryGraphSnapshot,
  MEMORY_WS_METHODS,
} from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as RpcHttp from "../rpc/http.ts";
import type { RpcSession } from "../rpc/session.ts";
import {
  buildMemoryGraphViewModel,
  createMemoryGraphState,
  createMemoryLayoutState,
  createSampleMemoryGraphSnapshot,
  cullMemoryLayoutViewport,
  getMemoryNodeNeighborhood,
  pinMemoryLayoutNode,
  reheatMemoryLayout,
  releaseMemoryLayoutNode,
  resetFallbackMemoryGraph,
  runMemoryLayoutToConvergence,
  seedFallbackMemoryGraph,
  stepMemoryLayout,
} from "./memoryGraph.ts";
import { awaitAtomResult } from "./runtime.ts";
import { createEnvironmentSessionAtoms } from "./session.ts";

function buildLargeFactSnapshot(count: number): KiokuMemoryGraphSnapshot {
  const repos = ["deva-code", "agenKic-hub", "kioku-core", "mobile-shell", "relay-edge"];
  const types = ["user", "project", "reference", "decision"] as const;
  const facts: Array<KiokuFact> = [];
  const factLinks: Array<KiokuFactLink> = [];
  const created = "2026-12-19T00:00:00.000Z";

  for (let i = 0; i < count; i += 1) {
    const id = `F-${String(i + 1).padStart(4, "0")}`;
    const repo = repos[i % repos.length]!;
    facts.push({
      id,
      title: `Fact ${i + 1}`,
      body: `Body for fact ${i + 1}`,
      type: types[i % types.length]!,
      account: i % 2 === 0 ? "personal" : "work",
      repo,
      tags: [`group-${i % 10}`, repo],
      retired: false,
      created,
      updated: created,
    });
    if (i > 0 && i % 3 === 0) {
      factLinks.push({
        from_id: id,
        to_id: `F-${String(i).padStart(4, "0")}`,
        edge_type: "relates_to",
        weight: 1.0,
        account: "personal",
        repo,
        created,
        updated: created,
      });
    }
  }

  return {
    schemaVersion: 1,
    scope: { allScopes: true },
    facts,
    problems: [],
    attempts: [],
    factLinks,
    sirkeLoops: [],
    sirkeRecords: [],
    source: "fallback",
  };
}

function makeConnectedState(): SupervisorConnectionState {
  return {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    network: "online",
    phase: "connected",
    attempt: 1,
    generation: 1,
  };
}

function makeSessionResponse(scopes: ReadonlyArray<AuthEnvironmentScope>): AuthSessionState {
  return {
    authenticated: true,
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: [],
      sessionMethods: [],
      sessionCookieName: "t3_session",
    },
    scopes,
  };
}

const makeMemoryTestHarness = Effect.fn("MemoryGraphTest.makeHarness")(function* (options: {
  readonly environmentId: string;
  readonly scopes: ReadonlyArray<AuthEnvironmentScope>;
  readonly kiokuMemoryCapability?: boolean;
  readonly rpcOverrides?: Record<string, (input: unknown) => Effect.Effect<unknown, Error>>;
}) {
  const envId = EnvironmentId.make(options.environmentId);
  resetFallbackMemoryGraph(envId);
  yield* Effect.addFinalizer(() => Effect.sync(() => resetFallbackMemoryGraph(envId)));

  const target = new PrimaryConnectionTarget({
    environmentId: envId,
    label: `Memory env ${options.environmentId}`,
    httpBaseUrl: "https://memory.example.test",
    wsBaseUrl: "wss://memory.example.test",
  });
  const prepared: PreparedConnection = {
    environmentId: envId,
    label: target.label,
    httpBaseUrl: target.httpBaseUrl,
    socketUrl: "wss://memory.example.test/ws",
    httpAuthorization: { _tag: "Bearer", token: "test-token" },
    target,
  };

  const rpcSession = {
    client: (options.rpcOverrides ?? {}) as unknown as RpcSession["client"],
    initialConfig: Effect.succeed({
      environment: {
        capabilities: {
          repositoryIdentity: false,
          ...(options.kiokuMemoryCapability === true ? { kiokuMemory: true } : {}),
        },
      },
    }),
    closed: Effect.never,
  } as unknown as RpcSession;

  const stateRef = yield* SubscriptionRef.make(makeConnectedState());
  const sessionRef = yield* SubscriptionRef.make(Option.some(rpcSession));
  const preparedRef = yield* SubscriptionRef.make(Option.some(prepared));

  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target,
    state: stateRef,
    session: sessionRef,
    prepared: preparedRef,
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);

  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _id,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);

  const envRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    stateChanges: () => SubscriptionRef.changes(stateRef),
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);

  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, envRegistry),
      RpcHttp.layerRemoteHttpClient(() =>
        Promise.resolve(Response.json(makeSessionResponse(options.scopes))),
      ),
      Layer.succeed(Clock.Clock, yield* Clock.Clock),
    ),
  );

  const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (reg) =>
    Effect.sync(() => reg.dispose()),
  );

  // Prime session state atom so permissionAtom & authorize see the resolved grants immediately.
  const sessionAtoms = createEnvironmentSessionAtoms(runtime);
  yield* awaitAtomResult(registry, sessionAtoms.sessionStateAtom(envId));

  const memory = createMemoryGraphState(runtime);
  return { envId, registry, memory };
});

describe("memoryGraph layout & view model", () => {
  it("converges deterministically in bounded iterations with 0 ticks after settling", () => {
    const sample = createSampleMemoryGraphSnapshot();
    const viewModel = buildMemoryGraphViewModel(sample, {
      layer: "combined",
      includeRetired: true,
    });

    const settledA = runMemoryLayoutToConvergence(viewModel);
    const settledB = runMemoryLayoutToConvergence(viewModel);

    expect(settledA.settled).toBe(true);
    expect(settledA.iteration).toBeGreaterThan(0);
    expect(settledA.iteration).toBeLessThanOrEqual(240);
    expect(settledA.kineticEnergy).toBe(0);
    expect(settledA.maxDisplacement).toBe(0);

    // Determinism across repeated runs.
    expect(settledA.nodes.map((node) => [node.id, node.x, node.y])).toEqual(
      settledB.nodes.map((node) => [node.id, node.x, node.y]),
    );

    // Zero ticks after settling: strict referential identity on extra steps.
    expect(stepMemoryLayout(settledA)).toBe(settledA);
    expect(stepMemoryLayout(settledA)).toBe(settledA);

    // Pinning/dragging reheats and re-settles cleanly.
    const dragged = pinMemoryLayoutNode(settledA, "F-001", 400, -180);
    expect(dragged.settled).toBe(false);
    const draggedNode = dragged.nodes.find((node) => node.id === "F-001");
    expect(draggedNode?.pinned).toBe(true);
    expect(draggedNode?.x).toBe(400);
    expect(draggedNode?.y).toBe(-180);

    let relaxed = dragged;
    while (!relaxed.settled) {
      relaxed = stepMemoryLayout(relaxed);
    }
    expect(relaxed.settled).toBe(true);
    expect(stepMemoryLayout(relaxed)).toBe(relaxed);

    const released = releaseMemoryLayoutNode(relaxed, "F-001");
    expect(released.settled).toBe(false);
    expect(released.nodes.find((node) => node.id === "F-001")?.pinned).toBe(false);

    const reheated = reheatMemoryLayout(settledA, 0.6);
    expect(reheated.settled).toBe(false);
    expect(reheated.iteration).toBe(0);
  });

  it("converges cleanly on 250 nodes and culls off-screen nodes via viewport culling", () => {
    const largeSnapshot = buildLargeFactSnapshot(250);
    const viewModel = buildMemoryGraphViewModel(largeSnapshot, { layer: "facts" });
    expect(viewModel.nodes).toHaveLength(250);

    const initial = createMemoryLayoutState(viewModel);
    expect(initial.settled).toBe(false);

    const settled = runMemoryLayoutToConvergence(viewModel);
    expect(settled.settled).toBe(true);
    expect(settled.iteration).toBeLessThanOrEqual(240);
    expect(stepMemoryLayout(settled)).toBe(settled);
    for (const node of settled.nodes) {
      expect(Number.isFinite(node.x)).toBe(true);
      expect(Number.isFinite(node.y)).toBe(true);
      expect(node.vx).toBe(0);
      expect(node.vy).toBe(0);
    }

    const tightViewport = { minX: -120, minY: -120, maxX: 120, maxY: 120 };
    const culled = cullMemoryLayoutViewport(settled, viewModel.edges, tightViewport, 16);
    expect(culled.nodes.length).toBeLessThan(settled.nodes.length);
    for (const node of culled.nodes) {
      expect(culled.visibleNodeIds.has(node.id)).toBe(true);
    }
    for (const edge of culled.edges) {
      expect(culled.visibleNodeIds.has(edge.source) || culled.visibleNodeIds.has(edge.target)).toBe(
        true,
      );
    }
  });

  it("filters by layer, query, scope, factType, tag, retired toggle, and computes 1-hop neighborhood", () => {
    const sample = createSampleMemoryGraphSnapshot();

    const factsActive = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      includeRetired: false,
    });
    expect(factsActive.nodes.every((node) => node.kind === "fact")).toBe(true);
    expect(factsActive.nodes.some((node) => node.id === "F-006")).toBe(false);
    expect(factsActive.stats.retiredFactCount).toBe(0);

    const factsWithRetired = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      includeRetired: true,
    });
    expect(factsWithRetired.nodes.some((node) => node.id === "F-006")).toBe(true);
    expect(factsWithRetired.stats.retiredFactCount).toBe(1);

    const decisionOnly = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      factType: "decision",
      tag: "rpc",
      repo: "deva-code",
      account: "personal",
    });
    expect(decisionOnly.nodes.map((node) => node.id).sort()).toEqual(["F-001", "F-005"]);

    const attemptsOnly = buildMemoryGraphViewModel(sample, { layer: "attempts" });
    expect(attemptsOnly.nodes.some((node) => node.kind === "fact")).toBe(false);
    expect(attemptsOnly.stats.problemCount).toBe(2);
    expect(attemptsOnly.stats.attemptCount).toBe(3);
    expect(attemptsOnly.stats.sirkeLoopCount).toBe(1);
    expect(attemptsOnly.stats.sirkeRecordCount).toBe(5);
    expect(attemptsOnly.edges.some((edge) => edge.kind === "sirke_record_parent")).toBe(true);

    // Search for a leaf Sirke record retains its parent chain up to the problem.
    const sirkeSearch = buildMemoryGraphViewModel(sample, {
      layer: "attempts",
      query: "viewport culling",
    });
    const sirkeIds = new Set(sirkeSearch.nodes.map((node) => node.id));
    expect(sirkeIds.has("P-001")).toBe(true);
    expect(sirkeIds.has("S-001")).toBe(true);
    expect(sirkeIds.has("R-001")).toBe(true);
    expect(sirkeIds.has("R-003")).toBe(true);
    expect(sirkeIds.has("R-005")).toBe(true);

    const combined = buildMemoryGraphViewModel(sample, {
      layer: "combined",
      includeRetired: true,
    });
    const neighborhood = getMemoryNodeNeighborhood(combined.edges, "F-002");
    expect(neighborhood.focusId).toBe("F-002");
    expect(neighborhood.neighborIds.has("F-006")).toBe(true);
    expect(neighborhood.neighborIds.has("P-001")).toBe(true);
    expect(neighborhood.edgeIds.size).toBeGreaterThanOrEqual(2);

    const emptyNeighborhood = getMemoryNodeNeighborhood(combined.edges, null);
    expect(emptyNeighborhood.focusId).toBeNull();
    expect(emptyNeighborhood.neighborIds.size).toBe(0);
    expect(emptyNeighborhood.edgeIds.size).toBe(0);
  });
});

describe("createMemoryGraphState fallback mutations & permissions", () => {
  it.effect(
    "supports fact upsert, link/unlink, retire/unretire inverse toggle, observe validation, problem merge, and git sync",
    () =>
      Effect.gen(function* () {
        const { envId, registry, memory } = yield* makeMemoryTestHarness({
          environmentId: "mem-operate",
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        });

        expect(registry.get(memory.upsertFact.permissionAtom(envId))).toBe(true);
        expect(registry.get(memory.observeAttempt.permissionAtom(envId))).toBe(true);
        expect(memory.upsertFact.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);

        const seeded = yield* memory.loadSampleGraph.run(registry, {
          environmentId: envId,
          input: { account: "personal", repo: "deva-code" },
        });
        expect(seeded.source).toBe("fallback");
        expect(seeded.gitSync?.state).toBe("unavailable");

        // Upsert new fact.
        const created = yield* memory.upsertFact.run(registry, {
          environmentId: envId,
          input: {
            title: "Use spatial hash grid above 60 nodes",
            body: "Avoids quadratic repulsion loops.",
            type: "decision",
            account: "personal",
            repo: "deva-code",
            tags: ["graph", "performance"],
          },
        });
        expect(created.fact.id).toMatch(/^F-/);
        expect(created.fact.retired).toBe(false);

        // Retire & Unretire inverse toggle.
        const retired = yield* memory.retireFact.run(registry, {
          environmentId: envId,
          input: { id: created.fact.id, retired: true },
        });
        expect(retired.fact.retired).toBe(true);
        expect(retired.fact.retired_at).toBeDefined();

        const unretired = yield* memory.retireFact.run(registry, {
          environmentId: envId,
          input: { id: created.fact.id, retired: false },
        });
        expect(unretired.fact.retired).toBe(false);
        expect(unretired.fact.retired_at).toBeUndefined();

        // Link (deduped by from_id + to_id + edge_type) & Unlink.
        const firstLink = yield* memory.linkFacts.run(registry, {
          environmentId: envId,
          input: {
            from_id: created.fact.id,
            to_id: "F-002",
            edge_type: "relates_to",
            note: "Initial note",
          },
        });
        expect(firstLink.link.weight).toBe(1.0);

        yield* memory.linkFacts.run(registry, {
          environmentId: envId,
          input: {
            from_id: created.fact.id,
            to_id: "F-002",
            edge_type: "relates_to",
            note: "Updated note",
            weight: 1.5,
          },
        });
        const afterDupLink = yield* awaitAtomResult(
          registry,
          memory.graph({ environmentId: envId, input: {} }),
          { refresh: true },
        );
        const matchingLinks = afterDupLink.factLinks.filter(
          (link) =>
            link.from_id === created.fact.id &&
            link.to_id === "F-002" &&
            link.edge_type === "relates_to",
        );
        expect(matchingLinks).toHaveLength(1);
        expect(matchingLinks[0]?.note).toBe("Updated note");
        expect(matchingLinks[0]?.weight).toBe(1.5);

        const unlinked = yield* memory.unlinkFacts.run(registry, {
          environmentId: envId,
          input: {
            from_id: created.fact.id,
            to_id: "F-002",
            edge_type: "relates_to",
          },
        });
        expect(unlinked.removed).toBe(true);

        // Observe strictly rejects self-judge and empty evidence.
        const selfJudgeErr = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt_id: "A-003",
              judge: "  AGENT-GAMMA  ",
              verdict: "pass",
              evidence: "Looks good to me",
            },
          })
          .pipe(Effect.flip);
        expect(selfJudgeErr).toMatchObject({ _tag: "MemoryGraphError", code: "self_judge" });

        const emptyEvidenceErr = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt_id: "A-003",
              judge: "independent-reviewer",
              verdict: "pass",
              evidence: "   ",
            },
          })
          .pipe(Effect.flip);
        expect(emptyEvidenceErr).toMatchObject({ _tag: "MemoryGraphError", code: "validation" });

        const observed = yield* memory.observeAttempt.run(registry, {
          environmentId: envId,
          input: {
            attempt_id: "A-003",
            judge: "independent-reviewer",
            verdict: "pass",
            evidence: "250-node test converged in < 240 steps with zero post-settle ticks.",
            passed: 5,
            total: 5,
          },
        });
        expect(observed.attempt.status).toBe("observed");
        expect(observed.attempt.verdict).toBe("pass");
        expect(observed.attempt.score).toBe(1);

        // Problem merge folds source id + aliases into target aliases, repoints refs, removes stub.
        const merged = yield* memory.mergeProblems.run(registry, {
          environmentId: envId,
          input: {
            source_problem_id: "P-001",
            target_problem_id: "P-002",
            reason: "Consolidated under single root problem",
          },
        });
        expect(merged.mergedProblemId).toBe("P-001");
        expect(merged.targetProblem.aliases).toEqual(["P-001", "P-000"]);

        const afterMerge = yield* awaitAtomResult(
          registry,
          memory.graph({ environmentId: envId, input: {} }),
          { refresh: true },
        );
        expect(afterMerge.problems.map((problem) => problem.id)).toEqual(["P-002"]);
        expect(afterMerge.attempts.every((attempt) => attempt.problem_id === "P-002")).toBe(true);
        expect(afterMerge.sirkeLoops[0]?.problem_id).toBe("P-002");

        // Git sync marks local preview clean with lastSyncedAt.
        const synced = yield* memory.syncGit.run(registry, {
          environmentId: envId,
          input: {},
        });
        expect(synced.gitSync.state).toBe("clean");
        expect(synced.gitSync.lastSyncedAt).toBeDefined();
      }).pipe(Effect.scoped),
  );

  it.effect("evaluates permissionAtom false and rejects writes for read-only sessions", () =>
    Effect.gen(function* () {
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-readonly",
        scopes: [AuthOrchestrationReadScope],
      });

      seedFallbackMemoryGraph(envId, createSampleMemoryGraphSnapshot());

      // Reading graph succeeds on read-only session.
      const snapshot = yield* awaitAtomResult(
        registry,
        memory.graph({ environmentId: envId, input: {} }),
      );
      expect(snapshot.facts.length).toBeGreaterThan(0);

      // All write commands report permissionAtom === false and fail with EnvironmentAuthorizationError.
      expect(registry.get(memory.upsertFact.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.retireFact.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.linkFacts.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.unlinkFacts.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.observeAttempt.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.mergeProblems.permissionAtom(envId))).toBe(false);
      expect(registry.get(memory.syncGit.permissionAtom(envId))).toBe(false);

      const denied = yield* memory.upsertFact
        .run(registry, {
          environmentId: envId,
          input: {
            title: "Blocked write",
            body: "Should not persist",
            type: "project",
            account: "personal",
            repo: "deva-code",
            tags: [],
          },
        })
        .pipe(Effect.flip);
      expect(denied).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
    }).pipe(Effect.scoped),
  );

  it.effect("uses server RPC when capabilities.kiokuMemory is advertised and method exists", () =>
    Effect.gen(function* () {
      let calledServer = 0;
      const serverSnapshot: KiokuMemoryGraphSnapshot = {
        schemaVersion: 1,
        scope: { account: "server-acct", repo: "deva-code", allScopes: false },
        facts: [],
        problems: [],
        attempts: [],
        factLinks: [],
        sirkeLoops: [],
        sirkeRecords: [],
      };
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-server",
        scopes: [AuthOrchestrationReadScope],
        kiokuMemoryCapability: true,
        rpcOverrides: {
          [MEMORY_WS_METHODS.graphGet]: () =>
            Effect.sync(() => {
              calledServer += 1;
              return serverSnapshot;
            }),
        },
      });

      const snapshot = yield* awaitAtomResult(
        registry,
        memory.graph({ environmentId: envId, input: { repo: "deva-code" } }),
      );
      expect(calledServer).toBe(1);
      expect(snapshot.source).toBe("server");
      expect(snapshot.scope.account).toBe("server-acct");
    }).pipe(Effect.scoped),
  );
});
