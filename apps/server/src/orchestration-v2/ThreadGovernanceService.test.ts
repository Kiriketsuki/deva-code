import {
  computePromptSourceHash,
  GOVERNANCE_ROLE_DEFAULT_PROMPTS,
  type GovernanceEvent,
  type ThreadConstitutionUpdateInput,
  ThreadId,
} from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import {
  CHECK_APP_ID,
  HEAD_SHA,
  ORCH,
  OWNER,
  OWNER_B,
  PR_URL,
  USER,
  WORKER,
  agent,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
  type FakeReviewer,
} from "./governance.testkit.ts";
import { GovernanceEventSink } from "./GovernanceEventSink.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import {
  ThreadGovernanceService,
  evaluateLocalShellMergeGuard,
} from "./ThreadGovernanceService.ts";

interface Setup {
  readonly forge: FakeForge;
  readonly reviewer: FakeReviewer;
}

const provide = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  edit?: (setup: Setup) => void,
  settings?: Parameters<typeof makeGovernanceLayer>[0]["settings"],
) => {
  const setup = { forge: makeFakeForge(), reviewer: makeFakeReviewer() };
  edit?.(setup);
  return effect.pipe(
    Effect.provide(makeGovernanceLayer({ ...setup, ...(settings ? { settings } : {}) })),
  );
};

const integrationBase = ({ forge }: Setup) => {
  forge.pr = { ...forge.pr, baseRef: "feature/26-integration" };
};

const update = (
  input: ThreadConstitutionUpdateInput,
  actor: typeof USER | ReturnType<typeof agent>,
) =>
  Effect.gen(function* () {
    const service = yield* ThreadConstitutionService;
    return yield* service.update(input, actor);
  });

const escalationTag = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.exit(effect).pipe(
    Effect.map((exit) =>
      Exit.isFailure(exit) ? JSON.stringify(exit.cause).includes("EscalationForbidden") : false,
    ),
  );

const ownerWithGrant = (threadId: ThreadId) =>
  update(
    {
      threadId,
      threadRole: "owner",
      mainMergeGrant: { preset: "standard", allowedCheckAppIds: [CHECK_APP_ID] },
    },
    USER,
  );

