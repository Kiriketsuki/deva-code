import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { CommandId, ThreadId } from "./baseSchemas.ts";
import { OrchestrationV2Command } from "./orchestrationV2.ts";
import {
  THREAD_GROUP_MAX_DEPTH,
  THREAD_HIERARCHY_MAX_DEPTH,
  THREAD_HIERARCHY_ROLES,
  ThreadGroup,
  ThreadHierarchyRole,
  collectThreadGroups,
  resolvePromotedParent,
  sameThreadGroup,
  threadGroupAncestors,
  threadGroupDepth,
  threadGroupSubtreeHeight,
  threadHierarchyAncestors,
  threadHierarchyDepth,
  threadHierarchySubtreeHeight,
  validateThreadGroupParent,
  validateThreadHierarchyParent,
} from "./threadTopology.ts";

const decodeThreadGroup = Schema.decodeUnknownSync(ThreadGroup);
const decodeHierarchyRole = Schema.decodeUnknownSync(ThreadHierarchyRole);

describe("threadTopology", () => {
  it("exposes depth constants and canonical ThreadHierarchyRole literals", () => {
    expect(THREAD_GROUP_MAX_DEPTH).toBe(4);
    expect(THREAD_HIERARCHY_MAX_DEPTH).toBe(16);
    expect(THREAD_HIERARCHY_ROLES).toEqual([
      "owner",
      "orch",
      "build",
      "fix",
      "test",
      "review",
      "diagnose",
      "plan",
      "research",
      "ops",
      "scratch",
      "worker",
      "custom",
    ]);
    for (const role of THREAD_HIERARCHY_ROLES) {
      expect(decodeHierarchyRole(role)).toBe(role);
    }
    expect(() => decodeHierarchyRole("orchestrator")).toThrow();
  });

  it("decodes ThreadGroup parentGroupId and compares it in sameThreadGroup", () => {
    const root = decodeThreadGroup({ id: "g1", name: "Root" });
    const rootExplicitNull = decodeThreadGroup({ id: "g1", name: "Root", parentGroupId: null });
    const child = decodeThreadGroup({ id: "g2", name: "Child", parentGroupId: "g1" });
    const childOtherParent = decodeThreadGroup({ id: "g2", name: "Child", parentGroupId: "g3" });

    expect(sameThreadGroup(root, rootExplicitNull)).toBe(true);
    expect(sameThreadGroup(child, childOtherParent)).toBe(false);
    expect(sameThreadGroup(child, { id: "g2", name: "Child" })).toBe(false);
    expect(sameThreadGroup(child, { id: "g2", name: "Child", parentGroupId: "g1" })).toBe(true);

    const pinnedChild = decodeThreadGroup({
      id: "g2",
      name: "Child",
      parentGroupId: "g1",
      pinned: true,
    });
    const unpinnedExplicit = decodeThreadGroup({
      id: "g2",
      name: "Child",
      parentGroupId: "g1",
      pinned: false,
    });
    expect(pinnedChild.pinned).toBe(true);
    expect(sameThreadGroup(child, unpinnedExplicit)).toBe(true);
    expect(sameThreadGroup(child, pinnedChild)).toBe(false);
    expect(sameThreadGroup(pinnedChild, { ...child, pinned: true })).toBe(true);

    const codec = Schema.toCodecJson(OrchestrationV2Command);
    const cmd = {
      type: "thread.group-pin.set" as const,
      commandId: CommandId.make("cmd-group-pin-1"),
      threadId: ThreadId.make("thread-1"),
      pinned: true,
    };
    const roundTripped = Schema.decodeUnknownSync(codec)(
      JSON.parse(JSON.stringify(Schema.encodeSync(codec)(cmd))),
    );
    expect(roundTripped).toEqual(cmd);
  });

  it("collects unique thread groups and computes ancestors, depth, and subtree height", () => {
    const g1: ThreadGroup = { id: "g1", name: "Root" };
    const g2: ThreadGroup = { id: "g2", name: "Sub 1", parentGroupId: "g1" };
    const g3: ThreadGroup = { id: "g3", name: "Sub 2", parentGroupId: "g2" };
    const g4: ThreadGroup = { id: "g4", name: "Sub 3", parentGroupId: "g3" };
    const groups = collectThreadGroups([
      { group: g1 },
      { group: g1 },
      { group: null },
      { group: undefined },
      { group: g2 },
      { group: g3 },
      { group: g4 },
    ]);

    expect([...groups.keys()]).toEqual(["g1", "g2", "g3", "g4"]);
    expect(threadGroupAncestors("g1", groups)).toEqual([]);
    expect(threadGroupAncestors("g4", groups)).toEqual(["g3", "g2", "g1"]);
    expect(threadGroupDepth("g1", groups)).toBe(1);
    expect(threadGroupDepth("g4", groups)).toBe(4);
    expect(threadGroupSubtreeHeight("g4", groups)).toBe(0);
    expect(threadGroupSubtreeHeight("g3", groups)).toBe(1);
    expect(threadGroupSubtreeHeight("g1", groups)).toBe(3);
  });

  it("validates thread group parent changes including self cycles, indirect cycles, missing parents, and subtree depth", () => {
    const groups = new Map<string, string | null>([
      ["g1", null],
      ["g2", "g1"],
      ["g3", "g2"],
      ["x1", null],
      ["x2", "x1"],
    ]);

    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: null, groups })).toEqual({
      ok: true,
    });
    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: "g1", groups })).toEqual({
      ok: false,
      reason: "self_cycle",
    });
    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: "missing", groups })).toEqual({
      ok: false,
      reason: "parent_not_found",
    });
    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: "g3", groups })).toEqual({
      ok: false,
      reason: "cycle",
    });
    // g1 has subtree height 2 (g1 -> g2 -> g3): under x1 (depth 1) => 1 + 1 + 2 = 4 (allowed).
    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: "x1", groups })).toEqual({
      ok: true,
    });
    // Under x2 (depth 2) => 2 + 1 + 2 = 5 > 4 (rejected).
    expect(validateThreadGroupParent({ groupId: "g1", parentGroupId: "x2", groups })).toEqual({
      ok: false,
      reason: "max_depth_exceeded",
    });
    // New leaf group under g3 (depth 3) => depth 4 (allowed).
    expect(validateThreadGroupParent({ groupId: "g4", parentGroupId: "g3", groups })).toEqual({
      ok: true,
    });
    // New leaf group under depth-4 group => depth 5 (rejected).
    const depth4 = new Map(groups);
    depth4.set("g4", "g3");
    expect(
      validateThreadGroupParent({ groupId: "g5", parentGroupId: "g4", groups: depth4 }),
    ).toEqual({ ok: false, reason: "max_depth_exceeded" });
  });

  it("promotes parents past removed ids to the nearest surviving ancestor or null", () => {
    const chain = new Map<string, string | null>([
      ["g1", null],
      ["g2", "g1"],
      ["g3", "g2"],
      ["g4", "g3"],
    ]);

    expect(resolvePromotedParent("g3", chain, new Set(["g3"]))).toBe("g2");
    expect(resolvePromotedParent("g3", chain, new Set(["g2", "g3"]))).toBe("g1");
    expect(resolvePromotedParent("g3", chain, new Set(["g1", "g2", "g3"]))).toBeNull();
    expect(resolvePromotedParent(null, chain, new Set(["g1"]))).toBeNull();

    // Works on partial edge maps where root nodes are omitted.
    const partialEdges = new Map<string, string | null>([
      ["g2", "g1"],
      ["g3", "g2"],
    ]);
    expect(resolvePromotedParent("g2", partialEdges, new Set(["g2"]))).toBe("g1");
    expect(resolvePromotedParent("g2", partialEdges, new Set(["g1", "g2"]))).toBeNull();

    // Guards against cyclic corrupt maps.
    const cyclic = new Map<string, string | null>([
      ["a", "b"],
      ["b", "a"],
    ]);
    expect(resolvePromotedParent("a", cyclic, new Set(["a", "b"]))).toBeNull();
  });

  it("validates thread hierarchy depth, cycles, missing parents, and subtree height", () => {
    const ids = Array.from({ length: 18 }, (_, i) => ThreadId.make(`thread:${i + 1}`));
    const parents = new Map<ThreadId, ThreadId | null>();
    parents.set(ids[0]!, null);
    for (let i = 1; i < 16; i += 1) {
      parents.set(ids[i]!, ids[i - 1]!);
    }

    expect(threadHierarchyAncestors(ids[0]!, parents)).toEqual([]);
    expect(threadHierarchyDepth(ids[0]!, parents)).toBe(1);
    expect(threadHierarchyDepth(ids[15]!, parents)).toBe(16);
    expect(threadHierarchySubtreeHeight(ids[0]!, parents)).toBe(15);
    expect(threadHierarchySubtreeHeight(ids[15]!, parents)).toBe(0);

    expect(
      validateThreadHierarchyParent({ threadId: ids[0]!, parentThreadId: ids[0]!, parents }),
    ).toEqual({ ok: false, reason: "self_cycle" });
    expect(
      validateThreadHierarchyParent({ threadId: ids[0]!, parentThreadId: ids[17]!, parents }),
    ).toEqual({ ok: false, reason: "parent_not_found" });
    expect(
      validateThreadHierarchyParent({ threadId: ids[2]!, parentThreadId: ids[5]!, parents }),
    ).toEqual({ ok: false, reason: "cycle" });
    expect(
      validateThreadHierarchyParent({ threadId: ids[16]!, parentThreadId: ids[15]!, parents }),
    ).toEqual({ ok: false, reason: "max_depth_exceeded" });
    expect(
      validateThreadHierarchyParent({ threadId: ids[16]!, parentThreadId: ids[14]!, parents }),
    ).toEqual({ ok: true });
  });
});
