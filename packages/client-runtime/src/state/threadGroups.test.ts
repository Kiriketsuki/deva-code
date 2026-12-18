import { ThreadGroupId, ThreadGroupName, type ThreadGroup } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  adjacentGroupMembers,
  createListedThreadGroupsCache,
  listedThreadGroups,
  placePinnedGroups,
} from "./threadGroups.ts";

function makeGroup(id: string, name: string, parentGroupId?: string | null): ThreadGroup {
  return {
    id: ThreadGroupId.make(id),
    name: ThreadGroupName.make(name),
    ...(parentGroupId !== undefined
      ? { parentGroupId: parentGroupId === null ? null : ThreadGroupId.make(parentGroupId) }
      : {}),
  };
}

describe("threadGroups nested tree awareness", () => {
  it("keeps nested sub-groups immediately beneath their parent group in adjacentGroupMembers", () => {
    const parent = makeGroup("parent", "Parent");
    const child = makeGroup("child", "Child", "parent");
    const other = makeGroup("other", "Other");

    const threads = [
      { id: "p1", group: parent },
      { id: "u1", group: null },
      { id: "o1", group: other },
      { id: "c1", group: child },
      { id: "p2", group: parent },
      { id: "c2", group: child },
    ];

    expect(adjacentGroupMembers(threads, false).map((t) => t.id)).toEqual([
      "p1",
      "p2",
      "c1",
      "c2",
      "u1",
      "o1",
    ]);

    expect(adjacentGroupMembers(threads, true).map((t) => t.id)).toEqual([
      "p1",
      "p2",
      "c1",
      "c2",
      "o1",
      "u1",
    ]);
  });

  it("moves the entire root group tree into pinned when any descendant sub-group member is pinned", () => {
    const parent = makeGroup("parent", "Parent");
    const child = makeGroup("child", "Child", "parent");
    const grandChild = makeGroup("grand", "Grand", "child");
    const unrelated = makeGroup("unrelated", "Unrelated");

    const pinned = [{ id: "g1", group: grandChild }];
    const active = [
      { id: "p1", group: parent },
      { id: "c1", group: child },
      { id: "u1", group: unrelated },
      { id: "loose", group: null },
    ];

    placePinnedGroups(pinned, active);

    expect(pinned.map((t) => t.id)).toEqual(["g1", "p1", "c1"]);
    expect(active.map((t) => t.id)).toEqual(["u1", "loose"]);
  });

  it("preserves parentGroupId in listedThreadGroups and invalidates cache when parentGroupId changes", () => {
    const parent = makeGroup("parent", "Parent");
    const childUnderParent = makeGroup("child", "Child", "parent");
    const childPromoted = makeGroup("child", "Child", null);

    const cache = createListedThreadGroupsCache();

    const first = cache([
      { group: parent, archivedAt: null, settledOverride: null },
      { group: childUnderParent, archivedAt: null, settledOverride: null },
    ]);
    expect(first.find((g) => g.id === "child")?.parentGroupId).toBe("parent");

    // Identical inputs return the exact same array identity.
    const same = cache([
      { group: parent, archivedAt: null, settledOverride: null },
      { group: childUnderParent, archivedAt: null, settledOverride: null },
    ]);
    expect(same).toBe(first);

    // Changing parentGroupId invalidates cache and reflects the updated parentGroupId.
    const updated = cache([
      { group: parent, archivedAt: null, settledOverride: null },
      { group: childPromoted, archivedAt: null, settledOverride: null },
    ]);
    expect(updated).not.toBe(first);
    expect(updated.find((g) => g.id === "child")?.parentGroupId).toBeNull();
    expect(
      listedThreadGroups([{ group: childUnderParent, archivedAt: null, settledOverride: null }])[0]
        ?.parentGroupId,
    ).toBe("parent");
  });
});
