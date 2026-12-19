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
