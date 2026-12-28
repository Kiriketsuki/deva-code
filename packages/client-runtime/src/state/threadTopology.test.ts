import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  THREAD_GROUP_MAX_DEPTH,
  ThreadGroupId,
  ThreadGroupName,
  ThreadId,
  type ThreadGroup,
  type ThreadHierarchyRole,
  type ThreadPullRequestLink,
  type ThreadPullRequestWatch,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { filterVisibleThreadListThreads } from "./threadList.ts";
import {
  buildThreadGroupTree,
  canNestThreadGroup,
  coordinationOwnStatusThread,
  formatCompactDescendantCount,
  flattenGroupTreeForSection,
  formatGroupBreadcrumb,
  groupBreadcrumbPath,
  groupSubtreeIds,
  hidesOwnWaitingStatus,
  layoutThreadTopologyGraph,
  resolveCoordinationBadge,
  resolveThreadCoordinationStates,
  resolveThreadHierarchy,
  threadCoordinationStatesEqual,
  wouldCreateGroupCycle,
  type CoordinationThreadLike,
  type DelegatedTaskThreadLike,
  type HierarchyThreadLike,
  type ThreadCoordinationState,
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

    it("enforces cycle-freedom and THREAD_GROUP_MAX_DEPTH = 3 including subtree height", () => {
      const g1 = makeGroup("g1", "L1");
      const g2 = makeGroup("g2", "L2", "g1");
      const g3 = makeGroup("g3", "L3", "g2");
      const branchRoot = makeGroup("b1", "Branch 1");
      const branchChild = makeGroup("b2", "Branch 2", "b1");
      const all = [g1, g2, g3, branchRoot, branchChild];

      expect(THREAD_GROUP_MAX_DEPTH).toBe(3);
      expect(wouldCreateGroupCycle("g1", "g1", all)).toBe(true);
      expect(wouldCreateGroupCycle("g1", "g3", all)).toBe(true);
      expect(wouldCreateGroupCycle("g3", "g1", all)).toBe(false);

      // New sub-group under g2 (depth 2 -> child depth 3) is allowed; under g3 (depth 3 -> depth 4) is rejected.
      expect(canNestThreadGroup(null, "g2", all)).toBe(true);
      expect(canNestThreadGroup(null, "g3", all)).toBe(false);

      // Moving branchRoot (subtree height 1) under g1 (depth 1 -> 1 + 1 + 1 = 3) is allowed,
      // but under g2 (depth 2 -> 2 + 1 + 1 = 4) exceeds max depth 3.
      expect(canNestThreadGroup("b1", "g1", all)).toBe(true);
      expect(canNestThreadGroup("b1", "g2", all)).toBe(false);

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

  describe("radial nexus layout", () => {
    type Rect = {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };
    const centerOf = (rect: Rect) => ({
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
    });
    const countOverlaps = (rects: readonly Rect[]) => {
      let overlaps = 0;
      for (let i = 0; i < rects.length; i += 1) {
        for (let j = i + 1; j < rects.length; j += 1) {
          if (rectsOverlap(rects[i]!, rects[j]!)) overlaps += 1;
        }
      }
      return overlaps;
    };
    const expectInsideBounds = (
      layout: ReturnType<typeof layoutThreadTopologyGraph>,
      point: { readonly x: number; readonly y: number },
    ) => {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(layout.bounds.width);
      expect(point.y).toBeLessThanOrEqual(layout.bounds.height);
    };
    const key = (id: string) => `${ENV_A}:${id}`;

    function buildTieredThreads(count: number, fanOut: number): HierarchyThreadLike[] {
      const groups = [
        makeGroup("ga", "Alpha"),
        makeGroup("gb", "Beta"),
        makeGroup("gc", "Gamma", "ga"),
      ];
      const threads: HierarchyThreadLike[] = [];
      for (let i = 0; i < count; i += 1) {
        const parentIndex = i < 6 ? null : Math.floor((i - 6) / fanOut);
        const group = i % 7 === 0 ? undefined : groups[i % groups.length];
        threads.push(
          makeThread(`n${i}`, {
            createdAt: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
            ...(group ? { group } : {}),
            ...(parentIndex !== null
              ? { hierarchyParentThreadId: ThreadId.make(`n${parentIndex}`) }
              : {}),
          }),
        );
      }
      return threads;
    }

    it("keeps LR as the default direction and leaves radial geometry empty off RADIAL", () => {
      const threads = [
        makeThread("p1"),
        makeThread("c1", { hierarchyParentThreadId: ThreadId.make("p1") }),
      ];
      expect(layoutThreadTopologyGraph(threads).direction).toBe("LR");
      expect(layoutThreadTopologyGraph(threads).radial).toBeNull();
      expect(layoutThreadTopologyGraph(threads, { direction: "TB" }).radial).toBeNull();
    });

    it("centers a single root on ring 0 and radiates children onto outer rings", () => {
      const threads = [
        makeThread("r1", { hierarchyRole: "owner" }),
        makeThread("c1", { hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c2", { hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c3", { hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("g1", { hierarchyParentThreadId: ThreadId.make("c1") }),
      ];
      const layout = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      expect(layout.direction).toBe("RADIAL");
      const radial = layout.radial!;
      expect(radial.hub.kind).toBe("root");
      expect(radial.hub.threadKey).toBe(key("r1"));
      expect(radial.hubEdges).toEqual([]);

      const root = layout.nodesByKey.get(key("r1"))!;
      expect(root.rank).toBe(0);
      expect(centerOf(root).x).toBeCloseTo(radial.hub.cx, 0);
      expect(centerOf(root).y).toBeCloseTo(radial.hub.cy, 0);

      const ring1 = radial.rings.find((ring) => ring.ring === 1)!;
      const ring2 = radial.rings.find((ring) => ring.ring === 2)!;
      expect(ring1.radius).toBeGreaterThan(0);
      expect(ring2.radius).toBeGreaterThan(ring1.radius);
      for (const [id, ring] of [
        ["c1", ring1],
        ["c2", ring1],
        ["c3", ring1],
        ["g1", ring2],
      ] as const) {
        const node = layout.nodesByKey.get(key(id))!;
        expect(node.rank).toBe(ring.ring);
        const c = centerOf(node);
        expect(Math.hypot(c.x - radial.hub.cx, c.y - radial.hub.cy)).toBeCloseTo(ring.radius, 0);
      }

      expect(layout.edges).toHaveLength(4);
      for (const edge of layout.edges) {
        expect(edge.path).toMatch(/^M -?\d+(\.\d+)? -?\d+(\.\d+)? C /);
        expect(edge.path).not.toContain("NaN");
      }
      expect(countOverlaps(layout.nodes)).toBe(0);
    });

    it("adds a virtual nexus hub with spokes to every root on ring 1 and keeps groups contiguous", () => {
      const groupA = makeGroup("ga", "Alpha");
      const groupB = makeGroup("gb", "Beta");
      const threads = [
        makeThread("a1", { group: groupA }),
        makeThread("b1", { group: groupB }),
        makeThread("a2", { group: groupA }),
        makeThread("u1"),
        makeThread("a3", { group: groupA, hierarchyParentThreadId: ThreadId.make("a1") }),
      ];
      const layout = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      const radial = layout.radial!;
      expect(radial.hub.kind).toBe("nexus");
      expect(radial.hub.threadKey).toBeNull();
      expect(radial.hub.radius).toBe(28);
      expectInsideBounds(layout, { x: radial.hub.cx, y: radial.hub.cy });

      const rootKeys = [key("a1"), key("a2"), key("b1"), key("u1")];
      expect(radial.hubEdges.map((edge) => edge.targetKey).sort()).toEqual([...rootKeys].sort());
      for (const edge of radial.hubEdges) {
        expect(edge.path).toMatch(/^M -?\d+(\.\d+)? -?\d+(\.\d+)? C /);
      }
      const ring1 = radial.rings.find((ring) => ring.ring === 1)!;
      for (const rootKey of rootKeys) {
        const node = layout.nodesByKey.get(rootKey)!;
        expect(node.rank).toBe(1);
        const c = centerOf(node);
        expect(Math.hypot(c.x - radial.hub.cx, c.y - radial.hub.cy)).toBeCloseTo(ring1.radius, 0);
      }
      expect(layout.nodesByKey.get(key("a3"))!.rank).toBe(2);

      // Alpha roots sit next to each other around the ring.
      const angleOf = (threadKey: string) => {
        const c = centerOf(layout.nodesByKey.get(threadKey)!);
        const raw = Math.atan2(c.y - radial.hub.cy, c.x - radial.hub.cx) + Math.PI / 2;
        return (raw + Math.PI * 4) % (Math.PI * 2);
      };
      const order = [...rootKeys].sort((a, b) => angleOf(a) - angleOf(b));
      const alphaPositions = order
        .map((threadKey, index) =>
          threadKey === key("a1") || threadKey === key("a2") ? index : -1,
        )
        .filter((index) => index >= 0);
      expect(alphaPositions[1]! - alphaPositions[0]!).toBe(1);
      expect(countOverlaps(layout.nodes)).toBe(0);
    });

    it("has zero card overlaps on a dense 48-node multi-tier graph and is deterministic", () => {
      const threads = buildTieredThreads(48, 3);
      const layout = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      const reversed = layoutThreadTopologyGraph([...threads].reverse(), { direction: "RADIAL" });
      expect(layout.nodes).toHaveLength(48);
      expect(countOverlaps(layout.nodes)).toBe(0);
      expect(new Set(layout.nodes.map((node) => node.rank)).size).toBeGreaterThan(2);
      const snapshot = (l: typeof layout) =>
        l.nodes
          .map((n) => `${n.threadKey}@${n.x},${n.y}`)
          .sort()
          .join("|");
      expect(snapshot(reversed)).toBe(snapshot(layout));
      expect(reversed.radial).toEqual(layout.radial);
      for (const node of layout.nodes) {
        expectInsideBounds(layout, node);
        expectInsideBounds(layout, { x: node.x + node.width, y: node.y + node.height });
      }
    });

    it("lays out 260 radial nodes with zero overlaps in under 50ms", () => {
      const threads = buildTieredThreads(260, 4);
      // oxlint-disable-next-line deva/no-wall-clock-in-tests -- verifies the radial layout latency budget (< 50ms)
      const start = performance.now();
      const layout = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      // oxlint-disable-next-line deva/no-wall-clock-in-tests -- verifies the radial layout latency budget (< 50ms)
      const elapsedMs = performance.now() - start;
      expect(layout.nodes).toHaveLength(260);
      expect(countOverlaps(layout.nodes)).toBe(0);
      expect(elapsedMs).toBeLessThan(50);
      const again = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      expect(again.nodes.map((n) => [n.threadKey, n.x, n.y])).toEqual(
        layout.nodes.map((n) => [n.threadKey, n.x, n.y]),
      );
    });

    it("exposes full-circle, partial wedge, single-member, and nested group sectors", () => {
      const root = makeGroup("g0", "Root");
      const nested = makeGroup("g1", "Nested", "g0");
      const solo = makeGroup("g2", "Solo");
      const threads = [
        makeThread("r1", { group: root }),
        makeThread("c1", { group: nested, hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c2", { group: nested, hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c3", { group: solo, hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c4", { hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("c5", { hierarchyParentThreadId: ThreadId.make("r1") }),
        makeThread("g1", { group: nested, hierarchyParentThreadId: ThreadId.make("c1") }),
      ];
      const layout = layoutThreadTopologyGraph(threads, { direction: "RADIAL" });
      const sectors = layout.radial!.groupSectors;
      const byId = new Map(sectors.map((sector) => [sector.groupId, sector]));
      expect([...byId.keys()].sort()).toEqual(["g0", "g1", "g2"]);
      expect(sectors[0]!.groupId).toBe("g0");

      const rootSector = byId.get("g0")!;
      expect(rootSector.isFullCircle).toBe(true);
      expect(rootSector.depth).toBe(0);
      expect(rootSector.parentGroupId).toBeNull();
      expect(rootSector.totalMemberCount).toBe(4);
      expect([...rootSector.memberKeys].sort()).toEqual(
        [key("c1"), key("c2"), key("g1"), key("r1")].sort(),
      );

      const nestedSector = byId.get("g1")!;
      expect(nestedSector.isFullCircle).toBe(false);
      expect(nestedSector.depth).toBe(1);
      expect(nestedSector.parentGroupId).toBe("g0");
      expect(nestedSector.outerRadius).toBeLessThan(rootSector.outerRadius);
      expect(nestedSector.path).toMatch(/ A /);

      const soloSector = byId.get("g2")!;
      expect(soloSector.isFullCircle).toBe(false);
      expect(soloSector.memberKeys).toEqual([key("c3")]);

      for (const sector of sectors) {
        expect(sector.path).toMatch(/^M /);
        expect(sector.path).toMatch(/Z$/);
        expect(sector.path).not.toContain("NaN");
        expect(sector.cx).toBe(layout.radial!.hub.cx);
        expectInsideBounds(layout, { x: sector.labelX, y: sector.labelY });
      }
      for (let i = 0; i < sectors.length; i += 1) {
        for (let j = i + 1; j < sectors.length; j += 1) {
          const a = sectors[i]!;
          const b = sectors[j]!;
          expect(Math.hypot(a.labelX - b.labelX, a.labelY - b.labelY)).toBeGreaterThanOrEqual(14);
        }
      }
      expect(layout.groupBoxes).toEqual([]);
    });
  });

  describe("delegated tasks versus provider lookups", () => {
    function makeSubagent(
      id: string,
      parentId: string,
      creationSource: "provider" | "server",
    ): DelegatedTaskThreadLike {
      return {
        ...makeThread(id),
        lineage: {
          parentThreadId: ThreadId.make(parentId),
          relationshipToParent: "subagent",
        },
        source: { pendingRuntimeRequest: null, creationSource },
      };
    }

    const parent = makeThread("parent");
    const task = makeSubagent("task", "parent", "server");
    const lookup = makeSubagent("lookup", "parent", "provider");
    const grandTask = makeSubagent("grand", "task", "server");
    const all = [parent, task, lookup, grandTask];
    const keys = (index: { readonly nodesByKey: ReadonlyMap<string, unknown> }) =>
      [...index.nodesByKey.keys()].sort();

    it("keeps legacy behavior when includeSubagents is false and no task flag is set", () => {
      expect(keys(resolveThreadHierarchy(all, { includeSubagents: false }))).toEqual([
        `${ENV_A}:parent`,
      ]);
    });

    it("shows tasks but not lookups when only includeDelegatedTasks is set", () => {
      const index = resolveThreadHierarchy(all, {
        includeSubagents: false,
        includeDelegatedTasks: true,
      });
      expect(keys(index)).toEqual([`${ENV_A}:grand`, `${ENV_A}:parent`, `${ENV_A}:task`]);
      expect(index.nodesByKey.get(`${ENV_A}:task`)!.parentKey).toBe(`${ENV_A}:parent`);
      expect(index.nodesByKey.get(`${ENV_A}:grand`)!.parentKey).toBe(`${ENV_A}:task`);
    });

    it("shows everything when includeSubagents is true and the task flag is omitted", () => {
      expect(keys(resolveThreadHierarchy(all, { includeSubagents: true }))).toEqual([
        `${ENV_A}:grand`,
        `${ENV_A}:lookup`,
        `${ENV_A}:parent`,
        `${ENV_A}:task`,
      ]);
      expect(keys(resolveThreadHierarchy(all))).toHaveLength(4);
    });

    it("hides tasks but shows lookups when only includeDelegatedTasks is false", () => {
      expect(
        keys(resolveThreadHierarchy(all, { includeSubagents: true, includeDelegatedTasks: false })),
      ).toEqual([`${ENV_A}:lookup`, `${ENV_A}:parent`]);
    });

    it("lays out tasks by default and adds lookups when the lookup toggle is on", () => {
      const withoutLookups = layoutThreadTopologyGraph(all, {
        includeSubagents: false,
        includeDelegatedTasks: true,
      });
      expect(withoutLookups.nodes.map((node) => node.threadKey).sort()).toEqual([
        `${ENV_A}:grand`,
        `${ENV_A}:parent`,
        `${ENV_A}:task`,
      ]);
      expect(withoutLookups.edges.map((edge) => edge.kind)).toEqual(["subagent", "subagent"]);

      const withLookups = layoutThreadTopologyGraph(all, {
        includeSubagents: true,
        includeDelegatedTasks: true,
      });
      expect(withLookups.nodes).toHaveLength(4);
    });

    it("lays out the legacy way without the task flag", () => {
      const legacy = layoutThreadTopologyGraph(all, { includeSubagents: false });
      expect(legacy.nodes.map((node) => node.threadKey)).toEqual([`${ENV_A}:parent`]);
    });

    it("keeps a cross-environment delegated thread when subagents are off", () => {
      const delegated = makeThread("del", {
        environmentId: ENV_B,
        delegatedFrom: { environmentId: ENV_A, threadId: ThreadId.make("parent") },
      });
      const layout = layoutThreadTopologyGraph([parent, delegated], {
        includeSubagents: false,
        includeDelegatedTasks: true,
      });
      expect(layout.nodes).toHaveLength(2);
      expect(layout.edges.map((edge) => edge.kind)).toEqual(["delegated"]);
    });
  });

  describe("resolveThreadCoordinationStates", () => {
    const PROVIDER_ID = ProviderInstanceId.make("codex");
    const RUN_ID = RunId.make("run-1");

    function makeRuntime(
      status: NonNullable<CoordinationThreadLike["runtime"]>["status"],
      overrides: Partial<NonNullable<CoordinationThreadLike["runtime"]>> = {},
    ): NonNullable<CoordinationThreadLike["runtime"]> {
      return {
        status,
        activeRunId: status === "running" || status === "preparing" ? RUN_ID : null,
        providerInstanceId: PROVIDER_ID,
        providerName: "Codex",
        lastError: status === "failed" ? "boom" : null,
        updatedAt: "2026-06-01T12:00:00.000Z",
        ...overrides,
      };
    }

    function makePrLink(
      number: number,
      watch?: Partial<ThreadPullRequestWatch>,
      source: ThreadPullRequestLink["source"] = "created",
    ): ThreadPullRequestLink {
      return {
        host: "github.com",
        repository: "deva/deva-code",
        number,
        url: `https://github.com/deva/deva-code/pull/${number}`,
        source,
        linkedAt: "2026-06-01T10:00:00.000Z",
        snapshot: null,
        stack: null,
        ...(watch
          ? {
              watch: {
                startedAt: "2026-06-01T10:00:00.000Z",
                headSha: "abc123",
                failedChecks: [],
                passed: false,
                passedChecks: [],
                remarksThrough: "2026-06-01T10:00:00.000Z",
                remarkIds: [],
                conflicting: false,
                wakes: 0,
                ...watch,
              },
            }
          : {}),
      };
    }

    function makeCoordThread(
      id: string,
      overrides: Partial<CoordinationThreadLike> = {},
    ): CoordinationThreadLike {
      return {
        environmentId: ENV_A,
        id: ThreadId.make(id),
        title: `Thread ${id}`,
        createdAt: "2026-06-01T10:00:00.000Z",
        archivedAt: null,
        deletedAt: null,
        settledOverride: null,
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingSubagentRequest: null,
        runtime: null,
        latestRun: null,
        pullRequests: [],
        ...overrides,
      };
    }

    it("an idle helper row counts for its parent once, and only while its item is open", () => {
      // The server sends such a row while the helper has an open item.
      const rootThreadId = ThreadId.make("p-items");
      const base = { archivedAt: null, projectId: ProjectId.make("project") };
      const parent = {
        ...makeCoordThread(rootThreadId),
        ...base,
        lineage: { parentThreadId: null, rootThreadId, relationshipToParent: null },
      };
      const helper = {
        ...makeCoordThread("c-items"),
        ...base,
        lineage: {
          parentThreadId: rootThreadId,
          rootThreadId,
          relationshipToParent: "subagent" as const,
        },
      };
      const parentKey = `${ENV_A}:${rootThreadId}`;
      expect(filterVisibleThreadListThreads([parent, helper])).toEqual([parent]);
      expect(resolveThreadCoordinationStates([parent, helper]).get(parentKey)).toEqual(
        resolveThreadCoordinationStates([parent]).get(parentKey),
      );
      const open = resolveThreadCoordinationStates([parent, helper], {
        openNeedsYouThreadKeys: new Set([`${ENV_A}:${helper.id}`]),
      }).get(parentKey);
      expect(open).toMatchObject({ status: "child_needs_attention", attentionChildCount: 1 });
      expect(resolveCoordinationBadge(open, "ready")).toBe("child_needs_attention");
    });

    it("resolves all 6 coordination statuses with exact precedence", () => {
      const parentAttention = makeCoordThread("p-attn", {
        runtime: makeRuntime("running"),
      });
      const childApproval = makeCoordThread("c-approval", {
        hierarchyParentThreadId: parentAttention.id,
        hasPendingApprovals: true,
      });

      const parentWorking = makeCoordThread("p-working", {
        runtime: makeRuntime("running"),
      });
      const childWorkingForParent = makeCoordThread("c-working", {
        hierarchyParentThreadId: parentWorking.id,
        runtime: makeRuntime("running"),
      });

      const parentWaitingOnChild = makeCoordThread("p-waiting");
      const childBusy = makeCoordThread("c-busy", {
        hierarchyParentThreadId: parentWaitingOnChild.id,
        runtime: makeRuntime("preparing"),
      });

      const parentBlockedWait = makeCoordThread("p-blocked", {
        blockedOnThreadWait: true,
      });

      const parentWaitingOnPr = makeCoordThread("p-pr", {
        pullRequests: [
          makePrLink(101, { passed: false }),
          makePrLink(102, { passed: true, failedChecks: ["ci/test"] }),
          makePrLink(103, { passed: true, conflicting: true }),
          makePrLink(104, { passed: true }),
          makePrLink(105, { passed: false }, "stack-dismissed"),
        ],
      });

      const settledWithPr = makeCoordThread("p-settled", {
        settledOverride: "settled",
        pullRequests: [makePrLink(201, { passed: false })],
      });

      const idleThread = makeCoordThread("p-idle");

      const states = resolveThreadCoordinationStates([
        parentAttention,
        childApproval,
        parentWorking,
        childWorkingForParent,
        parentWaitingOnChild,
        childBusy,
        parentBlockedWait,
        parentWaitingOnPr,
        settledWithPr,
        idleThread,
      ]);

      // 1. child_needs_attention beats parent working
      expect(states.get(`${ENV_A}:p-attn`)).toMatchObject({
        ownWorking: true,
        status: "child_needs_attention",
        runningChildCount: 0,
        attentionChildCount: 1,
        totalActiveChildCount: 1,
        watchedPullRequestCount: 0,
        activeChildren: [
          {
            threadKey: `${ENV_A}:c-approval`,
            title: "Thread c-approval",
            status: "needs_attention",
            reason: "approval",
          },
        ],
      });

      // 2. parent working beats waiting_on_children while still tracking runningChildCount
      expect(states.get(`${ENV_A}:p-working`)).toMatchObject({
        ownWorking: true,
        status: "working",
        runningChildCount: 1,
        attentionChildCount: 0,
        totalActiveChildCount: 1,
        watchedPullRequestCount: 0,
        activeChildren: [
          {
            threadKey: `${ENV_A}:c-working`,
            title: "Thread c-working",
            status: "working",
            reason: "working",
          },
        ],
      });

      // 3. waiting_on_children via running child or blockedOnThreadWait
      expect(states.get(`${ENV_A}:p-waiting`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:p-waiting`)?.runningChildCount).toBe(1);
      expect(states.get(`${ENV_A}:p-blocked`)?.status).toBe("waiting_on_children");

      // 4. waiting_on_pr counts only visible pending/failing/conflicting watched PRs (101, 102, 103)
      expect(states.get(`${ENV_A}:p-pr`)?.status).toBe("waiting_on_pr");
      expect(states.get(`${ENV_A}:p-pr`)?.watchedPullRequestCount).toBe(3);

      // 5. settled ignores waiting_on_pr
      expect(states.get(`${ENV_A}:p-settled`)?.status).toBe("settled");
      expect(states.get(`${ENV_A}:p-settled`)?.watchedPullRequestCount).toBe(1);

      // 6. idle
      expect(states.get(`${ENV_A}:p-idle`)?.status).toBe("idle");
    });

    it("rolls up transitively across Owner -> Orch -> Build tiers, subagents, and cross-env delegations", () => {
      const owner = makeCoordThread("owner", { title: "Owner: release" });
      const orch = makeCoordThread("orch", {
        title: "Orch: topology",
        hierarchyParentThreadId: owner.id,
      });
      const build = makeCoordThread("build", {
        title: "Build: indicators",
        hierarchyParentThreadId: orch.id,
        runtime: makeRuntime("running"),
      });
      const subagent = makeCoordThread("sub", {
        title: "Subagent: lint",
        lineage: { parentThreadId: build.id, relationshipToParent: "subagent" },
        hasPendingUserInput: true,
      });
      const delegated = makeCoordThread("del", {
        environmentId: ENV_B,
        title: "Remote: test",
        delegatedFrom: { environmentId: ENV_A, threadId: orch.id },
        runtime: makeRuntime("idle"),
      });

      const states = resolveThreadCoordinationStates([owner, orch, build, subagent, delegated]);

      const ownerState = states.get(`${ENV_A}:owner`)!;
      expect(ownerState.status).toBe("child_needs_attention");
      expect(ownerState.attentionChildCount).toBe(1);
      expect(ownerState.runningChildCount).toBe(2);
      expect(ownerState.totalActiveChildCount).toBe(3);
      expect(ownerState).toMatchObject({
        directActiveCount: 0,
        nestedActiveCount: 3,
        nestedRunningCount: 2,
        nestedAttentionCount: 1,
      });
      expect(ownerState.activeChildren).toMatchObject([
        {
          threadKey: `${ENV_A}:sub`,
          environmentId: ENV_A,
          threadId: ThreadId.make("sub"),
          depth: 3,
          parentThreadKey: `${ENV_A}:build`,
          parentTitle: "Build: indicators",
          isDelegated: true,
          title: "Subagent: lint",
          status: "needs_attention",
          reason: "input",
        },
        {
          threadKey: `${ENV_A}:build`,
          environmentId: ENV_A,
          threadId: ThreadId.make("build"),
          depth: 2,
          parentThreadKey: `${ENV_A}:orch`,
          parentTitle: "Orch: topology",
          isDelegated: false,
          title: "Build: indicators",
          status: "working",
          reason: "working",
        },
        {
          threadKey: `${ENV_B}:del`,
          environmentId: ENV_B,
          threadId: ThreadId.make("del"),
          depth: 2,
          parentThreadKey: `${ENV_A}:orch`,
          parentTitle: "Orch: topology",
          isDelegated: true,
          title: "Remote: test",
          status: "waiting",
          reason: "waiting",
        },
      ]);

      const orchState = states.get(`${ENV_A}:orch`)!;
      expect(orchState.status).toBe("child_needs_attention");
      expect(orchState.totalActiveChildCount).toBe(3);
      expect(orchState).toMatchObject({
        directRunningCount: 2,
        nestedAttentionCount: 1,
        directActiveCount: 2,
        nestedActiveCount: 1,
      });
      expect(orchState.activeChildren[1]).toMatchObject({ depth: 1, parentTitle: null });
    });

    it("excludes forks, settled children, archived children, and deleted children", () => {
      const parent = makeCoordThread("parent");
      const lineageFork = makeCoordThread("fork-1", {
        lineage: { parentThreadId: parent.id, relationshipToParent: "fork" },
        hasPendingApprovals: true,
      });
      const runFork = makeCoordThread("fork-2", {
        forkedFrom: { type: "run", threadId: parent.id, runId: RUN_ID },
        runtime: makeRuntime("running"),
      });
      const settledChild = makeCoordThread("settled-child", {
        hierarchyParentThreadId: parent.id,
        settledOverride: "settled",
        hasPendingApprovals: true,
      });
      const archivedChild = makeCoordThread("archived-child", {
        hierarchyParentThreadId: parent.id,
        archivedAt: "2026-06-01T11:00:00.000Z",
        runtime: makeRuntime("running"),
      });
      const deletedChild = makeCoordThread("deleted-child", {
        hierarchyParentThreadId: parent.id,
        deletedAt: "2026-06-01T11:00:00.000Z",
        hasPendingUserInput: true,
      });

      const states = resolveThreadCoordinationStates([
        parent,
        lineageFork,
        runFork,
        settledChild,
        archivedChild,
        deletedChild,
      ]);

      expect(states.has(`${ENV_A}:archived-child`)).toBe(false);
      expect(states.has(`${ENV_A}:deleted-child`)).toBe(false);
      expect(states.get(`${ENV_A}:parent`)).toMatchObject({
        ownWorking: false,
        status: "idle",
        runningChildCount: 0,
        attentionChildCount: 0,
        totalActiveChildCount: 0,
        watchedPullRequestCount: 0,
        activeChildren: [],
      });
    });

    it("attributes excess shell counts at the reporting depth and orders peers by depth first", () => {
      const owner = makeCoordThread("owner", {
        runningSubagentCount: 5,
        pendingSubagentRequest: "approval",
      });
      const orch = makeCoordThread("orch", {
        hierarchyParentThreadId: owner.id,
        runningSubagentCount: 2,
        pendingSubagentRequest: "approval",
        settledOverride: "settled",
      });
      const remote = makeCoordThread("remote", {
        hierarchyParentThreadId: owner.id,
        remoteWorking: true,
      });
      const build = makeCoordThread("a", {
        hierarchyParentThreadId: orch.id,
        runtime: makeRuntime("running"),
      });
      const direct = makeCoordThread("z", {
        hierarchyParentThreadId: owner.id,
        runtime: makeRuntime("running"),
      });
      const states = resolveThreadCoordinationStates([owner, orch, remote, build, direct]);
      const state = states.get(`${ENV_A}:owner`)!;
      expect(state).toMatchObject({
        directRunningCount: 2,
        nestedRunningCount: 3,
        runningChildCount: 5,
        directAttentionCount: 0,
        nestedAttentionCount: 1,
        attentionChildCount: 1,
        directActiveCount: 2,
        nestedActiveCount: 4,
        totalActiveChildCount: 6,
      });
      expect(state.activeChildren.map((c) => [c.threadId, c.depth])).toEqual([
        [direct.id, 1],
        [build.id, 2],
      ]);
      expect(states.get(`${ENV_A}:orch`)).toMatchObject({
        directRunningCount: 2,
        directAttentionCount: 1,
        nestedActiveCount: 0,
      });
      expect(formatCompactDescendantCount(4, 0)).toBe("4");
      expect(formatCompactDescendantCount(4, 2)).toBe("4+2");
      expect(formatCompactDescendantCount(0, 2)).toBe("0+2");
    });

    it("applies pendingSubagentRequest and runningSubagentCount shell-summary fallbacks", () => {
      const withPendingSubagent = makeCoordThread("p-sub-req", {
        pendingSubagentRequest: "approval",
      });
      const withRunningSubagents = makeCoordThread("p-sub-run", {
        runningSubagentCount: 3,
      });
      const withPartialChildren = makeCoordThread("p-partial", {
        runningSubagentCount: 4,
      });
      const visibleChild = makeCoordThread("c-vis", {
        hierarchyParentThreadId: withPartialChildren.id,
        runtime: makeRuntime("running"),
      });

      const states = resolveThreadCoordinationStates([
        withPendingSubagent,
        withRunningSubagents,
        withPartialChildren,
        visibleChild,
      ]);

      expect(states.get(`${ENV_A}:p-sub-req`)?.status).toBe("child_needs_attention");
      expect(states.get(`${ENV_A}:p-sub-req`)?.attentionChildCount).toBe(1);
      expect(states.get(`${ENV_A}:p-sub-req`)?.totalActiveChildCount).toBe(1);

      expect(states.get(`${ENV_A}:p-sub-run`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:p-sub-run`)?.runningChildCount).toBe(3);
      expect(states.get(`${ENV_A}:p-sub-run`)?.totalActiveChildCount).toBe(3);

      expect(states.get(`${ENV_A}:p-partial`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:p-partial`)?.runningChildCount).toBe(4);
      expect(states.get(`${ENV_A}:p-partial`)?.totalActiveChildCount).toBe(4);
    });

    it("survives parent cycles safely without self-counting or infinite recursion", () => {
      const cycA = makeCoordThread("cyc-a", {
        hierarchyParentThreadId: ThreadId.make("cyc-b"),
        runtime: makeRuntime("running"),
      });
      const cycB = makeCoordThread("cyc-b", {
        hierarchyParentThreadId: ThreadId.make("cyc-a"),
      });
      const selfCyc = makeCoordThread("self-cyc", {
        hierarchyParentThreadId: ThreadId.make("self-cyc"),
        runtime: makeRuntime("running"),
      });

      const states = resolveThreadCoordinationStates([cycA, cycB, selfCyc]);

      expect(states.get(`${ENV_A}:cyc-b`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:cyc-b`)).toMatchObject({
        runningChildCount: 1,
        directActiveCount: 1,
        nestedActiveCount: 0,
      });
      expect(states.get(`${ENV_A}:cyc-a`)?.status).toBe("working");
      expect(states.get(`${ENV_A}:cyc-a`)?.runningChildCount).toBe(0);
      expect(states.get(`${ENV_A}:self-cyc`)?.status).toBe("working");
      expect(states.get(`${ENV_A}:self-cyc`)?.runningChildCount).toBe(0);
    });

    it("orders activeChildren deterministically and respects lastVisitedAtByKey for seen failures", () => {
      const parent = makeCoordThread("parent");
      const waitingZ = makeCoordThread("w-z", {
        title: "Zeta wait",
        hierarchyParentThreadId: parent.id,
        runtime: makeRuntime("idle"),
      });
      const workingB = makeCoordThread("work-b", {
        title: "Beta build",
        hierarchyParentThreadId: parent.id,
        runtime: makeRuntime("running"),
      });
      const workingA = makeCoordThread("work-a", {
        title: "Alpha build",
        hierarchyParentThreadId: parent.id,
        runtime: makeRuntime("running"),
      });
      const attentionUnseenFail = makeCoordThread("fail-unseen", {
        title: "Omega failed",
        hierarchyParentThreadId: parent.id,
        runtime: makeRuntime("failed"),
        latestRun: {
          runId: RUN_ID,
          status: "failed",
          requestedAt: "2026-06-01T11:00:00.000Z",
          startedAt: "2026-06-01T11:00:00.000Z",
          completedAt: "2026-06-01T11:05:00.000Z",
          assistantMessageId: null,
        },
      });
      const attentionLimited = makeCoordThread("limit-a", {
        title: "Alpha limited",
        hierarchyParentThreadId: parent.id,
        runtime: makeRuntime("failed", { lastErrorClass: "usage_limit" }),
      });

      const beforeVisit = resolveThreadCoordinationStates(
        [parent, waitingZ, workingB, workingA, attentionUnseenFail, attentionLimited],
        {
          lastVisitedAtByKey: {
            [`${ENV_A}:fail-unseen`]: "2026-06-01T11:00:00.000Z",
          },
        },
      );
      expect(
        beforeVisit.get(`${ENV_A}:parent`)?.activeChildren.map((c) => [c.title, c.reason]),
      ).toEqual([
        ["Alpha limited", "limited"],
        ["Omega failed", "failed"],
        ["Alpha build", "working"],
        ["Beta build", "working"],
        ["Zeta wait", "waiting"],
      ]);

      // Once visited after failure completedAt, the seen failure settles out of attentionChildren.
      const afterVisit = resolveThreadCoordinationStates(
        [parent, waitingZ, workingB, workingA, attentionUnseenFail, attentionLimited],
        {
          lastVisitedAtByKey: {
            [`${ENV_A}:fail-unseen`]: "2026-06-01T11:10:00.000Z",
          },
        },
      );
      expect(afterVisit.get(`${ENV_A}:parent`)?.attentionChildCount).toBe(1);
      expect(afterVisit.get(`${ENV_A}:parent`)?.activeChildren.map((c) => c.title)).toEqual([
        "Alpha limited",
        "Alpha build",
        "Beta build",
        "Zeta wait",
      ]);
    });

    it("limits a header rollup to the requested root while retaining its descendants", () => {
      const owner = makeCoordThread("owner");
      const child = makeCoordThread("child", {
        hierarchyParentThreadId: owner.id,
        runtime: makeRuntime("running"),
      });
      const threads = [owner, child, makeCoordThread("other")];
      const rootKey = `${ENV_A}:owner`;
      const states = resolveThreadCoordinationStates(threads, { rootKey });
      expect([...states.keys()]).toEqual([rootKey]);
      expect(states.get(rootKey)?.directActiveCount).toBe(1);
      expect(states.get(rootKey)).toEqual(resolveThreadCoordinationStates(threads).get(rootKey));
    });

    it("compares coordination states accurately with threadCoordinationStatesEqual", () => {
      const parent = makeCoordThread("parent");
      const a = resolveThreadCoordinationStates([
        parent,
        makeCoordThread("c1", {
          title: "Child 1",
          hierarchyParentThreadId: parent.id,
          runtime: makeRuntime("running"),
        }),
      ]).get(`${ENV_A}:parent`)!;
      const b = {
        ...a,
        activeChildren: [{ ...a.activeChildren[0]! }],
      };
      const c = {
        ...a,
        activeChildren: [{ ...a.activeChildren[0]!, title: "Child 1 renamed" }],
      };

      expect(threadCoordinationStatesEqual(undefined, undefined)).toBe(true);
      expect(threadCoordinationStatesEqual(a, undefined)).toBe(false);
      expect(threadCoordinationStatesEqual(a, b)).toBe(true);
      expect(threadCoordinationStatesEqual(a, c)).toBe(false);
      for (const change of [
        { ownWorking: true },
        { directRunningCount: 0 },
        { nestedRunningCount: 1 },
        { directAttentionCount: 1 },
        { nestedAttentionCount: 1 },
        { directActiveCount: 0 },
        { nestedActiveCount: 1 },
      ]) {
        expect(threadCoordinationStatesEqual(a, { ...a, ...change })).toBe(false);
      }
      for (const change of [
        { environmentId: ENV_B },
        { threadId: parent.id },
        { depth: 2 },
        { parentThreadKey: "another" },
        { parentTitle: "Another" },
        { isDelegated: true },
      ]) {
        expect(
          threadCoordinationStatesEqual(a, {
            ...a,
            activeChildren: [{ ...a.activeChildren[0]!, ...change }],
          }),
        ).toBe(false);
      }
      expect(threadCoordinationStatesEqual(a, { ...a, status: "idle" })).toBe(false);
      expect(threadCoordinationStatesEqual(a, { ...a, watchedPullRequestCount: 1 })).toBe(false);
    });

    // regression: #27 review F1, rolled-up child proxy fields made an idle Orch read as its own state.
    it("keeps an intermediate parent's own status apart from rolled-up child requests", () => {
      const owner = makeCoordThread("owner", { pendingSubagentRequest: "approval" });
      const orch = makeCoordThread("orch", {
        hierarchyParentThreadId: owner.id,
        pendingSubagentRequest: "approval",
      });
      const subagent = makeCoordThread("sub", {
        title: "Subagent: lint",
        lineage: { parentThreadId: orch.id, relationshipToParent: "subagent" },
        hasPendingApprovals: true,
      });

      const states = resolveThreadCoordinationStates([owner, orch, subagent]);

      const orchState = states.get(`${ENV_A}:orch`)!;
      expect(orchState.status).toBe("child_needs_attention");
      expect(orchState.attentionChildCount).toBe(1);
      const ownerState = states.get(`${ENV_A}:owner`)!;
      expect(ownerState.attentionChildCount).toBe(1);
      expect(ownerState.totalActiveChildCount).toBe(1);
      expect(ownerState.activeChildren.map((child) => child.threadKey)).toEqual([`${ENV_A}:sub`]);
    });

    it("rolls up an unloaded grandchild request once across every flagged ancestor", () => {
      const owner = makeCoordThread("owner", { pendingSubagentRequest: "approval" });
      const orch = makeCoordThread("orch", {
        hierarchyParentThreadId: owner.id,
        pendingSubagentRequest: "approval",
      });
      const plainOwner = makeCoordThread("plain-owner");
      const plainOrch = makeCoordThread("plain-orch", {
        hierarchyParentThreadId: plainOwner.id,
        pendingSubagentRequest: "user_input",
      });

      const states = resolveThreadCoordinationStates([owner, orch, plainOwner, plainOrch]);

      expect(states.get(`${ENV_A}:owner`)?.attentionChildCount).toBe(1);
      expect(states.get(`${ENV_A}:orch`)?.attentionChildCount).toBe(1);
      expect(states.get(`${ENV_A}:plain-owner`)?.status).toBe("child_needs_attention");
      expect(states.get(`${ENV_A}:plain-owner`)?.attentionChildCount).toBe(1);
      expect(states.get(`${ENV_A}:plain-owner`)?.activeChildren).toEqual([]);
    });

    it("classifies an idle cross-env delegating parent as waiting on its remote child", () => {
      const owner = makeCoordThread("owner");
      const orch = makeCoordThread("orch", {
        hierarchyParentThreadId: owner.id,
        remoteWorking: true,
      });
      const remote = makeCoordThread("remote", {
        environmentId: ENV_B,
        title: "Remote: build",
        delegatedFrom: { environmentId: ENV_A, threadId: orch.id },
        runtime: makeRuntime("running"),
      });
      const lonelyParent = makeCoordThread("lonely", { remoteWorking: true });

      const states = resolveThreadCoordinationStates([owner, orch, remote, lonelyParent]);

      expect(states.get(`${ENV_A}:orch`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:orch`)?.runningChildCount).toBe(1);
      expect(states.get(`${ENV_A}:owner`)?.runningChildCount).toBe(1);
      expect(states.get(`${ENV_A}:owner`)?.activeChildren.map((child) => child.threadKey)).toEqual([
        `${ENV_B}:remote`,
      ]);
      expect(states.get(`${ENV_A}:lonely`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:lonely`)?.runningChildCount).toBe(1);
      expect(states.get(`${ENV_A}:lonely`)?.totalActiveChildCount).toBe(1);
    });

    it("suppresses snoozed and settled subagent failures until expiry or a fresh failure", () => {
      const parent = makeCoordThread("parent");
      const snoozed = makeCoordThread("snoozed", {
        lineage: { parentThreadId: parent.id, relationshipToParent: "subagent" },
        runtime: makeRuntime("failed"),
        snoozedAt: "2026-06-01T12:00:00.000Z",
        snoozedUntil: "2026-06-01T13:00:00.000Z",
      });
      const settled = makeCoordThread("settled", {
        lineage: snoozed.lineage,
        runtime: makeRuntime("failed"),
        settledOverride: "settled",
      });
      const now = "2026-06-01T12:30:00.000Z";
      const rollup = (threads: CoordinationThreadLike[], at = now) =>
        resolveThreadCoordinationStates([parent, settled, ...threads], { now: at }).get(
          `${ENV_A}:parent`,
        );
      expect(rollup([snoozed])).toMatchObject({
        status: "idle",
        attentionChildCount: 0,
        activeChildren: [],
      });
      const attention = {
        status: "child_needs_attention",
        attentionChildCount: 1,
        activeChildren: [{ threadId: snoozed.id, reason: "failed" }],
      };
      expect(rollup([snoozed], "2026-06-01T13:00:00.000Z")).toMatchObject(attention);
      const fresh = makeRuntime("failed", { updatedAt: "2026-06-01T12:15:00.000Z" });
      expect(rollup([{ ...snoozed, runtime: fresh }])).toMatchObject(attention);

      const nested = makeCoordThread("nested", {
        hierarchyParentThreadId: snoozed.id,
        hasPendingApprovals: true,
      });
      expect(rollup([snoozed, nested])).toMatchObject({
        status: "child_needs_attention",
        directAttentionCount: 0,
        nestedAttentionCount: 1,
        activeChildren: [{ threadId: nested.id, reason: "approval" }],
      });
    });

    // regression: #27 review F4, snoozed and settled threads were labeled as waiting.
    it("never labels a snoozed thread as waiting on a PR", () => {
      const now = "2026-06-01T12:00:00.000Z";
      const snoozedWithPr = makeCoordThread("snoozed-pr", {
        snoozedUntil: "2026-06-02T09:00:00.000Z",
        snoozedAt: "2026-06-01T11:00:00.000Z",
        pullRequests: [makePrLink(301, { passed: false })],
      });
      const snoozedWithChild = makeCoordThread("snoozed-child", {
        snoozedUntil: "2026-06-02T09:00:00.000Z",
        snoozedAt: "2026-06-01T11:00:00.000Z",
      });
      const runningChild = makeCoordThread("run-child", {
        hierarchyParentThreadId: snoozedWithChild.id,
        runtime: makeRuntime("running"),
      });
      const expiredSnooze = makeCoordThread("expired-pr", {
        snoozedUntil: "2026-06-01T09:00:00.000Z",
        snoozedAt: "2026-06-01T08:00:00.000Z",
        pullRequests: [makePrLink(302, { passed: false })],
      });

      const states = resolveThreadCoordinationStates(
        [snoozedWithPr, snoozedWithChild, runningChild, expiredSnooze],
        { now },
      );

      expect(states.get(`${ENV_A}:snoozed-pr`)?.status).toBe("idle");
      expect(states.get(`${ENV_A}:snoozed-pr`)?.watchedPullRequestCount).toBe(1);
      expect(states.get(`${ENV_A}:snoozed-child`)?.status).toBe("waiting_on_children");
      expect(states.get(`${ENV_A}:expired-pr`)?.status).toBe("waiting_on_pr");
    });

    it("keeps a settled thread settled while a child runs, but not while one needs the user", () => {
      const settledParent = makeCoordThread("settled-parent", { settledOverride: "settled" });
      const runningChild = makeCoordThread("run-child", {
        hierarchyParentThreadId: settledParent.id,
        runtime: makeRuntime("running"),
      });
      const settledAsking = makeCoordThread("settled-asking", { settledOverride: "settled" });
      const askingChild = makeCoordThread("ask-child", {
        hierarchyParentThreadId: settledAsking.id,
        hasPendingUserInput: true,
      });

      const states = resolveThreadCoordinationStates([
        settledParent,
        runningChild,
        settledAsking,
        askingChild,
      ]);

      expect(states.get(`${ENV_A}:settled-parent`)?.status).toBe("settled");
      expect(states.get(`${ENV_A}:settled-parent`)?.runningChildCount).toBe(1);
      expect(states.get(`${ENV_A}:settled-asking`)?.status).toBe("child_needs_attention");
    });

    it("rolls an active build up through a settled Orch to its Owner", () => {
      const owner = makeCoordThread("owner");
      const orch = makeCoordThread("orch", {
        hierarchyParentThreadId: owner.id,
        settledOverride: "settled",
        runtime: makeRuntime("idle"),
      });
      const build = makeCoordThread("build", {
        title: "Build: indicators",
        hierarchyParentThreadId: orch.id,
        runtime: makeRuntime("running"),
      });

      const states = resolveThreadCoordinationStates([owner, orch, build]);

      const ownerState = states.get(`${ENV_A}:owner`)!;
      expect(ownerState.status).toBe("waiting_on_children");
      expect(ownerState.runningChildCount).toBe(1);
      expect(ownerState).toMatchObject({
        directActiveCount: 0,
        nestedActiveCount: 1,
        activeChildren: [{ threadKey: `${ENV_A}:build`, depth: 2, parentTitle: orch.title }],
      });
      expect(states.get(`${ENV_A}:orch`)?.status).toBe("settled");
    });

    it("counts a watch held until merge while its PR is still open", () => {
      const parent = makeCoordThread("p-merge", {
        pullRequests: [
          makePrLink(401, { passed: true, until: "merged" }),
          {
            ...makePrLink(402, { passed: true, until: "merged" }),
            snapshot: {
              state: "merged",
              title: "Merged PR",
              headBranch: "feature/402",
              baseBranch: "main",
              isDraft: false,
              updatedAt: null,
              syncedAt: "2026-06-01T10:00:00.000Z",
            },
          } as ThreadPullRequestLink,
          makePrLink(403, { passed: true }),
        ],
      });

      const states = resolveThreadCoordinationStates([parent]);

      expect(states.get(`${ENV_A}:p-merge`)?.status).toBe("waiting_on_pr");
      expect(states.get(`${ENV_A}:p-merge`)?.watchedPullRequestCount).toBe(1);
    });
  });

  describe("coordination row presentation", () => {
    const state = (overrides: Partial<ThreadCoordinationState> = {}): ThreadCoordinationState => ({
      status: "idle",
      ownWorking: false,
      directRunningCount: 0,
      nestedRunningCount: 0,
      directAttentionCount: 0,
      nestedAttentionCount: 0,
      directActiveCount: 0,
      nestedActiveCount: 0,
      runningChildCount: 0,
      attentionChildCount: 0,
      totalActiveChildCount: 0,
      watchedPullRequestCount: 0,
      activeChildren: [],
      ...overrides,
    });

    it("strips rolled-up proxy fields from the own status only when coordination is known", () => {
      const thread = { pendingSubagentRequest: "approval" as const, remoteWorking: true };
      expect(coordinationOwnStatusThread(thread, undefined)).toBe(thread);
      for (const status of ["child_needs_attention", "waiting_on_children", "working"] as const) {
        expect(coordinationOwnStatusThread(thread, state({ status }))).toEqual({
          pendingSubagentRequest: null,
          remoteWorking: false,
        });
      }
      // No child badge shows for these, so the own status keeps the only signal.
      for (const status of ["settled", "idle", "waiting_on_pr"] as const) {
        expect(coordinationOwnStatusThread(thread, state({ status }))).toBe(thread);
      }
      const plain = { pendingSubagentRequest: null, remoteWorking: false };
      expect(coordinationOwnStatusThread(plain, state({ status: "child_needs_attention" }))).toBe(
        plain,
      );
    });

    it("hides quiet wait badges behind an urgent own status", () => {
      const waiting = state({ status: "waiting_on_children", runningChildCount: 2 });
      const pr = state({ status: "waiting_on_pr", watchedPullRequestCount: 1 });
      for (const urgent of [
        "failed",
        "limited",
        "approval",
        "input",
        "action",
        "offline",
      ] as const) {
        expect(resolveCoordinationBadge(waiting, urgent)).toBeNull();
        expect(resolveCoordinationBadge(pr, urgent)).toBeNull();
      }
      expect(resolveCoordinationBadge(waiting, "ready")).toBe("waiting_on_children");
      expect(resolveCoordinationBadge(pr, "waiting")).toBe("waiting_on_pr");
      expect(resolveCoordinationBadge(state({ status: "child_needs_attention" }), "failed")).toBe(
        "child_needs_attention",
      );
      expect(resolveCoordinationBadge(state({ status: "working" }), "working")).toBeNull();
      expect(
        resolveCoordinationBadge(state({ status: "working", runningChildCount: 1 }), "working"),
      ).toBe("working");
    });

    it("hides the own Waiting status only beside a Waiting on children badge", () => {
      expect(hidesOwnWaitingStatus("waiting_on_children", "waiting")).toBe(true);
      expect(hidesOwnWaitingStatus("waiting_on_children", "ready")).toBe(false);
      expect(hidesOwnWaitingStatus("waiting_on_pr", "waiting")).toBe(false);
      expect(hidesOwnWaitingStatus(null, "waiting")).toBe(false);
    });
  });
});
