import { type MainMergeGrantPreset } from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  HEAD_SHA,
  ORCH,
  OWNER,
  PR_URL,
  USER,
  agent,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
} from "./governance.testkit.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadGovernanceService } from "./ThreadGovernanceService.ts";

/** Issue 146: GitHub answers a private repository on GitHub Free with this 403. */
const ghReply = (path: string, message: string, status: number) => ({
  stdout: JSON.stringify({
    message,
    documentation_url: `https://docs.github.com/rest/branches/${path}`,
    status: String(status),
  }),
  stderr: `gh: ${message} (HTTP ${status})`,
});
const PLAN_LIMIT_TEXT =
  "Upgrade to GitHub Pro or make this repository public to enable this feature.";
const PLAN_LIMIT = ghReply("branch-protection", PLAN_LIMIT_TEXT, 403);
const MISSING_PERMISSION = ghReply(
  "branch-protection",
  "Resource not accessible by integration",
  403,
);
const NOT_FOUND = ghReply("branch-protection", "Not Found", 404);
const SERVER_ERROR = ghReply("branch-protection", "Server Error", 502);

const FEATURE_BASE = "feature/26-integration";
const input = { threadId: OWNER, prUrl: PR_URL, headSha: HEAD_SHA };

const run = <A, E>(
  forge: FakeForge,
  effect: Effect.Effect<A, E, ThreadGovernanceService | ThreadConstitutionService>,
) => effect.pipe(Effect.provide(makeGovernanceLayer({ forge, reviewer: makeFakeReviewer() })));

const ownerWith = (preset: MainMergeGrantPreset) =>
  Effect.gen(function* () {
    const service = yield* ThreadConstitutionService;
    yield* service.update(
      { threadId: OWNER, threadRole: "owner", mainMergeGrant: { preset } },
      USER,
    );
  });

const autonomousOrch = Effect.gen(function* () {
  const service = yield* ThreadConstitutionService;
  yield* service.update(
    {
      threadId: ORCH,
      threadRole: "orch",
      stakeholders: [{ ownerThreadId: OWNER, orchMergeMode: "autonomous" }],
    },
    USER,
  );
});

const planLimitedForge = (branch = "main") => {
  const forge = makeFakeForge();
  forge.protection = {};
  forge.protectionReplies = { [branch]: PLAN_LIMIT };
  return forge;
};

describe("a repository whose plan has no branch protection API", () => {
  it.effect("merges an Autonomous main PR with green checks and opens no approval", () => {
    // The case of 22 Dec: policy Autonomous, green checks, plan limit on the protection read.
    const forge = planLimitedForge();
    return run(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* ownerWith("autonomous");
        const merged = yield* governance.executeMerge(agent(OWNER), input);
        assert.isTrue(merged.merged);
        assert.deepStrictEqual(forge.merges, [{ prUrl: PR_URL, headSha: HEAD_SHA }]);
        assert.deepStrictEqual(yield* governance.listApprovals({ threadId: OWNER }), []);
      }),
    );
  });

  it.effect("names the plan in the passing check reason of an Autonomous merge", () =>
    run(
      planLimitedForge(),
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* ownerWith("autonomous");
        const result = yield* governance.authorizeMerge(agent(OWNER), {
          ...input,
          baseRef: "main",
        });
        assert.strictEqual(result.decision, "allowed");
        const checks = result.invariantResults?.find(
          (item) => item.invariant === "first_run_green_checks",
        );
        assert.match(checks?.reason ?? "", /plan of this repository has no branch protection API/);
      }),
    ),
  );

  it.effect.each(["standard", "strict"] as const)(
    "asks a person under %s and names the plan, with no retry or account advice",
    (preset) => {
      const forge = planLimitedForge();
      return run(
        forge,
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* ownerWith(preset);
          const error = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
          assert.strictEqual(error._tag, "GovernanceApprovalRequiredError");
          assert.match(error.message, /GitHub plan has no branch protection API/);
          assert.match(
            error.message,
            new RegExp(`The ${preset === "standard" ? "Standard" : "Strict"} rule requires them`),
          );
          assert.notMatch(
            error.message,
            /Try again|Try the merge again|account|Upgrade to GitHub/i,
          );
          assert.deepStrictEqual(forge.merges, []);
        }),
      );
    },
  );

  it.effect.each(["standard", "strict"] as const)(
    "names the plan under %s when the check list also fails",
    (preset) => {
      const forge = planLimitedForge();
      forge.fail = new Set(["listChecks"]);
      forge.failureDetail = "HTTP 502 Server Error";
      return run(
        forge,
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* ownerWith(preset);
          const error = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
          assert.strictEqual(error._tag, "GovernanceApprovalRequiredError");
          assert.match(error.message, /GitHub plan has no branch protection API/);
          assert.notMatch(error.message, /Try again|Try the merge again|HTTP 502/);
          assert.deepStrictEqual(forge.merges, []);
        }),
      );
    },
  );

  it.effect("keeps Human only on the approval path", () => {
    const forge = planLimitedForge();
    return run(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* ownerWith("human_only");
        const error = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
        assert.strictEqual(error._tag, "GovernanceApprovalRequiredError");
        assert.match(error.message, /Human only rule for main merges/);
        assert.deepStrictEqual(forge.merges, []);
      }),
    );
  });

  it.effect("still blocks an Autonomous merge on a red check or on no checks", () => {
    const forge = planLimitedForge();
    const green = forge.checks;
    forge.checks = green.map((check) => ({ ...check, conclusion: "failure" }));
    return run(
      forge,
      Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        yield* ownerWith("autonomous");
        const red = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
        assert.match(red.message, /Check "ci" failed on this commit/);
        forge.checks = [];
        const none = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
        assert.match(none.message, /no CI checks/);
        assert.deepStrictEqual(forge.merges, []);
      }),
    );
  });

  it.effect("classifies a non-default base as integration and the default base as main", () =>
    Effect.gen(function* () {
      const feature = planLimitedForge(FEATURE_BASE);
      feature.pr = { ...feature.pr, baseRef: FEATURE_BASE };
      const integration = yield* run(
        feature,
        Effect.gen(function* () {
          yield* autonomousOrch;
          return yield* (yield* ThreadGovernanceService).authorizeMerge(agent(ORCH), {
            ...input,
            threadId: ORCH,
            baseRef: FEATURE_BASE,
          });
        }),
      );
      assert.strictEqual(integration.baseBranchClass, "integration");
      assert.strictEqual(integration.decision, "allowed");

      const main = yield* run(
        planLimitedForge(),
        Effect.gen(function* () {
          yield* autonomousOrch;
          return yield* (yield* ThreadGovernanceService).authorizeMerge(agent(ORCH), {
            ...input,
            threadId: ORCH,
            baseRef: "main",
          });
        }),
      );
      assert.strictEqual(main.baseBranchClass, "main");
      assert.strictEqual(main.decision, "denied");
    }),
  );

  it.effect("reports the plan in the branch protection check with a wire status", () =>
    run(
      planLimitedForge(),
      Effect.gen(function* () {
        const result = yield* (yield* ThreadGovernanceService).checkBranchProtection(OWNER, "main");
        assert.strictEqual(result.status, "unprotected");
        assert.isFalse(result.protected);
        assert.match(result.issues.join(" "), /plan of this repository/);
      }),
    ),
  );
});

