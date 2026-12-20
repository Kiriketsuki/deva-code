import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type KiokuFact,
  type KiokuFactLink,
  type KiokuMemoryGraphSnapshot,
} from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  buildMemoryGraphViewModel,
  createMemoryLayoutState,
  createSampleMemoryGraphSnapshot,
  cullMemoryLayoutViewport,
  getMemoryNodeNeighborhood,
  pinMemoryLayoutNode,
  reheatMemoryLayout,
  releaseMemoryLayoutNode,
  runMemoryLayoutToConvergence,
  seedFallbackMemoryGraph,
  stepMemoryLayout,
} from "./memoryGraph.ts";
import { makeMemoryTestHarness } from "./memoryTestHarness.ts";
import { awaitAtomResult } from "./runtime.ts";

function buildLargeFactSnapshot(count: number): KiokuMemoryGraphSnapshot {
  const repos = ["deva-code", "agenKic-hub", "kioku-core", "mobile-shell", "relay-edge"];
  const types = ["user", "project", "reference"] as const;
  const facts: Array<KiokuFact> = [];
  const factLinks: Array<KiokuFactLink> = [];
  const created = "2026-12-19T00:00:00.000Z";

  for (let i = 0; i < count; i += 1) {
    const id = `F-${String(i + 1).padStart(4, "0")}`;
    const repo = repos[i % repos.length]!;
    facts.push({
      id,
      type: types[i % types.length]!,
      name: `Fact ${i + 1}`,
      description: "",
      body: `Body for fact ${i + 1}`,
      account: i % 2 === 0 ? "personal" : "work",
      repo,
      actor: "tester",
      status: "active",
      retired: null,
      created,
      updated: created,
    });
    if (i > 0 && i % 3 === 0) {
      factLinks.push({
        fromId: id,
        toId: `F-${String(i).padStart(4, "0")}`,
        edgeType: "relates_to",
        actor: "tester",
        note: "",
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
    scope: { account: null, repo: null, allScopes: true },
    facts,
    problems: [],
    attempts: [],
    factLinks,
    sirkeLoops: [],
    sirkeRecords: [],
    source: "fallback",
  };
}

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

    expect(settledA.nodes.map((node) => [node.id, node.x, node.y])).toEqual(
      settledB.nodes.map((node) => [node.id, node.x, node.y]),
    );

    // Zero ticks after settling: strict referential identity on extra steps.
    expect(stepMemoryLayout(settledA)).toBe(settledA);
    expect(stepMemoryLayout(settledA)).toBe(settledA);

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

  it("keeps dragged positions and pins when an edit rebuilds the layout", () => {
    const sample = createSampleMemoryGraphSnapshot();
    const filter = { layer: "facts" as const, includeRetired: true };
    const settled = runMemoryLayoutToConvergence(buildMemoryGraphViewModel(sample, filter));
    const dragged = pinMemoryLayoutNode(settled, "F-001", 640, -320);

    // An edit adds a fact. Every existing node keeps its place, and the new node is seeded.
    const edited: KiokuMemoryGraphSnapshot = {
      ...sample,
      facts: [
        ...sample.facts,
        { ...sample.facts[0]!, id: "F-099", name: "Newly created fact", retired: null },
      ],
    };
    const nextView = buildMemoryGraphViewModel(edited, filter);
    const rebuilt = createMemoryLayoutState(nextView, {}, dragged);

    expect(rebuilt.settled).toBe(false);
    expect(rebuilt.alpha).toBeLessThan(1);
    const keptNode = rebuilt.nodes.find((node) => node.id === "F-001");
    expect(keptNode).toMatchObject({ x: 640, y: -320, pinned: true });
    for (const before of dragged.nodes) {
      const after = rebuilt.nodes.find((node) => node.id === before.id);
      expect([after?.x, after?.y]).toEqual([before.x, before.y]);
    }
    expect(rebuilt.nodes.some((node) => node.id === "F-099")).toBe(true);

    // A layer change is a new layout: positions reset to the seeded ones.
    const otherLayer = createMemoryLayoutState(
      buildMemoryGraphViewModel(edited, { layer: "combined", includeRetired: true }),
      {},
      dragged,
    );
    expect(otherLayer.alpha).toBe(1);
    expect(otherLayer.nodes.find((node) => node.id === "F-001")?.pinned).toBe(false);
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

  it("filters by layer, query, scope, fact type and retired toggle, and computes 1-hop neighborhood", () => {
    const sample = createSampleMemoryGraphSnapshot();

    const factsActive = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      includeRetired: false,
    });
    expect(factsActive.nodes.every((node) => node.kind === "fact")).toBe(true);
    expect(factsActive.nodes.some((node) => node.id === "F-006")).toBe(false);
    expect(factsActive.stats.retiredFactCount).toBe(0);
    expect(factsActive.availableFactTypes).toEqual(["project", "reference", "user"]);

    const factsWithRetired = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      includeRetired: true,
    });
    const retiredNode = factsWithRetired.nodes.find((node) => node.id === "F-006");
    expect(retiredNode?.retired).toBe(true);
    expect(factsWithRetired.stats.retiredFactCount).toBe(1);

    const projectOnly = buildMemoryGraphViewModel(sample, {
      layer: "facts",
      factType: "project",
      query: "scope",
      repo: "deva-code",
      account: "personal",
    });
    expect(projectOnly.nodes.map((node) => node.id)).toEqual(["F-005"]);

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
    for (const id of ["P-001", "S-001", "R-001", "R-003", "R-005"]) {
      expect(sirkeIds.has(id)).toBe(true);
    }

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

  it("labels nodes with empty names by falling back to description, slug or ID", () => {
    const sample = createSampleMemoryGraphSnapshot();
    const snapshot: KiokuMemoryGraphSnapshot = {
      ...sample,
      facts: [{ ...sample.facts[0]!, name: "", description: "" }],
      problems: [{ ...sample.problems[0]!, name: "" }],
      attempts: [{ ...sample.attempts[0]!, what: "" }],
    };
    const view = buildMemoryGraphViewModel(snapshot, { layer: "combined", includeRetired: true });
    expect(view.nodeById.get("F-001")?.label).toBe("F-001");
    expect(view.nodeById.get("P-001")?.label).toBe("gpu-peg-on-large-graph");
    expect(view.nodeById.get("A-001")?.label).toBe("A-001");
  });
});

describe("createMemoryGraphState fallback mutations & permissions", () => {
  it.effect(
    "supports fact upsert, retire and unretire, link/unlink, observe validation, problem merge, and git sync",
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
        expect(seeded.gitSync?.configured).toBe(false);

        const created = yield* memory.upsertFact.run(registry, {
          environmentId: envId,
          input: {
            type: "project",
            name: "Use spatial hash grid above 60 nodes",
            description: "Perf rule",
            body: "Avoids quadratic repulsion loops.",
            account: "personal",
            repo: "deva-code",
          },
        });
        expect(created.fact.id).toMatch(/^F-/);
        expect(created.fact.retired).toBeNull();

        // Retire records the reason. Only an explicit restore can clear it.
        const retired = yield* memory.retireFact.run(registry, {
          environmentId: envId,
          input: { id: created.fact.id, reason: "Superseded by quadtree" },
        });
        expect(retired.fact.retired).toBe("Superseded by quadtree");

        const accidentalRestore = yield* memory.upsertFact
          .run(registry, {
            environmentId: envId,
            input: {
              id: created.fact.id,
              type: "project",
              name: retired.fact.name,
              body: retired.fact.body,
            },
          })
          .pipe(Effect.flip);
        expect(accidentalRestore).toMatchObject({ code: "conflict" });

        const unretired = yield* memory.upsertFact.run(registry, {
          environmentId: envId,
          input: {
            id: created.fact.id,
            type: "project",
            reactivate: true,
            name: retired.fact.name,
            body: retired.fact.body,
          },
        });
        expect(unretired.fact.id).toBe(created.fact.id);
        expect(unretired.fact.retired).toBeNull();
        expect(unretired.fact.created).toBe(created.fact.created);

        const blankReason = yield* memory.retireFact
          .run(registry, {
            environmentId: envId,
            input: { id: created.fact.id, reason: "   " },
          })
          .pipe(Effect.flip);
        expect(blankReason).toMatchObject({ _tag: "MemoryGraphError", code: "validation" });

        // Link (deduped by fromId + toId + edgeType) and unlink.
        const firstLink = yield* memory.linkFacts.run(registry, {
          environmentId: envId,
          input: {
            fromId: created.fact.id,
            toId: "F-002",
            edgeType: "relates_to",
            note: "Initial note",
          },
        });
        expect(firstLink.link.weight).toBe(1.0);

        yield* memory.linkFacts.run(registry, {
          environmentId: envId,
          input: {
            fromId: created.fact.id,
            toId: "F-002",
            edgeType: "relates_to",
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
            link.fromId === created.fact.id &&
            link.toId === "F-002" &&
            link.edgeType === "relates_to",
        );
        expect(matchingLinks).toHaveLength(1);
        expect(matchingLinks[0]?.note).toBe("Updated note");
        expect(matchingLinks[0]?.weight).toBe(1.5);

        const unlinked = yield* memory.unlinkFacts.run(registry, {
          environmentId: envId,
          input: { fromId: created.fact.id, toId: "F-002", edgeType: "relates_to" },
        });
        expect(unlinked.removed).toBe(true);

        // Observe rejects a self judge, empty evidence and a second observation.
        const selfJudgeErr = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt: "A-003",
              judge: "  AGENT-GAMMA@host  ",
              evidence: "Looks good to me",
              passed: 1,
              total: 1,
            },
          })
          .pipe(Effect.flip);
        expect(selfJudgeErr).toMatchObject({ _tag: "MemoryGraphError", code: "self_judge" });

        const emptyEvidenceErr = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt: "A-003",
              judge: "independent-reviewer",
              evidence: "   ",
              passed: 1,
              total: 1,
            },
          })
          .pipe(Effect.flip);
        expect(emptyEvidenceErr).toMatchObject({ _tag: "MemoryGraphError", code: "validation" });

        const observed = yield* memory.observeAttempt.run(registry, {
          environmentId: envId,
          input: {
            attempt: "A-003",
            judge: "independent-reviewer",
            evidence: "250-node test converged in < 240 steps with zero post-settle ticks.",
            fixed: ["gpu peg"],
            passed: 5,
            total: 5,
          },
        });
        expect(observed.attempt.status).toBe("observed");
        expect(observed.attempt.observation).toMatchObject({
          judge: "independent-reviewer",
          passed: 5,
          total: 5,
          fixed: ["gpu peg"],
        });

        const rejudged = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt: "A-003",
              judge: "another-reviewer",
              evidence: "Second opinion",
              passed: 0,
              total: 5,
            },
          })
          .pipe(Effect.flip);
        expect(rejudged).toMatchObject({ _tag: "MemoryGraphError", code: "conflict" });

        const alreadyObserved = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: {
              attempt: "A-001",
              judge: "another-reviewer",
              evidence: "Re-judge a past attempt",
              passed: 3,
              total: 3,
            },
          })
          .pipe(Effect.flip);
        expect(alreadyObserved).toMatchObject({ _tag: "MemoryGraphError", code: "conflict" });

        // Problem merge folds source ID and aliases into the target and repoints references.
        const merged = yield* memory.mergeProblems.run(registry, {
          environmentId: envId,
          input: { from: "P-001", into: "P-002" },
        });
        expect(merged.mergedProblemId).toBe("P-001");
        expect(merged.targetProblem.aliases).toEqual(["P-001", "P-000"]);

        const afterMerge = yield* awaitAtomResult(
          registry,
          memory.graph({ environmentId: envId, input: {} }),
          { refresh: true },
        );
        expect(afterMerge.problems.map((problem) => problem.id)).toEqual(["P-002"]);
        expect(afterMerge.attempts.every((attempt) => attempt.problem === "P-002")).toBe(true);
        expect(afterMerge.sirkeLoops[0]?.problemId).toBe("P-002");

        // The fallback store has no git repository to sync.
        const syncErr = yield* memory.syncGit
          .run(registry, { environmentId: envId, input: {} })
          .pipe(Effect.flip);
        expect(syncErr).toMatchObject({ _tag: "MemoryGraphError", code: "not_configured" });
      }).pipe(Effect.scoped),
  );

  it.effect("evaluates permissionAtom false and rejects writes for read-only sessions", () =>
    Effect.gen(function* () {
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-readonly",
        scopes: [AuthOrchestrationReadScope],
      });

      seedFallbackMemoryGraph(envId, createSampleMemoryGraphSnapshot());

      const snapshot = yield* awaitAtomResult(
        registry,
        memory.graph({ environmentId: envId, input: {} }),
      );
      expect(snapshot.facts.length).toBeGreaterThan(0);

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
          input: { type: "project", name: "Blocked write", body: "Should not persist" },
        })
        .pipe(Effect.flip);
      expect(denied).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
    }).pipe(Effect.scoped),
  );
});
