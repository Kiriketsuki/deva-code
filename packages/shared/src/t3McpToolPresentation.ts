export type T3McpToolLogo = "deva-code";

export interface T3McpToolPresentation {
  readonly displayName: string;
  readonly logo: T3McpToolLogo;
}

export type T3McpToolSummaryAction =
  | "capabilities"
  | "delegate"
  | "task-status"
  | "task-cancel"
  | "schedule-run"
  | "schedule-create"
  | "schedule-list"
  | "schedule-update"
  | "schedule-delete"
  | "thread-create"
  | "thread-list"
  | "thread-read"
  | "thread-send"
  | "thread-wait"
  | "thread-interrupt"
  | "workflow-stop"
  | "background-wait"
  | "thread-configuration"
  | "thread-configure"
  | "thread-fork"
  | "thread-merge"
  | "thread-search"
  | "thread-transfers"
  | "thread-organize"
  | "thread-update"
  | "queue-list"
  | "queue-read"
  | "queue-edit"
  | "queue-cancel"
  | "queue-reorder"
  | "queue-steer"
  | "question-list"
  | "question-read"
  | "question-respond"
  | "secret-request"
  | "worktree-handoff"
  | "worktree-list"
  | "worktree-status"
  | "project-list"
  | "project-read"
  | "project-create"
  | "project-update"
  | "project-delete"
  | "project-clone"
  | "environment-read"
  | "environment-links"
  | "environment-link"
  | "environment-unlink"
  | "environment-update"
  | "theme-read"
  | "theme-set"
  | "widget-set"
  | "widget-list"
  | "widget-delete"
  | "compaction-status"
  | "compaction-start"
  | "compaction-mutate"
  | "compaction-confirm"
  | "compaction-cancel"
  | "mcp-server-list"
  | "mcp-server-update"
  | "mcp-server-remove"
  | "attachment-prepare"
  | "attachment-discard"
  | "attachment-send"
  | "link-pr"
  | "unlink-pr"
  | "list-prs"
  | "watch-pr"
  | "unwatch-pr"
  | "refresh-pr-watch"
  | "write-pr-guides"
  | "read-pr-guide"
  | "list-issues"
  | "read-issue"
  | "create-issue"
  | "comment-issue"
  | "set-issue-state"
  | "link-issue"
  | "unlink-issue"
  | "list-thread-issues"
  | "read-pr"
  | "list-repo-prs"
  | "search-repo-prs"
  | "create-pr"
  | "update-pr"
  | "respond-pr"
  | "merge-pr"
  | "review-pr"
  | "ci-logs"
  | "ci-rerun"
  | "browser"
  | "device"
  | "html-preview"
  | "html-render"
  | "send-to-user"
  | "event-subscribe"
  | "event-list"
  | "event-unsubscribe"
  | "feedback"
  | "tool-search"
  | "skill-list"
  | "skill-search"
  | "skill-read"
  | "skill-read-file"
  | "memory-read"
  | "memory-write"
  | "sirke-read"
  | "sirke-write";

export interface T3McpToolDefinition {
  readonly displayName: string;
  readonly labels: readonly [action: string, running: string, completed: string, detail: string];
  readonly icon: "deva-code" | "browser" | "device" | "pull-request";
  readonly summaryAction: T3McpToolSummaryAction;
}

function tool(
  labels: T3McpToolDefinition["labels"],
  summaryAction: T3McpToolSummaryAction,
  icon: T3McpToolDefinition["icon"] = "deva-code",
  displayName = `${labels[0]} ${labels[3]}`,
): T3McpToolDefinition {
  return { displayName, labels, icon, summaryAction };
}

// Codex registers "deva-code-direct" for Deva tools kept out of Code Mode.
// Keep legacy t3-code aliases so imported threads and stored timelines still resolve.
const T3_MCP_SERVER_ALIASES = new Set([
  "deva-code",
  "deva_code",
  "devacode",
  "deva-code-direct",
  "deva_code_direct",
  "t3-code",
  "t3_code",
  "t3code",
  "t3-code-direct",
  "t3_code_direct",
]);

