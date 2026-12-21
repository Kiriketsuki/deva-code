import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope, AuthSourceControlWriteScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES, clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import { KeybindingCommand } from "./keybindings.ts";
import {
  deriveKiokuGitSyncState,
  KiokuFactId,
  KiokuLinkEndpointId,
  KiokuMemoryGraphSnapshot,
  KiokuSirkeRecordId,
  MemoryGraphProblem,
} from "./kiokuMemoryGraph.ts";
import {
  MemoryFactLinkInput,
  MemoryFactRetireInput,
  MemoryFactUnlinkInput,
  MemoryFactUnlinkResult,
  MemoryFactUpsertInput,
  MemoryGitSyncInput,
  KiokuGitSyncResult,
  MemoryProblemMergeInput,
  MemorySimObserveInput,
} from "./kiokuMemory.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const decodeSnapshot = Schema.decodeUnknownSync(KiokuMemoryGraphSnapshot);
const decodeUpsert = Schema.decodeSync(MemoryFactUpsertInput);
const decodeUnlinkResult = Schema.decodeUnknownSync(MemoryFactUnlinkResult);
const decodeGitSyncResult = Schema.decodeUnknownSync(KiokuGitSyncResult);
const decodeMergeResult = Schema.decodeUnknownSync(MemoryGraphProblem);
const decodeRetire = Schema.decodeSync(MemoryFactRetireInput);
const decodeLink = Schema.decodeSync(MemoryFactLinkInput);
const decodeUnlink = Schema.decodeSync(MemoryFactUnlinkInput);
const decodeObserve = Schema.decodeSync(MemorySimObserveInput);
const decodeMerge = Schema.decodeSync(MemoryProblemMergeInput);
const decodeGitSync = Schema.decodeSync(MemoryGitSyncInput);

const TS = "2026-12-19T08:00:00.000Z";

/** A `memory.graph.get` snapshot: camelCase keys, host-qualified IDs, nullable fields. */
const snapshot46 = {
  schemaVersion: 1,
  scope: { account: "personal", repo: "deva-code", allScopes: false },
  facts: [
    {
      id: "kiraext.F-01MA6J9N5QPZSCVP",
      type: "project",
      name: "Keep raw RPC clients inside rpc/",
      description: "",
      body: "UI state delegates to rpc/ wrappers.",
      account: "personal",
      repo: "deva-code",
      status: "active",
      actor: "owner",
      retired: null,
      created: TS,
      updated: TS,
    },
    {
      id: "F-002",
      type: "reference",
      name: "Old rule",
      description: "Old polling strategy",
      body: "Retired in favor of revision triggers.",
      account: "personal",
      repo: "deva-code",
      status: "retired",
      actor: "owner",
      retired: "superseded by revision triggers",
      created: TS,
      updated: TS,
    },
  ],
  problems: [
    {
      id: "kiraext.P-01MA6J9N5QPZSCVP",
      slug: "idle-canvas-repaints",
      name: "Canvas repaints when settled",
      domain: "",
      openedRound: "",
      statusReason: "",
      cites: 0,
      notes: "",
      status: "open",
      actor: "owner",
      aliases: ["kiraext.P-OLD"],
      account: "personal",
      repo: "deva-code",
      created: TS,
      updated: TS,
    },
  ],
  attempts: [
    {
      id: "kiraext.A-01MA6J9N5QPZSCVP",
      problem: "kiraext.P-01MA6J9N5QPZSCVP",
      author: "agent-a",
      domain: "",
      assumption: "",
      sample: "",
      axis: "",
      round: "",
      backfilled: false,
      accepted: true,
      what: "",
      files: [],
      predicted: ["settles"],
      account: "personal",
      repo: "deva-code",
      created: TS,
      observation: {
        judge: "judge-b",
        evidence: "stepMemoryLayout returns the same reference",
        fixed: ["idle repaint"],
        missed: [],
        passed: 3,
        total: 3,
        ts: TS,
        eid: "E-1",
      },
      status: "observed",
    },
    {
      id: "A-002",
      problem: "kiraext.P-01MA6J9N5QPZSCVP",
      author: "agent-a",
      domain: "",
      assumption: "",
      sample: "",
      axis: "",
      round: "",
      backfilled: false,
      accepted: true,
      what: "Pending attempt",
      files: [],
      predicted: [],
      account: "personal",
      repo: "deva-code",
      created: TS,
      observation: null,
      status: "pending",
    },
  ],
  factLinks: [
    {
      fromId: "kiraext.F-01MA6J9N5QPZSCVP",
      toId: "kiraext.P-01MA6J9N5QPZSCVP",
      edgeType: "belongs_to",
      note: "",
      actor: "owner",
      weight: 1,
      account: "personal",
      repo: "deva-code",
      created: TS,
      updated: TS,
    },
  ],
  sirkeLoops: [
    {
      id: "kiraext.S-01MA6J9N5QPZSCVP",
      slug: "layout-beam",
      title: "Layout convergence beam",
      status: "running",
      account: "personal",
      repo: "deva-code",
      author: "orch",
      summary: "Compare damping",
      problemId: "kiraext.P-01MA6J9N5QPZSCVP",
      attemptId: null,
      maxDepth: 3,
      maxDepthSeen: 1,
      budget: 6,
      spokeCount: 1,
      recordCount: 2,
      winnerRecordId: null,
      bestRecordId: null,
      created: TS,
      updated: TS,
    },
  ],
  sirkeRecords: [
    {
      id: "kiraext.R-01MA6J9N5QPZSCVP",
      sirkeId: "kiraext.S-01MA6J9N5QPZSCVP",
      parentRecordId: null,
      op: "spoke",
      kind: "spoke",
      depth: 1,
      axis: "B",
      axisLabel: "approach",
      status: "running",
      author: "agent-b",
      summary: "Damped grid",
      findings: [],
      evidence: [],
      assumption: null,
      scores: { B: { failing: 0 } },
      problemId: null,
      attemptId: null,
      winnerRecordId: null,
      bestRecordId: null,
      created: TS,
    },
  ],
  gitSync: {
    configured: true,
    repoDir: "/home/me/kioku",
    isGitRepo: true,
    branch: "main",
    dirtyCount: 2,
    aheadCount: 0,
    behindCount: 0,
    hasRemote: true,
    lastError: null,
  },
};

