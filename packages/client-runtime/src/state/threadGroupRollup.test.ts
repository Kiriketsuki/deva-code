import {
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type ThreadGroup,
} from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import { presentThreadShell, type EnvironmentThreadShell } from "./models.ts";
import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { pendingSubagentRequestsByThread } from "./threadShell.ts";
import { resolveThreadCoordinationStates } from "./threadCoordination.ts";
import {
  rollUpThreadGroups,
  threadGroupCardPart,
  threadGroupContent,
  type ThreadGroupRollupInput,
} from "./threadGroupRollup.ts";
import { partitionThreadList } from "./threadList.ts";

const DESK = EnvironmentId.make("desk");
const LAPTOP = EnvironmentId.make("laptop");
const NOW = "2026-12-20T12:00:00.000Z";

const FARM: ThreadGroup = { id: "farm", name: "Farm" };
const BARN: ThreadGroup = { id: "barn", name: "Barn", parentGroupId: "farm" };
const LOFT: ThreadGroup = { id: "loft", name: "Loft", parentGroupId: "barn" };
const HARBOR: ThreadGroup = { id: "harbor", name: "Harbor" };

type Fields = Partial<EnvironmentThreadShell>;

function shell(id: string, group: ThreadGroup | null, fields: Fields = {}): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  return {
    ...presentThreadShell(DESK, {
      ...v2ThreadShell,
      id: threadId,
      projectId: ProjectId.make("project"),
      title: id,
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    }),
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    group,
    ...fields,
  };
}

const settled: Fields = { settledOverride: "settled", settledAt: "2026-12-10T00:00:00.000Z" };
const archived: Fields = { archivedAt: "2026-12-10T00:00:00.000Z" };
const snoozed: Fields = {
  snoozedAt: "2026-12-19T00:00:00.000Z",
  snoozedUntil: "2026-12-21T00:00:00.000Z",
};
const working: Fields = {
  runtime: {
    status: "running",
    activeRunId: null,
    providerInstanceId: v2ThreadShell.providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt: NOW,
  },
};
const failed: Fields = { runtime: { ...working.runtime!, status: "failed", lastError: "No" } };
const asks: Fields = { hasPendingApprovals: true };
const run = (completedAt: string): Fields => ({
  latestRun: {
    status: "completed",
    requestedAt: completedAt,
    startedAt: completedAt,
    completedAt,
  } as unknown as NonNullable<EnvironmentThreadShell["latestRun"]>,
});
const done: Fields = {
  ...run("2026-12-20T11:00:00.000Z"),
  lastVisitedAt: "2026-12-20T10:00:00.000Z",
};

/** What the phone hands over: the rows that its list computed, and every thread it holds. */
function input(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: { readonly now?: string; readonly environmentId?: EnvironmentId } = {},
): ThreadGroupRollupInput {
  const now = options.now ?? NOW;
  const list = partitionThreadList({
    threads,
    now,
    environmentId: options.environmentId ?? null,
    workingShelfEnabled: true,
  });
  return {
    threads,
    open: [list.pinnedThreads, list.activeThreads, list.workingThreads],
    snoozed: list.snoozedThreads,
    settled: list.settledThreads,
    coordination: resolveThreadCoordinationStates(threads, { now }),
    openQuestionPaths: [],
    pendingSyncKeys: new Set(),
    staleEnvironmentIds: new Set(),
  };
}
const rollUp = (...args: Parameters<typeof input>) => rollUpThreadGroups(input(...args));
const names = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  rollUp(threads).tiles.map((tile) => tile.group?.name ?? "(none)");
const counts = (threads: ReadonlyArray<EnvironmentThreadShell>) =>
  rollUp(threads).tiles.map((tile) => `${tile.group?.name ?? "(none)"} ${tile.count}`);
const ids = (threads: ReadonlyArray<EnvironmentThreadShell>) => threads.map(({ id }) => id);

