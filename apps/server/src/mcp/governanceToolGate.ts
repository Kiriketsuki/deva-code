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
 * The only tools without a read-only annotation that a thread without write authority may call:
 * it reads threads, reports to its parent, submits output, reviews or replies on a pull request,
 * and records independent review verdicts. The gate refuses every other such tool, so a new tool
 * stays refused until someone lists it here.
 */
const READ_ONLY_ROLE_REPORT_TOOLS: ReadonlySet<string> = new Set([
  "deva_thread_read",
  "deva_thread_send",
  "deva_submit_output",
  "pull_request_review",
  "pull_request_respond",
  "deva_sim_observe",
  "deva_sirke_verdict",
]);

/** A thread without write authority may call these tools only on its own thread. */
const READ_ONLY_ROLE_SELF_TOOLS: ReadonlySet<string> = new Set(["deva_thread_organize"]);

/**
 * Tools that merge on the host directly and skip the merge gate. A thread with a constitution
 * merges only through `deva_governance_merge_execute`, whatever its role.
 */
const DIRECT_MERGE_TOOLS: ReadonlySet<string> = new Set(["pull_request_merge"]);

/**
 * A linked environment sees a forwarded call as an outside client, so it cannot check that the
 * target thread descends from the caller. The gate refuses these tools for every thread caller.
 */
const LOCAL_LINEAGE_TOOLS: ReadonlySet<string> = new Set(["deva_thread_constitution_update"]);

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

const readsOnly = (params: unknown) =>
  typeof params === "object" &&
  params !== null &&
  (params as { readonly action?: unknown }).action === "status";

/**
 * The governance refusal for one MCP call, or undefined when the call may run. The server checks
 * it before every handler and before it forwards a call to a linked environment.
 */
export function governanceToolRefusal(input: {
  readonly toolName: string;
  readonly params: unknown;
  readonly callerThreadId: ThreadId;
  readonly roleLabel: string;
  readonly authority: GovernanceAuthority;
  /** The thread has an active constitution. Threads without one keep the plain tool set. */
  readonly governed: boolean;
  /** The tool carries the `Tool.Readonly` annotation. */
  readonly readOnlyTool: boolean;
  /** The call goes to a linked environment. */
  readonly remote: boolean;
}): OrchestratorMcpFailure | undefined {
  const { authority, roleLabel } = input;
  const toolName = canonicalToolName(input.toolName);
  if (input.governed && DIRECT_MERGE_TOOLS.has(toolName)) {
    return refusal(
      `This thread has a constitution, so ${toolName} is refused. Merge through deva_governance_merge_execute, which checks the merge gate.`,
    );
  }
  if (input.remote && LOCAL_LINEAGE_TOOLS.has(toolName)) {
    return refusal(
      `${toolName} is refused in a linked environment, because that environment cannot check the thread lineage. Ask the user to change it there.`,
    );
  }
  if (toolName === "deva_thread_transfer" && readsOnly(input.params)) return undefined;
  if (!authority.canSpawn && GOVERNANCE_SPAWN_TOOLS.has(toolName)) {
    return refusal(
      `The ${roleLabel} role cannot spawn threads, tasks, or runs, so ${toolName} is refused. Report back to your parent instead.`,
    );
  }
  if (authority.canWrite || input.readOnlyTool) return undefined;
  if (READ_ONLY_ROLE_REPORT_TOOLS.has(toolName)) return undefined;
  if (READ_ONLY_ROLE_SELF_TOOLS.has(toolName)) {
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