describe("other protection read failures keep the strict path", () => {
  const cases = [
    { name: "a 403 for a missing permission", reply: MISSING_PERMISSION },
    { name: "a bare 404", reply: NOT_FOUND },
    { name: "a 5xx answer", reply: SERVER_ERROR },
    { name: "a timeout", reply: undefined },
  ] as const;

  const withFailure = (forge: FakeForge, reply: (typeof cases)[number]["reply"]) => {
    forge.protection = {};
    if (reply === undefined) {
      forge.fail = new Set(["readBranchProtection"]);
      forge.failureDetail = "The GitHub CLI timed out after 60 seconds.";
      forge.failureCauseCode = "github_timeout";
    } else {
      forge.protectionReplies = { [FEATURE_BASE]: reply, main: reply };
    }
    return forge;
  };

  it.effect.each(cases)("classifies a non-default base as main on $name", ({ reply }) => {
    const forge = withFailure(makeFakeForge(), reply);
    forge.pr = { ...forge.pr, baseRef: FEATURE_BASE };
    return run(
      forge,
      Effect.gen(function* () {
        yield* autonomousOrch;
        const result = yield* (yield* ThreadGovernanceService).authorizeMerge(agent(ORCH), {
          ...input,
          threadId: ORCH,
          baseRef: FEATURE_BASE,
        });
        assert.strictEqual(result.baseBranchClass, "main");
        assert.strictEqual(result.decision, "denied");
      }),
    );
  });

  it.effect.each(cases)(
    "does not merge an Autonomous main PR with a green check on $name",
    ({ reply }) => {
      const forge = withFailure(makeFakeForge(), reply);
      return run(
        forge,
        Effect.gen(function* () {
          const governance = yield* ThreadGovernanceService;
          yield* ownerWith("autonomous");
          const error = yield* Effect.flip(governance.executeMerge(agent(OWNER), input));
          assert.strictEqual(error._tag, "GovernanceApprovalRequiredError");
          if (reply === NOT_FOUND) {
            // A bare 404 is unknown. A person can approve, and a retry does not help.
            assert.match(
              error.message,
              /Deva Code could not read branch protection for main from GitHub/,
            );
            assert.notMatch(error.message, /Try again|Try the merge again/);
          } else {
            assert.match(error.message, /Deva Code could not read branch protection/);
            // Only a transient failure asks for a retry.
            if (reply === MISSING_PERMISSION) {
              assert.match(error.message, /HTTP 403/);
              assert.notMatch(error.message, /Try again|Try the merge again/);
            } else {
              assert.match(error.message, /Try the merge again/);
            }
          }
          assert.deepStrictEqual(forge.merges, []);
        }),
      );
    },
  );
});
