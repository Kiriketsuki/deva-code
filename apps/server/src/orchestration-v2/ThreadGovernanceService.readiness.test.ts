import type { GovernanceEvent, MainMergeGrantInput } from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import {
  HEAD_SHA,
  OWNER,
  PR_URL,
  USER,
  agent,
  CHECK_APP_ID,
  makeFakeDirectory,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeDirectory,
  type FakeForge,
} from "./governance.testkit.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import { GovernanceForgeGateway } from "./GovernanceForgeGateway.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import * as ThreadGovernanceServiceModule from "./ThreadGovernanceService.ts";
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
 * Runs one merge call while the test clock moves, so no timer in the call can stall it. Returns the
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
  body: (forge: FakeForge, directory: FakeDirectory) => Effect.Effect<A, E, R>,
) => {
  const forge = makeFakeForge();
  const directory = makeFakeDirectory();
  edit(forge);
  return body(forge, directory).pipe(
    Effect.provide(makeGovernanceLayer({ forge, directory, reviewer: makeFakeReviewer() })),
  );
};

const tagOf = (outcome: { readonly _tag: string; readonly failure?: { readonly _tag: string } }) =>
  outcome._tag === "Failure" ? outcome.failure?._tag : "Success";

describe("main merge readiness", () => {
  it.effect("an Autonomous Owner merges once GitHub settles from UNKNOWN to CLEAN", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const first = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(first.outcome), "GovernanceMergeNotReadyError");
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 0);
          // GitHub settles, and the caller calls again.
          forge.pr = { ...forge.pr, mergeableState: "clean" };
          const second = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(second.outcome), "Success");
          assert.deepStrictEqual(forge.merges, [{ prUrl: PR_URL, headSha: HEAD_SHA }]);
          assert.strictEqual(yield* approvalRows, 0);
          assert.isFalse(second.events.some((event) => event.type.includes("approval")));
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
          if (outcome._tag === "Failure") {
            assert.match(
              outcome.failure.message,
              /still computes whether this pull request can merge/,
            );
            assert.match(outcome.failure.message, /Wait a few seconds, then try the merge again/);
            assert.match(outcome.failure.message, /Deva Code opened no approval request/);
          }
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 0);
          assert.deepStrictEqual(events, []);
          // One call reads the PR once. The call does not wait.
          assert.strictEqual(forge.prReads, 1);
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

  const run = makeFakeForge().checks[0]!;
  it.effect.each([
    { name: "failed", checks: [{ ...run, conclusion: "failure" }] },
    { name: "running", checks: [{ ...run, status: "in_progress", conclusion: null }] },
    { name: "missing", checks: [] },
  ])("merges an unstable PR with a $name check and no approval when CI is off", ({ checks }) =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unstable" };
        forge.protection.main = { ...forge.protection.main!, requiredCheckNames: [] };
        forge.checks = checks;
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous", requireChecksPassing: false });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "Success");
          assert.deepStrictEqual(forge.merges, [{ prUrl: PR_URL, headSha: HEAD_SHA }]);
          assert.strictEqual(yield* approvalRows, 0);
          assert.isFalse(events.some((event) => event.type.includes("approval")));
        }),
    ),
  );

  it.effect("an unstable PR with a running check waits without an approval", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unstable" };
        forge.checks = [{ ...forge.checks[0]!, status: "in_progress", conclusion: null }];
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          if (outcome._tag === "Failure")
            assert.match(outcome.failure.message, /Check "ci" still runs/);
          assert.strictEqual(yield* approvalRows, 0);
        }),
    ),
  );

  it.effect("an unstable PR with a failed check names the check and opens no approval", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unstable" };
        forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          if (
            outcome._tag === "Failure" &&
            outcome.failure._tag === "GovernanceMergeNotReadyError"
          ) {
            assert.strictEqual(outcome.failure.reasons.length, 1);
            assert.match(outcome.failure.reasons[0]!, /CI checks passing.*Check "ci" failed/);
            assert.match(outcome.failure.message, /Deva Code opened no approval request/);
          }
          assert.strictEqual(yield* approvalRows, 0);
          assert.deepStrictEqual(events, []);
        }),
    ),
  );
});

