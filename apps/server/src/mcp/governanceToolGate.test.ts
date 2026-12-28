import {
  GOVERNANCE_ROLE_PRESETS,
  NO_GOVERNANCE_AUTHORITY,
  ThreadConstitutionOperationError,
  ThreadId,
  resolveConstitutionAuthority,
  type GovernanceAuthority,
  type GovernanceRoleId,
} from "@deva/contracts";
import { DEVA_TOOL_TO_TOOLKIT } from "@deva/shared/environmentTemplates";
import { assert, describe, it } from "@effect/vitest";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Tool } from "effect/ai";

import { runtimePolicyForTurn } from "../orchestration-v2/ThreadConstitutionService.ts";
import { governanceToolRefusal } from "./governanceToolGate.ts";
import { AttachmentToolkit } from "./toolkits/attachment/tools.ts";
import { CoordinatorQueuesToolkit } from "./toolkits/coordinatorQueues/tools.ts";
import { EnvironmentToolkit } from "./toolkits/environment/tools.ts";
import { HierarchyToolkit } from "./toolkits/hierarchy/tools.ts";
import { EventToolkit } from "./toolkits/events/tools.ts";
import { ExternalImportToolkit } from "./toolkits/externalImport/tools.ts";
import { HandheldCompactionToolkit } from "./toolkits/handheldCompaction/tools.ts";
import { HomeWidgetToolkit } from "./toolkits/homeWidgets/tools.ts";
import { HtmlToolkit } from "./toolkits/html/tools.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";
import { MemoryToolkit } from "./toolkits/memory/tools.ts";
import { MessageToolkit } from "./toolkits/message/tools.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";
import { PullRequestsToolkit } from "./toolkits/pullRequests/tools.ts";
import { RoutingToolkit } from "./toolkits/routing/tools.ts";
import { SkillsToolkit } from "./toolkits/skills/tools.ts";
import { ThemeToolkit } from "./toolkits/theme/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";
import { ToolSearchToolkit } from "./toolkits/toolSearch/tools.ts";
import { WorkflowToolkit } from "./toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "./toolkits/worktree/tools.ts";

const CALLER = ThreadId.make("thread-caller");

/** Every tool the MCP server serves, by name. */
const SERVED_TOOLKITS: ReadonlyArray<{ readonly tools: Readonly<Record<string, Tool.Any>> }> = [
  AttachmentToolkit,
  CoordinatorQueuesToolkit,
  EnvironmentToolkit,
  EventToolkit,
  HierarchyToolkit,
  ExternalImportToolkit,
  HandheldCompactionToolkit,
  HomeWidgetToolkit,
  HtmlToolkit,
  IssuesToolkit,
  MemoryToolkit,
  MessageToolkit,
  OrchestratorToolkit,
  ProjectToolkit,
  PullRequestsToolkit,
  RoutingToolkit,
  SkillsToolkit,
  ThemeToolkit,
  ThreadToolkit,
  ToolSearchToolkit,
  WorkflowToolkit,
  WorktreeToolkit,
];
const SERVED_TOOLS: ReadonlyMap<string, Tool.Any> = new Map(
  SERVED_TOOLKITS.flatMap((toolkit) => Object.entries(toolkit.tools)),
);

const isReadOnlyTool = (toolName: string) => {
  const tool = SERVED_TOOLS.get(toolName);
  return tool !== undefined && Context.get(tool.annotations, Tool.Readonly);
};

const refused = (
  toolName: string,
  authority: GovernanceAuthority,
  params: unknown = {},
  remote = false,
): string | undefined =>
  governanceToolRefusal({
    toolName,
    params,
    callerThreadId: CALLER,
    roleLabel: "Test",
    authority,
    readOnlyTool: isReadOnlyTool(toolName),
    remote,
  })?.message;

const roleAuthority = (role: GovernanceRoleId) =>
  resolveConstitutionAuthority(role, undefined, null);

