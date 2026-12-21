import { describe, expect, it } from "vite-plus/test";

import { buildThreadGroupTree } from "@deva/client-runtime/state/thread-topology";

import { resolveSidebarDropTarget, type SidebarListItem } from "../Sidebar.logic";
import {
  countRootGroupThreads,
  filterSidebarItemsForFocus,
  listSidebarRootGroupIds,
  listVisibleThreadKeys,
  resolveEffectiveFocus,
  resolveFocusAnchorKey,
  resolveGroupIndexWindow,
  sidebarItemRootGroupId,
} from "./sidebarGroupFocus";

const ITEMS: readonly SidebarListItem[] = [
  { kind: "marker", marker: "pinned-header" },
  { kind: "group", key: "group:pinned:doors", section: "pinned", group: "doors", depth: 0 },
  { kind: "thread", key: "t-doors", section: "pinned", group: "doors" },
  { kind: "marker", marker: "pinned-divider" },
  { kind: "marker", marker: "active-placeholder" },
  { kind: "group", key: "group:active:auto", section: "active", group: "auto", depth: 0 },
  { kind: "thread", key: "t-auto", section: "active", group: "auto" },
  {
    kind: "group",
    key: "group:active:audit",
    section: "active",
    group: "audit",
    depth: 1,
    parentGroupId: "auto",
    ancestorGroups: ["auto"],
  },
  {
    kind: "thread",
    key: "t-audit",
    section: "active",
    group: "audit",
    ancestorGroups: ["auto", "audit"],
  },
  { kind: "thread", key: "t-loose", section: "active" },
  { kind: "group", key: "group:active:doors", section: "active", group: "doors", depth: 0 },
  { kind: "thread", key: "t-doors-2", section: "active", group: "doors", hidden: true },
  { kind: "marker", marker: "settled-header" },
];

describe("sidebarItemRootGroupId", () => {
  it("reads the root from the ancestors, then the group, and null for loose rows", () => {
    expect(sidebarItemRootGroupId(ITEMS[8]!)).toBe("auto");
    expect(sidebarItemRootGroupId(ITEMS[7]!)).toBe("auto");
    expect(sidebarItemRootGroupId(ITEMS[6]!)).toBe("auto");
    expect(sidebarItemRootGroupId(ITEMS[9]!)).toBeNull();
    expect(sidebarItemRootGroupId(ITEMS[0]!)).toBeNull();
  });
});

describe("listSidebarRootGroupIds", () => {
  it("lists each top-level group once in list order", () => {
    expect(listSidebarRootGroupIds(ITEMS)).toEqual(["doors", "auto"]);
  });

  it("lists nothing when no group heading shows", () => {
    expect(listSidebarRootGroupIds([{ kind: "thread", key: "a", section: "active" }])).toEqual([]);
  });
});

describe("filterSidebarItemsForFocus", () => {
  it("keeps markers and the focused group's tree in every section", () => {
    const kept = filterSidebarItemsForFocus(ITEMS, "doors").map((item) =>
      item.kind === "marker" ? item.marker : item.key,
    );
    expect(kept).toEqual([
      "pinned-header",
      "group:pinned:doors",
      "t-doors",
      "pinned-divider",
      "active-placeholder",
      "group:active:doors",
      "t-doors-2",
      "settled-header",
    ]);
  });

  it("keeps nested groups and their rows, and drops ungrouped rows", () => {
    const kept = filterSidebarItemsForFocus(ITEMS, "auto").flatMap((item) =>
      item.kind === "marker" ? [] : [item.key],
    );
    expect(kept).toEqual(["group:active:auto", "t-auto", "group:active:audit", "t-audit"]);
  });

  it("returns the same list when no group has focus", () => {
    expect(filterSidebarItemsForFocus(ITEMS, null)).toBe(ITEMS);
  });
});

describe("countRootGroupThreads", () => {
  const AUTO = { id: "auto", name: "Auto" };
  const AUDIT = { id: "audit", name: "Audit", parentGroupId: "auto" };
  const DEEP = { id: "deep", name: "Deep", parentGroupId: "audit" };
  const DOORS = { id: "doors", name: "Doors" };

  it("counts every thread under each top-level group", () => {
    const counts = countRootGroupThreads([
      buildThreadGroupTree([
        { group: DEEP },
        { group: AUDIT },
        { group: AUTO },
        { group: DOORS },
        { group: null },
        {},
      ]),
    ]);
    expect(counts.get("auto")).toBe(3);
    expect(counts.get("doors")).toBe(1);
    expect(counts.size).toBe(2);
  });

  // regression: #179 review RF2a, a child group promoted in a section without its parent
  // counted zero because the count followed the stored parent link.
  it("counts a child group as its section's tree lists it", () => {
    const counts = countRootGroupThreads([
      buildThreadGroupTree([{ group: AUDIT }]),
      buildThreadGroupTree([{ group: AUTO }]),
      undefined,
    ]);
    expect(counts.get("audit")).toBe(1);
    expect(counts.get("auto")).toBe(1);
  });
});

