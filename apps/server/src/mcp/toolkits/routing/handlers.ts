import { OrchestratorMcpFailure } from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as DecisionEngineService from "../../../decision/DecisionEngineService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { RoutingToolkit } from "./tools.ts";

const handlers = {
  deva_route: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        yield* McpInvocationContext.requireThreadScope(
          yield* McpInvocationContext.McpInvocationContext,
          "deva_route status",
        );
        const engine = yield* DecisionEngineService.DecisionEngineService;
        return yield* engine.getStatus().pipe(Effect.mapError(unavailable));
      }),
    ),
    McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const caller = yield* McpInvocationContext.requireThreadScope(
          yield* McpInvocationContext.McpInvocationContext,
          "deva_route evaluate",
        );
        if (!input.prompt)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Supply a prompt to evaluate routing.",
          });
        const engine = yield* DecisionEngineService.DecisionEngineService;
        return yield* engine.evaluateRoute({
          prompt: input.prompt,
          sourceThreadId: caller.thread.threadId,
          allowAutoRoute: false,
        });
      }),
    ),
  ),
} satisfies McpToolAccess.Handlers<typeof RoutingToolkit.tools>;

export const layer = McpToolAccess.toLayer(RoutingToolkit, handlers);
