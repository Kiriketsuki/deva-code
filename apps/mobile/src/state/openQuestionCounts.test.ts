import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { ThreadHierarchyNode } from "@deva/client-runtime/state/thread-topology";
import {
  EnvironmentId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
} from "@deva/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { countOpenQuestionsByThread, makeOpenQuestionCountsAtom } from "./openQuestionCounts";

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
  it("gives a thread with waits only no Needs You count, on the row or its parent", () => {
    const counts = countOpenQuestionsByThread(
      snapshot({ waits: [wait(CHILD), wait(PARENT)] }),
      () => HIERARCHY,
    );
    expect(counts.size).toBe(0);
  });

  it("counts Needs You items on the row and rolls them up to the parent", () => {
    const counts = countOpenQuestionsByThread(
      snapshot({ needsYou: [needsYou(CHILD), needsYou(CHILD, "resolved")] }),
      () => HIERARCHY,
    );
    expect(counts.get(`${ENV}:${CHILD}`)).toBe(1);
    expect(counts.get(`${ENV}:${PARENT}`)).toBe(1);
  });

  it("counts only the Needs You items when waits are open too", () => {
    const counts = countOpenQuestionsByThread(
      snapshot({ needsYou: [needsYou(CHILD)], waits: [wait(CHILD), wait(CHILD)] }),
      () => HIERARCHY,
    );
    expect(counts.get(`${ENV}:${CHILD}`)).toBe(1);
    expect(counts.get(`${ENV}:${PARENT}`)).toBe(1);
  });

  it("returns no counts when nothing is open", () => {
    expect(countOpenQuestionsByThread([], () => HIERARCHY).size).toBe(0);
  });

  it("does not build the hierarchy until a question is open", () => {
    const buildHierarchy = vi.fn(() => HIERARCHY);
    const snapshots = Atom.make(
      snapshot({ needsYou: [needsYou(CHILD, "resolved")], waits: [wait(CHILD)] }),
    );
    const countsAtom = makeOpenQuestionCountsAtom(snapshots, Atom.make(buildHierarchy));
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };

    expect(registry.get(countsAtom).size).toBe(0);
    expect(buildHierarchy).not.toHaveBeenCalled();

    registry.set(snapshots, snapshot({ needsYou: [needsYou(CHILD)] }));
    expect(registry.get(countsAtom).get(`${ENV}:${PARENT}`)).toBe(1);
    expect(buildHierarchy).toHaveBeenCalledOnce();
  });
});
