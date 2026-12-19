import { type GovernanceAuthority, OrchestratorMcpFailure, type ThreadId } from "@deva/contracts";

/** Tools that start a thread, a delegated task, a workflow run, or a scheduled run. */
const GOVERNANCE_SPAWN_TOOLS: ReadonlySet<string> = new Set([
  "delegate_task",
  "create_threads",
  "deva_thread_launch",
  "deva_thread_import",
  "deva_thread_transfer",
  "deva_workflow",
  "schedule_task",
  "run_scheduled_task_now",
]);

/**
 * Tools a thread without write authority may not call. They change code, branches, pull
 * requests, merges, constitutions, worktrees, projects, settings, or other threads. Reporting
 * (`deva_thread_send`, `deva_submit_output`), review (`pull_request_review`,
 * `pull_request_respond`), and settling the caller's own thread stay allowed.
 */
const GOVERNANCE_WRITE_TOOLS: ReadonlySet<string> = new Set([
  ...GOVERNANCE_SPAWN_TOOLS,
  "deva_governance_merge_execute",
  "pull_request_merge",
  "pull_request_create",
  "pull_request_update",
  "ci_rerun",
  "deva_thread_constitution_update",
  "deva_thread_configure",
  "deva_thread_update",
  "deva_thread_handoff",
  "deva_thread_group",
  "deva_queue",
  "deva_worktree_handoff",
  "deva_project_create",
  "deva_project_update",
  "deva_project_delete",
  "deva_project_clone",
  "deva_import_local_t3_run",
  "deva_import_peer_pull",
  "deva_import_cli_run",
  "deva_environment_preferences_update",
  "deva_mcp_server_update",
  "deva_environment_link",
  "deva_environment_unlink",
  "deva_theme_set",
]);

/**
 * Tools that merge on the host directly and skip the merge gate. A thread with a constitution
 * merges only through `deva_governance_merge_execute`, whatever its role.
 */
const DIRECT_MERGE_TOOLS: ReadonlySet<string> = new Set(["pull_request_merge"]);

/** Organizing is allowed only on the caller's own thread when the caller cannot write. */
const SELF_ONLY_TOOLS: ReadonlySet<string> = new Set(["deva_thread_organize"]);

const refusal = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const targetThreadId = (params: unknown): ThreadId | undefined => {
  if (typeof params !== "object" || params === null) return undefined;
  const threadId = (params as { readonly threadId?: unknown }).threadId;
  return typeof threadId === "string" ? (threadId as ThreadId) : undefined;
};

const readsOnly = (params: unknown) =>
  typeof params === "object" &&
  params !== null &&
  (params as { readonly action?: unknown }).action === "status";

/**
 * The governance refusal for one MCP call, or undefined when the call may run. The server checks
 * it before every handler, so the header's server-enforced limits hold for every tool.
 */
export function governanceToolRefusal(input: {
  readonly toolName: string;
  readonly params: unknown;
  readonly callerThreadId: ThreadId;
  readonly roleLabel: string;
  readonly authority: GovernanceAuthority;
  /** The thread has an active constitution. Threads without one keep the plain tool set. */
  readonly governed: boolean;
}): OrchestratorMcpFailure | undefined {
  const { toolName, authority, roleLabel } = input;
  if (input.governed && DIRECT_MERGE_TOOLS.has(toolName)) {
    return refusal(
      `This thread has a constitution, so ${toolName} is refused. Merge through deva_governance_merge_execute, which checks the merge gate.`,
    );
  }
  if (toolName === "deva_thread_transfer" && readsOnly(input.params)) return undefined;
  if (!authority.canSpawn && GOVERNANCE_SPAWN_TOOLS.has(toolName)) {
    return refusal(
      `The ${roleLabel} role cannot spawn threads, tasks, or runs, so ${toolName} is refused. Report back to your parent instead.`,
    );
  }
  if (authority.canWrite) return undefined;
  if (GOVERNANCE_WRITE_TOOLS.has(toolName)) {
    return refusal(
      `The ${roleLabel} role is read-only, so ${toolName} is refused. Reporting, review, and settling this thread stay allowed.`,
    );
  }
  if (SELF_ONLY_TOOLS.has(toolName)) {
    const target = targetThreadId(input.params);
    if (target !== undefined && target !== input.callerThreadId) {
      return refusal(`The ${roleLabel} role is read-only, so it can organize only its own thread.`);
    }
  }
  return undefined;
}
