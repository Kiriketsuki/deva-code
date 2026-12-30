import {
  OrchestratorMcpEnvironmentTarget,
  OrchestrationSearchThreadsInput,
  OrchestrationThreadSearchMatch,
  OrchestrationV2ThreadForkSourcePoint,
  OrchestrationV2ContextTransfer,
  TrimmedNonEmptyString,
  ModelSelection,
  RuntimeMode,
  ProviderInteractionMode,
  RuntimeRequestId,
  ProviderUserInputAnswers,
  IsoDateTime,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  OrchestrationV2DispatchCommandResult,
  ThreadPriority,
  ThreadGroup,
  ThreadGroupInput,
  ThreadConstitution,
  GovernanceRoleId,
  GovernanceMergeAuthorizeResult,
  GovernanceMergeExecuteResult,
  ThreadHierarchyRole,
  ThreadSettlePolicy,
  ThreadId,
  RunId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  clampedPositiveInt,
  ThreadMetadataMcpAction,
  ThreadMetadataMcpUpdateInput,
  ThreadMetadataMcpUpdateResult,
} from "@deva/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as PriorityQuotaService from "../../../orchestration-v2/PriorityQuotaService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadConstitutionService from "../../../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadGovernanceService from "../../../orchestration-v2/ThreadGovernanceService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadMetadataMcpService from "../../ThreadMetadataMcpService.ts";

const ThreadOrganizeTool = Tool.make("deva_thread_organize", {
  description:
    "Pin, group-pin, snooze, settle, archive, mark unread, retitle, set organizational hierarchy, or set thread, group or subgroup priority (null clears). Omit `threadId` for this thread, `snoozedUntil` to never wake. rename needs `title`; regenerate_title takes none. Settling this thread applies at turn end. A failed turn or queued message leaves it active. `pin_in_group`/`unpin_in_group` anchor a grouped thread at the top of its group or sub-group. With `set_hierarchy`, pass `parentThreadId` (null detaches) and/or `hierarchyRole` (null clears). Agents cannot settle `immune` threads (Owner default).",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals([
      "pin",
      "unpin",
      "pin_in_group",
      "unpin_in_group",
      "snooze",
      "unsnooze",
      "settle",
      "unsettle",
      "archive",
      "unarchive",
      "mark_unread",
      ...ThreadMetadataMcpAction.literals,
      "set_hierarchy",
      "set_settle_policy",
      "priority",
      "group_priority",
      "subgroup_priority",
    ]),
    snoozedUntil: Schema.optional(IsoDateTime),
    title: ThreadMetadataMcpUpdateInput.fields.title,
    clientRequestId: ThreadMetadataMcpUpdateInput.fields.clientRequestId,
    parentThreadId: Schema.optional(Schema.NullOr(ThreadId)).annotateKey({
      advertiseNull: true,
    }),
    hierarchyRole: Schema.optional(Schema.NullOr(ThreadHierarchyRole)).annotateKey({
      advertiseNull: true,
    }),
    settlePolicy: Schema.optional(ThreadSettlePolicy),
    priority: Schema.optional(Schema.NullOr(ThreadPriority)),
  }),
  // The richest member goes first: a union encodes with the first member that fits.
  success: Schema.Union([
    ThreadMetadataMcpUpdateResult,
    OrchestrationV2DispatchCommandResult,
    Schema.Struct({ updated: Schema.Literal(true) }),
    Schema.Struct({ settlesWhenTurnEnds: Schema.Literal(true) }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    PriorityQuotaService.PriorityQuotaService,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
    ThreadMetadataMcpService.ThreadMetadataMcpService,
    ThreadConstitutionService.ThreadConstitutionService,
  ],
})
  .annotate(Tool.Title, "Organize a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const commandTool = {
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
};
// Its own tool, so a machine with Thread groups off advertises nothing about groups.
const ThreadGroupTool = Tool.make("deva_thread_group", {
  ...commandTool,
  description:
    'Move `threadId` (default self) or `threadIds` directly into `group`, or ungroup. Each move is atomic. Reuse id and name from `deva_thread_list` across projects and machines. Nest via `nestUnderCurrentGroup` or `parentGroupId` (depth 3, null detaches). For a new group, set `icon` {kind: "lucide", name, color}: the Lucide name that best fits the work (any name on lucide.dev, such as credit-card, flask-conical or rocket) and a color other groups do not use. Apply edits to every member. To organize loose threads, list with `allProjects` and group only threads that have no group.',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals(["group", "ungroup"]),
    threadIds: Schema.optional(
      Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
    ),
    group: Schema.optional(ThreadGroupInput),
  }),
  success: Schema.Struct({
    sequence: NonNegativeInt,
    updatedThreadIds: Schema.optional(Schema.Array(ThreadId)),
    group: Schema.optional(Schema.NullOr(ThreadGroup)),
  }),
})
  .annotate(Tool.Title, "Group a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileThreadGroupsOff);

const queueEntry = Schema.Struct({
  queuedRunId: RunId,
  text: Schema.String,
  truncated: Schema.Boolean,
});
const QUEUE_READ_ACTIONS = ["list", "read"] as const;
const QueueTool = Tool.make("deva_queue", {
  ...commandTool,
  description:
    "Manage a thread's queued messages. Omit `threadId` for this thread. list: send order, paged by `cursor` and `limit`. read: up to 16,000 chars of one. edit: replace its `text`; attachments stay. cancel. reorder: before `beforeRunId` (null: end). promote_to_steer: steer active `targetRunId` with it now. Writes fail after it leaves the queue.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...QUEUE_READ_ACTIONS,
      "edit",
      "cancel",
      "reorder",
      "promote_to_steer",
    ]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    queuedRunId: Schema.optional(RunId),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(100000))),
    beforeRunId: Schema.optional(Schema.NullOr(RunId)).annotateKey({ advertiseNull: true }),
    targetRunId: Schema.optional(RunId),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(clampedPositiveInt(100)),
  }),
  success: Schema.Union([
    Schema.Struct({ items: Schema.Array(queueEntry), nextCursor: Schema.NullOr(NonNegativeInt) }),
    queueEntry,
    OrchestrationV2DispatchCommandResult,
  ]),
}).annotate(Tool.Destructive, true);