describe("escalation guard", () => {
  it.effect("blocks every agent escalation path", () =>
    provide(
      Effect.gen(function* () {
        const self = agent(WORKER);
        yield* update({ threadId: WORKER, threadRole: "worker" }, USER);
        // Role rank.
        assert.isTrue(
          yield* escalationTag(update({ threadId: WORKER, threadRole: "owner" }, self)),
        );
        assert.isTrue(yield* escalationTag(update({ threadId: WORKER, threadRole: "orch" }, self)));
        // worker -> none regains spawn.
        assert.isTrue(yield* escalationTag(update({ threadId: WORKER, threadRole: "none" }, self)));
        // A custom role that drops a deny widens authority.
        yield* update({ threadId: WORKER, customRoleId: "no-write" }, USER);
        assert.isTrue(yield* escalationTag(update({ threadId: WORKER, customRoleId: null }, self)));

        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "report_to_owner" }],
          },
          USER,
        );
        const orch = agent(ORCH);
        assert.isTrue(
          yield* escalationTag(
            update(
              {
                threadId: ORCH,
                stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
              },
              orch,
            ),
          ),
        );
        assert.isTrue(yield* escalationTag(update({ threadId: ORCH, stakeholders: [] }, orch)));
        assert.isTrue(
          yield* escalationTag(
            update(
              {
                threadId: ORCH,
                stakeholders: [
                  { ownerThreadId: OWNER, orchMergeMode: "report_to_owner" },
                  { ownerThreadId: OWNER_B, orchMergeMode: "autonomous" },
                ],
              },
              orch,
            ),
          ),
        );

        yield* update(
          {
            threadId: OWNER,
            threadRole: "owner",
            mainMergeGrant: { preset: "strict", allowedCheckAppIds: [1] },
          },
          USER,
        );
        const owner = agent(OWNER);
        const grantEscalations = [
          { preset: "standard" as const, allowedCheckAppIds: [1] },
          { preset: "strict" as const, allowedCheckAppIds: [2] },
        ];
        for (const mainMergeGrant of grantEscalations) {
          assert.isTrue(yield* escalationTag(update({ threadId: OWNER, mainMergeGrant }, owner)));
        }
        // The user turns the test rule on above the standard preset. An agent cannot turn it off.
        yield* update(
          {
            threadId: OWNER_B,
            threadRole: "owner",
            mainMergeGrant: {
              preset: "standard",
              allowedCheckAppIds: [1],
              requireTestsForNonDoc: true,
            },
          },
          USER,
        );
        assert.isTrue(
          yield* escalationTag(
            update(
              {
                threadId: OWNER_B,
                mainMergeGrant: { preset: "standard", allowedCheckAppIds: [1] },
              },
              agent(OWNER_B),
            ),
          ),
        );
        yield* update(
          {
            threadId: OWNER,
            mainMergeGrant: {
              preset: "strict",
              allowedCheckAppIds: [1],
              maxChangedLines: 50,
              protectedPaths: ["infra/**"],
            },
          },
          USER,
        );
        assert.isTrue(
          yield* escalationTag(
            update(
              {
                threadId: OWNER,
                mainMergeGrant: {
                  preset: "strict",
                  allowedCheckAppIds: [1],
                  protectedPaths: ["infra/**"],
                },
              },
              owner,
            ),
          ),
        );
        assert.isTrue(
          yield* escalationTag(
            update(
              {
                threadId: OWNER,
                mainMergeGrant: { preset: "strict", allowedCheckAppIds: [1], maxChangedLines: 50 },
              },
              owner,
            ),
          ),
        );
        // Enabling a grant from nothing.
        assert.isTrue(
          yield* escalationTag(
            update({ threadId: ORCH, mainMergeGrant: { preset: "strict" } }, orch),
          ),
        );
      }),
      undefined,
      {
        threadCustomRoles: [
          { id: "no-write", name: "No write", baseRole: "worker", deny: ["write"], prompt: "" },
        ],
      },
    ),
  );

  it.effect("lets an agent narrow authority and edit THREAD.md", () =>
    provide(
      Effect.gen(function* () {
        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
            mainMergeGrant: { preset: "standard", allowedCheckAppIds: [1] },
          },
          USER,
        );
        const orch = agent(ORCH);
        const narrowed = yield* update(
          {
            threadId: ORCH,
            stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "report_to_owner" }],
            mainMergeGrant: { preset: "strict", allowedCheckAppIds: [1] },
            threadDoc: "Agent notes.",
          },
          orch,
        );
        assert.strictEqual(narrowed.mainMergeGrant?.preset, "strict");
        assert.strictEqual(narrowed.threadDoc, "Agent notes.");
        const humanOnly = yield* update(
          { threadId: ORCH, mainMergeGrant: { preset: "human_only" } },
          orch,
        );
        assert.strictEqual(humanOnly.mainMergeGrant?.preset, "human_only");
        const reviewer = yield* update({ threadId: ORCH, threadRole: "reviewer" }, orch);
        assert.strictEqual(reviewer.threadRole, "reviewer");
      }),
    ),
  );

  it.effect("snapshots the prompt at creation and blocks agent-created authority", () =>
    provide(
      Effect.gen(function* () {
        const service = yield* ThreadConstitutionService;
        const created = yield* service.initializeForThread(
          ThreadId.make("thread-new"),
          { threadRole: "owner" },
          USER,
        );
        assert.strictEqual(created?.promptRevision, 1);
        assert.strictEqual(created?.promptSnapshot, "Custom owner prompt.");
        assert.strictEqual(
          created?.promptSourceHash,
          computePromptSourceHash("Custom owner prompt."),
        );
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ threadRoleDefaultPrompts: { owner: "Changed later." } });
        const reread = yield* service.get(ThreadId.make("thread-new"));
        assert.strictEqual(reread.promptSnapshot, "Custom owner prompt.");
        assert.isTrue(
          yield* escalationTag(
            service.initializeForThread(
              ThreadId.make("thread-agent"),
              { threadRole: "owner" },
              { kind: "agent" },
            ),
          ),
        );
        const worker = yield* service.initializeForThread(
          ThreadId.make("thread-agent-worker"),
          { threadRole: "worker" },
          { kind: "agent" },
        );
        assert.strictEqual(worker?.promptSnapshot, GOVERNANCE_ROLE_DEFAULT_PROMPTS.worker);
      }),
      undefined,
      { threadRoleDefaultPrompts: { owner: "Custom owner prompt." } },
    ),
  );

  it.effect("only the user can set the kill switch or revert a merge", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        assert.isTrue(
          yield* escalationTag(governance.setKillSwitch(agent(OWNER), { paused: false })),
        );
        assert.isTrue(
          yield* escalationTag(
            governance.revertMerge(agent(OWNER), { threadId: OWNER, prUrl: PR_URL, reason: "x" }),
          ),
        );
      }),
    ),
  );
});

