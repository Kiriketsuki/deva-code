import {
  CoordinatorCardLink,
  CoordinatorDecisionId,
  CoordinatorDecisionItem,
  CoordinatorDecisionStatus,
  CoordinatorNeedsYouCategory,
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  CoordinatorNeedsYouOption,
  CoordinatorNeedsYouQuestion,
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

const sharedQueue = {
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

const image = Schema.optionalKey(TrimmedNonEmptyString);
const OptionsInput = Schema.Array(
  Schema.Struct({ ...CoordinatorNeedsYouOption.fields, image }),
).annotate({ identifier: "Options" });
export type OptionInput = (typeof OptionsInput.Type)[number];
const QuestionInput = Schema.Struct({
  ...CoordinatorNeedsYouQuestion.fields,
  options: OptionsInput,
  image,
});

export const CoordinatorVisualArtifactInput = Schema.Union([
  VisualHtmlInput,
  VisualImageInput,
  CoordinatorVisualDiffArtifact,
]);
export type CoordinatorVisualArtifactInput = typeof CoordinatorVisualArtifactInput.Type;

const WaitTool = Tool.make("deva_wait", {
  ...sharedQueue,
  description:
    "Omit `threadId` for this thread. Add label, kind, targetKey. thread ends on drain, pr on merge/close (owner/name#12 or URL). Resolve event/external manually by id. wakeOnResolve defaults on.",
  parameters: Schema.Struct({
    action: Schema.Literals(["add", "resolve", "list"]),
    threadId: Schema.optionalKey(ThreadId),
    id: Schema.optionalKey(CoordinatorWaitId),
    label: Schema.optionalKey(TrimmedNonEmptyString),
    kind: Schema.optionalKey(CoordinatorWaitKind),
    targetKey: Schema.optionalKey(TrimmedNonEmptyString),
    targetThreadId: Schema.optionalKey(ThreadId),
    targetUrl: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
    wakeOnResolve: Schema.optionalKey(Schema.Boolean),
    status: Schema.optionalKey(CoordinatorWaitStatus),
    resolutionSummary: Schema.optionalKey(Schema.String),
    wakeOwner: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Union([
    Schema.Struct({ wait: CoordinatorWaitItem }),
    Schema.Struct({ waits: Schema.Array(CoordinatorWaitItem) }),
  ]),
})
  .annotate(Tool.Title, "Coordinator waits")
  .annotate(Tool.Destructive, false);

export const OPEN_QUESTION_GUIDANCE =
  "Question open. Keep working on unblocked tasks. Answers arrive as a human message. Never repeat open questions in chat.";

const NeedsYouTool = Tool.make("deva_needs_you", {
  ...sharedVisualWrite,
  description:
    "Prefer nonblocking questions over AskUserQuestion/ask_question. Secrets use request_secret. Add title, summary, category, options or 1-10 questions. Reuse dedupeKey to update. Attach each named picture. UI needs a question or option image (absolute path or attachmentId) or html/image visualArtifact. Up to 4 links: target HTTPS for pr/issue, relative path for file, id for thread. Add no card for a merge approval that the gate opened.",
  parameters: Schema.Struct({
    action: Schema.Literals(["add", "dismiss", "list"]),
    threadId: Schema.optionalKey(ThreadId),
    id: Schema.optionalKey(CoordinatorNeedsYouId),
    title: Schema.optionalKey(TrimmedNonEmptyString),
    summary: Schema.optionalKey(Schema.String),
    category: Schema.optionalKey(CoordinatorNeedsYouCategory),
    priority: Schema.optionalKey(CoordinatorNeedsYouPriority),
    options: Schema.optionalKey(OptionsInput),
    links: Schema.optionalKey(Schema.Array(CoordinatorCardLink)),
    questions: Schema.optionalKey(Schema.Array(QuestionInput)),
    dedupeKey: Schema.optionalKey(TrimmedNonEmptyString),
    allowCustomAnswer: Schema.optionalKey(Schema.Boolean),
    defaultTaken: Schema.optionalKey(Schema.String),
    visualArtifact: Schema.optionalKey(CoordinatorVisualArtifactInput),
    humanNote: Schema.optionalKey(Schema.String),
    status: Schema.optionalKey(CoordinatorNeedsYouStatus),
  }),
  success: Schema.Union([
    Schema.Struct({ item: CoordinatorNeedsYouItem, guidance: Schema.optionalKey(Schema.String) }),
    Schema.Struct({ items: Schema.Array(CoordinatorNeedsYouItem) }),
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({ id: CoordinatorNeedsYouId, title: Schema.String, revision: PositiveInt }),
      ),
    }),
  ]),
})
  .annotate(Tool.Title, "Needs-you items")
  .annotate(Tool.Destructive, false);

const DecisionTool = Tool.make("deva_decision", {
  ...sharedVisualWrite,
  description:
    "Omit `threadId` for this thread. Log title, chosenOption, rationale. Override with id, overrideChoice, `expectedVersion`.",
  parameters: Schema.Struct({
    action: Schema.Literals(["log", "override", "list"]),
    threadId: Schema.optionalKey(ThreadId),
    id: Schema.optionalKey(CoordinatorDecisionId),
    actor: Schema.optionalKey(Schema.Literal("agent")),
    category: Schema.optionalKey(CoordinatorNeedsYouCategory),
    title: Schema.optionalKey(TrimmedNonEmptyString),
    chosenOption: Schema.optionalKey(TrimmedNonEmptyString),
    rationale: Schema.optionalKey(Schema.String),
    alternatives: Schema.optionalKey(Schema.Array(Schema.String)),
    reversible: Schema.optionalKey(Schema.Boolean),
    visualArtifact: Schema.optionalKey(CoordinatorVisualArtifactInput),
    expectedVersion: Schema.optionalKey(PositiveInt),
    overrideChoice: Schema.optionalKey(TrimmedNonEmptyString),
    overrideNote: Schema.optionalKey(Schema.String),
    steerThread: Schema.optionalKey(Schema.Boolean),
    status: Schema.optionalKey(CoordinatorDecisionStatus),
  }),
  success: Schema.Union([
    Schema.Struct({ decision: CoordinatorDecisionItem }),
    Schema.Struct({ decisions: Schema.Array(CoordinatorDecisionItem) }),
  ]),
})
  .annotate(Tool.Title, "Coordinator decisions")
  .annotate(Tool.Destructive, false);

export const CoordinatorQueuesToolkit = Toolkit.make(WaitTool, NeedsYouTool, DecisionTool);
