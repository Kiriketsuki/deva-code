import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { AuthOrchestrationOperateScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES, clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { ExecutionEnvironmentCapabilities } from "./environment.ts";
import { KeybindingCommand } from "./keybindings.ts";
import {
  KiokuMemoryGraphSnapshot,
  MEMORY_GUARDED_RPC_SCOPES,
  MEMORY_WS_METHODS,
} from "./kiokuMemoryGraph.ts";
import { WsRpcGroup } from "./rpc.ts";

const decodeSnapshot = Schema.decodeUnknownSync(KiokuMemoryGraphSnapshot);

describe("kiokuMemoryGraph contracts", () => {
  it("decodes raw kioku graph --json payload verbatim with optional client fields omitted", () => {
    const rawFixture = {
      schemaVersion: 1,
      scope: {
        account: "personal",
        repo: "deva-code",
        allScopes: false,
      },
      facts: [
        {
          id: "F-001",
          title: "Keep raw RPC clients inside rpc/",
          body: "UI state delegates to rpc/ wrappers.",
          type: "decision",
          account: "personal",
          repo: "deva-code",
          tags: ["rpc", "architecture"],
          retired: false,
          author: "arch",
          source: "AGENTS.md",
          created: "2026-12-18T10:00:00.000Z",
          updated: "2026-12-19T08:00:00.000Z",
        },
        {
          id: "F-002",
          title: "Old polling strategy",
          body: "Retired in favor of revision triggers.",
          type: "project",
          account: "personal",
          repo: "deva-code",
          tags: ["rpc"],
          retired: true,
          retired_at: "2026-12-19T08:05:00.000Z",
          created: "2026-12-17T10:00:00.000Z",
          updated: "2026-12-19T08:05:00.000Z",
        },
      ],
      problems: [
        {
          id: "P-001",
          slug: "idle-canvas-repaints",
          title: "Canvas continues repainting when settled",
          root_cause: "Loop lacked zero-tick settle gate",
          status: "open",
          aliases: ["P-000", "P-legacy"],
          account: "personal",
          repo: "deva-code",
          tags: ["performance"],
          created: "2026-12-18T11:00:00.000Z",
          updated: "2026-12-19T08:10:00.000Z",
        },
      ],
      attempts: [
        {
          id: "A-001",
          problem_id: "P-001",
          author: "agent-a",
          prediction: "Halt stepping once maxDisplacement < 0.15 and kineticEnergy < 0.05",
          status: "observed",
          judge: "judge-b",
          verdict: "pass",
          evidence: "stepMemoryLayout returns identical reference after settle",
          passed: 3,
          total: 3,
          score: 1,
          files: ["packages/client-runtime/src/state/memoryGraphLayout.ts"],
          created: "2026-12-18T12:00:00.000Z",
          observed_at: "2026-12-18T12:30:00.000Z",
        },
      ],
      factLinks: [
        {
          from_id: "F-001",
          to_id: "P-001",
          edge_type: "belongs_to",
          note: "Architecture constraint",
          account: "personal",
          repo: "deva-code",
          created: "2026-12-18T12:00:00.000Z",
          updated: "2026-12-18T12:00:00.000Z",
        },
      ],
      sirkeLoops: [
        {
          id: "S-001",
          slug: "layout-beam",
          title: "Layout convergence beam",
          status: "open",
          account: "personal",
          repo: "deva-code",
          author: "orch",
          summary: "Compare force layout damping strategies",
          problem_id: "P-001",
          attempt_id: "A-001",
          max_depth: 3,
          max_depth_seen: 1,
          budget: 6,
          spoke_count: 2,
          record_count: 2,
          winner_record_id: "R-002",
          best_record_id: "R-002",
          created: "2026-12-18T12:00:00.000Z",
          updated: "2026-12-19T08:00:00.000Z",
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
          author: "agent-a",
          summary: "Unbounded spring loop",
          findings: ["Never settles"],
          evidence: ["Continuous velocity jitter"],
          created: "2026-12-18T12:05:00.000Z",
        },
        {
          id: "R-002",
          sirke_id: "S-001",
          parent_record_id: "R-001",
          op: "probe",
          kind: "spoke",
          depth: 1,
          axis: "B",
          axis_label: "approach",
          status: "winner",
          author: "agent-b",
          summary: "Damped velocity + spatial hash grid",
          findings: ["Converges in < 240 steps"],
          evidence: ["Zero ticks after settle"],
          assumption: "Spatial grid preserves local separation",
          scores: { convergence: 1.0, stability: 0.95 },
          problem_id: "P-001",
          attempt_id: "A-001",
          winner_record_id: "R-002",
          created: "2026-12-18T12:20:00.000Z",
        },
      ],
    };

    const decoded = decodeSnapshot(rawFixture);
    expect(decoded.schemaVersion).toBe(1);
    expect(decoded.facts).toHaveLength(2);
    expect(decoded.problems[0]?.aliases).toEqual(["P-000", "P-legacy"]);
    expect(decoded.attempts[0]?.id).toBe("A-001");
    expect(decoded.factLinks[0]?.weight).toBe(1.0);
    expect(decoded.sirkeLoops[0]?.id).toBe("S-001");
    expect(decoded.sirkeRecords[1]?.scores).toEqual({ convergence: 1.0, stability: 0.95 });
    expect(decoded.gitSync).toBeUndefined();
    expect(decoded.source).toBeUndefined();
    expect(decoded.generatedAt).toBeUndefined();
  });

  it("rejects invalid entity ID prefixes and out-of-range Sirke record depths", () => {
    expect(() =>
      decodeSnapshot({
        schemaVersion: 1,
        scope: { allScopes: true },
        facts: [
          {
            id: "X-001",
            title: "Bad prefix",
            body: "",
            type: "project",
            account: "personal",
            repo: "deva-code",
            tags: [],
            retired: false,
            created: "2026-12-19T00:00:00.000Z",
            updated: "2026-12-19T00:00:00.000Z",
          },
        ],
        problems: [],
        attempts: [],
        factLinks: [],
        sirkeLoops: [],
        sirkeRecords: [],
      }),
    ).toThrow();

    expect(() =>
      decodeSnapshot({
        schemaVersion: 1,
        scope: { allScopes: true },
        facts: [],
        problems: [],
        attempts: [],
        factLinks: [],
        sirkeLoops: [],
        sirkeRecords: [
          {
            id: "R-001",
            sirke_id: "S-001",
            op: "probe",
            kind: "spoke",
            depth: 4,
            axis: "A",
            axis_label: "premise",
            status: "open",
            author: "agent",
            summary: "Too deep",
            findings: [],
            evidence: [],
            created: "2026-12-19T00:00:00.000Z",
          },
        ],
      }),
    ).toThrow();
  });

  it("guards all 7 memory write methods without adding them to CLIENT_GUARDED_RPC_SCOPES or WsRpcGroup", () => {
    expect(clientRpcRequiredScopes(MEMORY_WS_METHODS.graphGet, {})).toEqual([]);

    const writeMethods = [
      MEMORY_WS_METHODS.factUpsert,
      MEMORY_WS_METHODS.factRetire,
      MEMORY_WS_METHODS.factLink,
      MEMORY_WS_METHODS.factUnlink,
      MEMORY_WS_METHODS.simObserve,
      MEMORY_WS_METHODS.problemMerge,
      MEMORY_WS_METHODS.gitSync,
    ] as const;

    for (const method of writeMethods) {
      expect(MEMORY_GUARDED_RPC_SCOPES[method]).toBe(AuthOrchestrationOperateScope);
      expect(clientRpcRequiredScopes(method, {})).toEqual([AuthOrchestrationOperateScope]);
      expect(Object.hasOwn(CLIENT_GUARDED_RPC_SCOPES, method)).toBe(false);
      expect(WsRpcGroup.requests.has(method)).toBe(false);
    }
    expect(WsRpcGroup.requests.has(MEMORY_WS_METHODS.graphGet)).toBe(false);
  });

  it("supports kiokuMemory environment capability and memory.open keybinding command", () => {
    const decodeCapabilities = Schema.decodeUnknownSync(ExecutionEnvironmentCapabilities);
    expect(decodeCapabilities({ kiokuMemory: true }).kiokuMemory).toBe(true);
    expect(decodeCapabilities({}).kiokuMemory).toBeUndefined();

    const decodeCommand = Schema.decodeUnknownSync(KeybindingCommand);
    expect(decodeCommand("memory.open")).toBe("memory.open");
  });
});