describe("merge cascade", () => {
  it.effect("an Orch with one capping Owner opens an approval that names that Owner", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update({ threadId: OWNER, threadRole: "owner" }, USER);
        yield* update({ threadId: OWNER_B, threadRole: "owner" }, USER);
        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [
              { ownerThreadId: OWNER, orchMergeMode: "autonomous" },
              { ownerThreadId: OWNER_B, orchMergeMode: "report_to_owner" },
            ],
          },
          USER,
        );
        const input = {
          threadId: ORCH,
          prUrl: PR_URL,
          headSha: HEAD_SHA,
          baseRef: "feature/26-integration",
        };
        const result = yield* governance.authorizeMerge(agent(ORCH), input);
        assert.strictEqual(result.decision, "approval_required");
        assert.strictEqual(result.baseBranchClass, "integration");
        assert.deepStrictEqual(result.cappingOwnerThreadIds, [OWNER_B]);
        const again = yield* governance.authorizeMerge(agent(ORCH), input);
        assert.strictEqual(again.approvalId, result.approvalId);
        const pending = yield* governance.listApprovals({ status: "pending" });
        assert.strictEqual(pending.length, 1);

        const execute = { threadId: ORCH, prUrl: PR_URL, headSha: HEAD_SHA };
        const blocked = yield* Effect.exit(governance.executeMerge(agent(ORCH), execute));
        assert.isTrue(
          Exit.isFailure(blocked) && JSON.stringify(blocked.cause).includes("ApprovalRequired"),
        );

        // The non-capping Owner cannot decide. The capping Owner can.
        assert.isTrue(
          yield* escalationTag(
            governance.decideApproval(agent(OWNER), {
              approvalId: result.approvalId!,
              decision: "approved",
            }),
          ),
        );
        const decided = yield* governance.decideApproval(agent(OWNER_B), {
          approvalId: result.approvalId!,
          decision: "approved",
        });
        assert.strictEqual(decided.status, "approved");
        const merged = yield* governance.executeMerge(agent(ORCH), {
          ...execute,
          approvalId: result.approvalId!,
        });
        assert.isTrue(merged.merged);
      }),
      integrationBase,
    ),
  );

  it.effect("an Orch whose stakeholders are all autonomous merges directly", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [
              { ownerThreadId: OWNER, orchMergeMode: "autonomous" },
              { ownerThreadId: OWNER_B, orchMergeMode: "autonomous" },
            ],
          },
          USER,
        );
        const result = yield* governance.authorizeMerge(agent(ORCH), {
          threadId: ORCH,
          prUrl: PR_URL,
          headSha: HEAD_SHA,
          baseRef: "feature/26-integration",
        });
        assert.strictEqual(result.decision, "allowed");
      }),
      integrationBase,
    ),
  );

  it.effect("ignores a spoofed baseRef and classifies the real base as main", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
          },
          USER,
        );
        const result = yield* governance.authorizeMerge(agent(ORCH), {
          threadId: ORCH,
          prUrl: PR_URL,
          headSha: HEAD_SHA,
          baseRef: "feature/26-integration",
        });
        assert.strictEqual(result.decision, "denied");
        assert.strictEqual(result.baseBranchClass, "main");
      }),
    ),
  );

  it.effect("fails closed on forge errors", () =>
    Effect.gen(function* () {
      const unreadable = yield* provide(
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* update({ threadId: OWNER, threadRole: "owner" }, USER);
          return yield* governance.authorizeMerge(agent(OWNER), {
            threadId: OWNER,
            prUrl: PR_URL,
            headSha: HEAD_SHA,
            baseRef: "feature/x",
          });
        }),
        ({ forge }) => {
          forge.fail = new Set(["readPullRequest"]);
        },
      );
      assert.strictEqual(unreadable.decision, "denied");
      // A protection read failure on a feature base takes the main path, where an orch is denied.
      const protectionDown = yield* provide(
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* update(
            {
              threadId: ORCH,
              threadRole: "orch",
              stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
            },
            USER,
          );
          return yield* governance.authorizeMerge(agent(ORCH), {
            threadId: ORCH,
            prUrl: PR_URL,
            headSha: HEAD_SHA,
            baseRef: "feature/26-integration",
          });
        }),
        (setup) => {
          integrationBase(setup);
          setup.forge.fail = new Set(["readBranchProtection"]);
        },
      );
      assert.strictEqual(protectionDown.decision, "denied");
      assert.strictEqual(protectionDown.baseBranchClass, "main");
    }),
  );

  it.effect("denies workers, reviewers, and agents acting for another thread", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update({ threadId: WORKER, threadRole: "worker" }, USER);
        const worker = yield* governance.authorizeMerge(agent(WORKER), {
          threadId: WORKER,
          prUrl: PR_URL,
          headSha: HEAD_SHA,
          baseRef: "feature/26-integration",
        });
        assert.strictEqual(worker.decision, "denied");
        const other = yield* Effect.exit(
          governance.authorizeMerge(agent(WORKER), {
            threadId: OWNER,
            prUrl: PR_URL,
            headSha: HEAD_SHA,
            baseRef: "main",
          }),
        );
        assert.isTrue(Exit.isFailure(other));
      }),
      integrationBase,
    ),
  );
});

