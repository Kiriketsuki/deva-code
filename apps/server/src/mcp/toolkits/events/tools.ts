import {
  EventSubscriptionRecord,
  EventSubscriptionStatus,
  IsoDateTime,
  NonNegativeInt,
  OrchestrationBusEventType,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@deva/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as OrchestrationEventBus from "../../../orchestration-v2/OrchestrationEventBus.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const EventsTool = Tool.make("deva_events", {
  description:
    "Durable orchestration bus subscriptions owned by this thread. Matching events (thread.settled, thread.blocked, thread.failed, thread.pr_opened, pr.checks_passed, pr.checks_failed, wait.resolved) wake this thread across restarts. subscribe: `eventTypes`, optional `sourceThreadId`, `sourceProjectId`, `oneShot`, `coalesceWindowMs`, `expiresAt`. list: filter by `sourceThreadId`, `sourceProjectId`, `status`. unsubscribe: `subscriptionId`.",
  parameters: Schema.Struct({
    action: Schema.Literals(["subscribe", "list", "unsubscribe"]),
    eventTypes: Schema.optionalKey(
      Schema.Array(OrchestrationBusEventType).check(Schema.isMinLength(1)),
    ),
    sourceThreadId: Schema.optionalKey(ThreadId),
    sourceProjectId: Schema.optionalKey(ProjectId),
    oneShot: Schema.optionalKey(Schema.Boolean),
    coalesceWindowMs: Schema.optionalKey(NonNegativeInt),
    expiresAt: Schema.optionalKey(IsoDateTime),
    status: Schema.optionalKey(EventSubscriptionStatus),
    subscriptionId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({ subscription: EventSubscriptionRecord }),
    Schema.Struct({ subscriptions: Schema.Array(EventSubscriptionRecord) }),
    Schema.Struct({ subscriptionId: TrimmedNonEmptyString, unsubscribed: Schema.Boolean }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestrationEventBus.OrchestrationEventBus,
  ],
})
  .annotate(Tool.Title, "Orchestration event subscriptions")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const EventToolkit = Toolkit.make(EventsTool);
