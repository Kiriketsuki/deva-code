import {
  HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS,
  HandheldCompactionCancelResult,
  HandheldCompactionId,
  HandheldCompactionMutation,
  HandheldCompactionSession,
  HandheldCompactionTriggerReason,
  OrchestratorMcpFailure,
  ThreadId,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as HandheldCompactionMcpService from "../../HandheldCompactionMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HandheldCompactionMcpService.HandheldCompactionMcpService,
  ],
};

const CompactionStatusTool = Tool.make("deva_compaction_status", {
  ...shared,
  description:
    "Read the active handheld compaction pause and handoff checklist for a thread. Omit threadId for the current thread.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
  }),
  success: Schema.Struct({
    session: Schema.NullOr(HandheldCompactionSession),
  }),
})
  .annotate(Tool.Title, "Get handheld compaction status")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true);

const CompactionStartTool = Tool.make("deva_compaction_start", {
  ...shared,
  description:
    "Pause a thread for handheld compaction and extract a draft handoff checklist without clearing context yet.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    triggerReason: Schema.optionalKey(HandheldCompactionTriggerReason),
  }),
  success: Schema.Struct({
    session: HandheldCompactionSession,
  }),
})
  .annotate(Tool.Title, "Start handheld compaction")
  .annotate(Tool.Destructive, false);

const CompactionMutateTool = Tool.make("deva_compaction_mutate", {
  ...shared,
  description:
    "Edit the curated handoff checklist, reseed sections, or user notes on a paused handheld compaction session.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    pauseId: Schema.optionalKey(HandheldCompactionId),
    expectedUpdatedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
    mutation: HandheldCompactionMutation,
  }),
  success: Schema.Struct({
    session: HandheldCompactionSession,
  }),
})
  .annotate(Tool.Title, "Update handheld compaction checklist")
  .annotate(Tool.Destructive, false);

const CompactionConfirmTool = Tool.make("deva_compaction_confirm", {
  ...shared,
  description:
    "Confirm the curated handoff checklist and start a fresh-context reseed run on the thread.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    pauseId: Schema.optionalKey(HandheldCompactionId),
    followUpPrompt: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
    ),
  }),
  success: Schema.Struct({
    session: HandheldCompactionSession,
  }),
})
  .annotate(Tool.Title, "Confirm handheld compaction reseed")
  .annotate(Tool.Destructive, false);

const CompactionCancelTool = Tool.make("deva_compaction_cancel", {
  ...shared,
  description:
    "Cancel an active handheld compaction pause without compacting and optionally resume held queued runs.",
  parameters: Schema.Struct({
    threadId: Schema.optionalKey(ThreadId),
    pauseId: Schema.optionalKey(HandheldCompactionId),
    resumeQueuedRuns: Schema.optionalKey(Schema.Boolean),
  }),
  success: HandheldCompactionCancelResult,
})
  .annotate(Tool.Title, "Cancel handheld compaction")
  .annotate(Tool.Destructive, false);

export const HandheldCompactionToolkit = Toolkit.make(
  CompactionStatusTool,
  CompactionStartTool,
  CompactionMutateTool,
  CompactionConfirmTool,
  CompactionCancelTool,
);