describe("F4 governance tool gate", () => {
  it("restricts hierarchy writes to local callers with both permissions", () => {
    const tool = "deva_hierarchy_broadcast";
    assert.deepStrictEqual(Object.keys(HierarchyToolkit.tools), [tool]);
    assert.strictEqual(DEVA_TOOL_TO_TOOLKIT[tool], "thread");
    for (const role of ["owner", "orch", "none", "worker", "reviewer"] as const) {
      const authority = roleAuthority(role);
      for (const action of ["preview", "policy_get"])
        assert.isUndefined(refused(tool, authority, { action }));
      for (const action of ["send", "policy_set", "policy_clear"])
        assert.strictEqual(
          refused(tool, authority, { action }) === undefined,
          authority.canWrite && authority.canSpawn,
        );
      assert.isDefined(refused(tool, authority, { action: "preview" }, true));
      assert.isDefined(
        refused(tool, authority, { action: "policy_get", target: { kind: "group", groupId: "g" } }),
      );
    }
  });
  const writeTools = [
    "deva_governance_merge_execute",
    "deva_thread_constitution_update",
    "deva_worktree_handoff",
    "deva_project_update",
  ];
  const spawnTools = ["delegate_task", "deva_thread_launch", "deva_workflow", "deva_schedule"];
  const reportTools = [
    "deva_thread_read",
    "t3_thread_read",
    "deva_thread_send",
    "t3_thread_send",
    "deva_submit_output",
    "deva_sim_observe",
    "deva_sirke_verdict",
  ];

  it.each(["reviewer", "worker"] as const)("the %s role cannot spawn", (role) => {
    for (const tool of spawnTools) assert.isDefined(refused(tool, roleAuthority(role)), tool);
  });

  it("allows only inspection and a local queued handoff to the paired Owner", () => {
    const owner = ThreadId.make("owner");
    const check = (toolName: string, params: unknown = {}, remote = false) =>
      governanceToolRefusal({
        toolName,
        params,
        remote,
        callerThreadId: CALLER,
        roleLabel: "Answerer",
        threadRole: "answerer",
        pairedOwnerThreadId: owner,
        authority: roleAuthority("answerer"),
        readOnlyTool: isReadOnlyTool(toolName),
      });
    for (const tool of [
      "deva_thread_list",
      "deva_thread_read",
      "deva_thread_constitution_read",
      "deva_fact_search",
      "deva_fact_list",
      "deva_sim_search",
      "list_thread_issues",
      "list_thread_pull_requests",
    ]) {
      assert.isUndefined(check(tool), tool);
    }
    for (const tool of [
      ...writeTools,
      ...spawnTools,
      "deva_sim_observe",
      "deva_submit_output",
      "deva_thread_organize",
      "link_issue",
      "unlink_pull_request",
      "pull_request_merge",
      "issue_edit",
      "deva_thread_interrupt",
    ]) {
      assert.isDefined(check(tool), tool);
    }
    for (const tool of ["deva_thread_send", "t3_thread_send"]) {
      assert.isUndefined(check(tool, { threadId: owner, mode: "queue" }));
      assert.isDefined(check(tool, { threadId: CALLER }));
      assert.isDefined(check(tool, { threadId: owner }, true));
      for (const mode of ["steer", "auto", "restart"])
        assert.isDefined(check(tool, { threadId: owner, mode }));
    }
  });

  it("a helper can only read, ask on its own thread, and propose", () => {
    const check = (toolName: string, params: unknown = {}, remote = false) =>
      governanceToolRefusal({
        toolName,
        params,
        remote,
        callerThreadId: CALLER,
        roleLabel: "Answerer",
        threadRole: "answerer",
        tunesThreadId: ThreadId.make("target"),
        authority: roleAuthority("answerer"),
        readOnlyTool: isReadOnlyTool(toolName),
      });
    const writes = [...SERVED_TOOLS.keys()].filter(
      (tool) => !isReadOnlyTool(tool) && check(tool, { action: "add" }) === undefined,
    );
    assert.deepStrictEqual(writes.toSorted(), [
      "deva_needs_you",
      "deva_thread_constitution_update",
      "deva_thread_read",
    ]);
    for (const tool of ["deva_thread_constitution_update", "deva_needs_you"]) {
      assert.isDefined(check(tool, { action: "add" }, true), tool);
    }
    assert.isUndefined(check("deva_needs_you", { action: "add", threadId: CALLER }));
    assert.isDefined(check("deva_needs_you", { action: "add", threadId: "target" }));
    assert.isDefined(check("deva_needs_you", { action: "dismiss", id: "card" }));
    assert.isDefined(check("deva_thread_send", { threadId: "target", mode: "queue" }));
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
    assert.isUndefined(refused("deva_schedule", reviewer, { action: "list" }));
    for (const action of ["create", "update", "delete", "run_now"]) {
      assert.isDefined(refused("deva_schedule", reviewer, { action }), action);
    }
    assert.isUndefined(refused("deva_compaction", reviewer, { action: "status" }));
    for (const action of ["start", "mutate", "confirm", "cancel"]) {
      assert.isDefined(refused("deva_compaction", reviewer, { action }), action);
    }
  });

  it("allows reviewers to inspect and evaluate routing only", () => {
    const reviewer = roleAuthority("reviewer");
    for (const name of ["deva_route", "t3_route"]) {
      assert.isUndefined(refused(name, reviewer, { action: "status" }));
      assert.isUndefined(refused(name, reviewer, { action: "evaluate", prompt: "Review" }));
      assert.isDefined(refused(name, reviewer, { action: "feedback" }));
      assert.isDefined(refused(name, reviewer));
    }
  });

  it("a role that writes but cannot spawn deletes a schedule but cannot start one", () => {
    const worker = roleAuthority("worker");
    assert.isTrue(worker.canWrite);
    assert.isUndefined(refused("deva_schedule", worker, { action: "delete" }));
    assert.isUndefined(refused("deva_schedule", worker, { action: "list" }));
    for (const action of ["create", "update", "run_now"]) {
      assert.isDefined(refused("deva_schedule", worker, { action }), action);
    }
  });

  it("an Owner and the none role keep write and spawn tools", () => {
    for (const role of ["owner", "none"] as const) {
      for (const tool of [...writeTools, ...spawnTools]) {
        assert.isUndefined(refused(tool, roleAuthority(role)), `${role} ${tool}`);
      }
    }
  });

  it("a role that writes can ask the merge gate for a merge", () => {
    for (const role of ["owner", "orch", "worker"] as const) {
      assert.isUndefined(refused("deva_governance_merge_authorize", roleAuthority(role)), role);
    }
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
    assert.isUndefined(refused("deva_project_update", authority));
  });
});

