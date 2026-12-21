import {
  DecisionEngineStatusResult,
  DecisionRouteAnswer,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as DecisionEngineService from "../../../decision/DecisionEngineService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const RouteTool = Tool.make("deva_route", {
  description:
    "Evaluate a prompt for thread, role and template in the calling thread's project, or check routing status. Sends no message.",
  parameters: Schema.Struct({
    action: Schema.Literals(["evaluate", "status"]),
    prompt: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: Schema.Union([DecisionRouteAnswer, DecisionEngineStatusResult]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    DecisionEngineService.DecisionEngineService,
    ThreadManagement.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Thread routing")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const RoutingToolkit = Toolkit.make(RouteTool);
