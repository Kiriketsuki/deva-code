import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@deva/client-runtime/state/thread-status";

import type { ThreadListLayout } from "../threads/threadList";

export type WorkspaceSections = ThreadListLayout["workspaceSections"];

export interface WorkspaceDecision {
  readonly thread: EnvironmentThreadShell;
  readonly kind: "approval" | "input" | "action";
}

export function summarizeWorkspace(sections: WorkspaceSections) {
  const decisions: WorkspaceDecision[] = [];
  const updates: EnvironmentThreadShell[] = [];
  let working = 0;
  let count = 0;
  for (const section of sections) {
    for (const thread of section) {
      count++;
      const status = resolveThreadListRowStatus(thread);
      if (status === "approval" || status === "input" || status === "action") {
        decisions.push({ thread, kind: status });
      } else if (status === "working" || status === "preparing") {
        working++;
      } else if ((status === "ready" || status === "failed") && hasUnseenCompletion(thread)) {
        updates.push(thread);
      }
    }
  }
  return { decisions, updates, working, count };
}

export type WorkspaceSummary = ReturnType<typeof summarizeWorkspace>;