// `server: null` removes the server, so that call reads as a removal.
const MCP_SERVER_REMOVE = tool(
  ["Remove", "Removing", "Removed", "an MCP server"],
  "mcp-server-remove",
);

const PULL_REQUEST_SEARCH = tool(
  ["Search", "Searching", "Searched", "pull requests"],
  "search-repo-prs",
  "pull-request",
);

const T3_MCP_TOOL_DEFINITIONS = {
  link_pull_request: tool(
    ["Link", "Linking", "Linked", "a pull request"],
    "link-pr",
    "pull-request",
  ),
  link_pull_requests: tool(
    ["Link", "Linking", "Linked", "pull requests"],
    "link-pr",
    "pull-request",
  ),
  unlink_pull_request: tool(
    ["Unlink", "Unlinking", "Unlinked", "a pull request"],
    "unlink-pr",
    "pull-request",
  ),
  unlink_pull_requests: tool(
    ["Unlink", "Unlinking", "Unlinked", "pull requests by state"],
    "unlink-pr",
    "pull-request",
  ),
  list_thread_pull_requests: tool(
    ["Check", "Checking", "Checked", "linked pull requests"],
    "list-prs",
    "pull-request",
  ),
  watch_pull_request: tool(
    ["Watch", "Watching", "Watching", "a pull request"],
    "watch-pr",
    "pull-request",
  ),
  unwatch_pull_request: tool(
    ["Stop watching", "Unwatching", "Stopped watching", "a pull request"],
    "unwatch-pr",
    "pull-request",
  ),
  deva_pr_watch_refresh: tool(
    ["Refresh", "Refreshing", "Refreshed", "pull request watches"],
    "refresh-pr-watch",
    "pull-request",
  ),
  write_pull_request_guides: tool(
    ["Write", "Writing", "Started writing", "review guides"],
    "write-pr-guides",
    "pull-request",
  ),
  read_pull_request_guide: tool(
    ["Read", "Reading", "Read", "a review guide"],
    "read-pr-guide",
    "pull-request",
  ),
  list_issues: tool(["List", "Listing", "Listed", "issues"], "list-issues"),
  read_issue: tool(["Read", "Reading", "Read", "an issue"], "read-issue"),
  create_issue: tool(["File", "Filing", "Filed", "an issue"], "create-issue"),
  comment_on_issue: tool(
    ["Comment on", "Commenting on", "Commented on", "an issue"],
    "comment-issue",
  ),
  set_issue_state: tool(["Change", "Changing", "Changed", "an issue's state"], "set-issue-state"),
  link_issue: tool(["Link", "Linking", "Linked", "an issue"], "link-issue"),
  unlink_issue: tool(["Unlink", "Unlinking", "Unlinked", "an issue"], "unlink-issue"),
  list_thread_issues: tool(["Check", "Checking", "Checked", "linked issues"], "list-thread-issues"),
  pull_request_read: tool(["Read", "Reading", "Read", "a pull request"], "read-pr", "pull-request"),
  pull_request_list: tool(
    ["List", "Listing", "Listed", "pull requests"],
    "list-repo-prs",
    "pull-request",
  ),
  pull_request_create: tool(
    ["Open", "Opening", "Opened", "a pull request"],
    "create-pr",
    "pull-request",
  ),
  pull_request_update: tool(
    ["Update", "Updating", "Updated", "a pull request"],
    "update-pr",
    "pull-request",
  ),
  pull_request_respond: tool(
    ["Respond", "Responding", "Responded", "on a pull request"],
    "respond-pr",
    "pull-request",
  ),
  pull_request_review: tool(
    ["Review", "Reviewing", "Reviewed", "a pull request"],
    "review-pr",
    "pull-request",
  ),
  ci_logs: tool(["Read", "Reading", "Read", "CI logs"], "ci-logs", "pull-request"),
  ci_rerun: tool(["Re-run", "Re-running", "Re-ran", "CI"], "ci-rerun", "pull-request"),
  pull_request_merge: tool(
    ["Merge", "Merging", "Merged", "a pull request"],
    "merge-pr",
    "pull-request",
  ),
  orchestrator_capabilities: tool(
    ["Get", "Getting", "Got", "orchestration capabilities"],
    "capabilities",
  ),
  delegate_task: tool(["Delegate", "Delegating", "Delegated", "a child task"], "delegate"),
  task_status: tool(["Get", "Getting", "Got", "delegated task status"], "task-status"),
  task_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a delegated task"],
    "task-cancel",
  ),
  deva_schedule: tool(["Manage", "Managing", "Managed", "scheduled tasks"], "schedule-update"),
  schedule_task: tool(["Schedule", "Scheduling", "Scheduled", "a task"], "schedule-create"),
  list_scheduled_tasks: tool(["List", "Listing", "Listed", "scheduled tasks"], "schedule-list"),
  update_scheduled_task: tool(
    ["Update", "Updating", "Updated", "a scheduled task"],
    "schedule-update",
  ),
  delete_scheduled_task: tool(
    ["Delete", "Deleting", "Requested deletion of", "a scheduled task"],
    "schedule-delete",
  ),
  request_secret: tool(["Ask for", "Asking for", "Asked for", "a secret"], "secret-request"),
  create_threads: tool(["Create", "Creating", "Created", "Deva threads"], "thread-create"),
  deva_thread_start: tool(["Start", "Starting", "Started", "a Deva thread"], "thread-create"),
  deva_thread_list: tool(["List", "Listing", "Listed", "Deva threads"], "thread-list"),
  deva_thread_read: tool(["Read", "Reading", "Read", "a Deva thread"], "thread-read"),
  deva_thread_send: tool(["Send", "Sending", "Sent", "to a Deva thread"], "thread-send"),
  deva_thread_wait: tool(["Wait", "Waiting", "Waited", "for a Deva thread"], "thread-wait"),
  deva_workflow_stop: tool(
    ["Stop", "Stopping", "Requested a stop for", "a workflow"],
    "workflow-stop",
  ),
  deva_background_wait: tool(
    ["Update", "Updating", "Updated", "background waits"],
    "background-wait",
  ),
  deva_thread_interrupt: tool(
    ["Interrupt", "Interrupting", "Requested an interrupt of", "a Deva thread"],
    "thread-interrupt",
  ),
  deva_thread_force_stop: tool(
    ["Interrupt", "Interrupting", "Requested an interrupt of", "a Deva thread"],
    "thread-interrupt",
  ),
  deva_worktree_handoff: tool(
    ["Hand off", "Handing off", "Handed off", "thread to a git worktree"],
    "worktree-handoff",
  ),
  deva_worktree_status: tool(
    ["Get", "Getting", "Got", "thread worktree status"],
    "worktree-status",
  ),
  run_scheduled_task_now: tool(
    ["Run", "Running", "Requested a run of", "a scheduled task"],
    "schedule-run",
  ),
  deva_queue: tool(["Manage", "Managing", "Managed", "queued messages"], "queue-edit"),
  deva_pending_request: tool(
    ["Handle", "Handling", "Handled", "pending questions"],
    "question-respond",
  ),
  deva_workflow: tool(["Use", "Using", "Used", "workflow runs"], "thread-send"),
  deva_submit_output: tool(["Submit", "Submitting", "Submitted", "the result"], "thread-send"),
  deva_queue_list: tool(["List", "Listing", "Listed", "queued messages"], "queue-list"),
  deva_queue_read: tool(["Read", "Reading", "Read", "a queued message"], "queue-read"),
  deva_queue_edit: tool(["Edit", "Editing", "Edited", "a queued message"], "queue-edit"),
  deva_queue_cancel: tool(
    ["Cancel", "Canceling", "Requested cancellation of", "a queued run"],
    "queue-cancel",
  ),
  deva_queue_reorder: tool(["Reorder", "Reordering", "Reordered", "a queued run"], "queue-reorder"),
  deva_queue_promote_to_steer: tool(
    ["Steer with", "Steering with", "Requested steering with", "a queued message"],
    "queue-steer",
  ),
  deva_pending_request_list: tool(
    ["List", "Listing", "Listed", "pending questions"],
    "question-list",
  ),
  deva_pending_request_read: tool(
    ["Read", "Reading", "Read", "pending questions"],
    "question-read",
  ),
  deva_pending_request_respond: tool(
    ["Answer", "Answering", "Answered", "pending questions"],
    "question-respond",
  ),
  deva_thread_configuration: tool(
    ["Read", "Reading", "Read", "thread configuration"],
    "thread-configuration",
  ),
  deva_thread_configure: tool(
    ["Use", "Using", "Used", "thread model settings"],
    "thread-configure",
  ),
  deva_thread_transfer: tool(["Use", "Using", "Used", "thread transfers"], "thread-fork"),
  deva_thread_fork: tool(["Fork", "Forking", "Requested a fork of", "this thread"], "thread-fork"),
  deva_thread_merge_back: tool(
    ["Merge", "Merging", "Requested a merge of", "thread context"],
    "thread-merge",
  ),
  deva_thread_search: tool(["Search", "Searching", "Searched", "thread content"], "thread-search"),
  deva_thread_transfers: tool(["Read", "Reading", "Read", "thread transfers"], "thread-transfers"),
  deva_thread_organize: tool(
    ["Organize", "Organizing", "Organized", "a thread"],
    "thread-organize",
  ),
  deva_thread_group: tool(["Organize", "Organizing", "Organized", "a thread"], "thread-organize"),
  deva_thread_constitution_read: tool(
    ["Read", "Reading", "Read", "thread constitution"],
    "thread-read",
  ),
  deva_thread_constitution_update: tool(
    ["Update", "Updating", "Updated", "thread constitution"],
    "thread-update",
  ),
  deva_governance_merge_authorize: tool(
    ["Authorize", "Authorizing", "Authorized", "a governed merge"],
    "thread-merge",
  ),
  deva_governance_merge_execute: tool(
    ["Merge", "Merging", "Merged", "a governed pull request"],
    "thread-merge",
  ),
  deva_thread_update: tool(
    ["Update", "Updating", "Updated", "Deva thread metadata"],
    "thread-update",
  ),
  deva_worktree_list: tool(["List", "Listing", "Listed", "workspace branches"], "worktree-list"),
  deva_environment_read: tool(
    ["Read", "Reading", "Read", "environment preferences"],
    "environment-read",
  ),
  deva_thread_handoff: tool(
    ["Ask", "Asking", "Asked", "to move this thread to another environment"],
    "thread-update",
  ),
  deva_environment_links: tool(
    ["List", "Listing", "Listed", "linked environments"],
    "environment-links",
  ),
  deva_environment_link: tool(
    ["Ask to link", "Asking to link", "Asked to link", "an environment"],
    "environment-link",
  ),
  deva_environment_unlink: tool(
    ["Forget", "Forgetting", "Forgot", "a linked environment"],
    "environment-unlink",
  ),
  deva_environment_preferences_update: tool(
    ["Update", "Updating", "Updated", "environment preferences"],
    "environment-update",
  ),
  deva_theme_read: tool(["Read", "Reading", "Read", "themes"], "theme-read"),
  deva_theme_set: tool(["Set", "Setting", "Set", "the theme"], "theme-set"),
  deva_widget_set: tool(["Set", "Setting", "Set", "a Home Screen widget"], "widget-set"),
  deva_widget_list: tool(["List", "Listing", "Listed", "Home Screen widgets"], "widget-list"),
  deva_widget_delete: tool(
    ["Delete", "Deleting", "Deleted", "a Home Screen widget"],
    "widget-delete",
  ),
  deva_wait: tool(["Use", "Using", "Used", "coordinator waits"], "queue-edit"),
  deva_wait_add: tool(["Add", "Adding", "Added", "a coordinator wait"], "queue-edit"),
  deva_wait_resolve: tool(["Resolve", "Resolving", "Resolved", "a coordinator wait"], "queue-edit"),
  deva_wait_list: tool(["List", "Listing", "Listed", "coordinator waits"], "queue-list"),
  deva_needs_you: tool(["Use", "Using", "Used", "needs-you items"], "question-respond"),
  deva_needs_you_add: tool(["Add", "Adding", "Added", "a needs-you item"], "question-respond"),
  deva_needs_you_dismiss: tool(
    ["Dismiss", "Dismissing", "Dismissed", "a needs-you item"],
    "question-respond",
  ),
  deva_needs_you_list: tool(["List", "Listing", "Listed", "needs-you items"], "question-list"),
  deva_decision: tool(["Use", "Using", "Used", "coordinator decisions"], "thread-update"),
  deva_decision_log: tool(["Log", "Logging", "Logged", "a coordinator decision"], "thread-update"),
  deva_decision_override: tool(
    ["Override", "Overriding", "Overrode", "a coordinator decision"],
    "thread-update",
  ),
  deva_decision_list: tool(["List", "Listing", "Listed", "coordinator decisions"], "queue-list"),
  deva_compaction: tool(
    ["Manage", "Managing", "Managed", "handheld compaction"],
    "compaction-status",
  ),
  deva_compaction_status: tool(
    ["Check", "Checking", "Checked", "handheld compaction status"],
    "compaction-status",
  ),
  deva_compaction_start: tool(
    ["Start", "Starting", "Started", "handheld compaction"],
    "compaction-start",
  ),
  deva_compaction_mutate: tool(
    ["Update", "Updating", "Updated", "handheld compaction checklist"],
    "compaction-mutate",
  ),
  deva_compaction_confirm: tool(
    ["Confirm", "Confirming", "Confirmed", "handheld compaction reseed"],
    "compaction-confirm",
  ),
  deva_compaction_cancel: tool(
    ["Cancel", "Canceling", "Cancelled", "handheld compaction"],
    "compaction-cancel",
  ),
  deva_mcp_servers_read: tool(["List", "Listing", "Listed", "MCP servers"], "mcp-server-list"),
  deva_mcp_server_update: tool(
    ["Set up", "Setting up", "Set up", "an MCP server"],
    "mcp-server-update",
  ),
  deva_thread_launch: tool(
    ["Launch", "Launching", "Launched", "a project thread"],
    "thread-create",
  ),
  deva_thread_import: tool(
    ["Import", "Importing", "Imported", "a thread from another environment"],
    "thread-create",
  ),
  deva_import_local_t3_scan: tool(
    ["Scan", "Scanning", "Scanned", "a local T3 Code database"],
    "project-list",
  ),
  deva_import_local_t3_list: tool(
    ["List", "Listing", "Listed", "local T3 Code threads"],
    "thread-list",
  ),
  deva_import_local_t3_run: tool(
    ["Import", "Importing", "Imported", "local T3 Code threads"],
    "thread-create",
  ),
  deva_import_peer_projects: tool(
    ["List", "Listing", "Listed", "linked machine projects"],
    "project-list",
  ),
  deva_import_peer_list: tool(
    ["List", "Listing", "Listed", "linked machine threads"],
    "thread-list",
  ),
  deva_import_peer_pull: tool(
    ["Pull", "Pulling", "Pulled", "threads from a linked machine"],
    "thread-create",
  ),
  deva_import_cli_scan: tool(
    ["Scan", "Scanning", "Scanned", "local CLI transcripts"],
    "project-list",
  ),
  deva_import_cli_run: tool(
    ["Import", "Importing", "Imported", "local CLI sessions"],
    "thread-create",
  ),
  deva_project_list: tool(["List", "Listing", "Listed", "projects"], "project-list"),
  deva_project_read: tool(["Read", "Reading", "Read", "a project"], "project-read"),
  deva_project_create: tool(
    ["Register", "Registering", "Registered", "a project"],
    "project-create",
  ),
  deva_project_update: tool(["Update", "Updating", "Updated", "a project"], "project-update"),
  deva_project_delete: tool(["Delete", "Deleting", "Deleted", "a project"], "project-delete"),
  deva_project_clone: tool(["Clone", "Cloning", "Cloned", "a repository"], "project-clone"),
  deva_attachment_prepare_upload: tool(
    ["Prepare", "Preparing", "Prepared", "an attachment upload"],
    "attachment-prepare",
  ),
  deva_attachment_discard: tool(
    ["Discard", "Discarding", "Discarded", "a pending attachment"],
    "attachment-discard",
  ),
  deva_thread_send_attachments: tool(["Send", "Sending", "Sent", "attachments"], "attachment-send"),
  html_preview: tool(["Preview", "Previewing", "Previewed", "an HTML page"], "html-preview"),
  html_render: tool(["Render", "Rendering", "Rendered", "an HTML page"], "html-render"),
  send_to_user: tool(["Send", "Sending", "Sent", "a message"], "send-to-user"),
  deva_route: tool(["Check", "Checking", "Checked", "thread routing"], "event-list"),
  deva_route_evaluate: tool(
    ["Evaluate", "Evaluating", "Evaluated", "thread routing"],
    "event-list",
  ),
  deva_route_status: tool(["Check", "Checking", "Checked", "routing status"], "event-list"),
  deva_hierarchy_broadcast: tool(["Use", "Using", "Used", "hierarchy directives"], "thread-update"),
  deva_events: tool(["Use", "Using", "Used", "event subscriptions"], "event-list"),
  deva_events_subscribe: tool(
    ["Subscribe", "Subscribing", "Subscribed", "to orchestration events"],
    "event-subscribe",
  ),
  deva_events_list: tool(["List", "Listing", "Listed", "event subscriptions"], "event-list"),
  deva_events_unsubscribe: tool(
    ["Unsubscribe", "Unsubscribing", "Unsubscribed", "from an event"],
    "event-unsubscribe",
  ),
  tool_search: tool(["Search", "Searching", "Searched", "Deva tools"], "tool-search"),
  deva_skill: tool(["Read", "Reading", "Read", "a skill"], "skill-read"),
  deva_skill_list: tool(["List", "Listing", "Listed", "skills"], "skill-list"),
  deva_skill_search: tool(["Search", "Searching", "Searched", "skills"], "skill-search"),
  deva_skill_read: tool(["Read", "Reading", "Read", "a skill"], "skill-read"),
  deva_skill_read_file: tool(["Read", "Reading", "Read", "a skill file"], "skill-read-file"),
  deva_fact_add: tool(["Save", "Saving", "Saved", "a memory fact"], "memory-write"),
  deva_fact_update: tool(["Update", "Updating", "Updated", "a memory fact"], "memory-write"),
  deva_fact_search: tool(["Search", "Searching", "Searched", "memory facts"], "memory-read"),
  deva_fact_list: tool(["List", "Listing", "Listed", "memory facts"], "memory-read"),
  deva_fact_retire: tool(["Retire", "Retiring", "Retired", "a memory fact"], "memory-write"),
  deva_fact_link: tool(["Link", "Linking", "Linked", "memory records"], "memory-write"),
  deva_fact_unlink: tool(["Unlink", "Unlinking", "Unlinked", "memory records"], "memory-write"),
  deva_sim_search: tool(["Search", "Searching", "Searched", "SIM problems"], "memory-read"),
  deva_sim_cite: tool(["Cite", "Citing", "Cited", "a SIM problem"], "memory-write"),
  deva_sim_predict: tool(["Record", "Recording", "Recorded", "a SIM prediction"], "memory-write"),
  deva_sim_observe: tool(["Observe", "Observing", "Observed", "a SIM attempt"], "memory-write"),
  deva_sim_pending: tool(["List", "Listing", "Listed", "pending SIM attempts"], "memory-read"),
  deva_sim_merge: tool(["Merge", "Merging", "Merged", "SIM problems"], "memory-write"),
  deva_sirke_open: tool(["Open", "Opening", "Opened", "a Sirke loop"], "sirke-write"),
  deva_sirke_verdict: tool(["Record", "Recording", "Recorded", "a Sirke verdict"], "sirke-write"),
  deva_sirke_spoke: tool(["Record", "Recording", "Recorded", "a Sirke spoke"], "sirke-write"),
  deva_sirke_compare: tool(["Compare", "Comparing", "Compared", "Sirke spokes"], "sirke-write"),
  deva_sirke_decide: tool(["Decide", "Deciding", "Decided", "a Sirke winner"], "sirke-write"),
  deva_sirke_escalate: tool(["Escalate", "Escalating", "Escalated", "a Sirke loop"], "sirke-write"),
  deva_sirke_status: tool(["Check", "Checking", "Checked", "Sirke loop status"], "sirke-read"),
} satisfies Record<string, T3McpToolDefinition>;

