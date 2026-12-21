import {
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadShell,
  resolveParentThreadId,
  type ThreadId,
} from "@deva/contracts";
import * as Effect from "effect/Effect";

import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { unavailable } from "./threadAccess.ts";

/** Parent walks stop here, so a corrupt parent cycle cannot loop. */
const MAX_DESCENT_DEPTH = 64;

type ShellReader = Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadShell">;

/** "unknown" means the walk hit a cycle or the depth cap, so it proves nothing either way. */
export type Descent = "descends" | "unrelated" | "unknown";

/**
 * Whether `ancestorId` is on the effective parent chain of `threadId`. The chain is the one that
 * hierarchy broadcasts and inter-thread envelopes use: a hierarchy parent first, a subagent's
 * lineage parent always, and never the source of a fork. A hierarchy edge counts only when the
 * server marked it trusted, which a launch or a parent change by the user does.
 */
export const descent = Effect.fn("mcp.descent")(function* (
  threads: ShellReader,
  threadId: ThreadId,
  ancestorId: ThreadId,
) {
  const seen = new Set<ThreadId>([threadId]);
  let current: ThreadId = threadId;
  for (let depth = 0; depth < MAX_DESCENT_DEPTH; depth += 1) {
    const shell: OrchestrationV2ThreadShell | null = yield* threads
      .getThreadShell(current)
      .pipe(Effect.mapError(unavailable));
    if (shell === null) return "unrelated" satisfies Descent;
    const trusted =
      shell.lineage.relationshipToParent === "subagent" || shell.hierarchyParentTrusted === true;
    const parent = resolveParentThreadId(
      trusted ? shell : { lineage: shell.lineage, hierarchyParentThreadId: null },
    );
    if (parent === null) return "unrelated" satisfies Descent;
    if (parent === ancestorId) return "descends" satisfies Descent;
    if (seen.has(parent)) return "unknown" satisfies Descent;
    seen.add(parent);
    current = parent;
  }
  return "unknown" satisfies Descent;
});

export const refuseAuthority = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });
