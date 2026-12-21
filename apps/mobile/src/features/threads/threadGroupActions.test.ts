import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadGroupId,
  ThreadGroupName,
  ThreadId,
  type ThreadGroup,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  planRenameThreadGroup,
  planToggleSubgroupPin,
  planUngroupThreadGroup,
} from "./threadGroupActions.logic";
import { buildThreadListItems } from "./threadList";

const ENV_ID = EnvironmentId.make("environment-1");
const MODEL = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" } as const;
const NOW = "2026-06-02T00:00:00.000Z";

function makeThread(id: string, title: string, group?: ThreadGroup, createdAt?: string) {
  return makeThreadShellFixture({
    environmentId: ENV_ID,
    id: ThreadId.make(id),
    title,
    modelSelection: MODEL,
    ...(group ? { group } : {}),
    ...(createdAt ? { createdAt, updatedAt: createdAt } : {}),
  });
}

function makeGroup(
  id: string,
  name: string,
  options?: {
    readonly parentGroupId?: string | null;
    readonly icon?: ThreadGroup["icon"];
    readonly pinned?: boolean;
  },
): ThreadGroup {
  return {
    id: ThreadGroupId.make(id),
    name: ThreadGroupName.make(name),
    ...(options?.icon ? { icon: options.icon } : {}),
    ...(options?.parentGroupId !== undefined
      ? {
          parentGroupId:
            options.parentGroupId === null ? null : ThreadGroupId.make(options.parentGroupId),
        }
      : {}),
    ...(options?.pinned !== undefined ? { pinned: options.pinned } : {}),
  };
}

