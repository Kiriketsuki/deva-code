import {
  type GovernanceAuthority,
  type GovernanceRoleId,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@deva/contracts";

/** Tools that start a thread, a delegated task, a workflow run, or a scheduled run. */
const GOVERNANCE_SPAWN_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "deva_hierarchy_broadcast",
  "deva_thread_launch",
  "deva_thread_import",
  "deva_thread_transfer",
  "deva_workflow",
  "deva_schedule",
]);

type ToolActions = Readonly<Record<string, readonly string[]>>;

/** Actions of a spawn tool that start nothing. A delete removes a schedule. */
const NON_SPAWN_ACTIONS: ToolActions = { deva_schedule: ["delete"] };

const READ_ACTIONS: ToolActions = {
  deva_hierarchy_broadcast: ["preview", "policy_get"],
  deva_thread_transfer: ["status"],
  deva_schedule: ["list"],
  deva_compaction: ["status"],
  // Evaluation records a local decision but never sends a prompt to another thread.
  deva_route: ["status", "evaluate"],
};

/**
 * The only tools without a read-only annotation that a thread without write authority may call:
 * it reads threads, reports to its parent, submits output, and records independent review
 * verdicts. The gate refuses every other such tool, so a new tool
 * stays refused until someone lists it here.
 */
const READ_ONLY_ROLE_REPORT_TOOLS: ReadonlySet<string> = new Set([
  "deva_thread_read",
  "deva_thread_send",
  "deva_submit_output",
  "deva_sim_observe",
  "deva_sirke_verdict",
]);

/** A thread without write authority may call these tools only on its own thread. */
const READ_ONLY_ROLE_SELF_TOOLS: ReadonlySet<string> = new Set(["deva_thread_organize"]);

/**
 * A linked environment sees a forwarded call as an outside client, so it cannot check that the
 * target thread descends from the caller. The gate refuses these tools for every thread caller.
 */
const LOCAL_LINEAGE_TOOLS: ReadonlySet<string> = new Set([
  "deva_thread_constitution_update",
  "deva_hierarchy_broadcast",
]);

// Readonly annotations also cover notifications and rendered apps. Only inspection belongs here.
const HELPER_ASKS: ToolActions = { deva_needs_you: ["add", "list"] };

const ANSWERER_READS: ReadonlySet<string> = new Set([
  "tool_search",
  "orchestrator_capabilities",
  "deva_thread_list",
  "deva_thread_read",
  "deva_thread_search",
  "deva_thread_constitution_read",
  "deva_thread_wait",
  "list_thread_pull_requests",
  "list_thread_issues",
  "deva_fact_search",
  "deva_fact_list",
  "deva_sim_search",
  "deva_worktree_status",
  "deva_worktree_list",
  "deva_project_read",
]);

const refusal = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

/** Older clients call the `t3_` names of the `deva_` tools. */
const canonicalToolName = (toolName: string) =>
  toolName.startsWith("t3_") ? `deva_${toolName.slice(3)}` : toolName;

const targetThreadId = (params: unknown): ThreadId | undefined => {
  if (typeof params !== "object" || params === null) return undefined;
  const threadId = (params as { readonly threadId?: unknown }).threadId;
  return typeof threadId === "string" ? (threadId as ThreadId) : undefined;
};

const actionOf = (params: unknown): unknown =>
  typeof params === "object" && params !== null
    ? (params as { readonly action?: unknown }).action
    : undefined;

const hasAction = (actions: ToolActions, toolName: string, params: unknown) => {
  const action = actionOf(params);
  return (
    Object.hasOwn(actions, toolName) &&
    typeof action === "string" &&
    actions[toolName]?.includes(action)
  );
};

/**
 * The governance refusal for one MCP call, or undefined when the call may run. The server checks
 * it before every handler and before it forwards a call to a linked environment.
 */
export function governanceToolRefusal(input: {
  readonly toolName: string;
  readonly params: unknown;
  readonly callerThreadId: ThreadId;
  readonly roleLabel: string;
  readonly threadRole?: GovernanceRoleId;
  readonly pairedOwnerThreadId?: ThreadId | undefined;
  readonly tunesThreadId?: ThreadId | undefined;
  readonly authority: GovernanceAuthority;
  /** The tool carries the `Tool.Readonly` annotation. */
  readonly readOnlyTool: boolean;
  /** The call goes to a linked environment. */
  readonly remote: boolean;
}): OrchestratorMcpFailure | undefined {
  const { authority, roleLabel } = input;
  const toolName = canonicalToolName(input.toolName);
  if (input.threadRole === "answerer") {
    if (ANSWERER_READS.has(toolName) && (input.readOnlyTool || toolName === "deva_thread_read"))
      return undefined;
    if (input.tunesThreadId !== undefined) {
      // The update tool makes a card for a helper. The question card stays on its own thread.
      const asks =
        hasAction(HELPER_ASKS, toolName, input.params) &&
        [undefined, input.callerThreadId].includes(targetThreadId(input.params));
      return !input.remote && (asks || toolName === "deva_thread_constitution_update")
        ? undefined
        : refusal("This helper can only read, ask the person, and propose a Constitution.");
    }
    if (
      !input.remote &&
      toolName === "deva_thread_send" &&
      input.pairedOwnerThreadId &&
      targetThreadId(input.params) === input.pairedOwnerThreadId
    ) {
      const send = input.params as {
        mode?: unknown;
        freshContext?: unknown;
        outputSchema?: unknown;
      };
      if (
        (send.mode === undefined || send.mode === "queue") &&
        !send.freshContext &&
        send.outputSchema === undefined
      )
        return undefined;
    }
    return refusal("Answerers can only inspect work and queue a handoff to their paired Owner.");
  }
  if (input.remote && LOCAL_LINEAGE_TOOLS.has(toolName)) {
    return refusal(
      `${toolName} is refused in a linked environment, because that environment cannot check the thread lineage. Ask the user to change it there.`,
    );
  }
  if (
    toolName === "deva_hierarchy_broadcast" &&
    typeof input.params === "object" &&
    input.params !== null &&
    ("root" in input.params ||
      "target" in input.params ||
      "senderThreadId" in input.params ||
      "threadId" in input.params ||
      "groupId" in input.params)
  )
    return refusal("Hierarchy actions use only the calling thread.");
  if (hasAction(READ_ACTIONS, toolName, input.params)) return undefined;
  if (
    !authority.canSpawn &&
    GOVERNANCE_SPAWN_TOOLS.has(toolName) &&
    !hasAction(NON_SPAWN_ACTIONS, toolName, input.params)
  ) {
    return refusal(
      `The ${roleLabel} role cannot spawn threads, tasks, or runs, so ${toolName} is refused. Report back to your parent instead.`,
    );
  }
  if (authority.canWrite || input.readOnlyTool) return undefined;
  if (READ_ONLY_ROLE_REPORT_TOOLS.has(toolName)) return undefined;
  if (READ_ONLY_ROLE_SELF_TOOLS.has(toolName)) {
    const action = actionOf(input.params);
    if (action === "group_priority" || action === "subgroup_priority") {
      return refusal(`The ${roleLabel} role is read-only, so it cannot change group priority.`);
    }
    const target = targetThreadId(input.params);
    if (!input.remote && (target === undefined || target === input.callerThreadId)) {
      return undefined;
    }
    return refusal(`The ${roleLabel} role is read-only, so it can organize only its own thread.`);
  }
  return refusal(
    `The ${roleLabel} role is read-only, so ${toolName} is refused. Reporting, review, and settling this thread stay allowed.`,
  );
}
