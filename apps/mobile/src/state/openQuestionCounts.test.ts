import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import {
  rollUpThreadGroups,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import {
  resolveThreadHierarchy,
  type ThreadHierarchyNode,
} from "@deva/client-runtime/state/thread-topology";
import {
  EnvironmentId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
} from "@deva/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  countOpenQuestionsByThread,
  makeOpenQuestionPathsAtom,
  openQuestionPaths,
} from "./openQuestionCounts";
import { makeThreadShellFixture } from "../test-fixtures";

const ENV = EnvironmentId.make("env-a");
const PARENT = ThreadId.make("parent");
const CHILD = ThreadId.make("child");
const HIERARCHY = new Map<string, Pick<ThreadHierarchyNode, "parentKey" | "edgeKind">>([
  [`${ENV}:${PARENT}`, { parentKey: null, edgeKind: null }],
  [`${ENV}:${CHILD}`, { parentKey: `${ENV}:${PARENT}`, edgeKind: "child" }],
]);

const needsYou = (threadId: ThreadId, status: "open" | "resolved" = "open") =>
  ({ threadId, status }) as CoordinatorNeedsYouItem;
const wait = (threadId: ThreadId) => ({ threadId, status: "open" }) as CoordinatorWaitItem;

function snapshot(items: {
  readonly needsYou?: CoordinatorNeedsYouItem[];
  readonly waits?: CoordinatorWaitItem[];
}): CoordinatorQueuesEnvironmentSnapshot[] {
  const needsYouItems = items.needsYou ?? [];
  const waitItems = items.waits ?? [];
  return [
    {
      environmentId: ENV,
      snapshot: {
        sequence: 1,
        counts: {
          openNeedsYou: needsYouItems.filter((item) => item.status === "open").length,
          openWaits: waitItems.length,
          activeDecisions: 0,
        },
        needsYou: needsYouItems,
        waits: waitItems,
        decisions: [],
      },
    },
  ];
}

describe("countOpenQuestionsByThread", () => {
  const helper = ThreadId.make("helper");
  const group = { id: "barn", name: "Barn", parentGroupId: "farm" };
  const parent = makeThreadShellFixture({
    environmentId: ENV,
    id: PARENT,
    group: { id: "farm", name: "Farm" },
  });
  const child = makeThreadShellFixture({
    environmentId: ENV,
    id: CHILD,
    hierarchyParentThreadId: PARENT,
    group,
  });
  const hidden = makeThreadShellFixture({
    environmentId: ENV,
    id: helper,
    lineage: { parentThreadId: CHILD, rootThreadId: CHILD, relationshipToParent: "subagent" },
  });
  const hierarchy = resolveThreadHierarchy([parent, child, hidden]).nodesByKey;
  it.each([
    { asks: [CHILD], parked: false, rows: [CHILD] },
    { asks: [helper], parked: false, rows: [CHILD] },
    { asks: [PARENT, CHILD], parked: false, rows: [CHILD, PARENT] },
    { asks: [CHILD, helper], parked: false, rows: [CHILD] },
    { asks: [CHILD], parked: true, rows: [PARENT] },
    { asks: [helper], parked: true, rows: [PARENT] },
  ])(
    "counts $asks on the closest open rows with parked child $parked",
    ({ asks, parked, rows }) => {
      const snapshots = snapshot({ needsYou: asks.map((id) => needsYou(id)) });
      const open = [[parent], parked ? [] : [child]];
      const paths = openQuestionPaths(snapshots, () => hierarchy);
      const counts = countOpenQuestionsByThread(paths);
      expect(counts.get(`${ENV}:${PARENT}`)).toBe(asks.length);
      const rollup = rollUpThreadGroups({
        threads: [parent, child],
        open,
        snoozed: [],
        settled: parked ? [child] : [],
        coordination: new Map(),
        openQuestionCounts: countOpenQuestionsByThread(paths, open),
        pendingSyncKeys: new Set(),
        staleEnvironmentIds: new Set(),
      });
      expect(rollup.needsYou.map((thread) => thread.id).toSorted()).toEqual(rows);
      expect(rollup.tiles[0]?.needsYou).toBe(rows.length);
      if (!parked)
        expect(threadGroupContent(rollup, "farm").sections[0]?.stateCounts.needsYou).toBe(1);
    },
  );

  it("gives a thread with waits only no Needs You count, on the row or its parent", () => {
    const counts = countOpenQuestionsByThread(
      openQuestionPaths(snapshot({ waits: [wait(CHILD), wait(PARENT)] }), () => HIERARCHY),
    );
    expect(counts.size).toBe(0);
  });

  it("counts Needs You items on the row and rolls them up to the parent", () => {
    const counts = countOpenQuestionsByThread(
      openQuestionPaths(
        snapshot({ needsYou: [needsYou(CHILD), needsYou(CHILD, "resolved")] }),
        () => HIERARCHY,
      ),
    );
    expect(counts.get(`${ENV}:${CHILD}`)).toBe(1);
    expect(counts.get(`${ENV}:${PARENT}`)).toBe(1);
  });

  it("counts only the Needs You items when waits are open too", () => {
    const counts = countOpenQuestionsByThread(
      openQuestionPaths(
        snapshot({ needsYou: [needsYou(CHILD)], waits: [wait(CHILD), wait(CHILD)] }),
        () => HIERARCHY,
      ),
    );
    expect(counts.get(`${ENV}:${CHILD}`)).toBe(1);
    expect(counts.get(`${ENV}:${PARENT}`)).toBe(1);
  });

  it("returns no counts when nothing is open", () => {
    expect(countOpenQuestionsByThread([]).size).toBe(0);
  });

  it("does not build the hierarchy until a question is open", () => {
    const buildHierarchy = vi.fn(() => HIERARCHY);
    const snapshots = Atom.make(
      snapshot({ needsYou: [needsYou(CHILD, "resolved")], waits: [wait(CHILD)] }),
    );
    const pathsAtom = makeOpenQuestionPathsAtom(snapshots, Atom.make(buildHierarchy));
    const countsAtom = Atom.make((get) => countOpenQuestionsByThread(get(pathsAtom)));
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };

    expect(registry.get(countsAtom).size).toBe(0);
    expect(buildHierarchy).not.toHaveBeenCalled();

    registry.set(snapshots, snapshot({ needsYou: [needsYou(CHILD)] }));
    expect(registry.get(countsAtom).get(`${ENV}:${PARENT}`)).toBe(1);
    expect(buildHierarchy).toHaveBeenCalledOnce();
  });
});
