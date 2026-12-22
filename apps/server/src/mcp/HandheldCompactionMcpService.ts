import {
  OrchestratorMcpFailure,
  type HandheldCompactionCancelInput,
  type HandheldCompactionCancelResult,
  type HandheldCompactionConfirmReseedInput,
  type HandheldCompactionError,
  type HandheldCompactionId,
  type HandheldCompactionMutateInput,
  type HandheldCompactionMutation,
  type HandheldCompactionSession,
  type HandheldCompactionTriggerReason,
  type ThreadId,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HandheldCompactionService from "../orchestration-v2/HandheldCompactionService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";

export interface HandheldCompactionMcpStatusInput {
  readonly threadId?: ThreadId | undefined;
}

export interface HandheldCompactionMcpStartInput {
  readonly threadId?: ThreadId | undefined;
  readonly triggerReason?: HandheldCompactionTriggerReason | undefined;
}

export interface HandheldCompactionMcpMutateInput {
  readonly threadId?: ThreadId | undefined;
  readonly pauseId?: HandheldCompactionId | undefined;
  readonly expectedUpdatedAt?: DateTime.Utc | undefined;
  readonly mutation: HandheldCompactionMutation;
}

export interface HandheldCompactionMcpConfirmInput {
  readonly threadId?: ThreadId | undefined;
  readonly pauseId?: HandheldCompactionId | undefined;
  readonly followUpPrompt?: string | undefined;
}

export interface HandheldCompactionMcpCancelInput {
  readonly threadId?: ThreadId | undefined;
  readonly pauseId?: HandheldCompactionId | undefined;
  readonly resumeQueuedRuns?: boolean | undefined;
}

export class HandheldCompactionMcpService extends Context.Service<
  HandheldCompactionMcpService,
  {
    readonly status: (
      scope: McpInvocationScope,
      input: HandheldCompactionMcpStatusInput,
    ) => Effect.Effect<
      { readonly session: HandheldCompactionSession | null },
      OrchestratorMcpFailure
    >;
    readonly start: (
      scope: McpInvocationScope,
      input: HandheldCompactionMcpStartInput,
    ) => Effect.Effect<{ readonly session: HandheldCompactionSession }, OrchestratorMcpFailure>;
    readonly mutate: (
      scope: McpInvocationScope,
      input: HandheldCompactionMcpMutateInput,
    ) => Effect.Effect<{ readonly session: HandheldCompactionSession }, OrchestratorMcpFailure>;
    readonly confirm: (
      scope: McpInvocationScope,
      input: HandheldCompactionMcpConfirmInput,
    ) => Effect.Effect<{ readonly session: HandheldCompactionSession }, OrchestratorMcpFailure>;
    readonly cancel: (
      scope: McpInvocationScope,
      input: HandheldCompactionMcpCancelInput,
    ) => Effect.Effect<HandheldCompactionCancelResult, OrchestratorMcpFailure>;
  }
>()("deva/mcp/HandheldCompactionMcpService") {}

function mapServiceError(error: HandheldCompactionError): OrchestratorMcpFailure {
  const code: OrchestratorMcpFailure["code"] =
    error.code === "thread_not_found"
      ? "thread_not_found"
      : error.code === "session_not_found" ||
          error.code === "invalid_state" ||
          error.code === "conflict"
        ? "invalid_request"
        : "orchestration_error";
  return new OrchestratorMcpFailure({ code, message: error.message });
}

function resolveThreadId(
  scope: McpInvocationScope,
  threadId: ThreadId | undefined,
): Effect.Effect<ThreadId, OrchestratorMcpFailure> {
  if (!scope.capabilities.has("orchestration")) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "capability_denied",
        message: "This MCP credential does not grant orchestration capabilities.",
      }),
    );
  }
  const resolved = threadId ?? scope.thread?.threadId;
  if (resolved === undefined) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "target_required",
        message: "Pass threadId: this MCP client is not running inside a Deva thread.",
      }),
    );
  }
  return Effect.succeed(resolved);
}

const make = Effect.gen(function* () {
  const compaction = yield* HandheldCompactionService.HandheldCompactionService;

  const status = Effect.fn("HandheldCompactionMcpService.status")(function* (
    scope: McpInvocationScope,
    input: HandheldCompactionMcpStatusInput,
  ) {
    const threadId = yield* resolveThreadId(scope, input.threadId);
    const session = yield* compaction.get(threadId).pipe(Effect.mapError(mapServiceError));
    return { session };
  });

  const start = Effect.fn("HandheldCompactionMcpService.start")(function* (
    scope: McpInvocationScope,
    input: HandheldCompactionMcpStartInput,
  ) {
    const threadId = yield* resolveThreadId(scope, input.threadId);
    const session = yield* compaction
      .start({
        threadId,
        ...(input.triggerReason === undefined ? {} : { triggerReason: input.triggerReason }),
      })
      .pipe(Effect.mapError(mapServiceError));
    return { session };
  });

  const mutate = Effect.fn("HandheldCompactionMcpService.mutate")(function* (
    scope: McpInvocationScope,
    input: HandheldCompactionMcpMutateInput,
  ) {
    const threadId = yield* resolveThreadId(scope, input.threadId);
    const request: HandheldCompactionMutateInput = {
      threadId,
      mutation: input.mutation,
      ...(input.pauseId === undefined ? {} : { pauseId: input.pauseId }),
      ...(input.expectedUpdatedAt === undefined
        ? {}
        : { expectedUpdatedAt: input.expectedUpdatedAt }),
    };
    const session = yield* compaction.mutate(request).pipe(Effect.mapError(mapServiceError));
    return { session };
  });

  const confirm = Effect.fn("HandheldCompactionMcpService.confirm")(function* (
    scope: McpInvocationScope,
    input: HandheldCompactionMcpConfirmInput,
  ) {
    const threadId = yield* resolveThreadId(scope, input.threadId);
    const request: HandheldCompactionConfirmReseedInput = {
      threadId,
      ...(input.pauseId === undefined ? {} : { pauseId: input.pauseId }),
      ...(input.followUpPrompt === undefined ? {} : { followUpPrompt: input.followUpPrompt }),
    };
    const session = yield* compaction
      .confirmReseed({ ...request, maker: { kind: "agent", threadId: scope.thread?.threadId } })
      .pipe(Effect.mapError(mapServiceError));
    return { session };
  });

  const cancel = Effect.fn("HandheldCompactionMcpService.cancel")(function* (
    scope: McpInvocationScope,
    input: HandheldCompactionMcpCancelInput,
  ) {
    const threadId = yield* resolveThreadId(scope, input.threadId);
    const request: HandheldCompactionCancelInput = {
      threadId,
      ...(input.pauseId === undefined ? {} : { pauseId: input.pauseId }),
      ...(input.resumeQueuedRuns === undefined ? {} : { resumeQueuedRuns: input.resumeQueuedRuns }),
    };
    return yield* compaction.cancel(request).pipe(Effect.mapError(mapServiceError));
  });

  return HandheldCompactionMcpService.of({ status, start, mutate, confirm, cancel });
});

export const layer = Layer.effect(HandheldCompactionMcpService, make);