describe("resolveFocusAnchorKey", () => {
  it("returns the one heading of a group in a single section", () => {
    expect(resolveFocusAnchorKey(ITEMS, "auto")).toBe("group:active:auto");
  });

  it("keeps every heading of a group that spans sections", () => {
    expect(resolveFocusAnchorKey(ITEMS, "doors")).toBeNull();
  });

  it("removes the anchor heading from the focused list", () => {
    const kept = filterSidebarItemsForFocus(ITEMS, "auto", "group:active:auto").flatMap((item) =>
      item.kind === "marker" ? [] : [item.key],
    );
    expect(kept).toEqual(["t-auto", "group:active:audit", "t-audit"]);
  });
});

describe("resolveGroupIndexWindow", () => {
  const ids = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

  it("shows every group when they fit", () => {
    expect(resolveGroupIndexWindow(["a", "b"], "b", 3)).toEqual(["a", "b"]);
  });

  it("keeps the focused group in view with its neighbours", () => {
    expect(resolveGroupIndexWindow(ids, "e", 3)).toEqual(["d", "e", "f"]);
    expect(resolveGroupIndexWindow(ids, "a", 3)).toEqual(["a", "b", "c"]);
    expect(resolveGroupIndexWindow(ids, "i", 3)).toEqual(["g", "h", "i"]);
  });

  it("starts at the top without a focused group", () => {
    expect(resolveGroupIndexWindow(ids, null, 3)).toEqual(["a", "b", "c"]);
  });
});

describe("resolveEffectiveFocus", () => {
  it("keeps a stored group that still shows", () => {
    expect(resolveEffectiveFocus("auto", ["doors", "auto"])).toBe("auto");
  });

  it("falls back to All when the group was removed", () => {
    expect(resolveEffectiveFocus("gone", ["doors", "auto"])).toBeNull();
    expect(resolveEffectiveFocus(null, ["doors"])).toBeNull();
  });
});

describe("listVisibleThreadKeys", () => {
  it("lists drawn rows and keeps the open row of a collapsed group", () => {
    expect(listVisibleThreadKeys(ITEMS, null)).not.toContain("t-doors-2");
    expect(listVisibleThreadKeys(ITEMS, "t-doors-2")).toContain("t-doors-2");
    expect(listVisibleThreadKeys(filterSidebarItemsForFocus(ITEMS, "auto"), null)).toEqual([
      "t-auto",
      "t-audit",
    ]);
  });
});

describe("drops inside a focused group", () => {
  const all: readonly SidebarListItem[] = [
    { kind: "marker", marker: "pinned-header" },
    { kind: "group", key: "group:pinned:a", section: "pinned", group: "a", depth: 0 },
    { kind: "thread", key: "m", section: "pinned", group: "a" },
    { kind: "group", key: "group:pinned:b", section: "pinned", group: "b", depth: 0 },
    { kind: "thread", key: "t", section: "pinned", group: "b" },
    { kind: "thread", key: "v", section: "pinned", group: "b" },
    { kind: "marker", marker: "pinned-divider" },
    { kind: "marker", marker: "active-placeholder" },
    { kind: "marker", marker: "settled-header" },
    { kind: "marker", marker: "settled-placeholder" },
  ];

  // regression: #179 review RF6, a reorder in Focus lost the hidden group above as its lower
  // bound, so the new order key sorted the focused group ahead of that group in All.
  it("keeps the hidden neighbours as bounds for the persisted order", () => {
    const drawn = filterSidebarItemsForFocus(all, "b", resolveFocusAnchorKey(all, "b"));
    expect(resolveSidebarDropTarget(drawn, "v", "t")?.bounds?.before ?? null).not.toBe("m");
    const target = resolveSidebarDropTarget(all, "v", "t");
    expect(target?.group).toBe("b");
    expect(target?.bounds?.before).toBe("m");
    expect(target?.pinnedOrder).toEqual(["m", "v", "t"]);
  });
});