/** Every T3 MCP tool with row and summary copy; the server type-checks its toolkits against it. */
export type T3McpToolId = keyof typeof T3_MCP_TOOL_DEFINITIONS;

const T3_MCP_TOOLS: Readonly<Record<string, T3McpToolDefinition>> = T3_MCP_TOOL_DEFINITIONS;

export const T3_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(T3_MCP_TOOLS));

function normalizeT3McpToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

// Timelines resolve every work row's tool name on each update; names repeat across updates.
// ACP titles can carry whole commands, so long labels are parsed but not kept.
const toolNameCache = new Map<string, string | null>();
const TOOL_NAME_CACHE_LIMIT = 10_000;
const TOOL_NAME_CACHE_MAX_KEY_LENGTH = 256;

function resolveT3McpToolName(value: string): string | null {
  if (value.length > TOOL_NAME_CACHE_MAX_KEY_LENGTH) return parseT3McpToolName(value);
  const cached = toolNameCache.get(value);
  if (cached !== undefined) return cached;
  const name = parseT3McpToolName(value);
  if (toolNameCache.size >= TOOL_NAME_CACHE_LIMIT) toolNameCache.clear();
  toolNameCache.set(value, name);
  return name;
}

function canonicalizeDevaToolName(name: string): string {
  if (Object.hasOwn(T3_MCP_TOOLS, name)) return name;
  if (name.startsWith("t3_")) {
    const renamed = `deva_${name.slice(3)}`;
    if (Object.hasOwn(T3_MCP_TOOLS, renamed)) return renamed;
  }
  return name;
}

