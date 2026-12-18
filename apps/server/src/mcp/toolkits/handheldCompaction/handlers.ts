import * as Effect from "effect/Effect";

import * as HandheldCompactionMcpService from "../../HandheldCompactionMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { HandheldCompactionToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(HandheldCompactionToolkit, {
  deva_compaction_status: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
      return yield* service.status(scope, input);
    }),
  ),
  deva_compaction_start: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
      return yield* service.start(scope, input);
    }),
  ),
  deva_compaction_mutate: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
      return yield* service.mutate(scope, input);
    }),
  ),
  deva_compaction_confirm: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
      return yield* service.confirm(scope, input);
    }),
  ),
  deva_compaction_cancel: McpToolAccess.writes((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* HandheldCompactionMcpService.HandheldCompactionMcpService;
      return yield* service.cancel(scope, input);
    }),
  ),
});
