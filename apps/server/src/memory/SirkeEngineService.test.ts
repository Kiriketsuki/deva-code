// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use isolated temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as KiokuMemoryService from "./KiokuMemoryService.ts";
import * as SirkeEngineService from "./SirkeEngineService.ts";
import { makeKiokuEvent, type SirkeSpokeEvent } from "./kiokuEvents.ts";
import { encodeJsonlEvent, newKiokuId } from "./kiokuIds.ts";

function makeTempDir(prefix: string): string {
  return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
}

function makeSirkeLayer(kiokuRepoDir: string) {
  const memoryLayer = KiokuMemoryService.layer.pipe(
    Layer.provide(
      ServerSettings.layerTest({
        kiokuMemoryEnabled: true,
        kiokuRepoDir,
      }),
    ),
  );
  return SirkeEngineService.layer.pipe(Layer.provideMerge(memoryLayer));
}

it.effect("enforces orthogonal axes, depth 0..3 cap, spoke budget, and evidence invariants", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-invariants-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;

        const loop = yield* sirke.open({
          title: "Fix race in reconnect handshake",
          author: "orch@host",
          summary: "Investigate occasional dropped reconnect frames",
          budget: 4,
          maxDepth: 3,
          account: "personal",
          repo: "deva-code",
        });

        expect(loop.sirkeId).toMatch(/^[a-z0-9][a-z0-9-]*\.S-[0-9A-HJKMNP-TV-Z]{16}$/);
        expect(loop.statusLine).toContain(`Sirke ${loop.sirkeId} [open] d=0/3 spokes=0/4`);

        // Blank or invisible evidence must fail with sirke_invariant.
        const blankVerdictExit = yield* Effect.exit(
          sirke.verdict({
            sirkeId: loop.sirkeId,
            status: "no-go",
            depth: 0,
            author: "reviewer@host",
            summary: "Missing test evidence",
            findings: ["Still fails on reconnect"],
            evidence: ["\u200b  "],
          }),
        );
        expect(Exit.isFailure(blankVerdictExit)).toBe(true);
        if (Exit.isFailure(blankVerdictExit)) {
          const reason = blankVerdictExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error.code).toBe("sirke_invariant");
          }
        }

        const verdictRecord = yield* sirke.verdict({
          sirkeId: loop.sirkeId,
          status: "no-go",
          depth: 0,
          author: "reviewer@host",
          summary: "Handshake times out under burst load",
          findings: ["Race between auth frame and reconnect"],
          evidence: ["vp test run reconnect.test.ts failed 2/5"],
        });
        expect(verdictRecord.kind).toBe("verdict");

        // Distinct axes A, B, C at depth 1 succeed.
        const spokeA = yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "A",
          status: "running",
          author: "worker-a@host",
          summary: "Challenge auth sequencing premise",
          parentRecordId: verdictRecord.id,
          branch: "sirke/handshake-a",
        });
        const spokeB = yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "B",
          status: "passed",
          author: "worker-b@host",
          summary: "Queue outbound frames until ready",
          parentRecordId: verdictRecord.id,
          branch: "sirke/handshake-b",
        });

        // Duplicate axis A at the same depth (1) must be rejected.
        const dupAxisExit = yield* Effect.exit(
          sirke.spoke({
            sirkeId: loop.sirkeId,
            depth: 1,
            axis: "A",
            status: "open",
            author: "worker-dup@host",
            summary: "Duplicate premise probe",
          }),
        );
        expect(Exit.isFailure(dupAxisExit)).toBe(true);
        if (Exit.isFailure(dupAxisExit)) {
          const reason = dupAxisExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error.code).toBe("sirke_invariant");
          }
        }

        // Same axis A at depth 2 is allowed (orthogonal per depth).
        yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 2,
          axis: "A",
          status: "failed",
          author: "worker-d2@host",
          summary: "Depth 2 premise probe",
        });

        // Depth 3 spokes are blocked (depth >= maxDepth = 3).
        const depthCapExit = yield* Effect.exit(
          sirke.spoke({
            sirkeId: loop.sirkeId,
            depth: 3,
            axis: "C",
            status: "open",
            author: "worker-d3@host",
            summary: "Should be blocked at depth 3",
          }),
        );
        expect(Exit.isFailure(depthCapExit)).toBe(true);
        if (Exit.isFailure(depthCapExit)) {
          const reason = depthCapExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error.code).toBe("sirke_invariant");
          }
        }

        // Reach budget (4th spoke succeeds, 5th fails with sirke_invariant).
        yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "C",
          status: "failed",
          author: "worker-c@host",
          summary: "Narrow reconnect scope",
        });
        const budgetExit = yield* Effect.exit(
          sirke.spoke({
            sirkeId: loop.sirkeId,
            depth: 1,
            axis: "D",
            status: "open",
            author: "worker-d@host",
            summary: "Exceeds spoke budget",
          }),
        );
        expect(Exit.isFailure(budgetExit)).toBe(true);
        if (Exit.isFailure(budgetExit)) {
          const reason = budgetExit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error.code).toBe("sirke_invariant");
          }
        }

        // Compare and decide winner = spokeB.
        const comparison = yield* sirke.compare({
          sirkeId: loop.sirkeId,
          depth: 1,
          author: "judge@host",
          summary: "Spoke B passed all stress retries",
          evidence: ["20/20 stress runs passed on spoke B"],
          scores: { [spokeA.id]: 0.3, [spokeB.id]: 1.0 },
        });
        expect(comparison.kind).toBe("comparison");

        // Before decision, both spoke branches are blocked from direct push, while unrelated branches pass.
        yield* sirke.assertBranchAllowedForPush("feature/unrelated-branch");
        const pushBeforeA = yield* Effect.exit(
          sirke.assertBranchAllowedForPush("sirke/handshake-a"),
        );
        const pushBeforeB = yield* Effect.exit(
          sirke.assertBranchAllowedForPush("sirke/handshake-b"),
        );
        expect(Exit.isFailure(pushBeforeA)).toBe(true);
        expect(Exit.isFailure(pushBeforeB)).toBe(true);

        const decision = yield* sirke.decide({
          sirkeId: loop.sirkeId,
          depth: 1,
          status: "winner",
          author: "judge@host",
          summary: "Promote spoke B queue fix",
          evidence: ["20/20 green and minimal diff"],
          winnerRecordId: spokeB.id,
        });
        expect(decision.kind).toBe("decision");

        // After decision, winner branch is allowed while non-winner branch stays rejected.
        yield* sirke.assertBranchAllowedForPush("sirke/handshake-b");
        const pushAfterA = yield* Effect.exit(
          sirke.assertBranchAllowedForPush("sirke/handshake-a"),
        );
        expect(Exit.isFailure(pushAfterA)).toBe(true);
        if (Exit.isFailure(pushAfterA)) {
          const reason = pushAfterA.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error.code).toBe("sirke_invariant");
          }
        }

        // Verify get/list and statusLine generation.
        const detail = yield* sirke.get({ sirkeId: loop.sirkeId });
        expect(detail.loop.winnerRecordId).toBe(spokeB.id);
        expect(detail.loop.axesUsedByDepth["1"]).toEqual(["A", "B", "C"]);
        expect(detail.loop.axesUsedByDepth["2"]).toEqual(["A"]);
        expect(detail.loop.statusLine).toContain(`winner=${spokeB.id}`);
        expect(detail.loop.statusLine).toContain("d=2/3");
        expect(detail.loop.statusLine).toContain("spokes=4/4");
        expect(detail.records.length).toBeGreaterThanOrEqual(8);

        const listed = yield* sirke.list({ account: "personal", repo: "deva-code" });
        expect(listed.loops.map((item) => item.sirkeId)).toEqual([loop.sirkeId]);
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("publishes depth-3 escalation records to escalationEvents stream", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-escalate-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;

        const loop = yield* sirke.open({
          title: "Unresolved memory leak after depth-2 spokes",
          author: "orch@host",
          summary: "All probes failed to isolate native handle leak",
          account: "personal",
          repo: "deva-code",
        });

        const bestSpoke = yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 2,
          axis: "F",
          status: "parked",
          author: "worker-f@host",
          summary: "Partial reproduction on source of truth",
        });

        const subscribed = yield* Deferred.make<void>();
        const subscriberFiber = yield* sirke.escalationEvents.pipe(
          Stream.onStart(Deferred.succeed(subscribed, undefined)),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(subscribed);

        const escalation = yield* sirke.escalate({
          sirkeId: loop.sirkeId,
          depth: 3,
          author: "orch@host",
          summary: "Escalating at depth 3 after exhausting orthogonal spokes",
          evidence: ["Depth 0..2 probes all failed reproduction gate"],
          bestRecordId: bestSpoke.id,
          findings: ["Needs human profiler attach"],
        });

        const items = yield* Fiber.join(subscriberFiber);
        expect(items.length).toBe(1);
        expect(items[0]?.id).toBe(escalation.id);
        expect(items[0]?.kind).toBe("escalation");
        expect(items[0]?.depth).toBe(3);
        expect(items[0]?.sirkeId).toBe(loop.sirkeId);

        const detail = yield* sirke.get({ sirkeId: loop.sirkeId });
        expect(detail.loop.escalated).toBe(true);
        expect(detail.loop.bestRecordId).toBe(bestSpoke.id);
        expect(detail.loop.statusLine).toContain("d=3/3");
        expect(detail.loop.statusLine).toContain("escalated");
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

const failureCode = (exit: Exit.Exit<unknown, { readonly code: string }>): string | null => {
  if (!Exit.isFailure(exit)) return null;
  const reason = exit.cause.reasons[0];
  return reason?._tag === "Fail" ? reason.error.code : null;
};

const SCOPE = { account: "personal", repo: "deva-code" } as const;

// The lock polls with real sleeps when two fibers contend, so this test runs on the live clock.
it.live("F8: concurrent spokes cannot reuse an axis or pass the budget", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-race-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        const axisLoop = yield* sirke.open({
          ...SCOPE,
          title: "Axis race",
          author: "orch@host",
          summary: "s",
        });
        const spokeOn = (sirkeId: string, axis: "A" | "B") =>
          Effect.exit(
            sirke.spoke({
              sirkeId,
              depth: 1,
              axis,
              status: "running",
              author: "w@host",
              summary: `Spoke ${axis}`,
            }),
          );
        const sameAxis = yield* Effect.all(
          [spokeOn(axisLoop.sirkeId, "A"), spokeOn(axisLoop.sirkeId, "A")],
          {
            concurrency: 2,
          },
        );
        expect(sameAxis.filter(Exit.isSuccess).length).toBe(1);
        expect(sameAxis.map(failureCode).filter((code) => code !== null)).toEqual([
          "sirke_invariant",
        ]);

        const budgetLoop = yield* sirke.open({
          ...SCOPE,
          title: "Budget race",
          author: "orch@host",
          summary: "s",
          budget: 1,
        });
        const overBudget = yield* Effect.all(
          [spokeOn(budgetLoop.sirkeId, "A"), spokeOn(budgetLoop.sirkeId, "B")],
          { concurrency: 2 },
        );
        expect(overBudget.filter(Exit.isSuccess).length).toBe(1);
        expect((yield* sirke.get({ sirkeId: budgetLoop.sirkeId })).loop.spokes.length).toBe(1);
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F8: a pulled log that reuses an axis or passes the budget raises anomalies", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-anomaly-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        const memory = yield* KiokuMemoryService.KiokuMemoryService;
        const loop = yield* sirke.open({
          ...SCOPE,
          title: "Pulled log",
          author: "orch@host",
          summary: "s",
          budget: 1,
        });

        // These lines stand in for events that a git pull brought from another machine.
        // Python checks axes per parent. The second spoke has another parent, so only Deva sees it.
        const pulled = (axis: "A" | "B", parentRecordId?: string) =>
          makeKiokuEvent<SirkeSpokeEvent>(
            "sirke.spoke",
            { actor: "w@host", ...SCOPE },
            {
              id: newKiokuId("R"),
              sirke_id: loop.sirkeId,
              depth: 1,
              axis,
              status: "running",
              author: "w@host",
              summary: `Pulled ${axis}`,
              ...(parentRecordId !== undefined ? { parent_record_id: parentRecordId } : {}),
            },
          );
        const first = pulled("A");
        for (const event of [first, pulled("A", first.id), pulled("B")]) {
          NodeFS.appendFileSync(
            NodePath.join(repoDir, "events.jsonl"),
            encodeJsonlEvent(event as unknown as Record<string, unknown>),
          );
        }

        const graph = yield* memory.getGraph();
        expect(graph.anomalies.some((line) => line.includes("reuses axis A at depth 1"))).toBe(
          true,
        );
        expect(graph.anomalies.some((line) => line.includes("spokes, budget 1"))).toBe(true);
        expect(graph.sirkeRecords.filter((record) => record.kind === "spoke").length).toBe(3);
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F9: a no-go verdict at the depth cap appends one escalation and publishes it", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-auto-escalate-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        const loop = yield* sirke.open({
          ...SCOPE,
          title: "Auto escalate",
          author: "orch@host",
          summary: "s",
          maxDepth: 2,
        });
        const verdict = (status: "go" | "no-go", depth: 0 | 1 | 2) =>
          sirke.verdict({
            sirkeId: loop.sirkeId,
            status,
            depth,
            author: "judge@host",
            summary: `${status} at ${depth}`,
            findings: ["f"],
            evidence: ["e"],
          });
        const escalations = () =>
          sirke
            .get({ sirkeId: loop.sirkeId })
            .pipe(Effect.map((detail) => detail.records.filter((r) => r.kind === "escalation")));

        yield* verdict("no-go", 1);
        yield* verdict("go", 2);
        expect((yield* escalations()).length).toBe(0);

        const subscribed = yield* Deferred.make<void>();
        const subscriber = yield* sirke.escalationEvents.pipe(
          Stream.onStart(Deferred.succeed(subscribed, undefined)),
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Deferred.await(subscribed);

        const noGo = yield* verdict("no-go", 2);
        const published = yield* Fiber.join(subscriber);
        const [escalation] = yield* escalations();
        expect(escalation?.parentRecordId).toBe(noGo.id);
        expect(published[0]?.id).toBe(escalation?.id);

        yield* verdict("no-go", 2);
        expect((yield* escalations()).length).toBe(1);
        expect((yield* sirke.get({ sirkeId: loop.sirkeId })).loop.escalated).toBe(true);
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect("F10: the push guard validates the branch, filters by repo, and skips closed loops", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-sirke-push-guard-");
    try {
      yield* Effect.gen(function* () {
        const sirke = yield* SirkeEngineService.SirkeEngineService;
        const blank = yield* Effect.exit(sirke.assertBranchAllowedForPush("   "));
        expect(failureCode(blank)).toBe("validation");

        const loop = yield* sirke.open({
          ...SCOPE,
          title: "Push guard",
          author: "orch@host",
          summary: "s",
        });
        yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "A",
          status: "failed",
          author: "w@host",
          summary: "loser",
          branch: "spoke/loser",
        });
        const winner = yield* sirke.spoke({
          sirkeId: loop.sirkeId,
          depth: 1,
          axis: "B",
          status: "winner",
          author: "w@host",
          summary: "winner",
          branch: "spoke/winner",
        });

        const blocked = yield* Effect.exit(
          sirke.assertBranchAllowedForPush("spoke/loser", "deva-code"),
        );
        expect(failureCode(blocked)).toBe("sirke_invariant");
        expect(
          failureCode(yield* Effect.exit(sirke.assertBranchAllowedForPush("spoke/loser"))),
        ).toBe("sirke_invariant");
        yield* sirke.assertBranchAllowedForPush("spoke/loser", "another-repo");
        yield* sirke.assertBranchAllowedForPush("spoke/winner", "deva-code");
        yield* sirke.assertBranchAllowedForPush("unrelated-branch", "deva-code");

        yield* sirke.decide({
          sirkeId: loop.sirkeId,
          depth: 1,
          status: "closed",
          author: "judge@host",
          summary: "done",
          evidence: ["e"],
          winnerRecordId: winner.id,
        });
        expect((yield* sirke.get({ sirkeId: loop.sirkeId })).loop.status).toBe("closed");
        yield* sirke.assertBranchAllowedForPush("spoke/loser", "deva-code");
      }).pipe(Effect.provide(makeSirkeLayer(repoDir)));
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);
