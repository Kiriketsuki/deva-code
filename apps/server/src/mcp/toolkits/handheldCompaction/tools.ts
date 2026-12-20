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

export const COMPACTION_READ_ACTIONS = ["status"] as const;
const COMPACTION_ACTIONS = [
  ...COMPACTION_READ_ACTIONS,
  "start",
  "mutate",
  "confirm",
  "cancel",
] as const;

const CompactionTool = Tool.make("deva_compaction", {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HandheldCompactionMcpService.HandheldCompactionMcpService,
  ],
  description:
    "Handheld compaction of a thread's context. Omit `threadId` for this thread. status: the active pause and its handoff checklist. start: pause and draft the checklist; `triggerReason`. mutate: edit the checklist, sections, or notes with `mutation`; `pauseId`, `expectedUpdatedAt`. confirm: reseed a fresh context from the checklist; `followUpPrompt`. cancel: end the pause; `resumeQueuedRuns`.",
  parameters: Schema.Struct({
    action: Schema.Literals(COMPACTION_ACTIONS),
    threadId: Schema.optionalKey(ThreadId),
    triggerReason: Schema.optionalKey(HandheldCompactionTriggerReason),
    pauseId: Schema.optionalKey(HandheldCompactionId),
    expectedUpdatedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
    mutation: Schema.optionalKey(HandheldCompactionMutation),
    followUpPrompt: Schema.optionalKey(
      Schema.String.check(Schema.isMaxLength(HANDHELD_COMPACTION_MAX_USER_NOTES_CHARS)),
    ),
    resumeQueuedRuns: Schema.optionalKey(Schema.Boolean),
  }),
  success: Schema.Union([
    Schema.Struct({ session: Schema.NullOr(HandheldCompactionSession) }),
    HandheldCompactionCancelResult,
  ]),
})
  .annotate(Tool.Title, "Handheld compaction")
  .annotate(Tool.Destructive, false);

export const HandheldCompactionToolkit = Toolkit.make(CompactionTool);
