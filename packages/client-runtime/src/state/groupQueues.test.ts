import {
  EnvironmentId,
  ThreadId,
  type CoordinatorDecisionItem,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
  type ServerConfig,
} from "@deva/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import { deadlineStore } from "../clock.ts";
import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import {
  createCoordinatorQueuesGlobalAtoms,
  type CoordinatorQueuesEnvironmentSnapshot,
} from "./coordinatorQueues.ts";
import {
  createGroupQueueAtoms,
  createOpenItemTargets,
  groupQueueSnapshots,
  resolveThreadGroupIndex,
} from "./groupQueues.ts";
import type { EnvironmentThreadShell } from "./models.ts";

const DESK = EnvironmentId.make("desk");
const LAPTOP = EnvironmentId.make("laptop");
const PARENT = { id: "parent", name: "Parent" };
const CHILD = { id: "child", name: "Child", parentGroupId: "parent" };
const OTHER = { id: "other", name: "Other" };

function shell(
  id: string,
  group: EnvironmentThreadShell["group"],
  fields: Partial<EnvironmentThreadShell> = {},
): EnvironmentThreadShell {
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: DESK,
    title: id,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    group,
    ...fields,
  };
  return thread as EnvironmentThreadShell;
}
const subagentOf = (parent: string): Partial<EnvironmentThreadShell> => ({
  lineage: {
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "subagent",
    rootThreadId: ThreadId.make(parent),
  },
});

const question = (threadId: string, status: "open" | "resolved" = "open") =>
  ({ id: `question-${threadId}`, threadId, status }) as unknown as CoordinatorNeedsYouItem;
const wait = (threadId: string) =>
  ({ id: `wait-${threadId}`, threadId, status: "open" }) as unknown as CoordinatorWaitItem;
const decision = (threadId: string) =>
  ({
    id: `decision-${threadId}`,
    threadId,
    status: "active",
  }) as unknown as CoordinatorDecisionItem;

function queues(
  items: {
    readonly needsYou?: CoordinatorNeedsYouItem[];
    readonly waits?: CoordinatorWaitItem[];
    readonly decisions?: CoordinatorDecisionItem[];
  },
  environmentId = DESK,
): CoordinatorQueuesEnvironmentSnapshot {
  const { needsYou = [], waits = [], decisions = [] } = items;
  return {
    environmentId,
    snapshot: {
      sequence: 1,
      counts: {
        openNeedsYou: needsYou.filter((item) => item.status === "open").length,
        openWaits: waits.length,
        activeDecisions: decisions.length,
      },
      needsYou,
      waits,
      decisions,
    },
  };
}

/** The counts of a heading and the open items that its queue screen lists. */
function read(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  snapshots: ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>,
  groupId: string,
) {
  using registry = disposable(AtomRegistry.make());
  const atoms = createGroupQueueAtoms({
    threadShellsAtom: Atom.make(threads),
    snapshotsAtom: Atom.make(snapshots),
  });
  const counts = registry.value.get(atoms.countsAtom(groupId));
  const listed = groupQueueSnapshots(
    snapshots,
    resolveThreadGroupIndex(threads).membership,
    groupId,
  );
  const open = <Item extends { readonly status: string }>(items: ReadonlyArray<Item>) =>
    items.filter((item) => item.status === "open").length;
  expect(listed.reduce((sum, { snapshot }) => sum + open(snapshot.needsYou), 0)).toBe(
    counts.openNeedsYou,
  );
  expect(listed.reduce((sum, { snapshot }) => sum + open(snapshot.waits), 0)).toBe(
    counts.openWaits,
  );
  return [counts.openNeedsYou, counts.openWaits];
}
const disposable = (registry: AtomRegistry.AtomRegistry) => ({
  value: registry,
  [Symbol.dispose]: () => registry.dispose(),
});

