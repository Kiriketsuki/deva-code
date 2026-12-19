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
