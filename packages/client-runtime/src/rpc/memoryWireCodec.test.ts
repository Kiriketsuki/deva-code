import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  decodeKiokuGraphPayload,
  encodeMemoryRequest,
  mapMemoryRpcError,
  renameWireKeys,
} from "./memoryWireCodec.ts";

const TS = "2026-12-19T08:00:00.123456Z";
const HOST = "kiraext";

/** Shape of `kioku graph --json` (`sirke.graph_payload`): snake_case row dictionaries. */
const graph198 = {
  schemaVersion: 1,
  scope: { account: "personal", repo: "demo", allScopes: false },
  facts: [
    {
      id: `${HOST}.F-01MA6J9N5QPZSCVP`,
      kind: "fact",
      type: "project",
      name: "Lock rule",
      description: "",
      body: "Serialize appends",
      account: "personal",
      repo: "demo",
      status: "active",
      retired: null,
      actor: "builder@kiraext",
      source: null,
      created: TS,
      updated: TS,
    },
    {
      id: `${HOST}.F-01MA6J9N5QPZSCVQ`,
      kind: "fact",
      type: "reference",
      name: "Old lock rule",
      description: "Legacy note",
      body: "Legacy",
      account: "personal",
      repo: "*",
      status: "active",
      retired: "replaced by lock rule",
      actor: "builder@kiraext",
      source: null,
      created: TS,
      updated: TS,
    },
  ],
  problems: [
    {
      id: `${HOST}.P-01MA6J9N5QPZSCVP`,
      kind: "problem",
      name: "worker timeout",
      slug: "worker-timeout",
      notes: "Writers compete for the lock",
      domain: "demo",
      opened_round: "2026-12-19",
      status: "open",
      status_reason: "",
      cites: 2,
      aliases: [`${HOST}.P-01MA6J9N5QPZSCVA`],
      account: "personal",
      repo: "demo",
      actor: "builder@kiraext",
      source: null,
      created: TS,
      updated: TS,
    },
  ],
  attempts: [
    {
      id: `${HOST}.A-01MA6J9N5QPZSCVP`,
      problem: `${HOST}.P-01MA6J9N5QPZSCVP`,
      author: "builder@kiraext",
      round: "2026-12-19",
      sample: "",
      accepted: true,
      backfilled: false,
      what: "retry lock",
      files: ["src/worker.py"],
      predicted: ["test_timeout"],
      domain: "demo",
      account: "personal",
      repo: "demo",
      created: TS,
      observation: {
        judge: "reviewer@kiraext",
        evidence: "pytest: 6 passed",
        fixed: ["F1"],
        missed: [],
        passed: 6,
        total: 6,
        ts: TS,
        eid: "E-01MA6J9N5QPZSCVP",
      },
      axis: "B",
      assumption: "Two writers compete for the lock",
      state: "observed",
    },
    {
      id: `${HOST}.A-01MA6J9N5QPZSCVQ`,
      problem: `${HOST}.P-01MA6J9N5QPZSCVP`,
      author: "builder@kiraext",
      round: "2026-12-19",
      sample: "",
      accepted: true,
      backfilled: false,
      what: "single queue",
      files: [],
      predicted: [],
      domain: "demo",
      account: "personal",
      repo: "demo",
      created: TS,
      observation: null,
      axis: "",
      assumption: "",
      state: "pending",
    },
  ],
  factLinks: [
    {
      from_id: `${HOST}.F-01MA6J9N5QPZSCVP`,
      to_id: `${HOST}.F-01MA6J9N5QPZSCVQ`,
      edge_type: "supersedes",
      note: "replaces old rule",
      weight: 0.9,
      account: "personal",
      repo: "demo",
      actor: "builder@kiraext",
      created: TS,
      updated: TS,
    },
    {
      from_id: `${HOST}.F-01MA6J9N5QPZSCVP`,
      to_id: `${HOST}.P-01MA6J9N5QPZSCVP`,
      edge_type: "relates_to",
      note: null,
      weight: 1,
      account: "personal",
      repo: "demo",
      actor: "builder@kiraext",
      created: TS,
      updated: TS,
    },
  ],
  sirkeLoops: [
    {
      id: `${HOST}.S-01MA6J9N5QPZSCVP`,
      slug: "worker-timeout",
      title: "Fix worker timeout",
      status: "running",
      account: "personal",
      repo: "demo",
      author: "orch@kiraext",
      summary: "Start Spoke 0",
      problem_id: `${HOST}.P-01MA6J9N5QPZSCVP`,
      attempt_id: null,
      max_depth: 3,
      max_depth_seen: 1,
      budget: 6,
      spoke_count: 2,
      record_count: 3,
      winner_record_id: null,
      best_record_id: null,
      legacy_id: "",
      created: TS,
      updated: TS,
    },
  ],
  sirkeRecords: [
    {
      id: `${HOST}.R-01MA6J9N5QPZSCVP`,
      sirke_id: `${HOST}.S-01MA6J9N5QPZSCVP`,
      parent_record_id: null,
      op: "verdict",
      kind: "verdict",
      depth: 0,
      axis: "",
      axis_label: "",
      status: "no-go",
      author: "reviewer@kiraext",
      summary: "F1 still fails under load",
      findings: ["F1", "F2"],
      evidence: ["pytest: 1 failed, 5 passed"],
      assumption: "single queue handles bursts",
      scores: null,
      problem_id: `${HOST}.P-01MA6J9N5QPZSCVP`,
      attempt_id: `${HOST}.A-01MA6J9N5QPZSCVP`,
      winner_record_id: null,
      best_record_id: null,
      legacy_id: "",
      account: "personal",
      repo: "demo",
      created: TS,
    },
    {
      id: `${HOST}.R-01MA6J9N5QPZSCVQ`,
      sirke_id: `${HOST}.S-01MA6J9N5QPZSCVP`,
      parent_record_id: `${HOST}.R-01MA6J9N5QPZSCVP`,
      op: "compare",
      kind: "comparison",
      depth: 1,
      axis: "B",
      axis_label: "approach",
      status: "closed",
      author: "judge@kiraext",
      summary: "B wins",
      findings: [],
      evidence: ["pytest"],
      assumption: "",
      scores: { B: { failing_tests: 0 } },
      problem_id: null,
      attempt_id: null,
      winner_record_id: null,
      best_record_id: `${HOST}.R-01MA6J9N5QPZSCVP`,
      legacy_id: "",
      account: "personal",
      repo: "demo",
      created: TS,
    },
  ],
};