// ACP tool prefixes vary; match loosely but require a known display-name entry.
function parseT3McpToolName(value: string): string | null {
  const label = normalizeT3McpToolLabel(value);
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const { server, tool } = mcpMatch.groups;
    return server !== undefined &&
      tool !== undefined &&
      T3_MCP_SERVER_ALIASES.has(server.toLowerCase())
      ? canonicalizeDevaToolName(tool)
      : null;
  }

  const namespaceMatch =
    /^(?<server>(?:deva|t3)[-_]code[-_]direct|(?:deva|t3)-code|(?:deva|t3)_code|(?:deva|t3)code)(?:[.:/]|\s*·\s*)(?<tool>.+)$/i.exec(
      label,
    );
  if (namespaceMatch?.groups) {
    return namespaceMatch.groups.tool === undefined
      ? null
      : canonicalizeDevaToolName(namespaceMatch.groups.tool);
  }

  const prefixed = /^(?:mcp[-_]{1,2})?(?:deva|t3)[-_ ]?code(?:__|[-_.:/ ])(?<tool>.+)$/i.exec(
    label,
  );
  const candidate = canonicalizeDevaToolName(prefixed?.groups?.tool ?? label);
  if (Object.hasOwn(T3_MCP_TOOLS, candidate)) return candidate;
  // OpenCode 2 thread prefixes can contain underscores; choose the longest known tool-name suffix.
  if (!/^(?:deva|t3)-code-/i.test(label)) return null;
  let longest: string | null = null;
  let longestLength = 0;
  for (const tool of Object.keys(T3_MCP_TOOLS)) {
    if (label.endsWith(`_${tool}`) && tool.length > longestLength) {
      longest = tool;
      longestLength = tool.length;
    } else if (tool.startsWith("deva_")) {
      const legacy = `t3_${tool.slice(5)}`;
      if (label.endsWith(`_${legacy}`) && legacy.length > longestLength) {
        longest = tool;
        longestLength = legacy.length;
      }
    }
  }
  return longest;
}

