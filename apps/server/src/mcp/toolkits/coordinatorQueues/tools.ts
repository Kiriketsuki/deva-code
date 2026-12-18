import {
  CoordinatorDecisionActor,
  CoordinatorDecisionId,
  CoordinatorDecisionItem,
  CoordinatorDecisionStatus,
  CoordinatorNeedsYouCategory,
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  CoordinatorNeedsYouOption,
  CoordinatorNeedsYouPriority,
  CoordinatorNeedsYouStatus,
  CoordinatorVisualDiffArtifact,
  CoordinatorWaitId,
  CoordinatorWaitItem,
  CoordinatorWaitKind,
  CoordinatorWaitStatus,
  OrchestratorMcpFailure,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "@deva/contracts";
import { HTML_RENDER_MAX_TITLE_LENGTH } from "@deva/shared/htmlRender";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const sharedRead = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    CoordinatorQueueService.CoordinatorQueueService,
  ],
};

const sharedWrite = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    CoordinatorQueueService.CoordinatorQueueService,
  ],
};

const sharedVisualWrite = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    CoordinatorQueueService.CoordinatorQueueService,
    HtmlRender.HtmlRender,
    FileSystem.FileSystem,
    Path.Path,
    ServerConfig.ServerConfig,
  ],
};

const VisualHtmlInput = Schema.Struct({
  kind: Schema.Literal("html"),
  attachmentId: Schema.optionalKey(TrimmedNonEmptyString),
  html: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512_000))),
  path: Schema.optionalKey(TrimmedNonEmptyString),
  title: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(HTML_RENDER_MAX_TITLE_LENGTH)),
  ),
  height: Schema.optionalKey(Schema.Int),
});

const VisualImageInput = Schema.Struct({
  kind: Schema.Literal("image"),
  attachmentId: Schema.optionalKey(TrimmedNonEmptyString),
  path: Schema.optionalKey(TrimmedNonEmptyString),
  mimeType: Schema.optionalKey(TrimmedNonEmptyString),
  caption: Schema.optionalKey(Schema.String),
  alt: Schema.optionalKey(Schema.String),
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
});

export const CoordinatorVisualArtifactInput = Schema.Union([
  VisualHtmlInput,
  VisualImageInput,
  CoordinatorVisualDiffArtifact,
]);
export type CoordinatorVisualArtifactInput = typeof CoordinatorVisualArtifactInput.Type;

const WaitAddTool = Tool.make("deva_wait_add", {
  ...sharedWrite,
  description:
    "Add a structured wait to the coordinator queue (thread, pr, external, or event). Deduplicates open waits by (threadId, kind, targetKey).",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    label: TrimmedNonEmptyString,
    kind: CoordinatorWaitKind,
    targetKey: TrimmedNonEmptyString,
    targetThreadId: Schema.optionalKey(ThreadId),
    targetUrl: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
    wakeOnResolve: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ wait: CoordinatorWaitItem }),
})
  .annotate(Tool.Title, "Add coordinator wait")
  .annotate(Tool.Destructive, false);

const WaitResolveTool = Tool.make("deva_wait_resolve", {
  ...sharedWrite,
  description:
    "Resolve or cancel an open wait in the coordinator queue, optionally waking its owning thread.",
  parameters: Schema.Struct({
    id: CoordinatorWaitId,
    status: Schema.optionalKey(Schema.Literals(["resolved", "cancelled"])),
    resolutionSummary: Schema.optionalKey(Schema.String),
    wakeOwner: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ wait: CoordinatorWaitItem }),
})
  .annotate(Tool.Title, "Resolve coordinator wait")
  .annotate(Tool.Destructive, false);

const WaitListTool = Tool.make("deva_wait_list", {
  ...sharedRead,
  description: "List waits in the coordinator queue, optionally filtered by threadId or status.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    status: Schema.optionalKey(CoordinatorWaitStatus),
  }),
  success: Schema.Struct({ waits: Schema.Array(CoordinatorWaitItem) }),
})
  .annotate(Tool.Title, "List coordinator waits")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const NeedsYouAddTool = Tool.make("deva_needs_you_add", {
  ...sharedVisualWrite,
  description:
    'Add an item to the coordinator queue that needs a human decision. visualArtifact (html or image) is required for category "ui", recommended for "architecture" comparisons, and optional for simple questions.',
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    title: TrimmedNonEmptyString,
    summary: Schema.String,
    category: CoordinatorNeedsYouCategory,
    priority: Schema.optionalKey(CoordinatorNeedsYouPriority),
    options: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouOption)),
    allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
    defaultTaken: Schema.optionalKey(Schema.String),
    visualArtifact: Schema.optionalKey(CoordinatorVisualArtifactInput),
  }),
  success: Schema.Struct({ item: CoordinatorNeedsYouItem }),
})
  .annotate(Tool.Title, "Add needs-you item")
  .annotate(Tool.Destructive, false);

