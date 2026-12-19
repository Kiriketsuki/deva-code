import {
  EnvironmentId,
  THREAD_GROUP_MAX_DEPTH,
  ThreadGroupId,
  ThreadGroupName,
  ThreadId,
  type ThreadGroup,
  type ThreadHierarchyRole,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadGroupTree,
  canNestThreadGroup,
  flattenGroupTreeForSection,
  formatGroupBreadcrumb,
  groupBreadcrumbPath,
  groupSubtreeIds,
  layoutThreadTopologyGraph,
  resolveThreadHierarchy,
  wouldCreateGroupCycle,
  type HierarchyThreadLike,
} from "./threadTopology.ts";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");

function makeGroup(
  id: string,
  name: string,
  parentGroupId?: string | null,
  pinned?: boolean,
): ThreadGroup {
  return {
    id: ThreadGroupId.make(id),
    name: ThreadGroupName.make(name),
    ...(parentGroupId !== undefined
      ? { parentGroupId: parentGroupId === null ? null : ThreadGroupId.make(parentGroupId) }
      : {}),
    ...(pinned !== undefined ? { pinned } : {}),
  };
}

function makeThread(id: string, overrides: Partial<HierarchyThreadLike> = {}): HierarchyThreadLike {
  return {
    environmentId: ENV_A,
    id: ThreadId.make(id),
    title: `Thread ${id}`,
    createdAt: `2026-01-01T00:00:${id.replace(/\D/g, "").padStart(2, "0").slice(-2)}Z`,
    ...overrides,
  };
}

