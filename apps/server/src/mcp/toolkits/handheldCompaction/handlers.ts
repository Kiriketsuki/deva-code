import { OrchestratorMcpFailure } from "@deva/contracts";
import * as Effect from "effect/Effect";

import * as HandheldCompactionMcpService from "../../HandheldCompactionMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { COMPACTION_READ_ACTIONS, HandheldCompactionToolkit } from "./tools.ts";

const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);

const isRead = (action: string): boolean =>
  (COMPACTION_READ_ACTIONS as ReadonlyArray<string>).includes(action);

export const layer = McpToolAccess.toLayer(HandheldCompactionToolkit, {
  deva_compaction: McpToolAccess.either(
    (input) => isRead(input.action),
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
        return yield* service.status(scope, input);
      }),
    ),
    McpToolAccess.writes((input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
        switch (input.action) {
          case "start":
            return yield* service.start(scope, input);
          case "mutate": {
            const mutation = yield* required(input.mutation, "mutation");
            return yield* service.mutate(scope, { ...input, mutation });
          }
          case "confirm":
            return yield* service.confirm(scope, input);
          default:
            return yield* service.cancel(scope, input);
        }
      }),
    ),
  ),
});