const question = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
      preview: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  minSelections: Schema.optional(PositiveInt),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  initialAnswer: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
const PendingRequestTool = Tool.make("deva_pending_request", {
  ...commandTool,
  description:
    "Pending user questions in a thread. Omit `threadId` for this thread. list: their ids; approvals are not listed. read: one by `requestId`. respond: answer one with `answers`; this cannot approve a permission request.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "respond"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    requestId: Schema.optional(RuntimeRequestId),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  success: Schema.Union([
    Schema.Struct({ requestIds: Schema.Array(RuntimeRequestId) }),
    Schema.Struct({ requestId: RuntimeRequestId, questions: Schema.Array(question) }),
    OrchestrationV2DispatchCommandResult,
  ]),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const threadConfiguration = Schema.Struct({
  threadId: ThreadId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
const ThreadConfigureTool = Tool.make("deva_thread_configure", {
  ...commandTool,
  description:
    "Read a thread's provider, model, and modes, or set its provider, model, and options with `modelSelection`. Omit `threadId` for this thread. Permission modes stay. Values from `orchestrator_capabilities`.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
  }),
  success: Schema.Union([threadConfiguration, OrchestrationV2DispatchCommandResult]),
  dependencies: [...commandTool.dependencies, ProviderRegistry.ProviderRegistry],
}).annotate(Tool.Destructive, true);