/** Every tile must count exactly the rows that its screen lists. */
function expectTilesToMatchScreens(threads: ReadonlyArray<EnvironmentThreadShell>) {
  const rollup = rollUp(threads);
  const listed: string[] = [];
  for (const tile of rollup.tiles) {
    const { threads: rows, sections } = threadGroupContent(rollup, tile.groupId);
    const all = [...rows, ...sections.flatMap((section) => section.threads)];
    expect(all).toHaveLength(tile.count);
    listed.push(...ids(all));
  }
  expect(listed.toSorted()).toEqual(ids(input(threads).open.flat()).toSorted());
}

describe("the parent of a group", () => {
  it("counts three levels on one tile and lists them in order", () => {
    const threads = [
      shell("loft-1", LOFT),
      shell("farm-1", FARM),
      shell("barn-1", BARN),
      shell("barn-2", BARN),
    ];
    const rollup = rollUp(threads);
    expect(rollup.tiles).toHaveLength(1);
    expect(rollup.tiles[0]).toMatchObject({ groupId: "farm", count: 4 });
    const content = threadGroupContent(rollup, "farm");
    expect(ids(content.threads)).toEqual(["farm-1"]);
    expect(
      content.sections.map(({ group, depth, count, threads: rows }) => [
        group.name,
        depth,
        count,
        ids(rows),
      ]),
    ).toEqual([
      ["Barn", 1, 3, ["barn-1", "barn-2"]],
      ["Loft", 2, 1, ["loft-1"]],
    ]);
    expectTilesToMatchScreens(threads);
  });

  it.each([
    ["settled", settled],
    ["snoozed", snoozed],
    ["archived", archived],
  ])("keeps a sub-group under a parent with only %s threads", (_name, fields) => {
    const threads = [shell("farm-1", FARM, fields), shell("barn-1", BARN), shell("loft-1", LOFT)];
    expect(counts(threads)).toEqual(["Farm 2"]);
    const { threads: rows, sections } = threadGroupContent(rollUp(threads), "farm");
    expect(rows).toEqual([]);
    expect(sections.map(({ group, depth }) => [group.name, depth])).toEqual([
      ["Barn", 1],
      ["Loft", 2],
    ]);
    expectTilesToMatchScreens(threads);
  });

  it("joins a sub-sub-group to the top when the level between has no open thread", () => {
    const threads = [
      shell("farm-1", FARM),
      shell("barn-1", BARN, settled),
      shell("loft-1", LOFT),
      shell("loft-2", LOFT, working),
    ];
    expect(counts(threads)).toEqual(["Farm 3"]);
    const { sections } = threadGroupContent(rollUp(threads), "farm");
    expect(sections.map(({ group }) => group.name)).toEqual(["Loft"]);
    // The edit sheet of a section must still get the real parent.
    expect(sections[0]!.group.parentGroupId).toBe("barn");
    expectTilesToMatchScreens(threads);
  });

  it("gives a sub-group its own tile when nothing names the parent", () => {
    const threads = [shell("barn-1", BARN), shell("loft-1", LOFT), shell("harbor-1", HARBOR)];
    expect(counts(threads)).toEqual(["Barn 2", "Harbor 1"]);
    expectTilesToMatchScreens(threads);
  });

  it("opens the top-level group for the id of a sub-group", () => {
    const rollup = rollUp([shell("farm-1", FARM), shell("barn-1", BARN)]);
    expect(threadGroupContent(rollup, "barn")).toBe(threadGroupContent(rollup, "farm"));
  });

  it("cuts a cycle and loses no thread", () => {
    const threads = [
      shell("a", { id: "a", name: "A", parentGroupId: "b" }),
      shell("b", { id: "b", name: "B", parentGroupId: "a" }),
      shell("self", { id: "self", name: "Self", parentGroupId: "self" }),
    ];
    const rollup = rollUp(threads);
    expect(rollup.tiles.map(({ count }) => count).reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(rollup.tiles).toHaveLength(2);
    expectTilesToMatchScreens(threads);
  });
});

describe("the open threads", () => {
  it("leaves out settled, snoozed and archived threads and tells how many are parked", () => {
    const threads = [
      shell("farm-1", FARM),
      shell("farm-2", FARM, settled),
      shell("barn-1", BARN, settled),
      shell("barn-2", BARN, snoozed),
      shell("farm-3", FARM, archived),
    ];
    expect(counts(threads)).toEqual(["Farm 1"]);
    expect(threadGroupContent(rollUp(threads), "farm")).toMatchObject({ settled: 2, snoozed: 1 });
    expectTilesToMatchScreens(threads);
  });

  it("counts a parent once, and not its subagents or the copy that a move left", () => {
    const threads = [
      shell("farm-1", FARM),
      shell("agent", FARM, {
        lineage: {
          rootThreadId: ThreadId.make("farm-1"),
          parentThreadId: ThreadId.make("farm-1"),
          relationshipToParent: "subagent",
        },
      }),
      shell("moved", FARM, {
        handoff: { state: "departed", environmentId: LAPTOP, threadId: ThreadId.make("moved-2") },
      } as unknown as Fields),
      shell("moved-2", FARM, { environmentId: LAPTOP }),
    ];
    expect(counts(threads)).toEqual(["Farm 2"]);
    expectTilesToMatchScreens(threads);
  });

  it("has no tile and an empty screen when every thread settled", () => {
    const threads = [shell("farm-1", FARM, settled), shell("alone", null, settled)];
    const rollup = rollUp(threads);
    expect(rollup).toMatchObject({ tiles: [], hasGroups: false });
    expect(threadGroupContent(rollup, "farm")).toMatchObject({
      group: { name: "Farm" },
      threads: [],
      sections: [],
      settled: 1,
    });
  });

  it("has an empty screen for a group that does not exist", () => {
    expect(threadGroupContent(rollUp([shell("farm-1", FARM)]), "missing")).toEqual({
      group: null,
      heading: null,
      threads: [],
      sections: [],
      settled: 0,
      snoozed: 0,
    });
  });

  it("puts the threads with no group last, and says when there is no group", () => {
    const grouped = [shell("alone", null, { pinnedAt: NOW }), shell("harbor-1", HARBOR)];
    expect(counts(grouped)).toEqual(["Harbor 1", "(none) 1"]);
    expect(rollUp(grouped).hasGroups).toBe(true);
    expectTilesToMatchScreens(grouped);
    expect(rollUp([shell("alone", null), shell("busy", null, working)])).toMatchObject({
      hasGroups: false,
      tiles: [{ groupId: null, count: 2 }],
    });
  });

  it("takes a snoozed thread back when it wakes", () => {
    const threads = [shell("farm-1", FARM), shell("farm-2", FARM, snoozed)];
    expect(rollUp(threads).tiles[0]!.count).toBe(1);
    expect(rollUp(threads, { now: "2026-12-21T00:00:01.000Z" }).tiles[0]!.count).toBe(2);
  });

  it("shows a group on two machines as one tile, and follows the machine filter", () => {
    const threads = [
      shell("farm-1", FARM),
      shell("farm-2", FARM, { environmentId: LAPTOP }),
      shell("harbor-1", HARBOR),
      shell("barn-1", BARN, { environmentId: LAPTOP }),
    ];
    const rollup = rollUp(threads);
    expect(rollup.tiles).toHaveLength(2);
    expect(threadGroupContent(rollup, "farm").heading?.environmentIds).toEqual([DESK, LAPTOP]);
    const laptop = rollUp(threads, { environmentId: LAPTOP });
    expect(laptop.tiles.map(({ groupId, count }) => [groupId, count])).toEqual([["farm", 2]]);
    // The filter hides the rows of the other machine, but it does not hide who the parent is.
    const desk = rollUp([threads[0]!, threads[3]!], { environmentId: LAPTOP });
    expect(desk.tiles.map(({ groupId, count }) => [groupId, count])).toEqual([["farm", 1]]);
  });

  it("keeps the tiles of a machine that disconnects", () => {
    const threads = [shell("farm-1", FARM, working), shell("harbor-1", HARBOR)];
    const offline = threads.map((thread) => ({
      ...thread,
      connectionPhase: "offline" as const,
    }));
    expect(counts(offline)).toEqual(counts(threads));
    expect(rollUp(offline).tiles[0]).toMatchObject({ working: 0, needsYou: 0, failed: 0 });
  });
});

describe("the order of the tiles", () => {
  const A = { id: "z-first", name: "area 2" };
  const B = { id: "a-second", name: "Area 10" };
  const C = { id: "m-third", name: "École" };
  const D = { id: "d-fourth", name: "Zoo" };
  const threads = [
    shell("d", D, { createdAt: "2026-12-05T00:00:00.000Z" }),
    shell("b", B, { createdAt: "2026-12-04T00:00:00.000Z" }),
    shell("c", C, { createdAt: "2026-12-03T00:00:00.000Z" }),
    shell("a", A, { createdAt: "2026-12-02T00:00:00.000Z" }),
  ];
  const byName = ["area 2", "Area 10", "École", "Zoo"];

  it("goes by name, with numbers by value and no difference in case", () => {
    expect(names(threads)).toEqual(byName);
    expect(names(threads.toReversed())).toEqual(byName);
  });

  it("takes the id for two groups with the same name", () => {
    const twins = [
      shell("2", { id: "two", name: "SAME" }),
      shell("1", { id: "one", name: "same" }),
    ];
    expect(rollUp(twins).tiles.map(({ groupId }) => groupId)).toEqual(["one", "two"]);
    expect(rollUp(twins.toReversed()).tiles.map(({ groupId }) => groupId)).toEqual(["one", "two"]);
  });

  it("puts pinned groups first, then the order that the user set, then the names", () => {
    const arranged = threads.map((thread) =>
      thread.id === "d"
        ? { ...thread, pinnedAt: NOW, pinOrderKey: "b" }
        : thread.id === "c"
          ? { ...thread, pinnedAt: NOW, pinOrderKey: "a" }
          : thread.id === "b"
            ? { ...thread, activeOrderKey: "k", activeOrderAt: NOW }
            : thread,
    );
    expect(names(arranged)).toEqual(["École", "Zoo", "Area 10", "area 2"]);
  });

  it("lets a pin in a sub-group pin the whole tile", () => {
    const pinned = [
      shell("harbor-1", HARBOR),
      shell("farm-1", { ...FARM, name: "Zebra" }),
      shell("barn-1", BARN, { pinnedAt: NOW }),
    ];
    expect(names(pinned)).toEqual(["Zebra", "Harbor"]);
  });

  it.each([
    ["starts", working],
    ["fails", failed],
    ["asks", asks],
    ["ends", done],
    ["is read", { ...done, lastVisitedAt: NOW }],
    ["comes back from settled", { unsettledAt: NOW }],
    ["gets a message", { latestUserMessageAt: NOW, updatedAt: NOW }],
  ] satisfies ReadonlyArray<readonly [string, Fields]>)(
    "does not change when a thread %s",
    (_name, fields) => {
      for (const { id } of threads) {
        const next = threads.map((thread) =>
          thread.id === id ? { ...thread, ...fields } : thread,
        );
        expect(names(next)).toEqual(byName);
      }
    },
  );

  it.each([
    ["settles", settled],
    ["snoozes", snoozed],
    ["is archived", archived],
  ])("keeps the other tiles in order when a thread %s", (_name, fields) => {
    const more = [
      ...threads,
      ...threads.map((thread) => ({ ...thread, id: ThreadId.make(`${thread.id}-2`) })),
    ];
    for (const { id } of threads) {
      const next = more.map((thread) => (thread.id === id ? { ...thread, ...fields } : thread));
      expect(names(next)).toEqual(byName);
    }
  });

  it("keeps the place of a pinned group while its pinned thread is snoozed", () => {
    const pinned = [...threads, shell("d-2", D, { ...snoozed, pinnedAt: NOW })];
    expect(names(pinned)[0]).toBe("Zoo");
  });

  it("does not change when older settled threads load late", () => {
    const old = { ...settled, createdAt: "2020-01-01T00:00:00.000Z" };
    const late = [
      shell("old-d", { ...D, name: "Aardvark" }, old),
      shell("old-b", B, old),
      shell("old-other", { id: "other", name: "Aaa" }, old),
    ];
    expect(names([...late, ...threads])).toEqual(byName);
    expect(names([...threads, ...late])).toEqual(byName);
  });

  it("takes one of two names by the name itself, not by the order of the threads", () => {
    const renamed = [
      shell("old", { id: "farm", name: "Old farm" }, { environmentId: LAPTOP }),
      shell("new", { id: "farm", name: "New farm" }, working),
    ];
    expect(names(renamed)).toEqual(["New farm"]);
    expect(names(renamed.toReversed())).toEqual(["New farm"]);
  });
});

describe("the states of a tile", () => {
  it("counts each state once, over all levels", () => {
    const [tile] = rollUp([
      shell("ask", FARM, asks),
      shell("fail", BARN, failed),
      shell("work-1", LOFT, working),
      shell("work-2", FARM, working),
      shell("done", BARN, done),
      shell("quiet", FARM),
    ]).tiles;
    expect(tile).toMatchObject({ count: 6, needsYou: 1, failed: 1, working: 2, done: 1 });
  });

  it("counts an open question in the queue, and nothing for a message that waits to send", () => {
    const base = input([shell("farm-1", FARM, working), shell("farm-2", FARM, working)]);
    const rollup = rollUpThreadGroups({
      ...base,
      openQuestionPaths: [["desk:farm-1"], ["desk:farm-1"]],
      pendingSyncKeys: new Set(["desk:farm-2"]),
    });
    expect(rollup.tiles[0]).toMatchObject({ needsYou: 1, working: 0 });
    expect(ids(rollup.needsYou)).toEqual(["farm-1"]);
  });

  it("counts the copy of a request until a nearer row asks", () => {
    const parent = shell("farm-1", FARM, { pendingSubagentRequest: "approval" });
    const requestPaths = [["desk:farm-2", "desk:farm-1"]];
    const countOf = (task: Fields) =>
      ids(
        rollUpThreadGroups({ ...input([parent, shell("farm-2", FARM, task)]), requestPaths })
          .needsYou,
      );
    expect(countOf({})).toEqual(["farm-1"]);
    expect(countOf(asks)).toEqual(["farm-2"]);
  });

  it("does not call a result new while its machine still checks in", () => {
    const base = input([shell("farm-1", FARM, done)]);
    expect(rollUpThreadGroups(base).tiles[0]!.done).toBe(1);
    expect(
      rollUpThreadGroups({ ...base, staleEnvironmentIds: new Set([DESK]) }).tiles[0]!.done,
    ).toBe(0);
  });

  it("keeps a hidden helper's approval when a listed child asks for its own approval", () => {
    const farm = shell("farm-1", FARM);
    const childOfFarm: Fields = { hierarchyParentThreadId: farm.id };
    const child = presentThreadShell(DESK, {
      ...shell("child", BARN).source,
      group: BARN,
      hierarchyParentThreadId: farm.id,
      status: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("second"),
        kind: "command",
        createdAt: v2Now,
      },
    });
    const requests = pendingSubagentRequestsByThread([
      farm.source,
      child.source,
      {
        ...v2ThreadShell,
        id: ThreadId.make("helper"),
        creationSource: "mcp",
        status: "running",
        lineage: {
          parentThreadId: farm.id,
          rootThreadId: farm.id,
          relationshipToParent: "subagent",
        },
        pendingRuntimeRequest: {
          id: RuntimeRequestId.make("ask"),
          kind: "command",
          createdAt: v2Now,
        },
      },
    ]);
    const approval = requests.get(farm.id);
    if (approval !== "approval") throw new Error("Missing helper approval");
    const parent = presentThreadShell(DESK, { ...farm.source, group: FARM }, approval);
    expect(rollUp([parent]).tiles[0]!.needsYou).toBe(1);
    const rollup = rollUp([parent, child]);
    expect(ids(rollup.needsYou).toSorted()).toEqual(["child", "farm-1"]);
    expect(rollup.stateByThreadKey.get("desk:farm-1")).toBe("needs-you");
    expect(rollup.tiles).toMatchObject([{ groupId: "farm", count: 2, needsYou: 2 }]);
    expect(threadGroupContent(rollup, "farm").sections[0]!.stateCounts.needsYou).toBe(1);
    // A listed child that failed does not ask, so it cannot stand in for the request.
    const failedChild = shell("child", BARN, { ...failed, ...childOfFarm });
    const both = rollUp([parent, failedChild]);
    expect(ids(both.needsYou)).toEqual(["farm-1"]);
    expect(both.tiles).toMatchObject([{ groupId: "farm", needsYou: 1, failed: 1 }]);
  });
});

