import {
  GOVERNANCE_ROLE_PRESETS,
  NO_GOVERNANCE_AUTHORITY,
  ThreadConstitutionOperationError,
  ThreadId,
  resolveConstitutionAuthority,
  type ThreadConstitutionError,
  type GovernanceAuthority,
  type GovernanceRoleId,
} from "@deva/contracts";
import { assert, describe, it } from "@effect/vitest";

import * as Effect from "effect/Effect";

import { runtimePolicyForTurn } from "../orchestration-v2/ThreadConstitutionService.ts";
import { governanceToolRefusal } from "./governanceToolGate.ts";

const CALLER = ThreadId.make("thread-caller");

const refused = (
  toolName: string,
  authority: GovernanceAuthority,
  params: unknown = {},
  governed = false,
): string | undefined =>
  governanceToolRefusal({
    toolName,
    params,
    callerThreadId: CALLER,
    roleLabel: "Test",
    authority,
    governed,
  })?.message;

const roleAuthority = (role: GovernanceRoleId) =>
  resolveConstitutionAuthority(role, undefined, null);

describe("F4 governance tool gate", () => {
  const writeTools = [
    "deva_governance_merge_execute",
    "pull_request_merge",
    "pull_request_create",
    "deva_thread_constitution_update",
    "deva_worktree_handoff",
    "deva_project_update",
  ];
  const spawnTools = ["delegate_task", "create_threads", "deva_thread_launch", "deva_workflow"];
  const reportTools = ["deva_thread_send", "deva_submit_output", "pull_request_review"];

  it.each(["reviewer", "worker"] as const)("the %s role cannot spawn", (role) => {
    for (const tool of spawnTools) assert.isDefined(refused(tool, roleAuthority(role)), tool);
  });

  it("a reviewer is read-only but can report, review, and settle itself", () => {
    const reviewer = roleAuthority("reviewer");
    assert.isFalse(reviewer.canWrite, GOVERNANCE_ROLE_PRESETS.reviewer.label);
    for (const tool of writeTools) assert.isDefined(refused(tool, reviewer), tool);
    for (const tool of reportTools) assert.isUndefined(refused(tool, reviewer), tool);
    assert.isUndefined(refused("deva_thread_organize", reviewer, { threadId: CALLER }));
    assert.isDefined(
      refused("deva_thread_organize", reviewer, { threadId: ThreadId.make("thread-other") }),
    );
    assert.isUndefined(refused("deva_thread_transfer", reviewer, { action: "status" }));
  });

  it("an Owner and the none role keep write and spawn tools", () => {
    for (const role of ["owner", "none"] as const) {
      for (const tool of [...writeTools, ...spawnTools]) {
        assert.isUndefined(refused(tool, roleAuthority(role)), `${role} ${tool}`);
      }
    }
  });

  it("a thread with a constitution merges only through the merge gate tool", () => {
    for (const role of ["owner", "orch", "worker"] as const) {
      const authority = roleAuthority(role);
      assert.include(
        refused("pull_request_merge", authority, {}, true),
        "deva_governance_merge_execute",
        role,
      );
      assert.isUndefined(refused("deva_governance_merge_authorize", authority, {}, true), role);
    }
    // A thread without a constitution keeps the plain tool.
    assert.isUndefined(refused("pull_request_merge", roleAuthority("none"), {}, false));
  });

  it("a deleted custom role refuses every write and spawn tool", () => {
    const authority = resolveConstitutionAuthority("owner", "deleted-role", null);
    assert.deepStrictEqual(authority, NO_GOVERNANCE_AUTHORITY);
    for (const tool of [...writeTools, ...spawnTools]) {
      assert.isDefined(refused(tool, authority), tool);
    }
  });

  it("a custom role that denies spawn refuses only the spawn tools", () => {
    const authority = resolveConstitutionAuthority("owner", "no-spawn", {
      baseRole: "owner",
      deny: ["spawn"],
    });
    assert.isDefined(refused("delegate_task", authority));
    assert.isUndefined(refused("pull_request_create", authority));
  });
});

describe("F4 read-only plan mode", () => {
  const policy = { interactionMode: "default", runtimeMode: "full-access" } as const;
  const service = (authority: Effect.Effect<GovernanceAuthority, ThreadConstitutionError>) => ({
    authorityFor: () => authority,
  });
  const turnPolicy = (authority: Effect.Effect<GovernanceAuthority, ThreadConstitutionError>) =>
    runtimePolicyForTurn(service(authority), CALLER, policy);

  it.effect("clamps a thread without write authority to plan mode", () =>
    Effect.gen(function* () {
      const reviewer = yield* turnPolicy(Effect.succeed(roleAuthority("reviewer")));
      assert.strictEqual(reviewer.interactionMode, "plan");
      assert.strictEqual(reviewer.runtimeMode, "full-access");
    }),
  );

  it.effect("fails closed to plan mode when the constitution read fails", () =>
    Effect.gen(function* () {
      const failed = yield* turnPolicy(
        Effect.fail(
          new ThreadConstitutionOperationError({
            threadId: CALLER,
            operation: "get",
            cause: new Error("db"),
          }),
        ),
      );
      assert.strictEqual(failed.interactionMode, "plan");
    }),
  );

  it.effect("keeps the mode of a thread that can write", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* turnPolicy(Effect.succeed(roleAuthority("owner"))), policy);
    }),
  );
});
