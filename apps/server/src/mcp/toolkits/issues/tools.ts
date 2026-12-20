import {
  IssueOperationError,
  IssueTrackerKind,
  IssueUnavailableError,
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  ThreadIssueLinkSource,
  TrimmedNonEmptyString,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as IssueService from "../../../issue/IssueService.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  ThreadManagementService.ThreadManagementService,
  Orchestrator.OrchestratorV2,
  ProjectService.ProjectService,
  IssueService.IssueService,
  ThreadIssueService.ThreadIssueService,
];

/**
 * Either the issue's URL, or its key within a project's tracker. A key alone is read through the
 * project named, or the caller's own thread's project; a URL is read through whichever project
 * here is a checkout of that repository, read-only when none is.
 */
export const IssueTargetInput = Schema.Struct({
  url: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "The issue's web URL. Preferred when you have it.",
    }),
  ),
  key: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "The issue's key in the project's tracker, such as its number.",
    }),
  ),
  projectId: Schema.optional(
    ProjectId.annotate({
      description: "Project whose tracker holds key. Defaults to this thread's project.",
    }),
  ),
});
export type IssueTargetInput = typeof IssueTargetInput.Type;

const ThreadTargetInput = Schema.Struct({
  threadId: Schema.optional(
    ThreadId.annotate({ description: "Thread to act on. Omit for this thread." }),
  ),
});

export class IssueTargetIncompleteError extends Schema.TaggedError<IssueTargetIncompleteError>()(
  "IssueTargetIncompleteError",
  {},
) {
  override get message(): string {
    return "Pass either url, or key (with projectId when not running inside a Deva thread).";
  }
}

export class IssueProjectRequiredError extends Schema.TaggedError<IssueProjectRequiredError>()(
  "IssueProjectRequiredError",
  {},
) {
  override get message(): string {
    return "Pass projectId: this MCP client is not running inside a Deva thread.";
  }
}

export class IssueThreadRequiredError extends Schema.TaggedError<IssueThreadRequiredError>()(
  "IssueThreadRequiredError",
  {},
) {
  override get message(): string {
    return "Pass threadId: this MCP client is not running inside a Deva thread.";
  }
}

export class IssueThreadNotFoundError extends Schema.TaggedError<IssueThreadNotFoundError>()(
  "IssueThreadNotFoundError",
  { threadId: Schema.String },
) {
  override get message(): string {
    return `Thread ${this.threadId} was not found.`;
  }
}

export class IssueProjectNotFoundError extends Schema.TaggedError<IssueProjectNotFoundError>()(
  "IssueProjectNotFoundError",
  { projectId: Schema.String },
) {
  override get message(): string {
    return `Project ${this.projectId} was not found or has no issue tracker.`;
  }
}

export class IssueLinkFailedError extends Schema.TaggedError<IssueLinkFailedError>()(
  "IssueLinkFailedError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not change the issue link.";
  }
}

export const IssueToolError = Schema.Union([
  OrchestratorMcpFailure,
  McpCapabilityUnavailableError,
  IssueUnavailableError,
  IssueOperationError,
  IssueTargetIncompleteError,
  IssueProjectRequiredError,
  IssueThreadRequiredError,
  IssueThreadNotFoundError,
  IssueProjectNotFoundError,
  IssueLinkFailedError,
]);
export type IssueToolError = typeof IssueToolError.Type;

/** How a tool names an issue back: enough to pass to any other issue tool. */
const IssueKeyIdentity = {
  projectId: ProjectId,
  tracker: IssueTrackerKind,
  host: Schema.String,
  scope: Schema.String,
  key: Schema.String,
};
const IssueIdentity = { ...IssueKeyIdentity, url: Schema.String };
/** A write named by key alone never read the issue, so it has no URL to hand back. */
const IssueIdentityAfterWrite = { ...IssueKeyIdentity, url: Schema.optional(Schema.String) };

export const ThreadIssueEntry = Schema.Struct({
  ...IssueIdentity,
  source: ThreadIssueLinkSource,
  /** As the tracker named the issue when it was linked; the tracker has its current state. */
  displayKey: Schema.String,
  title: Schema.String,
});
export type ThreadIssueEntry = typeof ThreadIssueEntry.Type;

export const LinkIssueResult = Schema.Struct({
  ...IssueIdentity,
  alreadyLinked: Schema.Boolean.annotate({
    description: "True when the issue was linked to this thread before the call.",
  }),
});
export type LinkIssueResult = typeof LinkIssueResult.Type;

export const UnlinkIssueResult = Schema.Struct({
  ...IssueIdentityAfterWrite,
  wasLinked: Schema.Boolean.annotate({
    description: "False when the issue was not linked to this thread to begin with.",
  }),
});
export type UnlinkIssueResult = typeof UnlinkIssueResult.Type;

export const ListThreadIssuesResult = Schema.Struct({
  issues: Schema.Array(ThreadIssueEntry),
});
export type ListThreadIssuesResult = typeof ListThreadIssuesResult.Type;

const LinkIssueTool = Tool.make("link_issue", {
  description:
    "Link an issue to a thread so Deva Code shows it beside the thread. Link every issue you work on or file.",
  parameters: Schema.Struct({ ...IssueTargetInput.fields, ...ThreadTargetInput.fields }),
  success: LinkIssueResult,
  failure: IssueToolError,
  dependencies,
})
  .annotate(Tool.Title, "Link issue to thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const UnlinkIssueTool = Tool.make("unlink_issue", {
  description: "Remove an issue link from a thread. The issue itself is not changed.",
  parameters: Schema.Struct({ ...IssueTargetInput.fields, ...ThreadTargetInput.fields }),
  success: UnlinkIssueResult,
  failure: IssueToolError,
  dependencies,
})
  .annotate(Tool.Title, "Unlink issue from thread")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

const ListThreadIssuesTool = Tool.make("list_thread_issues", {
  description: "List the issues linked to a thread.",
  parameters: ThreadTargetInput,
  success: ListThreadIssuesResult,
  failure: IssueToolError,
  dependencies,
})
  .annotate(Tool.Title, "List thread issues")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false);

export const IssuesToolkit = Toolkit.make(LinkIssueTool, UnlinkIssueTool, ListThreadIssuesTool);