const ThreadTransferTool = Tool.make("deva_thread_transfer", {
  ...commandTool,
  description:
    "Move context between threads. Omit `threadId` for this thread. fork: copy it from `sourcePoint` (default latest stable run) into a new thread with the same setup; no turn runs yet. merge_back: merge it from `sourcePoint` into a related `targetThreadId` in the same project. status: its context transfers.",
  parameters: Schema.Struct({
    action: Schema.Literals(["fork", "merge_back", "status"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    sourcePoint: Schema.optional(OrchestrationV2ThreadForkSourcePoint),
    targetThreadId: Schema.optional(ThreadId),
    title: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({ sequence: NonNegativeInt, targetThreadId: ThreadId }),
    Schema.Struct({
      transfers: Schema.Array(
        Schema.Struct({
          id: OrchestrationV2ContextTransfer.fields.id,
          sourceThreadId: OrchestrationV2ContextTransfer.fields.sourceThreadId,
          targetThreadId: OrchestrationV2ContextTransfer.fields.targetThreadId,
          status: OrchestrationV2ContextTransfer.fields.status,
        }),
      ),
    }),
  ]),
}).annotate(Tool.Destructive, true);

const ThreadSearchTool = Tool.make("deva_thread_search", {
  ...commandTool,
  description:
    "Search active threads by title, branch, PR, project, then message text. Skips subagent threads. `projectId`: one project, else yours, else all outside a thread. Not exhaustive.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...OrchestrationSearchThreadsInput.fields,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    currentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
    matches: Schema.Array(
      Schema.Struct({
        threadId: OrchestrationThreadSearchMatch.fields.threadId,
        projectId: OrchestrationThreadSearchMatch.fields.projectId,
        title: Schema.String,
        link: Schema.optional(Schema.String),
        source: Schema.Literals(["title", "user", "assistant"]),
        snippet: Schema.optional(OrchestrationThreadSearchMatch.fields.snippet),
        messageCreatedAt: Schema.optional(OrchestrationThreadSearchMatch.fields.messageCreatedAt),
      }),
    ),
  }),
  dependencies: [...commandTool.dependencies, ThreadSearch.ThreadSearch],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const SubmitOutputTool = Tool.make("deva_submit_output", {
  ...commandTool,
  description:
    "Return this turn's result as data, when the message asked for one. `json`: JSON text matching the schema it gave. A rejection says what did not fit; fix it and call again.",
  // Stored on the run, which every client of the thread holds.
  parameters: Schema.Struct({ json: Schema.String.check(Schema.isMaxLength(200000)) }),
  success: Schema.Struct({ runId: RunId }),
})
  // It writes only the caller's own run, so a read-only or plan-mode agent can still answer.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ThreadConstitutionReadTool = Tool.make("deva_thread_constitution_read", {
  ...commandTool,
  description:
    "Read role, prompt snapshot, THREAD.md and the rendered prompt byte budget. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
  }),
  success: Schema.Struct({
    constitution: ThreadConstitution,
    renderedText: Schema.String,
    byteLength: NonNegativeInt,
    truncated: Schema.Boolean,
    overSoftLimit: Schema.Boolean,
  }),
  dependencies: [...commandTool.dependencies, ThreadConstitutionService.ThreadConstitutionService],
})
  .annotate(Tool.Title, "Read thread constitution")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ThreadConstitutionUpdateTool = Tool.make("deva_thread_constitution_update", {
  ...commandTool,
  description:
    "Update a thread's role, role prompt snapshot, or THREAD.md document. Omit `threadId` for this thread. Pass `expectedRevision` for optimistic locking. Changes take effect on the next turn.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    threadRole: Schema.optional(GovernanceRoleId),
    promptSnapshot: Schema.optional(Schema.String),
    threadDoc: Schema.optional(Schema.String),
    expectedRevision: Schema.optional(NonNegativeInt),
  }),
  success: Schema.Struct({
    constitution: ThreadConstitution,
    byteLength: NonNegativeInt,
    truncated: Schema.Boolean,
    overSoftLimit: Schema.Boolean,
    /** Only for a helper: nothing is saved, and `constitution` is the present one. */
    proposal: Schema.optionalKey(Schema.String),
  }),
  dependencies: [
    ...commandTool.dependencies,
    ThreadConstitutionService.ThreadConstitutionService,
    CoordinatorQueueService.CoordinatorQueueService,
  ],
})
  .annotate(Tool.Title, "Update thread constitution")
  .annotate(Tool.Destructive, true);

const governanceTool = {
  ...commandTool,
  dependencies: [...commandTool.dependencies, ThreadGovernanceService.ThreadGovernanceService],
};

const GovernanceMergeAuthorizeTool = Tool.make("deva_governance_merge_authorize", {
  ...governanceTool,
  description:
    "Check Merge rules for a pull request at headSha. The server reads the base branch itself. A main merge runs all merge checks. An Orch merge may open an approval for Stakeholder Owners.",
  parameters: Schema.Struct({
    prUrl: TrimmedNonEmptyString,
    headSha: TrimmedNonEmptyString,
  }),
  success: GovernanceMergeAuthorizeResult,
})
  .annotate(Tool.Title, "Check merge rules")
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const GovernanceMergeExecuteTool = Tool.make("deva_governance_merge_execute", {
  ...governanceTool,
  description:
    "Merge a PR pinned to `headSha` under Merge rules. Pass `approvalId` once Stakeholder Owners approve. Pass `requestApprovalReason` only when checks cannot run at all (for example no CI minutes), never for a fixable failure. Deva Code opens Needs You cards itself. Add none.",
  parameters: Schema.Struct({
    prUrl: TrimmedNonEmptyString,
    headSha: TrimmedNonEmptyString,
    approvalId: Schema.optional(TrimmedNonEmptyString),
    requestApprovalReason: Schema.optional(TrimmedNonEmptyString),
  }),
  success: GovernanceMergeExecuteResult,
})
  .annotate(Tool.Title, "Merge through merge rules")
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ThreadToolkit = Toolkit.make(
  ThreadSearchTool,
  ThreadConfigureTool,
  ThreadTransferTool,
  ThreadOrganizeTool,
  ThreadGroupTool,
  ThreadConstitutionReadTool,
  ThreadConstitutionUpdateTool,
  GovernanceMergeAuthorizeTool,
  GovernanceMergeExecuteTool,
  PendingRequestTool,
  QueueTool,
  SubmitOutputTool,
);
