import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  KiokuMemoryRpcError,
  WS_METHODS,
} from "@deva/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { MemoryGraphError } from "../rpc/memoryClient.ts";
import { memoryWriteScope } from "./memoryGraphViewModel.ts";
import { makeMemoryTestHarness } from "./memoryTestHarness.ts";
import { awaitAtomResult } from "./runtime.ts";

const TS = "2026-12-19T08:00:00.000Z";

const emptyGraph198 = {
  schemaVersion: 1,
  scope: { account: "personal", repo: "demo", allScopes: false },
  facts: [
    {
      id: "kiraext.F-01MA6J9N5QPZSCVP",
      type: "project",
      name: "Lock rule",
      description: "",
      body: "Serialize appends",
      account: "personal",
      repo: "demo",
      actor: "tester",
      status: "active",
      retired: null,
      created: TS,
      updated: TS,
    },
  ],
  problems: [],
  attempts: [],
  factLinks: [],
  sirkeLoops: [],
  sirkeRecords: [],
};

const fact46 = {
  id: "kiraext.F-01MA6J9N5QPZSCVP",
  type: "project",
  name: "Lock rule",
  description: "",
  body: "Serialize appends",
  account: "personal",
  repo: "demo",
  actor: "tester",
  status: "active",
  retired: null,
  created: TS,
  updated: TS,
};

/** Mirrors the shape of a server `memory.graph.get` snapshot, including its own field names. */
const snapshot46 = {
  schemaVersion: 1,
  configured: true,
  repoDir: "/kioku",
  scope: { account: "personal", repo: "demo", allScopes: false },
  facts: [
    {
      id: "kiraext.F-01MA6J9N5QPZSCVP",
      type: "decision",
      name: "Lock rule",
      description: "",
      body: "Serialize appends",
      account: "personal",
      repo: "demo",
      status: "retired",
      retired: "Superseded",
      actor: "agent@kiraext",
      created: TS,
      updated: TS,
      source: { path: "facts/lock.md", sha256: "ab12", frontmatter: "---" },
    },
  ],
  problems: [
    {
      id: "kiraext.P-01MA6KA113DEXFMT",
      name: "Wire drift",
      slug: "wire-drift",
      notes: "",
      domain: "",
      openedRound: "",
      account: "personal",
      repo: "demo",
      status: "open",
      statusReason: "",
      cites: 2,
      actor: "agent@kiraext",
      created: TS,
      updated: TS,
      source: null,
    },
  ],
  attempts: [
    {
      id: "kiraext.A-01MA6KB000000001",
      problem: "kiraext.P-01MA6KA113DEXFMT",
      author: "builder@kiraext",
      round: "",
      sample: "",
      accepted: false,
      backfilled: false,
      what: "Add a codec",
      files: ["codec.ts"],
      predicted: [],
      domain: "",
      axis: "C",
      assumption: "",
      account: "personal",
      repo: "demo",
      status: "observed",
      created: TS,
      observation: {
        judge: "reviewer",
        evidence: "ci green",
        fixed: ["codec"],
        missed: [],
        passed: 3,
        total: 3,
        ts: TS,
        eid: "E-1",
      },
    },
  ],
  factLinks: [
    {
      fromId: "kiraext.F-01MA6J9N5QPZSCVP",
      toId: "kiraext.P-01MA6KA113DEXFMT",
      edgeType: "belongs_to",
      note: "",
      weight: 1,
      account: "personal",
      repo: "demo",
      actor: "agent@kiraext",
      created: TS,
      updated: TS,
    },
  ],
  sirkeLoops: [
    {
      sirkeId: "kiraext.S-01MA6KC000000001",
      title: "Wire loop",
      slug: "wire-loop",
      status: "running",
      depth: 1,
      maxDepth: 3,
      budget: 6,
      author: "orch@kiraext",
      summary: "",
      account: "personal",
      repo: "demo",
      problemId: "kiraext.P-01MA6KA113DEXFMT",
      attemptId: null,
      winnerRecordId: null,
      bestRecordId: null,
      openFindings: [],
      axesUsedByDepth: { "0": ["A"] },
      spokes: [
        {
          id: "kiraext.R-01MA6KD000000001",
          depth: 1,
          axis: "C",
          status: "running",
          author: "probe@kiraext",
          summary: "scope probe",
          branch: null,
          threadId: null,
        },
      ],
      statusLine: "depth 1 of 3",
      escalated: false,
      created: TS,
      updated: TS,
    },
  ],
  sirkeRecords: [
    {
      id: "kiraext.R-01MA6KD000000001",
      sirkeId: "kiraext.S-01MA6KC000000001",
      parentRecordId: null,
      kind: "spoke",
      depth: 1,
      axis: "C",
      status: "running",
      author: "probe@kiraext",
      summary: "scope probe",
      findings: [],
      evidence: [],
      assumption: null,
      scores: { C: { failing: 0 } },
      problemId: null,
      attemptId: null,
      legacyId: null,
      account: "personal",
      repo: "demo",
      at: TS,
      eid: "E-2",
    },
  ],
  anomalies: [],
  brokenLines: [],
  gitSync: {
    configured: true,
    repoDir: "/kioku",
    isGitRepo: true,
    branch: "main",
    dirtyCount: 1,
    aheadCount: 0,
    behindCount: 0,
    hasRemote: true,
    lastError: null,
  },
};

