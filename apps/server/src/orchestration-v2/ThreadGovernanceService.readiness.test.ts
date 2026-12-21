import type { GovernanceEvent, MainMergeGrantInput } from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  HEAD_SHA,
  OWNER,
  PR_URL,
  USER,
  agent,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
} from "./governance.testkit.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadGovernanceService } from "./ThreadGovernanceService.ts";

const input = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA };

const setGrant = (grant: MainMergeGrantInput | undefined) =>
  Effect.gen(function* () {
    const constitutions = yield* ThreadConstitutionService;
    yield* constitutions.update(
      { threadId: OWNER, threadRole: "owner", ...(grant ? { mainMergeGrant: grant } : {}) },
      USER,
    );
  });

const approvalRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM governance_merge_approvals
  `;
  return rows[0]?.n ?? 0;
});

/**
 * Runs one merge call while the test clock moves, so the bounded re-read finishes. Returns the
 * call's outcome and every governance event it published.
 */
const executeWithClock = (actor: typeof USER | ReturnType<typeof agent>, extra = {}) =>
  Effect.gen(function* () {
    const service = yield* ThreadGovernanceService;
    const sink = yield* GovernanceEventSink;
    const events: Array<GovernanceEvent> = [];
    const collector = yield* sink.subscribe.pipe(
      Stream.runForEach((event) => Effect.sync(() => events.push(event))),
      Effect.forkChild,
    );
    yield* Effect.yieldNow;
    const call = yield* Effect.result(service.executeMerge(actor, { ...input, ...extra })).pipe(
      Effect.forkChild,
    );
    for (let tick = 0; tick < 30; tick += 1) yield* TestClock.adjust("1 second");
    const outcome = yield* Fiber.join(call);
    yield* Effect.yieldNow;
    yield* Fiber.interrupt(collector);
    return { outcome, events };
  });

/** Runs a test body over a fresh governance stack. `edit` sets the fake forge first. */
const withForge = <A, E, R>(
  edit: (forge: FakeForge) => void,
  body: (forge: FakeForge) => Effect.Effect<A, E, R>,
) => {
  const forge = makeFakeForge();
  edit(forge);
  return body(forge).pipe(
    Effect.provide(makeGovernanceLayer({ forge, reviewer: makeFakeReviewer() })),
  );
};

const tagOf = (outcome: { readonly _tag: string; readonly failure?: { readonly _tag: string } }) =>
  outcome._tag === "Failure" ? outcome.failure?._tag : "Success";

describe("main merge readiness", () => {
  it.effect("an Autonomous Owner merges once GitHub settles from UNKNOWN to CLEAN", () =>
    withForge(
      (forge) => {
        forge.prUpdates = [{ mergeableState: "unknown" }, { mergeableState: "clean" }];
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "Success");
          assert.deepStrictEqual(forge.merges, [{ prUrl: PR_URL, headSha: HEAD_SHA }]);
          assert.strictEqual(yield* approvalRows, 0);
          assert.isFalse(events.some((event) => event.type.includes("approval")));
        }),
    ),
  );

  it.effect("a PR that stays UNKNOWN gets a retryable refusal and no approval", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          if (outcome._tag === "Failure") assert.match(outcome.failure.message, /unknown/);
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 0);
          assert.deepStrictEqual(events, []);
          // One read, then a small fixed number of re-reads. The wait stays bounded.
          assert.isAtLeast(forge.prReads, 2);
          assert.isAtMost(forge.prReads, 5);
        }),
    ),
  );

  it.effect("a later call runs the full evaluation again", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous", maxChangedLines: 10 });
          const first = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(first.outcome), "GovernanceMergeNotReadyError");
          // The PR settles. The line limit, a policy a person can waive, now decides.
          forge.pr = { ...forge.pr, mergeableState: "clean" };
          const second = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(second.outcome), "GovernanceApprovalRequiredError");
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 1);
        }),
    ),
  );

  it.effect("the Human only policy still opens one approval", () =>
    withForge(
      () => undefined,
      () =>
        Effect.gen(function* () {
          yield* setGrant(undefined);
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceApprovalRequiredError");
          assert.strictEqual(yield* approvalRows, 1);
          assert.deepStrictEqual(
            events.map((event) => event.type),
            ["governance.merge.approval_requested"],
          );
        }),
    ),
  );

  it.effect("a user retry with the Owner policy also gets no approval while not ready", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome } = yield* executeWithClock(USER, { enforceOwnerPolicy: true });
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 0);
        }),
    ),
  );
});

/** The class of each GitHub merge state for an Autonomous Owner that requires a clean PR. */
const STATES = [
  { state: "unknown", expected: "GovernanceMergeNotReadyError" },
  { state: "behind", expected: "GovernanceMergeNotReadyError" },
  { state: "blocked", expected: "GovernanceMergeNotReadyError" },
  { state: "dirty", expected: "GovernanceMergeNotReadyError" },
  { state: "unstable", expected: "GovernanceApprovalRequiredError" },
  { state: "has_hooks", expected: "Success" },
  { state: "clean", expected: "Success" },
] as const;

describe("GitHub merge state classes", () => {
  it.effect.each(STATES)("$state gives $expected", ({ state, expected }) =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: state };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), expected);
          assert.strictEqual(forge.merges.length, expected === "Success" ? 1 : 0);
          const approvals = expected === "GovernanceApprovalRequiredError" ? 1 : 0;
          assert.strictEqual(yield* approvalRows, approvals);
          if (expected === "GovernanceMergeNotReadyError") assert.deepStrictEqual(events, []);
        }),
    ),
  );

  it.effect("a check that still runs is not ready", () =>
    withForge(
      (forge) => {
        const run = forge.checks[0]!;
        forge.checks = [{ ...run, status: "in_progress", conclusion: null }];
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          assert.strictEqual(yield* approvalRows, 0);
        }),
    ),
  );

  it.effect("a failed check opens an approval", () =>
    withForge(
      (forge) => {
        const run = forge.checks[0]!;
        forge.checks = [{ ...run, conclusion: "failure" }];
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceApprovalRequiredError");
          assert.strictEqual(yield* approvalRows, 1);
        }),
    ),
  );
});

describe("approval withdrawal", () => {
  it.effect.each(["merged", "closed"] as const)(
    "a pending request expires and tells clients when its PR is %s",
    (state) =>
      withForge(
        () => undefined,
        (forge) =>
          Effect.gen(function* () {
            const service = yield* ThreadGovernanceService;
            yield* setGrant(undefined);
            yield* executeWithClock(agent(OWNER));
            const [pending] = yield* service.listApprovals({ threadId: OWNER, status: "pending" });
            assert.isDefined(pending);
            forge.pr = { ...forge.pr, state };
            const { outcome, events } = yield* executeWithClock(agent(OWNER));
            assert.strictEqual(tagOf(outcome), "GovernanceMergeDeniedError");
            const [row] = yield* service.listApprovals({ threadId: OWNER });
            assert.strictEqual(row?.status, "expired");
            const expired = events.find(
              (event) => event.type === "governance.merge.approval_expired",
            );
            assert.isDefined(expired);
            if (expired && "approvalId" in expired) {
              assert.strictEqual(expired.approvalId, pending!.id);
              assert.strictEqual(expired.threadId, OWNER);
            }
          }),
      ),
  );
});
