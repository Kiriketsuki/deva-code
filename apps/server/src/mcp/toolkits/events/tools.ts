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

const EventSubscribeTool = Tool.make("deva_event_subscribe", {
  description:
    "Subscribe this thread to durable orchestration bus events (such as thread.settled, thread.blocked, thread.failed, thread.pr_opened, pr.checks_passed, pr.checks_failed, or wait.resolved). Matching events wake this thread across restarts.",
  parameters: Schema.Struct({
    eventTypes: Schema.Array(OrchestrationBusEventType)
      .check(Schema.isMinLength(1))
      .annotate({ description: "One or more orchestration bus event types to subscribe to." }),
    sourceThreadId: Schema.optional(ThreadId).annotate({
      description: "Optional source thread id filter.",
    }),
    sourceProjectId: Schema.optional(ProjectId).annotate({
      description: "Optional source project id filter.",
    }),
    oneShot: Schema.optional(Schema.Boolean).annotate({
      description: "When true, mark the subscription fired after its first matching event.",
    }),
    coalesceWindowMs: Schema.optional(NonNegativeInt).annotate({
      description: "Optional debounce window in milliseconds for coalescing burst events.",
    }),
    expiresAt: Schema.optional(IsoDateTime).annotate({
      description: "Optional ISO-8601 expiry timestamp for this subscription.",
    }),
  }),
  success: Schema.Struct({
    subscription: EventSubscriptionRecord,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestrationEventBus.OrchestrationEventBus,
  ],
})
  .annotate(Tool.Title, "Subscribe to orchestration events")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EventListTool = Tool.make("deva_event_list", {
  description: "List orchestration bus event subscriptions owned by this thread.",
  parameters: Schema.Struct({
    sourceThreadId: Schema.optional(ThreadId).annotate({
      description: "Optional filter by source thread id.",
    }),
    sourceProjectId: Schema.optional(ProjectId).annotate({
      description: "Optional filter by source project id.",
    }),
    status: Schema.optional(EventSubscriptionStatus).annotate({
      description: "Optional filter by subscription status (active, fired, cancelled, expired).",
    }),
  }),
  success: Schema.Struct({
    subscriptions: Schema.Array(EventSubscriptionRecord),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    OrchestrationEventBus.OrchestrationEventBus,
  ],
})
  .annotate(Tool.Title, "List event subscriptions")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EventUnsubscribeTool = Tool.make("deva_event_unsubscribe", {
  description: "Cancel an active orchestration bus event subscription owned by this thread.",
  parameters: Schema.Struct({
    subscriptionId: TrimmedNonEmptyString.annotate({
      description: "The subscription id returned by deva_event_subscribe or deva_event_list.",
    }),
  }),
  success: Schema.Struct({
    subscriptionId: TrimmedNonEmptyString,
    unsubscribed: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    OrchestrationEventBus.OrchestrationEventBus,
  ],
})
  .annotate(Tool.Title, "Unsubscribe from an event")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const EventToolkit = Toolkit.make(EventSubscribeTool, EventListTool, EventUnsubscribeTool);