const calls: Array<{ readonly method: string; readonly payload: unknown }> = [];
const record = (method: string, result: unknown) => (payload: unknown) =>
  Effect.sync(() => {
    calls.push({ method, payload });
    return result;
  });

describe("live memory RPC dispatch", () => {
  it.effect("goes live when the method exists, even without capabilities.kiokuMemory", () =>
    Effect.gen(function* () {
      calls.length = 0;
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-no-capability",
        scopes: [AuthOrchestrationReadScope],
        rpcOverrides: {
          [WS_METHODS.memoryGraphGet]: record(WS_METHODS.memoryGraphGet, emptyGraph198),
        },
      });

      const snapshot = yield* awaitAtomResult(
        registry,
        memory.graph({ environmentId: envId, input: { repo: "demo", allScopes: false } }),
      );
      expect(snapshot.source).toBe("server");
      expect(snapshot.facts[0]?.id).toBe("kiraext.F-01MA6J9N5QPZSCVP");
      expect(calls).toEqual([
        { method: "memory.graph.get", payload: { repo: "demo", allScopes: false } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("decodes a server snapshot with its own loop, record and attempt field names", () =>
    Effect.gen(function* () {
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-snapshot-46",
        scopes: [AuthOrchestrationReadScope],
        rpcOverrides: {
          [WS_METHODS.memoryGraphGet]: record(WS_METHODS.memoryGraphGet, snapshot46),
        },
      });

      const snapshot = yield* awaitAtomResult(
        registry,
        memory.graph({ environmentId: envId, input: { repo: "demo" } }),
      );
      expect(snapshot.source).toBe("server");
      expect(snapshot.facts[0]).toMatchObject({ type: "decision", retired: "Superseded" });
      expect(snapshot.attempts[0]).toMatchObject({ status: "observed" });
      expect(snapshot.sirkeLoops[0]).toMatchObject({
        id: "kiraext.S-01MA6KC000000001",
        maxDepthSeen: 1,
        spokeCount: 1,
        recordCount: 1,
      });
      expect(snapshot.sirkeRecords[0]).toMatchObject({
        sirkeId: "kiraext.S-01MA6KC000000001",
        created: TS,
        op: "spoke",
        axisLabel: "scope",
        scores: { C: { failing: 0 } },
      });
      expect(snapshot.gitSync?.dirtyCount).toBe(1);
    }).pipe(Effect.scoped),
  );

  it.effect("still accepts capabilities.kiokuMemory and falls back when the method is absent", () =>
    Effect.gen(function* () {
      const live = yield* makeMemoryTestHarness({
        environmentId: "mem-live-capability",
        scopes: [AuthOrchestrationReadScope],
        kiokuMemoryCapability: true,
        rpcOverrides: {
          [WS_METHODS.memoryGraphGet]: record(WS_METHODS.memoryGraphGet, emptyGraph198),
        },
      });
      const liveSnapshot = yield* awaitAtomResult(
        live.registry,
        live.memory.graph({ environmentId: live.envId, input: {} }),
      );
      expect(liveSnapshot.source).toBe("server");

      const absent = yield* makeMemoryTestHarness({
        environmentId: "mem-live-method-absent",
        scopes: [AuthOrchestrationReadScope],
        kiokuMemoryCapability: true,
      });
      const fallbackSnapshot = yield* awaitAtomResult(
        absent.registry,
        absent.memory.graph({ environmentId: absent.envId, input: {} }),
      );
      expect(fallbackSnapshot.source).toBe("fallback");
    }).pipe(Effect.scoped),
  );

  it.effect("sends the exact #46 write payloads", () =>
    Effect.gen(function* () {
      calls.length = 0;
      const attempt = {
        ...snapshot46.attempts[0],
        id: "A-001",
        problem: "P-001",
        author: "builder",
        what: "retry",
        files: [],
        predicted: [],
        account: "personal",
        repo: "demo",
        created: TS,
        observation: {
          ts: TS,
          eid: "E-1",
          judge: "reviewer",
          evidence: "ci",
          fixed: [],
          missed: [],
          passed: 1,
          total: 2,
        },
      };
      const problem = {
        ...snapshot46.problems[0],
        id: "P-002",
        slug: "p2",
        name: "second",
        notes: "",
        status: "open",
        account: "personal",
        repo: "demo",
        created: TS,
        updated: TS,
      };
      const gitSync = {
        configured: true,
        repoDir: "/kioku",
        isGitRepo: true,
        branch: "main",
        dirtyCount: 0,
        aheadCount: 0,
        behindCount: 0,
        hasRemote: true,
        lastError: null,
      };
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-writes",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        rpcOverrides: {
          [WS_METHODS.memoryFactUpsert]: record(WS_METHODS.memoryFactUpsert, fact46),
          [WS_METHODS.memoryFactRetire]: record(WS_METHODS.memoryFactRetire, {
            ...fact46,
            status: "retired",
            retired: "stale",
          }),
          [WS_METHODS.memoryFactLink]: record(WS_METHODS.memoryFactLink, {
            fromId: fact46.id,
            toId: "P-001",
            edgeType: "belongs_to",
            note: "",
            weight: 1,
            account: "personal",
            repo: "demo",
            actor: "agent",
            created: TS,
            updated: TS,
          }),
          [WS_METHODS.memoryFactUnlink]: record(WS_METHODS.memoryFactUnlink, {
            removed: true,
            fromId: fact46.id,
            toId: "P-001",
            edgeType: "belongs_to",
          }),
          [WS_METHODS.memorySimObserve]: record(WS_METHODS.memorySimObserve, attempt),
          [WS_METHODS.memoryProblemMerge]: record(WS_METHODS.memoryProblemMerge, problem),
          [WS_METHODS.memoryGitSync]: record(WS_METHODS.memoryGitSync, {
            committed: true,
            pulled: false,
            pushed: true,
            commitSha: "abc123",
            status: gitSync,
          }),
        },
      });
      const target = { environmentId: envId };

      const upserted = yield* memory.upsertFact.run(registry, {
        ...target,
        input: { type: "project", name: "Lock rule", body: "Serialize appends" },
      });
      const retiredFact = yield* memory.retireFact.run(registry, {
        ...target,
        input: { id: fact46.id, reason: "stale" },
      });
      const linked = yield* memory.linkFacts.run(registry, {
        ...target,
        input: {
          fromId: fact46.id,
          toId: "P-001",
          edgeType: "belongs_to",
          note: "design constraint",
          weight: 0.5,
        },
      });
      const unlinked = yield* memory.unlinkFacts.run(registry, {
        ...target,
        input: { fromId: fact46.id, toId: "P-001", edgeType: "belongs_to", reason: "cleanup" },
      });
      const observed = yield* memory.observeAttempt.run(registry, {
        ...target,
        input: { attempt: "A-001", judge: "reviewer", evidence: "ci", passed: 1, total: 2 },
      });
      const merged = yield* memory.mergeProblems.run(registry, {
        ...target,
        input: { from: "P-001", into: "P-002" },
      });
      const synced = yield* memory.syncGit.run(registry, {
        ...target,
        input: { commitMessage: "sync memory", push: true },
      });

      expect(upserted.fact.id).toBe(fact46.id);
      expect(retiredFact.fact.retired).toBe("stale");
      expect(linked.link.edgeType).toBe("belongs_to");
      expect(unlinked).toEqual({ removed: true });
      expect(observed.attempt.observation?.passed).toBe(1);
      // `#46` returns a bare problem with no `aliases`. The decoder fills an empty list.
      expect(merged).toMatchObject({
        targetProblem: { id: "P-002", aliases: [] },
        mergedProblemId: "P-001",
      });
      expect(synced.gitSync.branch).toBe("main");

      expect(calls).toEqual([
        {
          method: "memory.fact.upsert",
          payload: { type: "project", name: "Lock rule", body: "Serialize appends" },
        },
        { method: "memory.fact.retire", payload: { id: fact46.id, reason: "stale" } },
        {
          method: "memory.fact.link",
          payload: {
            fromId: fact46.id,
            toId: "P-001",
            edgeType: "belongs_to",
            note: "design constraint",
            weight: 0.5,
          },
        },
        {
          method: "memory.fact.unlink",
          payload: { fromId: fact46.id, toId: "P-001", edgeType: "belongs_to", reason: "cleanup" },
        },
        {
          method: "memory.sim.observe",
          payload: { attempt: "A-001", judge: "reviewer", evidence: "ci", passed: 1, total: 2 },
        },
        { method: "memory.problem.merge", payload: { from: "P-001", into: "P-002" } },
        { method: "memory.git.sync", payload: { commitMessage: "sync memory", push: true } },
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("omits a blank account or repo and rejects an empty string before the RPC", () =>
    Effect.gen(function* () {
      const payloads: Array<unknown> = [];
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-blank-scope",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        rpcOverrides: {
          [WS_METHODS.memoryFactUpsert]: (payload) =>
            Effect.sync(() => {
              payloads.push(payload);
              return fact46;
            }),
        },
      });
      const input = { type: "project", name: "Lock rule", body: "Serialize appends" } as const;

      yield* memory.upsertFact.run(registry, {
        environmentId: envId,
        input: { ...input, ...memoryWriteScope("  ", "") },
      });
      expect(payloads).toEqual([input]);

      const error = yield* memory.upsertFact
        .run(registry, { environmentId: envId, input: { ...input, repo: "" } })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "MemoryGraphError", code: "validation" });
      expect(payloads).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("fails a write instead of using the fallback store after the live session drops", () =>
    Effect.gen(function* () {
      const { envId, registry, memory, sessionRef } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-disconnect",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        rpcOverrides: {
          [WS_METHODS.memoryFactUpsert]: () => Effect.succeed(fact46),
        },
      });
      const input = { type: "project", name: "Lock rule", body: "Serialize appends" } as const;
      yield* memory.upsertFact.run(registry, { environmentId: envId, input });

      yield* SubscriptionRef.set(sessionRef, Option.none());
      const error = yield* memory.upsertFact
        .run(registry, { environmentId: envId, input })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "MemoryGraphError", code: "transport" });
    }).pipe(Effect.scoped),
  );

  it.effect("guards memory.git.sync with the source-control scope", () =>
    Effect.gen(function* () {
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-scope",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
      });
      expect(memory.syncGit.requiredScopes()).toEqual([AuthSourceControlWriteScope]);
      expect(memory.upsertFact.requiredScopes()).toEqual([AuthOrchestrationOperateScope]);
      expect(registry.get(memory.upsertFact.permissionAtom(envId))).toBe(true);

      const readOnly = yield* makeMemoryTestHarness({
        environmentId: "mem-live-scope-readonly",
        scopes: [AuthOrchestrationReadScope],
      });
      expect(readOnly.registry.get(readOnly.memory.syncGit.permissionAtom(readOnly.envId))).toBe(
        false,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the KiokuMemoryRpcError code instead of collapsing it to transport", () =>
    Effect.gen(function* () {
      const codes = [
        "not_configured",
        "validation",
        "gate_refused",
        "not_found",
        "sirke_invariant",
        "lock_busy",
        "storage",
        "git",
      ] as const;
      for (const code of codes) {
        const { envId, registry, memory } = yield* makeMemoryTestHarness({
          environmentId: `mem-live-error-${code}`,
          scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
          rpcOverrides: {
            [WS_METHODS.memorySimObserve]: () =>
              Effect.fail(new KiokuMemoryRpcError({ code, message: `server said ${code}` })),
          },
        });
        const error = yield* memory.observeAttempt
          .run(registry, {
            environmentId: envId,
            input: { attempt: "A-001", judge: "reviewer", evidence: "ci", passed: 1, total: 1 },
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(MemoryGraphError);
        expect(error).toMatchObject({ code, message: `server said ${code}` });
      }
    }).pipe(Effect.scoped),
  );

  it.effect("reports an undecodable response as a transport error", () =>
    Effect.gen(function* () {
      const { envId, registry, memory } = yield* makeMemoryTestHarness({
        environmentId: "mem-live-bad-response",
        scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
        rpcOverrides: {
          [WS_METHODS.memoryFactUnlink]: () => Effect.succeed({ unexpected: true }),
        },
      });
      const error = yield* memory.unlinkFacts
        .run(registry, {
          environmentId: envId,
          input: { fromId: "F-001", toId: "P-001", edgeType: "belongs_to" },
        })
        .pipe(Effect.flip);
      expect(error).toMatchObject({ _tag: "MemoryGraphError", code: "transport" });
    }).pipe(Effect.scoped),
  );
});