export function isT3McpServerName(server: string): boolean {
  return T3_MCP_SERVER_ALIASES.has(server.toLowerCase());
}

export function resolveT3McpToolId(toolName: string | null | undefined): string | null {
  const name = toolName == null ? null : resolveT3McpToolName(toolName);
  return name !== null && Object.hasOwn(T3_MCP_TOOLS, name) ? name : null;
}

type SummaryInput = Readonly<Record<string, unknown>>;

const asSummaryInput = (input: unknown): SummaryInput | undefined =>
  typeof input === "object" && input !== null ? (input as SummaryInput) : undefined;

/** Action tools present each call as the single-purpose tool its action replaced. */
const ACTION_TOOLS: Readonly<Record<string, (action: string) => string | undefined>> = {
  deva_queue: (action) => `deva_queue_${action}`,
  deva_pending_request: (action) => `deva_pending_request_${action}`,
  deva_wait: (action) => `deva_wait_${action}`,
  deva_needs_you: (action) => `deva_needs_you_${action}`,
  deva_decision: (action) => `deva_decision_${action}`,
  deva_skill: (action) => `deva_skill_${action}`,
  deva_route: (action) => "deva_route_" + action,
  deva_events: (action) => `deva_events_${action}`,
  deva_compaction: (action) => `deva_compaction_${action}`,
  deva_thread_transfer: (action) =>
    ({
      fork: "deva_thread_fork",
      merge_back: "deva_thread_merge_back",
      status: "deva_thread_transfers",
    })[action],
  deva_schedule: (action) =>
    ({
      create: "schedule_task",
      update: "update_scheduled_task",
      list: "list_scheduled_tasks",
      delete: "delete_scheduled_task",
      run_now: "run_scheduled_task_now",
    })[action],
  deva_thread_organize: (action) =>
    action === "rename" || action === "regenerate_title" ? "deva_thread_update" : undefined,
};

