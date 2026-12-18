import * as Effect from "effect/Effect";

import * as OrchestrationEventBus from "../../../orchestration-v2/OrchestrationEventBus.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { EventToolkit } from "./tools.ts";

const handlers = {
  deva_event_subscribe: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "deva_event_subscribe");
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const subscription = yield* bus
        .subscribe({
          subscriberThreadId: caller.thread.threadId,
          ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          ...(input.sourceProjectId === undefined
            ? {}
            : { sourceProjectId: input.sourceProjectId }),
          eventTypes: input.eventTypes,
          ...(input.oneShot === undefined ? {} : { oneShot: input.oneShot }),
          ...(input.coalesceWindowMs === undefined
            ? {}
            : { coalesceWindowMs: input.coalesceWindowMs }),
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          createdBy: `agent:${caller.thread.threadId}`,
        })
        .pipe(Effect.mapError(unavailable));
      return { subscription };
    }),
  ),
  deva_event_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(scope, "deva_event_list");
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const subscriptions = yield* bus
        .listSubscriptions({
          subscriberThreadId: caller.thread.threadId,
          ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
          ...(input.sourceProjectId === undefined
            ? {}
            : { sourceProjectId: input.sourceProjectId }),
          ...(input.status === undefined ? {} : { status: input.status }),
        })
        .pipe(Effect.mapError(unavailable));
      return { subscriptions };
    }),
  ),
  deva_event_unsubscribe: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const caller = yield* McpInvocationContext.requireThreadScope(
        scope,
        "deva_event_unsubscribe",
      );
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const unsubscribed = yield* bus
        .unsubscribe({
          subscriptionId: input.subscriptionId,
          subscriberThreadId: caller.thread.threadId,
        })
        .pipe(Effect.mapError(unavailable));
      return {
        subscriptionId: input.subscriptionId,
        unsubscribed,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof EventToolkit.tools>;

export const layer = McpToolAccess.toLayer(EventToolkit, handlers);