describe("main merges", () => {
  it.effect("an Owner merges main pinned to the head, and the daily usage advances", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const gate = yield* MainMergeGateService;
        yield* ownerWithGrant(OWNER);
        const input = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA };
        const authorized = yield* governance.authorizeMerge(agent(OWNER), {
          ...input,
          baseRef: "main",
        });
        assert.strictEqual(authorized.decision, "allowed");
        assert.strictEqual(authorized.invariantResults?.length, 5);
        const merged = yield* governance.executeMerge(agent(OWNER), input);
        assert.isTrue(merged.merged);
        assert.strictEqual(yield* gate.mergesToday(OWNER), 1);
      }),
    ),
  );

  it.effect("an Orch cannot merge main even with every stakeholder autonomous", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* update(
          {
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
          },
          USER,
        );
        const result = yield* governance.authorizeMerge(agent(ORCH), {
          threadId: ORCH,
          prUrl: PR_URL,
          headSha: HEAD_SHA,
          baseRef: "main",
        });
        assert.strictEqual(result.decision, "denied");
      }),
    ),
  );

  it.effect("the kill switch pauses main merges, keeps grants, and resuming restores them", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const constitutions = yield* ThreadConstitutionService;
        yield* ownerWithGrant(OWNER);
        const input = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA, baseRef: "main" };
        yield* governance.setKillSwitch(USER, { paused: true, reason: "incident" });
        const paused = yield* governance.authorizeMerge(agent(OWNER), input);
        assert.strictEqual(paused.decision, "denied");
        assert.match(paused.reasons.join(" "), /kill switch/);
        assert.strictEqual((yield* constitutions.get(OWNER)).mainMergeGrant?.preset, "standard");
        yield* governance.setKillSwitch(USER, { paused: false });
        assert.strictEqual(
          (yield* governance.authorizeMerge(agent(OWNER), input)).decision,
          "allowed",
        );
      }),
    ),
  );

  it.effect("revert resets the Owner grant to human_only and emits events", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const constitutions = yield* ThreadConstitutionService;
        const sink = yield* GovernanceEventSink;
        const collected = yield* sink.subscribe.pipe(
          Stream.take(2),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* ownerWithGrant(OWNER);
        const result = yield* governance.revertMerge(USER, {
          threadId: OWNER,
          prUrl: PR_URL,
          reason: "bad merge",
        });
        assert.strictEqual(result.revertPrUrl, "https://github.com/acme/widgets/pull/8");
        assert.strictEqual((yield* constitutions.get(OWNER)).mainMergeGrant?.preset, "human_only");
        const events: ReadonlyArray<GovernanceEvent> = yield* Fiber.join(collected);
        assert.deepStrictEqual(
          events.map((event) => event.type),
          ["governance.merge.reverted", "governance.grant.updated"],
        );
      }),
    ),
  );

  it.effect("the branch protection check warns on an unprotected main", () =>
    provide(
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const result = yield* governance.checkBranchProtection(OWNER, "main");
        assert.isFalse(result.protected);
        assert.match(result.issues.join(" "), /no GitHub branch protection/);
      }),
      ({ forge }) => {
        forge.protection = {};
      },
    ),
  );
});

