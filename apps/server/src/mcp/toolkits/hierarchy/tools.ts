import {
  HierarchyBroadcastDelivery,
  HierarchyBroadcastScope,
  HierarchyBroadcastId,
  HierarchyBroadcastPreviewResult,
  HierarchyBroadcastSendResult,
  HierarchyPolicy,
  NonNegativeInt,
  OrchestratorMcpFailure,
  HierarchyBroadcastSendInput,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { HierarchyBroadcastService } from "../../../orchestration-v2/HierarchyBroadcastService.ts";
import { HierarchyPolicyService } from "../../../orchestration-v2/HierarchyPolicyService.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const Parameters = Schema.Struct({
  action: Schema.Literals(["preview", "send", "policy_get", "policy_set", "policy_clear"]),
  scope: Schema.optionalKey(HierarchyBroadcastScope),
  delivery: Schema.optionalKey(HierarchyBroadcastDelivery),
  includeSettled: Schema.optionalKey(Schema.Boolean),
  broadcastId: Schema.optionalKey(HierarchyBroadcastId),
  text: Schema.optionalKey(HierarchyBroadcastSendInput.fields.text),
  expectedRevision: Schema.optionalKey(NonNegativeInt),
}).annotate({ parseOptions: { onExcessProperty: "error" } });
const broadcast = Tool.make("deva_hierarchy_broadcast", {
  description:
    "Preview or send a directive to this thread's descendants with scope and delivery. Send needs text and a unique broadcastId reused on retry. Get, set or clear inherited policy without waking threads (writes need expectedRevision, initially 0, and set needs text up to 600 UTF-8 bytes).",
  parameters: Parameters,
  success: Schema.Union([
    HierarchyBroadcastPreviewResult,
    HierarchyBroadcastSendResult,
    Schema.Struct({
      policy: Schema.NullOr(HierarchyPolicy),
      revision: Schema.optional(NonNegativeInt),
    }),
    Schema.Struct({ cleared: Schema.Boolean }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService,
    HierarchyBroadcastService,
    HierarchyPolicyService,
  ],
})
  .annotate(Tool.Title, "Hierarchy directives")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);
export const HierarchyToolkit = Toolkit.make(broadcast);
