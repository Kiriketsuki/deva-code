import { OrchestratorMcpFailure } from "@deva/contracts";
import * as Effect from "effect/Effect";
import { HierarchyBroadcastService } from "../../../orchestration-v2/HierarchyBroadcastService.ts";
import { HierarchyPolicyService } from "../../../orchestration-v2/HierarchyPolicyService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { HierarchyToolkit, type Parameters } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const handle = Effect.fn("HierarchyToolkit.handle")(
  function* (input: typeof Parameters.Type) {
    const caller = yield* McpInvocationContext.requireThreadScope(
      yield* McpInvocationContext.McpInvocationContext,
      "deva_hierarchy_broadcast",
    );
    const threadId = caller.thread.threadId;
    const actor = { kind: "agent", threadId } as const;
    const target = { kind: "thread", threadId } as const;
    const {
      action,
      scope,
      delivery,
      includeSettled = false,
      broadcastId,
      text,
      expectedRevision,
    } = input;
    if (action === "preview" || action === "send") {
      const broadcasts = yield* HierarchyBroadcastService;
      if (!scope || !delivery) return yield* invalid("Provide scope and delivery.");
      const request = { root: target, scope, delivery, includeSettled };
      if (action === "preview") return yield* broadcasts.preview(request, actor);
      if (!broadcastId || !text) return yield* invalid("Provide broadcastId and text.");
      return yield* broadcasts.send({ ...request, broadcastId, text }, actor);
    }
    const policies = yield* HierarchyPolicyService;
    if (action === "policy_get") return yield* policies.read(target);
    if (expectedRevision === undefined) return yield* invalid("Provide expectedRevision.");
    if (action === "policy_clear")
      return { cleared: yield* policies.clear({ target, expectedRevision }, actor) };
    if (!text) return yield* invalid("Provide policy text.");
    return { policy: yield* policies.set({ target, expectedRevision, text }, actor) };
  },
  Effect.mapError((error) => {
    switch (error._tag) {
      case "OrchestratorMcpFailure":
        return error;
      case "HierarchyCapabilityDenied":
        return new OrchestratorMcpFailure({ code: "capability_denied", message: error.message });
      case "HierarchyPolicyRevisionConflict":
      case "HierarchyBroadcastConflict":
        return invalid(error.message);
      case "SchemaError":
        return invalid("Check the directive text and policy byte limit.");
      default:
        return unavailable();
    }
  }),
);
export const layer = McpToolAccess.toLayer(HierarchyToolkit, {
  deva_hierarchy_broadcast: McpToolAccess.either(
    (input) => input.action === "preview" || input.action === "policy_get",
    McpToolAccess.readsAsCaller(handle),
    McpToolAccess.actsAsCaller(handle),
  ),
});