describe("the card parts and section state counts", () => {
  const limited: Fields = {
    runtime: {
      ...working.runtime!,
      status: "failed",
      lastErrorClass: "usage_limit",
      lastError: "Quota reached",
    },
  };
  const offline: Fields = { ...working, connectionPhase: "offline" };
  const idleOffline: Fields = { connectionPhase: "offline" };
  const connecting: Fields = { ...working, connectionPhase: "connecting" };

  it("assigns each open row to its card part", () => {
    const base = input([
      shell("ask", FARM, asks),
      shell("queue", FARM, working),
      shell("fail", FARM, failed),
      shell("limit", FARM, limited),
      shell("off", FARM, offline),
      shell("off-idle", FARM, idleOffline),
      shell("work", FARM, working),
      shell("done-1", FARM, done),
      shell("pend", FARM, working),
      shell("conn", FARM, connecting),
      shell("quiet", FARM),
      shell("subagent", FARM, { pendingSubagentRequest: "approval" }),
    ]);
    const rollup = rollUpThreadGroups({
      ...base,
      openQuestionPaths: [["desk:queue"]],
      pendingSyncKeys: new Set(["desk:pend"]),
    });
    const partOf = (id: string) => {
      const state = rollup.stateByThreadKey.get(`desk:${id}`);
      return state ? [state, threadGroupCardPart(state)] : null;
    };
    expect(partOf("ask")).toEqual(["needs-you", "needs-a-look"]);
    expect(partOf("queue")).toEqual(["needs-you", "needs-a-look"]);
    expect(partOf("subagent")).toEqual(["needs-you", "needs-a-look"]);
    expect(partOf("fail")).toEqual(["failed", "needs-a-look"]);
    expect(partOf("limit")).toEqual(["limited", "needs-a-look"]);
    expect(partOf("off")).toEqual(["offline", "needs-a-look"]);
    expect(partOf("off-idle")).toEqual(["quiet", "quiet"]);
    expect(partOf("work")).toEqual(["working", "working"]);
    expect(partOf("done-1")).toEqual(["done", "done"]);
    expect(partOf("pend")).toEqual(["quiet", "quiet"]);
    expect(partOf("conn")).toEqual(["quiet", "quiet"]);
    expect(partOf("quiet")).toEqual(["quiet", "quiet"]);
  });

  it("counts section states over the sub-group and all levels below it", () => {
    const rollup = rollUp([
      shell("farm-1", FARM),
      shell("barn-1", BARN, done),
      shell("barn-2", BARN, limited),
      shell("loft-1", LOFT, working),
      shell("loft-2", LOFT, offline),
      shell("loft-3", LOFT, asks),
    ]);
    const { sections } = threadGroupContent(rollup, "farm");
    expect(sections[0]!.stateCounts).toEqual({
      needsYou: 1,
      failed: 0,
      limited: 1,
      offline: 1,
      working: 1,
      done: 1,
    });
    expect(sections[1]!.stateCounts).toEqual({
      needsYou: 1,
      failed: 0,
      limited: 0,
      offline: 1,
      working: 1,
      done: 0,
    });
  });
});