function rectsOverlap(
  a: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe("threadTopology", () => {
  describe("buildThreadGroupTree & helpers", () => {
    it("builds a 4-level deep nested group tree with accurate depths, ancestors, and counts", () => {
      const g1 = makeGroup("g1", "Root");
      const g2 = makeGroup("g2", "Level 2", "g1");
      const g3 = makeGroup("g3", "Level 3", "g2");
      const g4 = makeGroup("g4", "Level 4", "g3");

      const threads = [
        makeThread("t1", { group: g1 }),
        makeThread("t2", { group: g2 }),
        makeThread("t3", { group: g3 }),
        makeThread("t4", { group: g4 }),
      ];

      const tree = buildThreadGroupTree(threads);
      expect(tree.rootGroupIds).toEqual(["g1"]);
      expect(tree.brokenCycleGroupIds).toEqual([]);

      const n1 = tree.nodesById.get("g1")!;
      const n2 = tree.nodesById.get("g2")!;
      const n3 = tree.nodesById.get("g3")!;
      const n4 = tree.nodesById.get("g4")!;

      expect(n1.depth).toBe(0);
      expect(n1.parentId).toBeNull();
      expect(n1.ancestorIds).toEqual([]);
      expect(n1.childGroupIds).toEqual(["g2"]);
      expect(n1.descendantGroupIds).toEqual(["g2", "g3", "g4"]);
      expect(n1.directMembers.map((t) => t.id)).toEqual(["t1"]);
      expect(n1.allMembers.map((t) => t.id)).toEqual(["t1", "t2", "t3", "t4"]);
      expect(n1.totalMemberCount).toBe(4);

      expect(n2.depth).toBe(1);
      expect(n2.ancestorIds).toEqual(["g1"]);
      expect(n3.depth).toBe(2);
      expect(n3.ancestorIds).toEqual(["g1", "g2"]);
      expect(n4.depth).toBe(3);
      expect(n4.ancestorIds).toEqual(["g1", "g2", "g3"]);
      expect(n4.totalMemberCount).toBe(1);

      expect(groupSubtreeIds(tree, "g2")).toEqual(["g2", "g3", "g4"]);
      expect(groupBreadcrumbPath("g4", tree).map((g) => g.id)).toEqual(["g1", "g2", "g3", "g4"]);
      expect(formatGroupBreadcrumb("g4", tree)).toBe("Root / Level 2 / Level 3 / Level 4");
    });

    it("promotes dangling parentGroupId to root and orders roots by highest-priority subtree member", () => {
      const danglingChild = makeGroup("orphan", "Orphan", "missing-parent");
      const rootA = makeGroup("a", "Group A");
      const childA = makeGroup("a1", "Sub A", "a");

      // childA appears at index 0 -> elevates rootA above orphan (index 1)
      const threads = [
        makeThread("t0", { group: childA }),
        makeThread("t1", { group: danglingChild }),
        makeThread("t2", { group: rootA }),
      ];

      const tree = buildThreadGroupTree(threads);
      expect(tree.rootGroupIds).toEqual(["a", "orphan"]);
      expect(tree.nodesById.get("orphan")!.parentId).toBeNull();
      expect(tree.nodesById.get("orphan")!.depth).toBe(0);
      expect(tree.nodesById.get("a")!.firstMemberIndex).toBe(0);
    });

    it("deterministically breaks cycles and self-cycles and records brokenCycleGroupIds", () => {
      const ga = makeGroup("ga", "A", "gc");
      const gb = makeGroup("gb", "B", "ga");
      const gc = makeGroup("gc", "C", "gb");
      const self = makeGroup("gself", "Self", "gself");

      const threads = [
        makeThread("t1", { group: ga }),
        makeThread("t2", { group: gb }),
        makeThread("t3", { group: gc }),
        makeThread("t4", { group: self }),
      ];

      const tree = buildThreadGroupTree(threads);
      // ga has the earliest firstMemberIndex (0) in the 3-cycle, so ga is promoted to root.
      expect(tree.brokenCycleGroupIds).toEqual(["ga", "gself"]);
      expect(tree.nodesById.get("ga")!.parentId).toBeNull();
      expect(tree.nodesById.get("gb")!.parentId).toBe("ga");
      expect(tree.nodesById.get("gc")!.parentId).toBe("gb");
      expect(tree.nodesById.get("gself")!.parentId).toBeNull();
    });

    it("enforces cycle-freedom and THREAD_GROUP_MAX_DEPTH = 4 including subtree height", () => {
      const g1 = makeGroup("g1", "L1");
      const g2 = makeGroup("g2", "L2", "g1");
      const g3 = makeGroup("g3", "L3", "g2");
      const g4 = makeGroup("g4", "L4", "g3");
      const branchRoot = makeGroup("b1", "Branch 1");
      const branchChild = makeGroup("b2", "Branch 2", "b1");
      const all = [g1, g2, g3, g4, branchRoot, branchChild];

      expect(THREAD_GROUP_MAX_DEPTH).toBe(4);
      expect(wouldCreateGroupCycle("g1", "g1", all)).toBe(true);
      expect(wouldCreateGroupCycle("g1", "g4", all)).toBe(true);
      expect(wouldCreateGroupCycle("g4", "g1", all)).toBe(false);

      // New sub-group under g3 (depth 3 -> child depth 4) is allowed; under g4 (depth 4 -> depth 5) is rejected.
      expect(canNestThreadGroup(null, "g3", all)).toBe(true);
      expect(canNestThreadGroup(null, "g4", all)).toBe(false);

      // Moving branchRoot (subtree height 1) under g2 (depth 2 -> 2 + 1 + 1 = 4) is allowed,
      // but under g3 (depth 3 -> 3 + 1 + 1 = 5) exceeds max depth 4.
      expect(canNestThreadGroup("b1", "g2", all)).toBe(true);
      expect(canNestThreadGroup("b1", "g3", all)).toBe(false);

      // Cycle rejected by canNestThreadGroup.
      expect(canNestThreadGroup("g1", "g2", all)).toBe(false);
    });

    it("anchors group-pinned threads at the top of root groups and nested sub-groups at depths 1-4", () => {
      const g1 = makeGroup("g1", "Root");
      const g2 = makeGroup("g2", "Depth 2", "g1");
      const g3 = makeGroup("g3", "Depth 3", "g2");
      const g4 = makeGroup("g4", "Depth 4", "g3");

      const threads = [
        makeThread("r-unpinned", { group: g1 }),
        makeThread("r-owner", { group: g1, groupPinnedAt: "2026-06-01T10:00:00.000Z" }),
        makeThread("d2-unpinned", { group: g2 }),
        makeThread("d2-owner", { group: g2, groupPinnedAt: "2026-06-01T10:00:00.000Z" }),
        makeThread("d3-unpinned", { group: g3 }),
        makeThread("d3-owner", { group: g3, groupPinnedAt: "2026-06-01T10:00:00.000Z" }),
        makeThread("d4-unpinned", { group: g4 }),
        makeThread("d4-owner", { group: g4, groupPinnedAt: "2026-06-01T10:00:00.000Z" }),
      ];

      const tree = buildThreadGroupTree(threads);
      expect(tree.nodesById.get("g1")!.directMembers.map((t) => t.id)).toEqual([
        "r-owner",
        "r-unpinned",
      ]);
      expect(tree.nodesById.get("g2")!.directMembers.map((t) => t.id)).toEqual([
        "d2-owner",
        "d2-unpinned",
      ]);
      expect(tree.nodesById.get("g3")!.directMembers.map((t) => t.id)).toEqual([
        "d3-owner",
        "d3-unpinned",
      ]);
      expect(tree.nodesById.get("g4")!.directMembers.map((t) => t.id)).toEqual([
        "d4-owner",
        "d4-unpinned",
      ]);
      expect(tree.nodesById.get("g1")!.pinnedMemberCount).toBe(1);
      expect(tree.nodesById.get("g4")!.pinnedMemberCount).toBe(1);

      // Unpinning restores original shelf/input order.
      const unpinnedThreads = threads.map((t) =>
        t.id === "r-owner" ? { ...t, groupPinnedAt: null } : t,
      );
      const unpinnedTree = buildThreadGroupTree(unpinnedThreads);
      expect(unpinnedTree.nodesById.get("g1")!.directMembers.map((t) => t.id)).toEqual([
        "r-unpinned",
        "r-owner",
      ]);
      expect(unpinnedTree.nodesById.get("g1")!.pinnedMemberCount).toBe(0);
    });

    it("orders multiple group-pinned threads by pinOrderKey then groupPinnedAt desc, and floats global pinnedAt above unpinned", () => {
      const g = makeGroup("g", "Workstream");
      const threads = [
        makeThread("unpinned-1", { group: g }),
        makeThread("global-pin", { group: g, pinnedAt: "2026-06-01T09:00:00.000Z" }),
        makeThread("unpinned-2", { group: g }),
        makeThread("gp-older", { group: g, groupPinnedAt: "2026-06-01T10:00:00.000Z" }),
        makeThread("gp-newer", { group: g, groupPinnedAt: "2026-06-01T12:00:00.000Z" }),
        makeThread("gp-key-b", {
          group: g,
          groupPinnedAt: "2026-06-01T08:00:00.000Z",
          pinOrderKey: "b",
        }),
        makeThread("gp-key-a", {
          group: g,
          groupPinnedAt: "2026-06-01T07:00:00.000Z",
          pinOrderKey: "a",
        }),
      ];

      const tree = buildThreadGroupTree(threads);
      expect(tree.nodesById.get("g")!.directMembers.map((t) => t.id)).toEqual([
        "gp-key-a",
        "gp-key-b",
        "gp-newer",
        "gp-older",
        "global-pin",
        "unpinned-1",
        "unpinned-2",
      ]);
      expect(tree.nodesById.get("g")!.pinnedMemberCount).toBe(4);
    });

    it("anchors pinned sub-groups above unpinned sibling sub-groups and canonicalizes group.pinned", () => {
      const root = makeGroup("root", "Root");
      const subA = makeGroup("sub-a", "Alpha", "root");
      const subBUnpinnedCopy = makeGroup("sub-b", "Beta", "root");
      const subBPinned = makeGroup("sub-b", "Beta", "root", true);
      const subC = makeGroup("sub-c", "Gamma", "root");

      const threads = [
        makeThread("t-root", { group: root }),
        makeThread("t-a", { group: subA }),
        makeThread("t-c", { group: subC }),
        makeThread("t-b1", { group: subBUnpinnedCopy }),
        makeThread("t-b2", { group: subBPinned }),
      ];

      const tree = buildThreadGroupTree(threads);
      const rootNode = tree.nodesById.get("root")!;
      expect(rootNode.childGroupIds).toEqual(["sub-b", "sub-a", "sub-c"]);
      expect(tree.nodesById.get("sub-b")!.pinned).toBe(true);
      expect(tree.nodesById.get("sub-b")!.group.pinned).toBe(true);
      expect(tree.nodesById.get("sub-a")!.pinned).toBe(false);
    });

    it("ignores and clears group.pinned on root groups and dangling groups promoted to root", () => {
      const rootA = makeGroup("root-a", "Alpha");
      const rootBPinned = makeGroup("root-b", "Beta", undefined, true);
      const orphanPinned = makeGroup("orphan", "Orphan", "missing-parent", true);

      const threads = [
        makeThread("t-a", { group: rootA }),
        makeThread("t-b", { group: rootBPinned }),
        makeThread("t-o", { group: orphanPinned }),
      ];

      const tree = buildThreadGroupTree(threads);
      // Root ordering follows shelf/input order, not stale group.pinned flags.
      expect(tree.rootGroupIds).toEqual(["root-a", "root-b", "orphan"]);
      expect(tree.nodesById.get("root-b")!.pinned).toBe(false);
      expect(tree.nodesById.get("root-b")!.group.pinned).toBeUndefined();
      expect(tree.nodesById.get("orphan")!.parentId).toBeNull();
      expect(tree.nodesById.get("orphan")!.pinned).toBe(false);
      expect(tree.nodesById.get("orphan")!.group.pinned).toBeUndefined();
    });
  });

  describe("flattenGroupTreeForSection", () => {
    it("recursively hides descendant groups and threads on parent collapse EXCEPT active routeThreadKey and its direct ancestors", () => {
      const root = makeGroup("root", "Root");
      const branchA = makeGroup("a", "Branch A", "root");
      const leafA = makeGroup("a1", "Leaf A", "a");
      const branchB = makeGroup("b", "Branch B", "root");

      const tRoot = makeThread("t-root", { group: root });
      const tA = makeThread("t-a", { group: branchA });
      const tActive = makeThread("t-active", { group: leafA });
      const tSibling = makeThread("t-sibling", { group: leafA });
      const tB = makeThread("t-b", { group: branchB });
      const tLoose = makeThread("t-loose");

      const threads = [tRoot, tA, tActive, tSibling, tB, tLoose];
      const keyOf = (t: HierarchyThreadLike) => `${t.environmentId}:${t.id}`;

      const flattened = flattenGroupTreeForSection({
        threads,
        isCollapsed: (groupId) => groupId === "root",
        getThreadKey: keyOf,
        activeThreadKey: keyOf(tActive),
      });

      const summary = flattened.map((item) =>
        item.kind === "group"
          ? `G:${item.groupId}:d${item.depth}:${item.ancestorGroupIds.join(">")}`
          : `T:${item.thread.id}:d${item.depth}`,
      );

      expect(summary).toEqual([
        "G:root:d0:",
        "G:a:d1:root",
        "G:a1:d2:root>a",
        "T:t-active:d2",
        "T:t-loose:d0",
      ]);
    });
  });

  describe("resolveThreadHierarchy", () => {
    it("resolves parent priority (hierarchyParentThreadId > lineage > delegatedFrom > forkedFrom) and handles cycles", () => {
      const root = makeThread("root", { hierarchyRole: "owner" as ThreadHierarchyRole });
      const orch = makeThread("orch", {
        hierarchyParentThreadId: ThreadId.make("root"),
        hierarchyRole: "orch" as ThreadHierarchyRole,
        // Even with lineage pointing elsewhere, hierarchyParentThreadId wins.
        lineage: { parentThreadId: ThreadId.make("other"), relationshipToParent: "fork" },
      });
      const forked = makeThread("forked", {
        lineage: { parentThreadId: ThreadId.make("orch"), relationshipToParent: "fork" },
      });
      const subagent = makeThread("sub", {
        lineage: { parentThreadId: ThreadId.make("orch"), relationshipToParent: "subagent" },
      });
      const delegated = makeThread("del", {
        environmentId: ENV_B,
        delegatedFrom: { environmentId: ENV_A, threadId: ThreadId.make("orch") },
      });
      const runFork = makeThread("runfork", {
        forkedFrom: {
          type: "run",
          threadId: ThreadId.make("root"),
          runId: "run-1" as never,
        },
      });
      const cycA = makeThread("cyc-a", {
        createdAt: "2026-01-01T00:00:01Z",
        hierarchyParentThreadId: ThreadId.make("cyc-b"),
      });
      const cycB = makeThread("cyc-b", {
        createdAt: "2026-01-01T00:00:02Z",
        hierarchyParentThreadId: ThreadId.make("cyc-a"),
      });

      const index = resolveThreadHierarchy([
        root,
        orch,
        forked,
        subagent,
        delegated,
        runFork,
        cycA,
        cycB,
      ]);

      const rootNode = index.nodesByKey.get(`${ENV_A}:root`)!;
      expect(rootNode.parentKey).toBeNull();
      expect(rootNode.hierarchyRole).toBe("owner");
      expect(rootNode.descendantCount).toBe(5); // orch + forked + subagent + delegated + runFork
      expect(rootNode.depth).toBe(0);

      const orchNode = index.nodesByKey.get(`${ENV_A}:orch`)!;
      expect(orchNode.parentKey).toBe(`${ENV_A}:root`);
      expect(orchNode.edgeKind).toBe("child");
      expect(orchNode.hierarchyRole).toBe("orch");
      expect(orchNode.depth).toBe(1);
      expect(orchNode.descendantCount).toBe(3);

      expect(index.nodesByKey.get(`${ENV_A}:forked`)!.edgeKind).toBe("fork");
      expect(index.nodesByKey.get(`${ENV_A}:sub`)!.edgeKind).toBe("subagent");
      expect(index.nodesByKey.get(`${ENV_B}:del`)!.parentKey).toBe(`${ENV_A}:orch`);
      expect(index.nodesByKey.get(`${ENV_B}:del`)!.edgeKind).toBe("delegated");
      expect(index.nodesByKey.get(`${ENV_A}:runfork`)!.parentKey).toBe(`${ENV_A}:root`);
      expect(index.nodesByKey.get(`${ENV_A}:runfork`)!.edgeKind).toBe("fork");

      // Cycle deterministically broken at cyc-a (earlier createdAt).
      expect(index.brokenCycleKeys).toEqual([`${ENV_A}:cyc-a`]);
      expect(index.nodesByKey.get(`${ENV_A}:cyc-a`)!.parentKey).toBeNull();
      expect(index.nodesByKey.get(`${ENV_A}:cyc-b`)!.parentKey).toBe(`${ENV_A}:cyc-a`);

      // includeSubagents: false filters subagents out.
      const withoutSub = resolveThreadHierarchy([root, orch, subagent], {
        includeSubagents: false,
      });
      expect(withoutSub.nodesByKey.has(`${ENV_A}:sub`)).toBe(false);
    });
  });

  describe("layoutThreadTopologyGraph", () => {
    it("produces deterministic non-overlapping boxes, nested cluster containment, Bezier paths, and singleton grid", () => {
      const parentGroup = makeGroup("gp", "Platform");
      const childGroupA = makeGroup("ga", "API", "gp");
      const childGroupB = makeGroup("gb", "Web", "gp");

      const threads: HierarchyThreadLike[] = [
        makeThread("p1", { group: parentGroup, hierarchyRole: "owner" }),
        makeThread("a1", {
          group: childGroupA,
          hierarchyParentThreadId: ThreadId.make("p1"),
          hierarchyRole: "build",
        }),
        makeThread("a2", {
          group: childGroupA,
          hierarchyParentThreadId: ThreadId.make("a1"),
          hierarchyRole: "test",
        }),
        makeThread("b1", {
          group: childGroupB,
          hierarchyParentThreadId: ThreadId.make("p1"),
          hierarchyRole: "build",
        }),
        // Disconnected structured component (no group, has edge)
        makeThread("d1"),
        makeThread("d2", { hierarchyParentThreadId: ThreadId.make("d1") }),
        // Isolated ungrouped singletons for singleton grid
        ...Array.from({ length: 6 }, (_, i) =>
          makeThread(`s${i + 1}`, { createdAt: `2026-01-02T00:00:0${i}Z` }),
        ),
      ];

      const layout1 = layoutThreadTopologyGraph(threads, { direction: "LR", groupPadding: 20 });
      const layout2 = layoutThreadTopologyGraph([...threads].reverse(), {
        direction: "LR",
        groupPadding: 20,
      });

      // Deterministic across input permutations.
      expect(
        layout1.nodes
          .map((n) => [n.threadKey, n.x, n.y])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ).toEqual(
        layout2.nodes
          .map((n) => [n.threadKey, n.x, n.y])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      );

      // No two nodes overlap.
      for (let i = 0; i < layout1.nodes.length; i += 1) {
        for (let j = i + 1; j < layout1.nodes.length; j += 1) {
          expect(rectsOverlap(layout1.nodes[i]!, layout1.nodes[j]!)).toBe(false);
        }
      }

      // Sibling group boxes do not overlap; parent group strictly encloses children with groupPadding.
      const boxP = layout1.groupBoxesById.get("gp")!;
      const boxA = layout1.groupBoxesById.get("ga")!;
      const boxB = layout1.groupBoxesById.get("gb")!;
      expect(rectsOverlap(boxA, boxB)).toBe(false);
      for (const childBox of [boxA, boxB]) {
        expect(boxP.x).toBeLessThanOrEqual(childBox.x - 20 + 0.1);
        expect(boxP.y).toBeLessThanOrEqual(childBox.y - 20 + 0.1);
        expect(boxP.x + boxP.width).toBeGreaterThanOrEqual(childBox.x + childBox.width + 20 - 0.1);
        expect(boxP.y + boxP.height).toBeGreaterThanOrEqual(
          childBox.y + childBox.height + 20 - 0.1,
        );
      }

      // Edges strictly advance in X (LR) and have valid SVG cubic Bezier path strings.
      expect(layout1.edges.length).toBe(4);
      for (const edge of layout1.edges) {
        expect(edge.path).toMatch(/^M -?\d+(\.\d+)? -?\d+(\.\d+)? C /);
        const src = layout1.nodesByKey.get(edge.sourceKey)!;
        const dst = layout1.nodesByKey.get(edge.targetKey)!;
        expect(dst.x).toBeGreaterThan(src.x);
      }

      // Singleton grid placed in multiple columns.
      const singletons = layout1.nodes.filter((n) => n.isSingleton);
      expect(singletons.length).toBe(6);
      const uniqueSingletonX = new Set(singletons.map((n) => n.x));
      expect(uniqueSingletonX.size).toBeGreaterThan(1);

      // TB direction strictly advances in Y.
      const layoutTB = layoutThreadTopologyGraph(threads, { direction: "TB" });
      for (const edge of layoutTB.edges) {
        const src = layoutTB.nodesByKey.get(edge.sourceKey)!;
        const dst = layoutTB.nodesByKey.get(edge.targetKey)!;
        expect(dst.y).toBeGreaterThan(src.y);
      }

      // Collapsing a sub-group hides its individual member nodes while keeping its cluster box.
      const collapsed = layoutThreadTopologyGraph(threads, {
        collapsedGroupIds: new Set(["ga"]),
      });
      expect(collapsed.nodesByKey.has(`${ENV_A}:a1`)).toBe(false);
      expect(collapsed.nodesByKey.has(`${ENV_A}:a2`)).toBe(false);
      expect(collapsed.groupBoxesById.get("ga")?.collapsed).toBe(true);
    });

    it("lays out 260+ nodes in under 50ms", () => {
      const groups: ThreadGroup[] = [];
      for (let g = 0; g < 12; g += 1) {
        const rootId = `r${g}`;
        groups.push(makeGroup(rootId, `Root ${g}`));
        groups.push(makeGroup(`c${g}`, `Child ${g}`, rootId));
        groups.push(makeGroup(`gc${g}`, `Grandchild ${g}`, `c${g}`));
      }

      const threads: HierarchyThreadLike[] = [];
      for (let i = 0; i < 260; i += 1) {
        const inStructured = i < 200;
        const group = inStructured ? groups[i % groups.length] : undefined;
        const parentId = inStructured && i % 5 !== 0 ? ThreadId.make(`n${i - (i % 5)}`) : undefined;
        threads.push(
          makeThread(`n${i}`, {
            createdAt: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
            ...(group ? { group } : {}),
            ...(parentId ? { hierarchyParentThreadId: parentId } : {}),
          }),
        );
      }

      // oxlint-disable-next-line deva/no-wall-clock-in-tests -- verifies 250+ node DAG layout latency budget (< 50ms)
      const start = performance.now();
      const layout = layoutThreadTopologyGraph(threads);
      // oxlint-disable-next-line deva/no-wall-clock-in-tests -- verifies 250+ node DAG layout latency budget (< 50ms)
      const elapsedMs = performance.now() - start;

      expect(layout.nodes.length).toBe(260);
      expect(layout.bounds.width).toBeGreaterThan(0);
      expect(layout.bounds.height).toBeGreaterThan(0);
      expect(elapsedMs).toBeLessThan(50);
    });
  });
});
