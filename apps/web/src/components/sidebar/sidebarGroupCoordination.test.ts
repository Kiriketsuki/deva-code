import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import type { ThreadCoordinationState } from "@deva/client-runtime/state/thread-topology";
import { EnvironmentId, ProjectId, ThreadId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { summarizeGroupCoordination } from "./sidebarGroupCoordination";

const ENV = EnvironmentId.make("local");
const PROJECT = ProjectId.make("project");

function member(id: string, parentId?: string): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: ENV,
    projectId: PROJECT,
    id: ThreadId.make(id),
    title: id,
    ...(parentId !== undefined ? { hierarchyParentThreadId: ThreadId.make(parentId) } : {}),
  });
}

function key(thread: EnvironmentThreadShell): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

function unloadedAttention(count: number): ThreadCoordinationState {
  return {
    status: "child_needs_attention",
    ownWorking: false,
    directRunningCount: 0,
    nestedRunningCount: 0,
    directAttentionCount: count,
    nestedAttentionCount: 0,
    directActiveCount: count,
    nestedActiveCount: 0,
    runningChildCount: 0,
    attentionChildCount: count,
    totalActiveChildCount: count,
    watchedPullRequestCount: 0,
    activeChildren: [],
  };
}

function unloadedRunning(count: number): ThreadCoordinationState {
  return {
    status: "waiting_on_children",
    ownWorking: false,
    directRunningCount: count,
    nestedRunningCount: 0,
    directAttentionCount: 0,
    nestedAttentionCount: 0,
    directActiveCount: count,
    nestedActiveCount: 0,
    runningChildCount: count,
    attentionChildCount: 0,
    totalActiveChildCount: count,
    watchedPullRequestCount: 0,
    activeChildren: [],
  };
}

// regression: #27 review F6, unloaded children of sibling members were counted once.
describe("summarizeGroupCoordination", () => {
  it("sums unloaded subagent requests across sibling members", () => {
    const a = member("a");
    const b = member("b");
    const summary = summarizeGroupCoordination(
      [a, b],
      new Map([
        [key(a), unloadedAttention(1)],
        [key(b), unloadedAttention(1)],
      ]),
    );
    expect(summary).toEqual({ status: "child_needs_attention", count: 2, activeChildren: [] });
  });

  it("sums unloaded running subagents across sibling members", () => {
    const a = member("a");
    const b = member("b");
    const summary = summarizeGroupCoordination(
      [a, b],
      new Map([
        [key(a), unloadedRunning(2)],
        [key(b), unloadedRunning(1)],
      ]),
    );
    expect(summary).toEqual({ status: "waiting_on_children", count: 3, activeChildren: [] });
  });

  it("does not count a member's unloaded child again under its parent member", () => {
    const parent = member("orch");
    const child = member("build", "orch");
    const summary = summarizeGroupCoordination(
      [parent, child],
      new Map([
        [key(parent), unloadedAttention(1)],
        [key(child), unloadedAttention(1)],
      ]),
    );
    expect(summary?.count).toBe(1);
  });

  // regression: #27 coordination-r2 nit 1, a working parent is skipped, so it counts nothing.
  it("keeps a member's unloaded children when its parent member is working", () => {
    const parent = member("orch");
    const child = member("build", "orch");
    const summary = summarizeGroupCoordination(
      [parent, child],
      new Map([
        [
          key(parent),
          { ...unloadedRunning(1), status: "working" as const } satisfies ThreadCoordinationState,
        ],
        [key(child), unloadedRunning(1)],
      ]),
    );
    expect(summary).toEqual({ status: "waiting_on_children", count: 1, activeChildren: [] });
  });
});