describe("M1 read-only role allowlist", () => {
  const reviewer = roleAuthority("reviewer");
  const OTHER = ThreadId.make("thread-other");
  /** Spelled out here, so a change to the gate's own list fails this test. */
  const EXPECTED_WRITE_ALLOWLIST = new Set([
    "deva_thread_read",
    "deva_thread_send",
    "deva_submit_output",
    "deva_sim_observe",
    "deva_sirke_verdict",
  ]);

  it("covers every served tool", () => {
    assert.deepStrictEqual(
      [...SERVED_TOOLS.keys()].toSorted(),
      // `tool_search` registers outside the toolkit map, so the map does not name it.
      [...Object.keys(DEVA_TOOL_TO_TOOLKIT), "tool_search"].toSorted(),
    );
  });

  it("refuses every tool without a read-only annotation outside the allowlist", () => {
    const allowed: Array<string> = [];
    for (const toolName of SERVED_TOOLS.keys()) {
      if (refused(toolName, reviewer, { threadId: OTHER }) === undefined) allowed.push(toolName);
    }
    const expected = [...SERVED_TOOLS.keys()].filter(
      (toolName) => isReadOnlyTool(toolName) || EXPECTED_WRITE_ALLOWLIST.has(toolName),
    );
    assert.deepStrictEqual(allowed.toSorted(), expected.toSorted());
  });

  it.each([
    "deva_thread_interrupt",
    "deva_thread_force_stop",
    "task_cancel",
    "link_pull_request",
    "unlink_pull_request",
    "watch_pull_request",
    "link_issue",
    "deva_widget_set",
    "deva_widget_delete",
    "deva_schedule",
    "deva_fact_add",
    "deva_fact_retire",
    "deva_governance_merge_execute",
    "deva_compaction",
    "an_unknown_tool",
  ])("refuses %s for a reviewer", (toolName) => {
    assert.isDefined(refused(toolName, reviewer, { threadId: OTHER }), toolName);
  });

  it("lets a reviewer report and settle itself, but not organize another thread", () => {
    assert.isUndefined(refused("deva_thread_send", reviewer, { threadId: OTHER }));
    assert.isUndefined(refused("deva_thread_organize", reviewer, { action: "settle" }));
    assert.isUndefined(refused("deva_thread_organize", reviewer, { action: "priority" }));
    for (const action of ["group_priority", "subgroup_priority"]) {
      assert.isDefined(refused("deva_thread_organize", reviewer, { action }));
      assert.isDefined(refused("t3_thread_organize", reviewer, { action, threadId: CALLER }));
    }
    assert.isUndefined(
      refused("t3_thread_organize", reviewer, { action: "settle", threadId: CALLER }),
    );
    assert.isDefined(refused("deva_thread_organize", reviewer, { threadId: OTHER }));
    assert.isDefined(refused("t3_thread_organize", reviewer, { threadId: OTHER }));
    assert.isDefined(refused("deva_thread_interrupt", reviewer, { threadId: OTHER }));
  });

  it("refuses a constitution update in a linked environment for every role", () => {
    for (const role of ["owner", "orch", "worker", "reviewer", "none"] as const) {
      assert.isDefined(
        refused("deva_thread_constitution_update", roleAuthority(role), {}, true),
        role,
      );
    }
    // Here the handler checks the lineage, so a role that can write keeps the tool.
    assert.isUndefined(refused("deva_thread_constitution_update", roleAuthority("owner")));
  });

  it("refuses organizing a thread in a linked environment for a reviewer", () => {
    assert.isDefined(refused("deva_thread_organize", reviewer, {}, true));
  });
});