describe("kiokuMemoryGraph contracts", () => {
  it("decodes a camelCase snapshot with host-qualified IDs and null fields", () => {
    const decoded = decodeSnapshot(snapshot46);
    expect(decoded.facts[0]?.id).toBe("kiraext.F-01MA6J9N5QPZSCVP");
    expect(decoded.facts[0]?.description).toBe("");
    expect(decoded.facts[1]?.retired).toBe("superseded by revision triggers");
    expect(decoded.attempts[0]?.observation?.passed).toBe(3);
    expect(decoded.attempts[1]?.observation).toBeNull();
    expect(decoded.factLinks[0]).toMatchObject({
      fromId: "kiraext.F-01MA6J9N5QPZSCVP",
      edgeType: "belongs_to",
      note: "",
    });
    expect(decoded.sirkeLoops[0]?.problemId).toBe("kiraext.P-01MA6J9N5QPZSCVP");
    expect(decoded.sirkeRecords[0]?.sirkeId).toBe("kiraext.S-01MA6J9N5QPZSCVP");
    expect(decoded.sirkeRecords[0]?.scores).toEqual({ B: { failing: 0 } });
    expect(decoded.gitSync).toMatchObject({ configured: true, dirtyCount: 2, branch: "main" });
  });

  it("decodes a Sirke root and a verdict that names the loop ID as its parent", () => {
    const loop = snapshot46.sirkeLoops[0]!;
    const root = {
      ...snapshot46.sirkeRecords[0]!,
      id: loop.id,
      op: "sirke.open",
      kind: "circle",
      depth: 0,
      axis: "",
      axisLabel: "",
      status: "open",
      scores: null,
    };
    const verdict = {
      ...root,
      id: "kiraext.R-01MA6J9N5QPZSCVQ",
      parentRecordId: loop.id,
      op: "sirke.verdict",
      kind: "verdict",
      status: "go",
      evidence: ["Layout converged"],
    };
    const decoded = decodeSnapshot({ ...snapshot46, sirkeRecords: [root, verdict] });
    expect(decoded.sirkeRecords).toEqual([root, verdict]);
  });

  it("accepts host-qualified and short IDs and rejects wrong prefixes", () => {
    const decodeFactId = Schema.decodeUnknownSync(KiokuFactId);
    expect(decodeFactId("kiraext.F-01MA6J9N5QPZSCVP")).toBe("kiraext.F-01MA6J9N5QPZSCVP");
    expect(decodeFactId("F-001")).toBe("F-001");
    expect(() => decodeFactId("P-001")).toThrow();
    expect(() => decodeFactId("X-001")).toThrow();
    expect(() => decodeFactId("kiraext.F")).toThrow();

    const decodeEndpoint = Schema.decodeUnknownSync(KiokuLinkEndpointId);
    expect(decodeEndpoint("kiraext.P-01MA6J9N5QPZSCVP")).toBe("kiraext.P-01MA6J9N5QPZSCVP");
    expect(() => decodeEndpoint("A-001")).toThrow();

    const decodeRecordId = Schema.decodeUnknownSync(KiokuSirkeRecordId);
    expect(decodeRecordId("S-001")).toBe("S-001");
    expect(() => decodeRecordId("P-001")).toThrow();

    expect(() =>
      decodeSnapshot({
        ...snapshot46,
        facts: [{ ...snapshot46.facts[0], id: "X-001" }],
      }),
    ).toThrow();
  });

  it("encodes the exact write RPC inputs", () => {
    expect(
      decodeUpsert({ type: "project", name: "  Use grid  ", description: "d", body: "b" }),
    ).toEqual({ type: "project", name: "Use grid", description: "d", body: "b" });
    expect(() =>
      decodeUpsert({ type: "project", title: "Old name", body: "b" } as never),
    ).toThrow();

    expect(decodeRetire({ id: "F-001", reason: "stale" })).toEqual({
      id: "F-001",
      reason: "stale",
    });
    expect(() => decodeRetire({ id: "F-001" } as never)).toThrow();

    expect(
      decodeLink({ fromId: "F-001", toId: "P-001", edgeType: "belongs_to", weight: 0.5 }),
    ).toEqual({ fromId: "F-001", toId: "P-001", edgeType: "belongs_to", weight: 0.5 });
    expect(
      decodeUnlink({ fromId: "F-001", toId: "P-001", edgeType: "belongs_to", reason: "cleanup" }),
    ).toMatchObject({ reason: "cleanup" });
    expect(
      decodeObserve({
        attempt: "A-001",
        judge: "judge-b",
        evidence: "ci log",
        passed: 1,
        total: 2,
      }),
    ).toEqual({ attempt: "A-001", judge: "judge-b", evidence: "ci log", passed: 1, total: 2 });
    expect(decodeMerge({ from: "P-001", into: "P-002" })).toEqual({ from: "P-001", into: "P-002" });
    expect(decodeGitSync({ commitMessage: "sync", push: true })).toEqual({
      commitMessage: "sync",
      push: true,
    });
  });

  it("accepts the decision fact type and rejects negative or fractional counts", () => {
    expect(decodeUpsert({ type: "decision", name: "Pick A", body: "b" }).type).toBe("decision");
    expect(() => decodeUpsert({ type: "note", name: "Pick A", body: "b" } as never)).toThrow();
    const base = { attempt: "A-001", judge: "j", evidence: "e", passed: 1, total: 2 };
    expect(() => decodeObserve({ ...base, passed: -1 })).toThrow();
    expect(() => decodeObserve({ ...base, total: 1.5 })).toThrow();
    expect(() => decodeObserve({ ...base, fixed: [""] })).toThrow();
  });

  it("decodes the bare write results the server returns", () => {
    expect(
      decodeUnlinkResult({
        removed: true,
        fromId: "F-001",
        toId: "P-001",
        edgeType: "belongs_to",
      }),
    ).toMatchObject({ removed: true });
    expect(() => decodeUnlinkResult({ removed: true })).toThrow();

    expect(
      decodeGitSyncResult({
        committed: true,
        pulled: false,
        pushed: true,
        commitSha: null,
        status: snapshot46.gitSync,
      }).status.dirtyCount,
    ).toBe(2);
    expect(() => decodeGitSyncResult({ gitSync: snapshot46.gitSync })).toThrow();

    const problem = decodeSnapshot(snapshot46).problems[0];
    expect(decodeMergeResult(problem)).toMatchObject({ id: problem?.id });
    expect(() => decodeMergeResult({ targetProblem: problem })).toThrow();
  });

  it("decodes a bare #46 problem with no aliases and keeps aliases when present", () => {
    const { aliases: _aliases, ...bare } = snapshot46.problems[0]!;
    expect(decodeMergeResult(bare).aliases).toEqual([]);
    expect(decodeMergeResult({ ...bare, aliases: ["kiraext.P-OLD"] }).aliases).toEqual([
      "kiraext.P-OLD",
    ]);
    expect(decodeSnapshot({ ...snapshot46, problems: [bare] }).problems[0]?.aliases).toEqual([]);
  });

  it("omits blank scope fields and rejects an empty account, repo or actor", () => {
    const input = { type: "project", name: "Use grid", body: "b" } as const;
    expect(decodeUpsert({ ...input, repo: " deva-code " })).toMatchObject({ repo: "deva-code" });
    for (const field of ["account", "repo", "actor"] as const) {
      expect(() => decodeUpsert({ ...input, [field]: "" })).toThrow();
      expect(() => decodeUpsert({ ...input, [field]: "   " })).toThrow();
    }
    expect(() => decodeMerge({ from: "P-001", into: "P-002", repo: "" })).toThrow();
    expect(() =>
      decodeLink({ fromId: "F-001", toId: "P-001", edgeType: "belongs_to", account: "" }),
    ).toThrow();
  });

  it("derives one git sync state label from the counters", () => {
    const base = snapshot46.gitSync;
    expect(deriveKiokuGitSyncState(undefined)).toBe("unavailable");
    expect(deriveKiokuGitSyncState({ ...base, configured: false })).toBe("unavailable");
    expect(deriveKiokuGitSyncState({ ...base, lastError: "boom" })).toBe("unavailable");
    expect(deriveKiokuGitSyncState({ ...base, dirtyCount: 0 })).toBe("clean");
    expect(deriveKiokuGitSyncState(base)).toBe("uncommitted");
    expect(deriveKiokuGitSyncState({ ...base, behindCount: 1 })).toBe("behind");
    expect(deriveKiokuGitSyncState({ ...base, behindCount: 1, aheadCount: 1 })).toBe("diverged");
  });

  it("registers the explorer methods and guards each write", () => {
    expect(clientRpcRequiredScopes(WS_METHODS.memoryGraphGet, {})).toEqual([]);

    const operateMethods = [
      WS_METHODS.memoryFactUpsert,
      WS_METHODS.memoryFactRetire,
      WS_METHODS.memoryFactLink,
      WS_METHODS.memoryFactUnlink,
      WS_METHODS.memorySimObserve,
      WS_METHODS.memoryProblemMerge,
    ] as const;
    for (const method of operateMethods) {
      expect(CLIENT_GUARDED_RPC_SCOPES[method]).toBe(AuthOrchestrationOperateScope);
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationOperateScope]);
    }

    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.memoryGitSync]).toBe(AuthSourceControlWriteScope);
    expect(clientRpcRequiredScopes(WS_METHODS.memoryGitSync, {})).toEqual([
      AuthSourceControlWriteScope,
    ]);

    for (const method of [...operateMethods, WS_METHODS.memoryGitSync]) {
      expect(Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)).toBe(true);
      expect(WsRpcGroup.requests.has(method)).toBe(true);
    }
  });

  it("supports kiokuMemory environment capability and memory.open keybinding command", () => {
    const decodeCapabilities = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);
    expect(decodeCapabilities({ kiokuMemory: true }).kiokuMemory).toBe(true);
    expect(decodeCapabilities({}).kiokuMemory).toBeUndefined();

    const decodeCommand = Schema.decodeUnknownSync(KeybindingCommand);
    expect(decodeCommand("memory.open")).toBe("memory.open");
  });
});