describe("group queues", () => {
  it("counts an item once in its group and in each parent group", () => {
    const threads = [shell("a", PARENT), shell("b", CHILD), shell("c", OTHER), shell("d", null)];
    const snapshots = [
      queues({
        needsYou: [question("a"), question("b"), question("c"), question("d")],
        waits: [wait("b")],
      }),
    ];
    expect(read(threads, snapshots, "parent")).toEqual([2, 1]);
    expect(read(threads, snapshots, "child")).toEqual([1, 1]);
    expect(read(threads, snapshots, "other")).toEqual([1, 0]);
  });

  it("does not count an item again through the parent thread", () => {
    const threads = [shell("owner", PARENT), shell("worker", CHILD, subagentOf("owner"))];
    expect(read(threads, [queues({ needsYou: [question("worker")] })], "parent")).toEqual([1, 0]);
  });

  it("gives a thread without a row the group of the row that shows it", () => {
    const threads = [
      shell("owner", PARENT),
      shell("subagent", null, subagentOf("owner")),
      shell("nested", null, subagentOf("subagent")),
      shell("task", null, {
        environmentId: LAPTOP,
        delegatedFrom: { environmentId: DESK, threadId: ThreadId.make("owner") } as never,
      }),
      shell("listed-child", null, {
        lineage: {
          parentThreadId: ThreadId.make("owner"),
          relationshipToParent: "fork",
          rootThreadId: ThreadId.make("owner"),
        },
      }),
    ];
    const snapshots = [
      queues({
        needsYou: [question("subagent"), question("listed-child")],
        waits: [wait("nested")],
      }),
      queues({ needsYou: [question("task")] }, LAPTOP),
    ];
    expect(read(threads, snapshots, "parent")).toEqual([2, 1]);
  });

  it("routes items to their listed row or to the environment that owns the workflow", () => {
    using registry = disposable(AtomRegistry.make());
    const origin = { environmentId: LAPTOP, runId: "report", workflow: "report", step: "check" };
    const parent = shell("owner", PARENT, { settledOverride: "settled" });
    const child = shell("chat", null, {
      lineage: {
        parentThreadId: parent.id,
        rootThreadId: parent.id,
        relationshipToParent: "fork",
        sideChat: true,
      },
    });
    const step = shell("step", null, {
      lineage: {
        parentThreadId: null,
        rootThreadId: ThreadId.make("step"),
        relationshipToParent: null,
        workflowStep: true,
      },
      workflowRun: origin,
    });
    const threads = [parent, child, step];
    const keys = Atom.make<ReadonlySet<string>>(new Set(["desk:chat", "desk:step"]));
    const targets = createOpenItemTargets(keys, (ref) =>
      Atom.make(
        threads.find((row) => row.id === ref.threadId && row.environmentId === ref.environmentId) ??
          null,
      ),
    );
    const rows = registry.value.get(targets.rows);
    expect(rows).toEqual(new Set(["desk:owner"]));
    expect(resolveThreadGroupIndex(threads, rows).rows).toEqual([parent]);
    expect(registry.value.get(targets.steps)).toEqual(
      new Map([[LAPTOP, new Map([["report", new Set(["check"])]])]]),
    );
    registry.value.set(keys, new Set());
    expect(registry.value.get(targets.steps).size).toBe(0);
    expect(resolveThreadGroupIndex(threads, registry.value.get(targets.rows)).rows).toEqual([]);
  });

  it("leaves out settled, archived and unknown threads and keeps snoozed ones", () => {
    const threads = [
      shell("settled", PARENT, { settledOverride: "settled" }),
      shell("archived", PARENT, { archivedAt: "2026-12-01T00:00:00.000Z" }),
      shell("snoozed", CHILD, {
        snoozedAt: "2026-12-01T00:00:00.000Z",
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      }),
      shell("under-settled", null, subagentOf("settled")),
    ];
    const ids = ["settled", "archived", "snoozed", "under-settled", "unknown"];
    const snapshots = [
      queues({ needsYou: ids.map((id) => question(id)), waits: ids.map((id) => wait(id)) }),
    ];
    expect(read(threads, snapshots, "parent")).toEqual([1, 1]);
  });

  describe.each([
    ["in list order", (threads: EnvironmentThreadShell[]) => threads],
    ["in reverse order", (threads: EnvironmentThreadShell[]) => threads.toReversed()],
  ])("with threads %s", (_name, order) => {
    const P = { id: "p", name: "P" };
    const Q = { id: "q", name: "Q" };
    const under = (parentGroupId?: string) => ({
      id: "c",
      name: "C",
      ...(parentGroupId === undefined ? {} : { parentGroupId }),
    });
    const settled = { environmentId: LAPTOP, settledOverride: "settled" as const };
    const cards = [queues({ needsYou: [question("c")] })];
    const counts = (threads: EnvironmentThreadShell[]) =>
      ["p", "q", "c"].map((id) => read(order(threads), cards, id)[0]);

    it("takes the parent of a group from its listed row, not from a settled thread", () => {
      const stale = shell("old", under("p"), settled);
      expect(counts([stale, shell("c", under("q")), shell("p", P), shell("q", Q)])).toEqual([
        0, 1, 1,
      ]);
      // Web moves a group to the top level by leaving its parent out.
      expect(counts([stale, shell("c", under()), shell("p", P), shell("q", Q)])).toEqual([0, 0, 1]);
    });

    it.each([false, true])(
      "follows two wakes without shell updates (clock rollback: %s)",
      (rollback) => {
        const start = Date.parse("2026-12-01T00:00:00.000Z");
        vi.useFakeTimers({ now: start });
        const first = deadlineStore(start + 1000);
        const release = first.subscribe(() => {});
        try {
          if (rollback) {
            vi.advanceTimersByTime(1000);
            vi.setSystemTime(start);
            // Bound the regression even if the index keeps reading the same passed deadline.
            const read = first.getSnapshot;
            let reads = 0;
            vi.spyOn(first, "getSnapshot").mockImplementation(() => {
              if (++reads > 5) throw new Error("Repeated the same wake");
              return read();
            });
          }
          using registry = disposable(AtomRegistry.make());
          const snoozedAt = "2026-11-30T23:59:00.000Z";
          const threads = order([
            shell("a", under("p"), {
              snoozedAt,
              snoozedUntil: "2026-12-01T00:00:01.000Z",
              activeOrderKey: "a1",
            }),
            shell("b", under("q"), {
              snoozedAt,
              snoozedUntil: "2026-12-01T00:00:02.000Z",
              activeOrderKey: "a0",
            }),
            shell("c", under("q"), { activeOrderKey: "a2" }),
            shell("p", P),
            shell("q", Q),
          ]);
          const { countsAtom } = createGroupQueueAtoms({
            threadShellsAtom: Atom.make(threads),
            snapshotsAtom: Atom.make(cards),
          });
          registry.value.mount(countsAtom("p"));
          expect(registry.value.get(countsAtom("p")).openNeedsYou).toBe(0);
          vi.advanceTimersByTime(1000);
          expect(registry.value.get(countsAtom("p")).openNeedsYou).toBe(1);
          vi.advanceTimersByTime(1000);
          expect(registry.value.get(countsAtom("p")).openNeedsYou).toBe(0);
        } finally {
          release();
          vi.restoreAllMocks();
          vi.useRealTimers();
        }
      },
    );

    it("prefers an Active row to a Snoozed one", () => {
      const snoozed = shell("later", under("p"), {
        environmentId: LAPTOP,
        snoozedAt: "2026-12-01T00:00:00.000Z",
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      });
      expect(counts([snoozed, shell("c", under("q")), shell("p", P), shell("q", Q)])).toEqual([
        0, 1, 1,
      ]);
    });

    it("fills the link of a parent group that has no listed row", () => {
      const middle = shell("p", { ...P, parentGroupId: "q" }, settled);
      expect(counts([middle, shell("c", under("p")), shell("q", Q)])).toEqual([1, 1, 1]);
    });
  });

  it("gives the copy of a moved thread the group of its listed continuation", () => {
    const departed = (threadId: string) => ({
      handoff: { state: "departed", environmentId: LAPTOP, threadId } as never,
    });
    const threads = [
      shell("copy", PARENT, departed("moved")),
      shell("copy-child", null, subagentOf("copy")),
      shell("moved", OTHER, { environmentId: LAPTOP }),
      shell("ungrouped-copy", PARENT, departed("ungrouped")),
      shell("ungrouped", null, { environmentId: LAPTOP }),
      shell("unlisted-copy", PARENT, departed("not-loaded")),
    ];
    const items = ["copy", "copy-child", "ungrouped-copy", "unlisted-copy"];
    const snapshots = [queues({ waits: items.map(wait) })];
    expect(read(threads, snapshots, "other")).toEqual([0, 2]);
    expect(read(threads, snapshots, "parent")).toEqual([0, 1]);
    // The command of an item still goes to the machine that holds it.
    const [listed] = groupQueueSnapshots(
      snapshots,
      resolveThreadGroupIndex(threads).membership,
      "other",
    );
    expect(listed?.environmentId).toBe(DESK);
    expect(listed?.snapshot.waits.map((item) => item.id)).toEqual(["wait-copy", "wait-copy-child"]);
  });

  it("names a group live and forgets a group without unarchived threads", () => {
    using registry = disposable(AtomRegistry.make());
    const threads = Atom.make([shell("a", PARENT)]);
    const { groupNameAtom } = createGroupQueueAtoms({
      threadShellsAtom: threads,
      snapshotsAtom: Atom.make([]),
    });
    registry.value.mount(groupNameAtom("parent"));
    expect(registry.value.get(groupNameAtom("parent"))).toBe("Parent");
    const renamed = { ...PARENT, name: "Renamed" };
    registry.value.set(threads, [shell("a", renamed, { settledOverride: "settled" })]);
    expect(registry.value.get(groupNameAtom("parent"))).toBe("Renamed");
    registry.value.set(threads, [
      shell("a", null),
      shell("b", renamed, { archivedAt: "2026-12-01T00:00:00.000Z" }),
    ]);
    expect(registry.value.get(groupNameAtom("parent"))).toBeNull();
  });

  it("sums machines and keeps equal thread ids on two machines apart", () => {
    const threads = [
      shell("same", PARENT),
      shell("same", OTHER, { environmentId: LAPTOP }),
      shell("b", PARENT, { environmentId: LAPTOP }),
    ];
    const snapshots = [
      queues({ needsYou: [question("same")] }),
      queues({ needsYou: [question("same"), question("b")] }, LAPTOP),
    ];
    expect(read(threads, snapshots, "parent")).toEqual([2, 0]);
    expect(read(threads, snapshots, "other")).toEqual([1, 0]);
  });

  it("keeps resolved items and decisions of the group for its queue screen", () => {
    const [listed] = groupQueueSnapshots(
      [
        queues({
          needsYou: [question("a", "resolved"), question("c")],
          decisions: [decision("a"), decision("c")],
        }),
      ],
      resolveThreadGroupIndex([shell("a", PARENT), shell("c", OTHER)]).membership,
      "parent",
    );
    expect(listed?.snapshot.needsYou.map((item) => item.threadId)).toEqual(["a"]);
    expect(listed?.snapshot.decisions.map((item) => item.threadId)).toEqual(["a"]);
    expect(listed?.snapshot.counts).toEqual({ openNeedsYou: 0, openWaits: 0, activeDecisions: 1 });
  });

  it("leaves out a disconnected machine, as Home does", () => {
    using registry = disposable(AtomRegistry.make());
    const phase = Atom.make<SupervisorConnectionState["phase"]>("connected");
    const snapshotOf = {
      [DESK]: queues({ needsYou: [question("a")] }).snapshot,
      [LAPTOP]: queues({ needsYou: [question("b")] }, LAPTOP).snapshot,
    };
    const { globalSnapshotsAtom } = createCoordinatorQueuesGlobalAtoms({
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map([DESK, LAPTOP].map((id) => [id, { enabled: true }])),
      } as unknown as EnvironmentCatalogState),
      connectionStateAtom: (id) =>
        Atom.make((get) =>
          AsyncResult.success<SupervisorConnectionState>({
            ...AVAILABLE_CONNECTION_STATE,
            phase: id === LAPTOP ? get(phase) : "connected",
          }),
        ),
      serverConfigValueAtom: () =>
        Atom.make({ environment: { alwaysOn: false } } as unknown as ServerConfig),
      globalSnapshotAtom: (id) => Atom.make(AsyncResult.success(snapshotOf[id]!)),
    });
    const { countsAtom } = createGroupQueueAtoms({
      threadShellsAtom: Atom.make([
        shell("a", PARENT),
        shell("b", PARENT, { environmentId: LAPTOP }),
      ]),
      snapshotsAtom: globalSnapshotsAtom,
    });
    registry.value.mount(countsAtom("parent"));
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(2);
    registry.value.set(phase, "backoff");
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(1);
  });

  it("lowers the count of an answered item and notifies no other heading", () => {
    using registry = disposable(AtomRegistry.make());
    const threads = Atom.make([shell("a", PARENT), shell("c", OTHER)]);
    const snapshots = Atom.make([queues({ needsYou: [question("a"), question("c")] })]);
    const { countsAtom } = createGroupQueueAtoms({
      threadShellsAtom: threads,
      snapshotsAtom: snapshots,
    });
    const parent = vi.fn();
    const other = vi.fn();
    registry.value.subscribe(countsAtom("parent"), parent);
    registry.value.subscribe(countsAtom("other"), other);
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(1);

    registry.value.set(snapshots, [
      queues({ needsYou: [question("a", "resolved"), question("c")] }),
    ]);
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(0);
    expect(parent).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  it("does not rebuild the counts when an unrelated thread field changes", () => {
    using registry = disposable(AtomRegistry.make());
    const threads = Atom.make([shell("a", PARENT), shell("c", OTHER)]);
    // The counts read the items of the snapshot, so each read is one rebuild.
    const itemReads = vi.fn();
    const base = queues({ needsYou: [question("a")] });
    const watched = {
      ...base,
      snapshot: {
        ...base.snapshot,
        get needsYou() {
          itemReads();
          return base.snapshot.needsYou;
        },
      },
    };
    const { countsAtom } = createGroupQueueAtoms({
      threadShellsAtom: threads,
      snapshotsAtom: Atom.make([watched]),
    });
    registry.value.mount(countsAtom("parent"));
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(1);
    const built = itemReads.mock.calls.length;

    registry.value.set(threads, [shell("a", PARENT, { title: "New" }), shell("c", OTHER)]);
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(1);
    expect(itemReads).toHaveBeenCalledTimes(built);

    registry.value.set(threads, [shell("a", OTHER), shell("c", OTHER)]);
    expect(registry.value.get(countsAtom("parent")).openNeedsYou).toBe(0);
  });

  it("does not read the threads while nothing is open", () => {
    using registry = disposable(AtomRegistry.make());
    const readThreads = vi.fn(() => [shell("a", PARENT)]);
    const { countsAtom } = createGroupQueueAtoms({
      threadShellsAtom: Atom.make(readThreads),
      snapshotsAtom: Atom.make([queues({ needsYou: [question("a", "resolved")] })]),
    });
    expect(registry.value.get(countsAtom("parent"))).toEqual({ openNeedsYou: 0, openWaits: 0 });
    expect(readThreads).not.toHaveBeenCalled();
  });
});
