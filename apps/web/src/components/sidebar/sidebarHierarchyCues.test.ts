import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import { createSidebarHierarchyCueCache } from "./sidebarHierarchyCues";

const ENV = EnvironmentId.make("local");
const PROJECT = ProjectId.make("project");
const NOW = "2026-06-01T12:00:00.000Z";
const NO_DELEGATED: ReadonlySet<string> = new Set();

function thread(id: string, parentId?: string): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: ENV,
    projectId: PROJECT,
    id: ThreadId.make(id),
    title: id,
    ...(parentId !== undefined ? { hierarchyParentThreadId: ThreadId.make(parentId) } : {}),
  });
}

// regression: #27 review F2, each sidebar render built new cue objects for every row.
describe("createSidebarHierarchyCueCache", () => {
  it("returns the same cue objects and maps for equal input", () => {
    const read = createSidebarHierarchyCueCache();
    const threads = [thread("owner"), thread("orch", "owner"), thread("build", "orch")];
    const first = read({ threads, delegatedUnderParent: NO_DELEGATED, now: NOW });
    const second = read({ threads: [...threads], delegatedUnderParent: NO_DELEGATED, now: NOW });

    expect(first.hierarchyCueByKey.size).toBe(3);
    expect(second).toBe(first);
    expect(second.hierarchyCueByKey).toBe(first.hierarchyCueByKey);
    expect(second.coordinationByThreadKey).toBe(first.coordinationByThreadKey);
  });

  it("replaces only the cues whose content changed", () => {
    const read = createSidebarHierarchyCueCache();
    const owner = thread("owner");
    const sibling = thread("sibling");
    const siblingChild = thread("sibling-child", "sibling");
    const orch = thread("orch", "owner");
    const before = read({
      threads: [owner, orch, sibling, siblingChild],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    const runningOrch: EnvironmentThreadShell = {
      ...orch,
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-1"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: NOW,
      },
    };
    const after = read({
      threads: [owner, runningOrch, sibling, siblingChild],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });

    const ownerKey = `${ENV}:owner`;
    const siblingKey = `${ENV}:sibling`;
    const siblingChildKey = `${ENV}:sibling-child`;
    expect(after.hierarchyCueByKey.get(ownerKey)).not.toBe(before.hierarchyCueByKey.get(ownerKey));
    expect(after.hierarchyCueByKey.get(ownerKey)?.coordination?.status).toBe("waiting_on_children");
    expect(after.hierarchyCueByKey.get(siblingKey)).toBe(before.hierarchyCueByKey.get(siblingKey));
    expect(after.hierarchyCueByKey.get(siblingChildKey)).toBe(
      before.hierarchyCueByKey.get(siblingChildKey),
    );
    expect(after.coordinationByThreadKey.get(siblingKey)).toBe(
      before.coordinationByThreadKey.get(siblingKey),
    );
  });
});

function subagent(
  id: string,
  parentId: string,
  creationSource: "server" | "provider",
  overrides: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const base = makeThreadFixture({
    environmentId: ENV,
    projectId: PROJECT,
    id: ThreadId.make(id),
    title: id,
    lineage: {
      rootThreadId: ThreadId.make(parentId),
      parentThreadId: ThreadId.make(parentId),
      relationshipToParent: "subagent",
    },
  });
  return { ...base, source: { ...base.source, creationSource }, ...overrides };
}

describe("createSidebarHierarchyCueCache delegated tasks", () => {
  const parentKey = `${ENV}:parent`;

  it("updates parent attention and task badges when a nested task opens or closes questions", () => {
    const read = createSidebarHierarchyCueCache();
    const input = {
      threads: [thread("owner"), thread("parent", "owner"), subagent("task", "parent", "server")],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    };
    const before = read(input);
    const open = read({ ...input, openNeedsYouThreadKeys: new Set([`${ENV}:task`]) });
    expect(open.hierarchyCueByKey.get(parentKey)?.delegatedTaskSummary?.attentionCount).toBe(1);
    for (const key of [parentKey, `${ENV}:owner`]) {
      expect(open.coordinationByThreadKey.get(key)).toMatchObject({
        status: "child_needs_attention",
        attentionChildCount: 1,
        totalActiveChildCount: 1,
        activeChildren: [{ threadKey: `${ENV}:task`, reason: "input" }],
      });
    }
    expect(read(input)).toEqual(before);
  });

  it("groups app-owned tasks under their parent and leaves provider lookups out", () => {
    const read = createSidebarHierarchyCueCache();
    const result = read({
      threads: [
        thread("parent"),
        subagent("task", "parent", "server"),
        subagent("lookup", "parent", "provider"),
      ],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    expect(result.delegatedTasksByParentKey.get(parentKey)?.map((item) => item.threadKey)).toEqual([
      `${ENV}:task`,
    ]);
    expect(result.hierarchyCueByKey.get(parentKey)?.delegatedTaskSummary).toEqual({
      totalCount: 1,
      runningCount: 0,
      attentionCount: 0,
      completedCount: 0,
    });
  });

  it("gives a parent with only tasks a cue, and none to a parent with only lookups", () => {
    const read = createSidebarHierarchyCueCache();
    const withTask = read({
      threads: [thread("parent"), subagent("task", "parent", "server")],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    expect(withTask.hierarchyCueByKey.has(parentKey)).toBe(true);
    const withLookup = createSidebarHierarchyCueCache()({
      threads: [thread("parent"), subagent("lookup", "parent", "provider")],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    expect(withLookup.hierarchyCueByKey.has(parentKey)).toBe(false);
    expect(withLookup.delegatedTasksByParentKey.size).toBe(0);
  });

  it("keeps the task map and cue identity when only an unrelated thread changes", () => {
    const read = createSidebarHierarchyCueCache();
    const parent = thread("parent");
    const task = subagent("task", "parent", "server");
    const other = thread("other");
    const before = read({
      threads: [parent, task, other],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    const after = read({
      threads: [parent, task, { ...other, title: "renamed" }],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    expect(after.delegatedTasksByParentKey).toBe(before.delegatedTasksByParentKey);
    expect(after.hierarchyCueByKey.get(parentKey)).toBe(before.hierarchyCueByKey.get(parentKey));
  });

  it("replaces the parent cue when a task needs attention", () => {
    const read = createSidebarHierarchyCueCache();
    const parent = thread("parent");
    const task = subagent("task", "parent", "server");
    const before = read({
      threads: [parent, task],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    const after = read({
      threads: [parent, { ...task, hasPendingApprovals: true }],
      delegatedUnderParent: NO_DELEGATED,
      now: NOW,
    });
    expect(after.hierarchyCueByKey.get(parentKey)).not.toBe(
      before.hierarchyCueByKey.get(parentKey),
    );
    expect(after.hierarchyCueByKey.get(parentKey)?.delegatedTaskSummary?.attentionCount).toBe(1);
  });
});