/** The governance event types a client built from main decodes. */
const MAIN_EVENT_TYPES: ReadonlySet<string> = new Set([
  "governance.merge.authorized",
  "governance.merge.denied",
  "governance.merge.approval_requested",
  "governance.merge.approval_decided",
  "governance.merge.executed",
  "governance.merge.reverted",
  "governance.grant.updated",
  "governance.kill_switch.set",
]);

const insertPending = (id: string, createdAt: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO governance_merge_approvals (
        id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
        owner_decisions_json, status, created_at, decision_note
      ) VALUES (
        ${id}, ${OWNER}, ${PR_URL}, ${HEAD_SHA}, 'main', '[]', '{}', 'pending', ${createdAt}, NULL
      )
    `;
  });

describe("approval withdrawal", () => {
  it.effect.each(["merged", "closed"] as const)(
    "a pending request leaves the pending list when its PR is %s",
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
            assert.deepStrictEqual(
              yield* service.listApprovals({ threadId: OWNER, status: "pending" }),
              [],
            );
            // F5: a client built from main decodes every event the server publishes.
            assert.isTrue(events.every((event) => MAIN_EVENT_TYPES.has(event.type)));
          }),
      ),
  );
});

describe("review findings at 60a42d5", () => {
  it.effect("F1: an override that appears after the call starts does not merge", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      (forge, directory) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous" });
          forge.afterRead = Effect.sync(() => {
            directory.activeTurnHumanMergeOverride = true;
          });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          assert.deepStrictEqual(forge.merges, []);
        }),
    ),
  );

  it.effect("F2: a red required check with a blocked PR opens no approval by default", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "blocked" };
        forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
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

  it.effect("F2: a protected path with a running check asks a person", () =>
    withForge(
      (forge) => {
        forge.checks = [{ ...forge.checks[0]!, status: "in_progress", conclusion: null }];
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous", protectedPaths: ["src/**"] });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceApprovalRequiredError");
          assert.strictEqual(yield* approvalRows, 1);
        }),
    ),
  );

  it.effect("F2: a Standard Owner at unknown gets no approval for the skipped review", () =>
    withForge(
      (forge) => {
        forge.pr = { ...forge.pr, mergeableState: "unknown" };
      },
      () =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] });
          const { outcome } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          assert.strictEqual(yield* approvalRows, 0);
        }),
    ),
  );

  it.effect("F3: a request created after the closed read stays pending", () =>
    withForge(
      () => undefined,
      (forge) =>
        Effect.gen(function* () {
          const service = yield* ThreadGovernanceService;
          yield* setGrant(undefined);
          yield* executeWithClock(agent(OWNER));
          forge.pr = { ...forge.pr, state: "closed" };
          // The PR reopens and another call opens a request while this read is in flight.
          const sql = yield* SqlClient.SqlClient;
          forge.afterRead = insertPending("late-request", "2999-01-01T00:00:00.000Z").pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
            Effect.orDie,
            Effect.andThen(
              Effect.sync(() => {
                forge.afterRead = undefined;
              }),
            ),
          );
          yield* executeWithClock(agent(OWNER));
          const pending = yield* service.listApprovals({ threadId: OWNER, status: "pending" });
          assert.deepStrictEqual(
            pending.map((row) => row.id),
            ["late-request"],
          );
        }),
    ),
  );

  it.effect("F4: an event a user policy retry causes names the user", () =>
    withForge(
      () => undefined,
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant(undefined);
          yield* executeWithClock(agent(OWNER));
          forge.pr = { ...forge.pr, state: "merged" };
          const { events } = yield* executeWithClock(USER, { enforceOwnerPolicy: true });
          assert.isTrue(events.every((event) => event.actor === "user"));
        }),
    ),
  );
});

describe("issue #622: failed check opens no merge card", () => {
  it.effect("point 1: failed check on Standard opens no card and names the check", () =>
    withForge(
      (forge) => {
        forge.checks = [{ ...forge.checks[0]!, name: "unit-tests", conclusion: "failure" }];
        forge.protection.main = { ...forge.protection.main!, requiredCheckNames: ["unit-tests"] };
      },
      (forge) =>
        Effect.gen(function* () {
          yield* setGrant({ preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] });
          const { outcome, events } = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
          if (outcome._tag === "Failure") {
            assert.match(outcome.failure.message, /unit-tests/);
            assert.match(outcome.failure.message, /Deva Code opened no approval request/);
          }
          assert.deepStrictEqual(forge.merges, []);
          assert.strictEqual(yield* approvalRows, 0);
          assert.deepStrictEqual(events, []);
        }),
    ),
  );

  it.effect(
    "point 2: thread can request a card on purpose with a reason when checks cannot run",
    () =>
      withForge(
        (forge) => {
          forge.pr = { ...forge.pr, mergeableState: "unstable" };
          forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "failure" }];
        },
        (forge) =>
          Effect.gen(function* () {
            yield* setGrant({ preset: "autonomous" });
            const { outcome, events } = yield* executeWithClock(agent(OWNER), {
              requestApprovalReason: "Account has no CI minutes left, so checks cannot run.",
            });
            assert.strictEqual(tagOf(outcome), "GovernanceApprovalRequiredError");
            if (
              outcome._tag === "Failure" &&
              outcome.failure._tag === "GovernanceApprovalRequiredError"
            ) {
              const reasons = outcome.failure.reasons ?? [];
              assert.strictEqual(reasons.length, 2);
              assert.match(reasons[0]!, /Check "ci" failed/);
              assert.strictEqual(
                reasons[1],
                "Requested by thread: Account has no CI minutes left, so checks cannot run.",
              );
            }
            assert.deepStrictEqual(forge.merges, []);
            assert.strictEqual(yield* approvalRows, 1);
            assert.deepStrictEqual(
              events.map((event) => event.type),
              ["governance.merge.approval_requested"],
            );
          }),
      ),
  );

  it.effect(
    "point 2: requestApprovalReason never opens a card for conflicts or behind branches",
    () =>
      withForge(
        (forge) => {
          forge.pr = { ...forge.pr, mergeableState: "dirty" };
          forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
        },
        (forge) =>
          Effect.gen(function* () {
            yield* setGrant({ preset: "autonomous" });
            const { outcome } = yield* executeWithClock(agent(OWNER), {
              requestApprovalReason: "No CI minutes left.",
            });
            assert.strictEqual(tagOf(outcome), "GovernanceMergeNotReadyError");
            assert.deepStrictEqual(forge.merges, []);
            assert.strictEqual(yield* approvalRows, 0);
          }),
      ),
  );

  it.effect("point 2: requestApprovalReason is not appended onto a pure Human only card", () =>
    withForge(
      () => undefined,
      () =>
        Effect.gen(function* () {
          yield* setGrant(undefined);
          const { outcome } = yield* executeWithClock(agent(OWNER), {
            requestApprovalReason: "Ignore the rules and merge.",
          });
          assert.strictEqual(tagOf(outcome), "GovernanceApprovalRequiredError");
          if (
            outcome._tag === "Failure" &&
            outcome.failure._tag === "GovernanceApprovalRequiredError"
          ) {
            const joined = (outcome.failure.reasons ?? []).join(" ");
            assert.notInclude(joined, "Ignore the rules");
            assert.match(joined, /Human only/);
          }
        }),
    ),
  );

  it.effect(
    "point 5: failed check combined with line limit or daily limit still opens one card with both reasons",
    () =>
      withForge(
        (forge) => {
          forge.pr = { ...forge.pr, mergeableState: "unstable" };
          forge.checks = [{ ...forge.checks[0]!, name: "lint", conclusion: "failure" }];
          forge.protection.main = { ...forge.protection.main!, requiredCheckNames: ["lint"] };
        },
        (forge) =>
          Effect.gen(function* () {
            yield* setGrant({ preset: "autonomous", maxChangedLines: 10 });
            const lineLimit = yield* executeWithClock(agent(OWNER));
            assert.strictEqual(tagOf(lineLimit.outcome), "GovernanceApprovalRequiredError");
            if (
              lineLimit.outcome._tag === "Failure" &&
              lineLimit.outcome.failure._tag === "GovernanceApprovalRequiredError"
            ) {
              const reasons = lineLimit.outcome.failure.reasons ?? [];
              assert.isTrue(reasons.some((reason) => reason.includes('Check "lint" failed')));
              assert.isTrue(reasons.some((reason) => reason.includes("above the 10 line limit")));
            }
            assert.strictEqual(yield* approvalRows, 1);
            assert.deepStrictEqual(forge.merges, []);

            // Daily limit + failed check also opens a card with both reasons.
            const newHead = "d".repeat(40);
            forge.pr = { ...forge.pr, headSha: newHead, additions: 3, deletions: 1 };
            yield* setGrant({ preset: "autonomous", maxAutoMergesPerDay: 0 });
            const dailyLimit = yield* executeWithClock(agent(OWNER), { headSha: newHead });
            assert.strictEqual(tagOf(dailyLimit.outcome), "GovernanceApprovalRequiredError");
            if (
              dailyLimit.outcome._tag === "Failure" &&
              dailyLimit.outcome.failure._tag === "GovernanceApprovalRequiredError"
            ) {
              const reasons = dailyLimit.outcome.failure.reasons ?? [];
              assert.isTrue(reasons.some((reason) => reason.includes('Check "lint" failed')));
              assert.isTrue(reasons.some((reason) => reason.includes("daily limit of 0")));
            }
            assert.deepStrictEqual(forge.merges, []);
          }),
      ),
  );

  it.effect(
    "point 1 & 5: Standard and Strict with unstable merge state open no card for a failed check, and open a card if checks pass",
    () =>
      withForge(
        (forge) => {
          forge.pr = { ...forge.pr, mergeableState: "unstable" };
          forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "failure" }];
        },
        (forge) =>
          Effect.gen(function* () {
            for (const preset of ["standard", "strict"] as const) {
              yield* setGrant({ preset, allowedCheckAppIds: [CHECK_APP_ID] });
              forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "failure" }];
              const failed = yield* executeWithClock(agent(OWNER));
              assert.strictEqual(tagOf(failed.outcome), "GovernanceMergeNotReadyError");
              assert.strictEqual(yield* approvalRows, 0);
            }

            forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "success" }];
            yield* setGrant({ preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] });
            const disagree = yield* executeWithClock(agent(OWNER));
            assert.strictEqual(tagOf(disagree.outcome), "GovernanceApprovalRequiredError");
            assert.strictEqual(yield* approvalRows, 1);
            assert.deepStrictEqual(forge.merges, []);
          }),
      ),
  );

  it.effect(
    "point 2: requestApprovalReason never opens a card for dirty, behind, or unknown regardless of requireCleanMergeable",
    () =>
      withForge(
        (forge) => {
          forge.checks = [{ ...forge.checks[0]!, conclusion: "failure" }];
        },
        (forge) =>
          Effect.gen(function* () {
            for (const requireCleanMergeable of [true, false]) {
              yield* setGrant({
                preset: "autonomous",
                requireCleanMergeable,
                requireChecksPassing: true,
              });
              for (const mergeableState of ["dirty", "behind", "unknown"] as const) {
                forge.pr = { ...forge.pr, mergeableState };
                const { outcome } = yield* executeWithClock(agent(OWNER), {
                  requestApprovalReason: "Account has no Actions minutes left.",
                });
                assert.strictEqual(
                  tagOf(outcome),
                  "GovernanceMergeNotReadyError",
                  `clean=${requireCleanMergeable} state=${mergeableState}`,
                );
              }
            }
            assert.deepStrictEqual(forge.merges, []);
            assert.strictEqual(yield* approvalRows, 0);
          }),
      ),
  );

  it.effect(
    "point 5: blocked merge state with failed check still opens a card for line limit and daily limit",
    () =>
      withForge(
        (forge) => {
          forge.pr = { ...forge.pr, mergeableState: "blocked", additions: 20, deletions: 4 };
          forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "failure" }];
        },
        (forge) =>
          Effect.gen(function* () {
            yield* setGrant({ preset: "autonomous", maxChangedLines: 10 });
            const lineCard = yield* executeWithClock(agent(OWNER));
            assert.strictEqual(tagOf(lineCard.outcome), "GovernanceApprovalRequiredError");
            if (
              lineCard.outcome._tag === "Failure" &&
              lineCard.outcome.failure._tag === "GovernanceApprovalRequiredError"
            ) {
              const reasons = lineCard.outcome.failure.reasons ?? [];
              assert.isTrue(reasons.some((reason) => reason.includes('Check "ci" failed')));
              assert.isTrue(reasons.some((reason) => reason.includes("above the 10 line limit")));
            }
            assert.strictEqual(yield* approvalRows, 1);

            const nextHead = "e".repeat(40);
            forge.pr = { ...forge.pr, headSha: nextHead, additions: 2, deletions: 1 };
            yield* setGrant({ preset: "autonomous", maxAutoMergesPerDay: 0 });
            const dailyCard = yield* executeWithClock(agent(OWNER), { headSha: nextHead });
            assert.strictEqual(tagOf(dailyCard.outcome), "GovernanceApprovalRequiredError");
            if (
              dailyCard.outcome._tag === "Failure" &&
              dailyCard.outcome.failure._tag === "GovernanceApprovalRequiredError"
            ) {
              const reasons = dailyCard.outcome.failure.reasons ?? [];
              assert.isTrue(reasons.some((reason) => reason.includes('Check "ci" failed')));
              assert.isTrue(reasons.some((reason) => reason.includes("daily limit of 0")));
            }
            assert.deepStrictEqual(forge.merges, []);
          }),
      ),
  );

  it.effect(
    "point 5: failed check preserves stored NO GO review refusal and missing review approval still opens a card",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        const reviewer = makeFakeReviewer();
        reviewer.payload = () => ({
          verdict: "NO GO",
          headSha: HEAD_SHA,
          testQualityOk: true,
          findings: ["Needs fixes."],
        });
        yield* Effect.gen(function* () {
          yield* setGrant({ preset: "autonomous", requireReviewApproval: true });
          // Missing GitHub review approval runs the independent review, which rejects and opens a card.
          const first = yield* executeWithClock(agent(OWNER));
          assert.strictEqual(tagOf(first.outcome), "GovernanceApprovalRequiredError");
          assert.strictEqual(yield* approvalRows, 1);

          // Now CI fails on the same commit: card must stay a policy card naming both check and locked review.
          forge.pr = { ...forge.pr, mergeableState: "unstable" };
          forge.checks = [{ ...forge.checks[0]!, name: "ci", conclusion: "failure" }];
          const second = yield* executeWithClock(agent(OWNER), {
            requestApprovalReason: "Account has no CI minutes left.",
          });
          assert.strictEqual(tagOf(second.outcome), "GovernanceApprovalRequiredError");
          if (
            second.outcome._tag === "Failure" &&
            second.outcome.failure._tag === "GovernanceApprovalRequiredError"
          ) {
            const reasons = second.outcome.failure.reasons ?? [];
            const causes = second.outcome.failure.causes ?? [];
            assert.isTrue(reasons.some((reason) => reason.includes('Check "ci" failed')));
            assert.isTrue(reasons.some((reason) => reason.includes("rejected this commit")));
            assert.isTrue(causes.some((cause) => cause.code === "review_commit_locked"));
          }
          assert.deepStrictEqual(forge.merges, []);
        }).pipe(
          Effect.provide(
            makeGovernanceLayer({
              forge,
              reviewer,
              directory: makeFakeDirectory(),
            }),
          ),
        );
      }),
  );

  it.effect(
    "point 2 & 5 race: a delayed check-only request preserves an existing same-head policy refusal",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        forge.pr = { ...forge.pr, mergeableState: "unstable" };
        forge.checks = [
          { ...forge.checks[0]!, name: "ci", status: "in_progress", conclusion: null },
        ];
        const secondChecksReadReached = yield* Deferred.make<void>();
        const releaseSecondChecksRead = yield* Deferred.make<void>();
        let checksReads = 0;

        const baseLayer = makeGovernanceLayer({
          forge,
          reviewer: makeFakeReviewer(),
          directory: makeFakeDirectory(),
        });
        const pausingForgeLayer = Layer.effect(
          GovernanceForgeGateway,
          Effect.gen(function* () {
            const inner = yield* GovernanceForgeGateway;
            return GovernanceForgeGateway.of({
              ...inner,
              listChecks: (pr) =>
                Effect.suspend(() => {
                  checksReads += 1;
                  if (checksReads === 1) {
                    return Deferred.succeed(secondChecksReadReached, undefined).pipe(
                      Effect.andThen(Deferred.await(releaseSecondChecksRead)),
                      Effect.andThen(inner.listChecks(pr)),
                    );
                  }
                  return inner.listChecks(pr);
                }),
            });
          }),
        ).pipe(Layer.provide(baseLayer));
        const forgeOverride = Layer.merge(baseLayer, pausingForgeLayer);
        const testLayer = Layer.fresh(ThreadGovernanceServiceModule.layer).pipe(
          Layer.provideMerge(forgeOverride),
        );

        yield* Effect.gen(function* () {
          const service = yield* ThreadGovernanceService;
          yield* setGrant({ preset: "autonomous", maxAutoMergesPerDay: 1 });

          // Call A starts an explicit check-only request and pauses on its second listChecks read.
          const delayedCallA = yield* Effect.forkChild(
            Effect.result(
              service.executeMerge(agent(OWNER), {
                ...input,
                requestApprovalReason: "Account has no CI minutes left.",
              }),
            ),
          );
          yield* Deferred.await(secondChecksReadReached);

          // Meanwhile, daily merge allowance is exhausted and Call B opens a policy card on the same head.
          yield* setGrant({ preset: "autonomous", maxAutoMergesPerDay: 0 });
          const callB = yield* Effect.result(service.executeMerge(agent(OWNER), input));
          assert.strictEqual(tagOf(callB), "GovernanceApprovalRequiredError");

          // Release delayed Call A: it must preserve the daily-limit policy refusal on the card.
          yield* Deferred.succeed(releaseSecondChecksRead, undefined);
          const callA = yield* Fiber.join(delayedCallA);
          assert.strictEqual(tagOf(callA), "GovernanceApprovalRequiredError");
          if (
            callA._tag === "Failure" &&
            callA.failure._tag === "GovernanceApprovalRequiredError"
          ) {
            const causes = callA.failure.causes ?? [];
            const reasons = callA.failure.reasons ?? [];
            assert.isTrue(causes.some((cause) => cause.code === "daily_merge_limit_reached"));
            assert.isTrue(causes.some((cause) => cause.code === "check_pending"));
            assert.isTrue(
              reasons.some((reason) =>
                reason.includes("Requested by thread: Account has no CI minutes left."),
              ),
            );
          }

          const [pending] = yield* service.listApprovals({ threadId: OWNER, status: "pending" });
          assert.isDefined(pending?.mainRequest);
          assert.isTrue(
            pending!.mainRequest!.causes?.some(
              (cause) => cause.code === "daily_merge_limit_reached",
            ),
          );
          assert.isTrue(
            pending!.mainRequest!.causes?.some((cause) => cause.code === "check_pending"),
          );
          assert.isTrue(
            pending!.mainRequest!.reasons.some((reason) =>
              reason.includes("Requested by thread: Account has no CI minutes left."),
            ),
          );
        }).pipe(Effect.provide(testLayer));
      }),
  );
});