describe("F4 read-only plan mode", () => {
  const policy = {
    interactionMode: "default",
    runtimeMode: "full-access",
    approvalPolicy: "on-request",
    sandboxPolicy: { type: "dangerFullAccess", networkAccess: true },
    environment: {
      GH_TOKEN: "workspace",
      GITHUB_TOKEN: "fallback",
      OTHER: "drop",
    } as Record<string, string>,
  } as const;
  const service = (threadRole: GovernanceRoleId) => ({
    authorityFor: () => Effect.succeed({ ...roleAuthority(threadRole), threadRole }),
  });

  it.effect(
    "overrides full-access sandbox and approvals for an Answerer before provider dispatch",
    () =>
      Effect.gen(function* () {
        const result = yield* runtimePolicyForTurn(service("answerer"), CALLER, {
          ...policy,
          governanceReadOnly: false,
        });
        assert.equal(result.interactionMode, "plan");
        assert.equal(result.approvalPolicy, "never");
        assert.isTrue(result.governanceReadOnly);
        assert.deepEqual(result.environment, { GH_TOKEN: "workspace", GITHUB_TOKEN: "fallback" });
        assert.deepEqual(result.sandboxPolicy, { type: "readOnly", networkAccess: false });
      }),
  );

  it.effect("clamps a thread without write authority to plan mode", () =>
    Effect.gen(function* () {
      const reviewer = yield* runtimePolicyForTurn(service("reviewer"), CALLER, policy);
      assert.deepStrictEqual(reviewer, { ...policy, interactionMode: "plan" });
    }),
  );

  it.effect("uses the projected Answerer role or template when the constitution read fails", () =>
    Effect.gen(function* () {
      const unavailable = {
        authorityFor: () =>
          Effect.fail(
            new ThreadConstitutionOperationError({
              threadId: CALLER,
              operation: "get",
              cause: new Error("db"),
            }),
          ),
      };
      const failed = yield* runtimePolicyForTurn(unavailable, CALLER, policy);
      assert.deepStrictEqual(failed, { ...policy, interactionMode: "plan" });
      const answerer = yield* runtimePolicyForTurn(service("answerer"), CALLER, policy);
      for (const thread of [
        { hierarchyRole: "answerer" },
        { toolOverrides: { templateId: "answerer" } },
      ] as const) {
        assert.deepStrictEqual(
          yield* runtimePolicyForTurn(unavailable, CALLER, policy, thread),
          answerer,
        );
      }
    }),
  );

  it.effect("keeps the mode of a thread that can write", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* runtimePolicyForTurn(service("owner"), CALLER, policy), policy);
    }),
  );
});
