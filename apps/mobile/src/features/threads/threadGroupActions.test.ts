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
import { planRenameThreadGroup, planUngroupThreadGroup } from "./threadGroupActions.logic";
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
  options?: { readonly parentGroupId?: string | null; readonly icon?: ThreadGroup["icon"] },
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
});
