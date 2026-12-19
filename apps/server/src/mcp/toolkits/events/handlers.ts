import { OrchestratorMcpFailure } from "@deva/contracts";
import * as Effect from "effect/Effect";

import * as OrchestrationEventBus from "../../../orchestration-v2/OrchestrationEventBus.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { EventToolkit } from "./tools.ts";

const required = <A>(value: A | undefined, name: string, action: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Action ${action} needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);

const handlers = {
  // List only reads, so read-only callers keep it. Subscribe and unsubscribe write as the caller.
  deva_events: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const caller = yield* McpInvocationContext.requireThreadScope(scope, "deva_events list");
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
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const caller = yield* McpInvocationContext.requireThreadScope(
          scope,
          `deva_events ${input.action}`,
        );
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        if (input.action === "unsubscribe") {
          const subscriptionId = yield* required(
            input.subscriptionId,
            "subscriptionId",
            input.action,
          );
          const unsubscribed = yield* bus
            .unsubscribe({ subscriptionId, subscriberThreadId: caller.thread.threadId })
            .pipe(Effect.mapError(unavailable));
          return { subscriptionId, unsubscribed };
        }
        const eventTypes = yield* required(input.eventTypes, "eventTypes", input.action);
        const subscription = yield* bus
          .subscribe({
            subscriberThreadId: caller.thread.threadId,
            ...(input.sourceThreadId === undefined ? {} : { sourceThreadId: input.sourceThreadId }),
            ...(input.sourceProjectId === undefined
              ? {}
              : { sourceProjectId: input.sourceProjectId }),
            eventTypes,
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
  ),
} satisfies McpToolAccess.Handlers<typeof EventToolkit.tools>;

export const layer = McpToolAccess.toLayer(EventToolkit, handlers);