describe("evaluateLocalShellMergeGuard", () => {
  const settings = { governanceLocalShellGuardEnabled: true };
  const humanOnly = { mainMergeGrant: null };

  it("blocks gh pr merge into the default or an unknown base under human_only", () => {
    assert.isTrue(
      evaluateLocalShellMergeGuard({
        command: "gh pr merge 7 --squash",
        constitution: humanOnly,
        settings,
        defaultBranch: "main",
      }).blocked,
    );
    assert.isTrue(
      evaluateLocalShellMergeGuard({
        command: "gh api -X PUT repos/a/b/pulls/7/merge",
        constitution: humanOnly,
        settings,
        defaultBranch: "main",
        baseRef: "main",
      }).blocked,
    );
    assert.isTrue(
      evaluateLocalShellMergeGuard({
        command: "gh pr merge 7",
        constitution: humanOnly,
        settings,
        defaultBranch: "main",
        baseRef: "release",
        protectedBranches: ["release"],
      }).blocked,
    );
  });

  it("allows integration merges, other commands, an active grant, and a disabled guard", () => {
    const base = { constitution: humanOnly, settings, defaultBranch: "main" };
    assert.isFalse(
      evaluateLocalShellMergeGuard({ ...base, command: "gh pr merge 7", baseRef: "feature/x" })
        .blocked,
    );
    assert.isFalse(evaluateLocalShellMergeGuard({ ...base, command: "gh pr view 7" }).blocked);
    assert.isFalse(
      evaluateLocalShellMergeGuard({
        ...base,
        command: "gh pr merge 7",
        settings: { governanceLocalShellGuardEnabled: false },
      }).blocked,
    );
    assert.isFalse(
      evaluateLocalShellMergeGuard({
        ...base,
        command: "gh pr merge 7",
        constitution: {
          mainMergeGrant: {
            preset: "strict",
            maxChangedLines: 1 as never,
            maxAutoMergesPerDay: 1 as never,
            requireTestsForNonDoc: true,
            allowedCheckAppIds: [],
            protectedPaths: [],
            updatedAt: "2026-12-19T00:00:00.000Z" as never,
            updatedBy: "user" as never,
          },
        },
      }).blocked,
    );
  });
});