const NeedsYouResolveTool = Tool.make("deva_needs_you_resolve", {
  ...sharedWrite,
  description:
    'Resolve (with optionId/chosenOptionId and/or humanNote) or dismiss (status "dismissed") an open needs-you item in the coordinator queue.',
  parameters: Schema.Struct({
    id: CoordinatorNeedsYouId,
    status: Schema.optionalKey(Schema.Literals(["resolved", "dismissed"])),
    optionId: Schema.optionalKey(TrimmedNonEmptyString),
    chosenOptionId: Schema.optionalKey(TrimmedNonEmptyString),
    humanNote: Schema.optionalKey(Schema.String),
    steerThread: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({
    item: CoordinatorNeedsYouItem,
    decision: Schema.optionalKey(CoordinatorDecisionItem),
  }),
})
  .annotate(Tool.Title, "Resolve needs-you item")
  .annotate(Tool.Destructive, false);

const NeedsYouListTool = Tool.make("deva_needs_you_list", {
  ...sharedRead,
  description:
    "List needs-you items in the coordinator queue, optionally filtered by threadId, status, or category.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    status: Schema.optionalKey(CoordinatorNeedsYouStatus),
    category: Schema.optionalKey(CoordinatorNeedsYouCategory),
  }),
  success: Schema.Struct({ items: Schema.Array(CoordinatorNeedsYouItem) }),
})
  .annotate(Tool.Title, "List needs-you items")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const DecisionRecordTool = Tool.make("deva_decision_record", {
  ...sharedVisualWrite,
  description:
    "Record a decision in the coordinator queue (optionally with a visualArtifact) for user visibility and override.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    actor: Schema.optionalKey(CoordinatorDecisionActor),
    category: Schema.optionalKey(CoordinatorNeedsYouCategory),
    title: TrimmedNonEmptyString,
    chosenOption: TrimmedNonEmptyString,
    rationale: Schema.String,
    alternatives: Schema.optionalKey(Schema.Array(Schema.String)),
    reversible: Schema.optionalKey(Schema.Boolean),
    visualArtifact: Schema.optionalKey(CoordinatorVisualArtifactInput),
  }),
  success: Schema.Struct({ decision: CoordinatorDecisionItem }),
})
  .annotate(Tool.Title, "Record coordinator decision")
  .annotate(Tool.Destructive, false);

const DecisionOverrideTool = Tool.make("deva_decision_override", {
  ...sharedWrite,
  description:
    "Override a recorded decision in the coordinator queue with optimistic version checking and optional thread steering.",
  parameters: Schema.Struct({
    id: CoordinatorDecisionId,
    expectedVersion: Schema.optionalKey(PositiveInt),
    overrideChoice: TrimmedNonEmptyString,
    overrideNote: Schema.optionalKey(Schema.String),
    steerThread: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Struct({ decision: CoordinatorDecisionItem }),
})
  .annotate(Tool.Title, "Override coordinator decision")
  .annotate(Tool.Destructive, false);

const DecisionListTool = Tool.make("deva_decision_list", {
  ...sharedRead,
  description:
    "List recorded decisions in the coordinator queue, optionally filtered by threadId, status, or category.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    status: Schema.optionalKey(CoordinatorDecisionStatus),
    category: Schema.optionalKey(CoordinatorNeedsYouCategory),
  }),
  success: Schema.Struct({ decisions: Schema.Array(CoordinatorDecisionItem) }),
})
  .annotate(Tool.Title, "List coordinator decisions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

export const CoordinatorQueuesToolkit = Toolkit.make(
  WaitAddTool,
  WaitResolveTool,
  WaitListTool,
  NeedsYouAddTool,
  NeedsYouResolveTool,
  NeedsYouListTool,
  DecisionRecordTool,
  DecisionOverrideTool,
  DecisionListTool,
);