/** Merged tools present a batch call as the batch tool it replaced. */
const BATCH_TOOLS: Readonly<Record<string, readonly [field: string, tool: string]>> = {
  link_pull_request: ["urls", "link_pull_requests"],
  unlink_pull_request: ["states", "unlink_pull_requests"],
  deva_thread_launch: ["threads", "create_threads"],
};

/** Pass the call's input so an action tool resolves to the labels and summary of its action. */
export function resolveT3McpToolDefinition(
  toolName: string | null | undefined,
  input?: unknown,
): T3McpToolDefinition | null {
  const name = toolName == null ? null : resolveT3McpToolName(toolName);
  if (name === null || !Object.hasOwn(T3_MCP_TOOLS, name)) return null;
  const fields = asSummaryInput(input);
  if (name === "pull_request_list") {
    const query = fields?.query ?? asSummaryInput(fields?.args)?.query;
    if (typeof query === "string" && query.trim() !== "") return PULL_REQUEST_SEARCH;
  }
  if (name === "deva_mcp_server_update" && fields?.server === null) return MCP_SERVER_REMOVE;
  const batch = BATCH_TOOLS[name];
  if (batch !== undefined && fields?.[batch[0]] !== undefined) return T3_MCP_TOOLS[batch[1]]!;
  const action = fields?.action;
  const actionTool = typeof action === "string" ? ACTION_TOOLS[name]?.(action) : undefined;
  return actionTool !== undefined && Object.hasOwn(T3_MCP_TOOLS, actionTool)
    ? T3_MCP_TOOLS[actionTool]!
    : T3_MCP_TOOLS[name]!;
}

/** Tools whose summary depends on which fields a call sets. */
const ACTION_SUMMARIES: Readonly<
  Record<string, (input: SummaryInput) => T3McpToolSummaryAction | undefined>
> = {
  deva_thread_configure: ({ modelSelection }) =>
    modelSelection === undefined ? "thread-configuration" : "thread-configure",
  schedule_task: ({ scheduledTaskId }) =>
    scheduledTaskId === undefined ? "schedule-create" : "schedule-update",
};

export function resolveT3McpSummaryAction(
  toolName: string | null | undefined,
  input: unknown,
): T3McpToolSummaryAction | null {
  const definition = resolveT3McpToolDefinition(toolName, input);
  if (definition === null) return null;
  const summarize = ACTION_SUMMARIES[resolveT3McpToolName(toolName!) ?? ""];
  const fields = asSummaryInput(input);
  return (fields && summarize?.(fields)) ?? definition.summaryAction;
}

export function resolveT3McpToolPresentation(
  toolName: string | null | undefined,
  input?: unknown,
): T3McpToolPresentation | null {
  const definition = resolveT3McpToolDefinition(toolName, input);
  return definition === null ? null : { displayName: definition.displayName, logo: "deva-code" };
}