describe("memoryWireCodec", () => {
  it("renames snake_case keys to camelCase and keeps scores keys as sent", () => {
    expect(
      renameWireKeys({
        from_id: "F-1",
        nested: [{ axis_label: "scope" }],
        scores: { B: { failing_tests: 0 } },
        already: "camelCase",
      }),
    ).toEqual({
      fromId: "F-1",
      nested: [{ axisLabel: "scope" }],
      scores: { B: { failing_tests: 0 } },
      already: "camelCase",
    });
  });

  it.effect("decodes a realistic #198 kioku graph --json payload", () =>
    Effect.gen(function* () {
      const decoded = yield* decodeKiokuGraphPayload(graph198);

      expect(decoded.facts[0]).toMatchObject({
        id: "kiraext.F-01MA6J9N5QPZSCVP",
        name: "Lock rule",
        description: "",
        retired: null,
      });
      expect(decoded.facts[1]?.retired).toBe("replaced by lock rule");
      expect(decoded.problems[0]).toMatchObject({
        id: "kiraext.P-01MA6J9N5QPZSCVP",
        notes: "Writers compete for the lock",
        openedRound: "2026-12-19",
        aliases: ["kiraext.P-01MA6J9N5QPZSCVA"],
      });
      expect(decoded.attempts[0]?.problem).toBe("kiraext.P-01MA6J9N5QPZSCVP");
      expect(decoded.attempts[0]?.observation).toEqual({
        judge: "reviewer@kiraext",
        evidence: "pytest: 6 passed",
        fixed: ["F1"],
        missed: [],
        passed: 6,
        total: 6,
        ts: TS,
        eid: "E-01MA6J9N5QPZSCVP",
      });
      expect(decoded.attempts[1]?.observation).toBeNull();
      expect(decoded.factLinks[0]).toMatchObject({
        fromId: "kiraext.F-01MA6J9N5QPZSCVP",
        toId: "kiraext.F-01MA6J9N5QPZSCVQ",
        edgeType: "supersedes",
        weight: 0.9,
      });
      expect(decoded.factLinks[1]?.note).toBeNull();
      expect(decoded.sirkeLoops[0]).toMatchObject({
        problemId: "kiraext.P-01MA6J9N5QPZSCVP",
        attemptId: null,
        maxDepthSeen: 1,
        winnerRecordId: null,
      });
      expect(decoded.sirkeRecords[0]).toMatchObject({
        sirkeId: "kiraext.S-01MA6J9N5QPZSCVP",
        parentRecordId: null,
        axisLabel: "",
        scores: null,
      });
      expect(decoded.sirkeRecords[1]).toMatchObject({
        parentRecordId: "kiraext.R-01MA6J9N5QPZSCVP",
        axis: "B",
        axisLabel: "approach",
        scores: { B: { failing_tests: 0 } },
      });
      expect(decoded.gitSync).toBeUndefined();
    }),
  );

  it.effect("decodes the same data from a #46 camelCase snapshot", () =>
    Effect.gen(function* () {
      const from198 = yield* decodeKiokuGraphPayload(graph198);
      const camel = renameWireKeys(graph198);
      const from46 = yield* decodeKiokuGraphPayload({
        ...(camel as object),
        gitSync: {
          configured: true,
          repoDir: "/kioku",
          isGitRepo: true,
          branch: "main",
          dirtyCount: 1,
          aheadCount: 0,
          behindCount: 0,
          hasRemote: false,
          lastError: null,
        },
      });
      expect(from46.facts).toEqual(from198.facts);
      expect(from46.sirkeRecords).toEqual(from198.sirkeRecords);
      expect(from46.gitSync?.dirtyCount).toBe(1);
    }),
  );

  it.effect("fails with a transport error for a payload that breaks the wire contract", () =>
    Effect.gen(function* () {
      const badId = yield* decodeKiokuGraphPayload({
        ...graph198,
        facts: [{ ...graph198.facts[0], id: "P-001" }],
      }).pipe(Effect.flip);
      expect(badId).toMatchObject({ _tag: "MemoryGraphError", code: "transport" });

      const missingField = yield* decodeKiokuGraphPayload({
        ...graph198,
        factLinks: [{ ...graph198.factLinks[0], edge_type: undefined }],
      }).pipe(Effect.flip);
      expect(missingField.message).toContain("memory graph");
    }),
  );

  it.effect("validates requests against #46 input names and drops undefined keys", () =>
    Effect.gen(function* () {
      const upsert = yield* encodeMemoryRequest("memory.fact.upsert", {
        type: "user",
        name: "  Prefers calm UI ",
        body: "text",
        description: undefined,
        account: "personal",
      });
      expect(upsert).toEqual({
        type: "user",
        name: "Prefers calm UI",
        body: "text",
        account: "personal",
      });

      const legacyName = yield* encodeMemoryRequest("memory.fact.upsert", {
        type: "user",
        title: "Old name",
        body: "text",
      }).pipe(Effect.as("accepted" as const), Effect.flip);
      expect(legacyName).toMatchObject({ code: "validation" });

      const merge = yield* encodeMemoryRequest("memory.problem.merge", {
        from: "F-1",
        into: "P-2",
      }).pipe(Effect.as("accepted" as const), Effect.flip);
      expect(merge).toMatchObject({ code: "validation" });
    }),
  );

  it("keeps the KiokuMemoryRpcError code and falls back to transport for other failures", () => {
    for (const code of [
      "not_configured",
      "validation",
      "gate_refused",
      "not_found",
      "sirke_invariant",
      "lock_busy",
      "storage",
      "git",
    ] as const) {
      expect(
        mapMemoryRpcError({ _tag: "KiokuMemoryRpcError", code, message: `${code} failed` }),
      ).toMatchObject({ _tag: "MemoryGraphError", code, message: `${code} failed` });
    }
    expect(mapMemoryRpcError(new Error("socket closed"))).toMatchObject({
      _tag: "MemoryGraphError",
      code: "transport",
    });
    expect(mapMemoryRpcError({ code: "ENOENT", message: "nope" })).toMatchObject({
      code: "transport",
    });
  });
});