describe("mobile threadGroupActions nested sub-groups", () => {
  it("preserves parentGroupId and icon in planRenameThreadGroup", () => {
    const parent = makeGroup("parent", "Parent");
    const child = makeGroup("child", "Child", {
      parentGroupId: "parent",
      icon: { kind: "emoji", emoji: "🚀" },
    });
    const threads = [
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t1"),
        title: "T1",
        group: parent,
      }),
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t2"),
        title: "T2",
        group: child,
      }),
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t3"),
        title: "T3",
        group: makeGroup("child", "Child"),
      }),
    ];

    const changes = planRenameThreadGroup(threads, child, "Renamed Child");
    expect(changes).toHaveLength(2);
    for (const change of changes) {
      expect(change.group).toEqual({
        id: ThreadGroupId.make("child"),
        name: "Renamed Child",
        icon: { kind: "emoji", emoji: "🚀" },
        parentGroupId: ThreadGroupId.make("parent"),
      });
    }
  });

  it("promotes direct child sub-groups to group.parentGroupId ?? null in planUngroupThreadGroup", () => {
    const root = makeGroup("root", "Root");
    const middle = makeGroup("mid", "Middle", { parentGroupId: "root" });
    const leaf = makeGroup("leaf", "Leaf", { parentGroupId: "mid" });

    const threads = [
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t-root"),
        title: "Root",
        group: root,
      }),
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t-mid"),
        title: "Mid",
        group: middle,
      }),
      makeThreadShellFixture({
        environmentId: ENV_ID,
        id: ThreadId.make("t-leaf"),
        title: "Leaf",
        group: leaf,
      }),
    ];

    // Ungrouping middle promotes leaf to root.
    const midPlan = planUngroupThreadGroup(threads, middle);
    expect(midPlan.promotedChildCount).toBe(1);
    expect(midPlan.changes).toEqual([
      { thread: threads[1], group: null },
      {
        thread: threads[2],
        group: {
          id: ThreadGroupId.make("leaf"),
          name: "Leaf",
          parentGroupId: ThreadGroupId.make("root"),
        },
      },
    ]);

    // Ungrouping root promotes middle to top-level (parentGroupId: null).
    const rootPlan = planUngroupThreadGroup(threads, root);
    expect(rootPlan.promotedChildCount).toBe(1);
    expect(rootPlan.changes).toEqual([
      { thread: threads[0], group: null },
      {
        thread: threads[1],
        group: {
          id: ThreadGroupId.make("mid"),
          name: "Middle",
          parentGroupId: null,
        },
      },
    ]);
  });

  it("emits nested ThreadListGroupHeading depths and preserves active selectedThreadKey on collapse", () => {
    const root = makeGroup("root", "Root");
    const sub = makeGroup("sub", "Sub", { parentGroupId: "root" });
    const siblingSub = makeGroup("sib", "Sibling", { parentGroupId: "root" });

    const tRoot = makeThread("t-root", "Root thread", root, "2026-06-01T12:00:00.000Z");
    const tSub = makeThread("t-sub", "Sub thread", sub, "2026-06-01T11:00:00.000Z");
    const tSib = makeThread("t-sib", "Sib thread", siblingSub, "2026-06-01T10:00:00.000Z");

    const expanded = buildThreadListItems({
      threads: [tRoot, tSub, tSib],
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });
    expect(
      expanded.groupHeadings?.map(({ heading }) => ({
        id: heading.group.id,
        depth: heading.depth,
        parentGroupId: heading.parentGroupId,
        count: heading.count,
      })),
    ).toEqual([
      { id: "root", depth: 0, parentGroupId: null, count: 3 },
      { id: "sub", depth: 1, parentGroupId: "root", count: 1 },
      { id: "sib", depth: 1, parentGroupId: "root", count: 1 },
    ]);

    const collapsed = buildThreadListItems({
      threads: [tRoot, tSub, tSib],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      toggledGroupKeys: new Set(["root"]),
      selectedThreadKey: `${ENV_ID}:t-sub`,
    });
    expect(collapsed.groupHeadings?.map(({ heading }) => heading.group.id)).toEqual([
      "root",
      "sub",
    ]);
    expect(collapsed.items.map((item) => item.thread.id)).toEqual(["t-sub"]);
  });

  it("keeps a live nested group collapsed across a move and expands with its pinned member first", () => {
    const root = makeGroup("root", "Root");
    const mid = makeGroup("mid", "Mid", { parentGroupId: root.id });
    const leaf = makeGroup("leaf", "Leaf", {
      parentGroupId: mid.id,
      pinned: true,
      icon: { kind: "emoji", emoji: "📌" },
    });
    const threads = [makeThread("owner", "Owner", root), makeThread("orch", "Orch", mid)];
    const toggledGroupKeys = new Set([mid.id]);
    const layout = () =>
      buildThreadListItems({
        threads,
        environmentId: null,
        searchQuery: "",
        now: NOW,
        toggledGroupKeys,
      });
    expect(layout().groupHeadings?.at(-1)?.heading.collapsed).toBe(true);
    threads.push({ ...makeThread("lead", "Lead", leaf), groupPinnedAt: NOW });
    const worker = makeThread("worker", "Worker", root);
    threads.push(worker);
    expect(layout().items.some((row) => row.thread.id === worker.id)).toBe(true);
    threads[3] = { ...worker, group: leaf, groupPinnedAt: null };
    expect(layout().items.map((row) => row.thread.id)).toEqual(["owner"]);
    toggledGroupKeys.clear();
    const expanded = layout();
    expect(expanded.groupHeadings?.at(-1)?.heading).toMatchObject({
      group: leaf,
      depth: 2,
      count: 2,
    });
    expect(expanded.items.map((row) => row.thread.id)).toEqual(["owner", "orch", "lead", "worker"]);
  });

  it("preserves pinned on rename and child promotion, toggles subgroup pin, and anchors group-pinned rows", () => {
    const root = makeGroup("root", "Root");
    const pinnedSub = makeGroup("sub-pinned", "Pinned Sub", {
      parentGroupId: "root",
      icon: { kind: "emoji", emoji: "📌" },
      pinned: true,
    });
    const otherSub = makeGroup("sub-other", "Other Sub", { parentGroupId: "root" });

    const tRootWorker = makeThreadShellFixture({
      environmentId: ENV_ID,
      id: ThreadId.make("t-root-worker"),
      title: "Root worker",
      modelSelection: MODEL,
      group: root,
      createdAt: "2026-06-01T12:00:00.000Z",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const tRootOwner = makeThreadShellFixture({
      environmentId: ENV_ID,
      id: ThreadId.make("t-root-owner"),
      title: "Root owner",
      modelSelection: MODEL,
      group: root,
      groupPinnedAt: "2026-06-01T13:00:00.000Z",
      createdAt: "2026-06-01T08:00:00.000Z",
      updatedAt: "2026-06-01T08:00:00.000Z",
    });
    const tOtherSub = makeThread("t-other-sub", "Other sub", otherSub, "2026-06-01T11:30:00.000Z");
    const tPinnedSub = makeThread(
      "t-pinned-sub",
      "Pinned sub",
      pinnedSub,
      "2026-06-01T09:00:00.000Z",
    );

    const threads = [tRootWorker, tRootOwner, tOtherSub, tPinnedSub];

    // Rename preserves pinned: true.
    const renamed = planRenameThreadGroup(threads, pinnedSub, "Renamed Pinned Sub");
    expect(renamed).toHaveLength(1);
    expect(renamed[0]!.group).toEqual({
      id: ThreadGroupId.make("sub-pinned"),
      name: "Renamed Pinned Sub",
      icon: { kind: "emoji", emoji: "📌" },
      parentGroupId: ThreadGroupId.make("root"),
      pinned: true,
    });

    // Toggle subgroup pin unpins when currently pinned, and pins when unpinned.
    const unpinChanges = planToggleSubgroupPin(threads, pinnedSub);
    expect(unpinChanges).toHaveLength(1);
    expect(unpinChanges[0]!.group).toEqual({
      id: ThreadGroupId.make("sub-pinned"),
      name: "Pinned Sub",
      icon: { kind: "emoji", emoji: "📌" },
      parentGroupId: ThreadGroupId.make("root"),
    });
    const pinChanges = planToggleSubgroupPin(threads, otherSub);
    expect(pinChanges).toHaveLength(1);
    expect(pinChanges[0]!.group).toEqual({
      id: ThreadGroupId.make("sub-other"),
      name: "Other Sub",
      parentGroupId: ThreadGroupId.make("root"),
      pinned: true,
    });

    // Toggle subgroup pin is a no-op on root groups (parentGroupId == null).
    expect(planToggleSubgroupPin(threads, root)).toEqual([]);

    // Ungrouping root promotes child sub-group to root and clears pinned.
    const ungroupedRoot = planUngroupThreadGroup(threads, root);
    const promotedPinned = ungroupedRoot.changes.find((c) => c.thread.id === tPinnedSub.id);
    expect(promotedPinned?.group).toEqual({
      id: ThreadGroupId.make("sub-pinned"),
      name: "Pinned Sub",
      icon: { kind: "emoji", emoji: "📌" },
      parentGroupId: null,
    });

    // Ungrouping a middle group promotes its pinned grandchild to a non-root parent, preserving pinned: true.
    const pinnedGrandchild = makeGroup("grandchild-pinned", "Pinned Grandchild", {
      parentGroupId: "sub-other",
      pinned: true,
    });
    const tGrandchild = makeThread(
      "t-grandchild",
      "Grandchild",
      pinnedGrandchild,
      "2026-06-01T08:30:00.000Z",
    );
    const ungroupedMid = planUngroupThreadGroup([...threads, tGrandchild], otherSub);
    const promotedGrandchild = ungroupedMid.changes.find((c) => c.thread.id === tGrandchild.id);
    expect(promotedGrandchild?.group).toEqual({
      id: ThreadGroupId.make("grandchild-pinned"),
      name: "Pinned Grandchild",
      parentGroupId: ThreadGroupId.make("root"),
      pinned: true,
    });

    // buildThreadListItems anchors group-pinned owner above worker AND pinned sub-group above other sub-group.
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
    });
    expect(layout.items.map((item) => item.thread.id)).toEqual([
      "t-root-owner",
      "t-root-worker",
      "t-pinned-sub",
      "t-other-sub",
    ]);
    expect(layout.groupHeadings?.map(({ heading }) => heading.group.id)).toEqual([
      "root",
      "sub-pinned",
      "sub-other",
    ]);
  });
});
