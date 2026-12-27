import {
  rollUpThreadGroups,
  threadGroupContent,
  type ThreadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import type { DelegatedTaskItem } from "@deva/client-runtime/state/thread-topology";
import { EnvironmentId, ProviderInstanceId, ThreadId, type ThreadGroup } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { makeThreadShellFixture } from "../../test-fixtures";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  type ThreadListRowItem,
} from "../threads/threadList";
import {
  groupCardIndentStep,
  groupCardItemsAreEqual,
  groupCardSliceOverlap,
  groupCardVisualDepth,
  groupScreenItems,
  homeTileColumns,
  homeTileItems,
  homeTilesItemsAreEqual,
  listsOpenSettledShelf,
  mostUrgentSectionState,
  reuseEqualGroupItems,
  usualGroupEnvironmentId,
  type GroupCardItem,
  type HomeTilesItem,
} from "./home-group-items";

const DESK = EnvironmentId.make("desk");
const LAPTOP = EnvironmentId.make("laptop");
const SERVER = EnvironmentId.make("server");
const NOW = "2026-12-20T12:00:00.000Z";
const FARM: ThreadGroup = { id: "farm", name: "Farm" };
const BARN: ThreadGroup = { id: "barn", name: "Barn", parentGroupId: "farm" };
const LOFT: ThreadGroup = { id: "loft", name: "Loft", parentGroupId: "barn" };
const BEAM: ThreadGroup = { id: "beam", name: "Beam", parentGroupId: "loft" };
const SHED: ThreadGroup = { id: "shed", name: "Shed", parentGroupId: "farm" };
const HARBOR: ThreadGroup = { id: "harbor", name: "Harbor" };

const shell = (
  id: string,
  group: ThreadGroup | null,
  fields: Partial<EnvironmentThreadShell> = {},
) =>
  makeThreadShellFixture({
    id: ThreadId.make(id),
    environmentId: DESK,
    title: id,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    group,
    ...fields,
  });

const running: Partial<EnvironmentThreadShell> = {
  runtime: {
    status: "running",
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: null,
    lastError: null,
    updatedAt: NOW,
  },
};
const failed: Partial<EnvironmentThreadShell> = {
  runtime: { ...running.runtime!, status: "failed", lastError: "Build failed" },
};
const limited: Partial<EnvironmentThreadShell> = {
  runtime: {
    ...running.runtime!,
    status: "failed",
    lastErrorClass: "usage_limit",
    lastError: "Quota reached",
  },
};
const offline: Partial<EnvironmentThreadShell> = { ...running, connectionPhase: "offline" };
const approval: Partial<EnvironmentThreadShell> = { hasPendingApprovals: true };
const done: Partial<EnvironmentThreadShell> = {
  latestRun: {
    status: "completed",
    requestedAt: "2026-12-20T11:00:00.000Z",
    startedAt: "2026-12-20T11:00:00.000Z",
    completedAt: "2026-12-20T11:00:00.000Z",
  } as unknown as NonNullable<EnvironmentThreadShell["latestRun"]>,
  lastVisitedAt: "2026-12-20T10:00:00.000Z",
};
const snoozed: Partial<EnvironmentThreadShell> = {
  snoozedAt: "2026-12-20T11:00:00.000Z",
  snoozedUntil: "2026-12-20T12:05:00.000Z",
};

interface BuildOptions {
  readonly openQuestionPaths?: string[][];
  readonly settledShelfExpanded?: boolean;
  readonly now?: string;
  readonly delegatedTasksByParentKey?: ReadonlyMap<
    string,
    ReadonlyArray<DelegatedTaskItem<EnvironmentThreadShell>>
  >;
  readonly expandedDelegatedTaskKeys?: ReadonlySet<string>;
}

/** The list as a group screen asks for it: nothing folded away. */
function build(threads: ReadonlyArray<EnvironmentThreadShell>, options: BuildOptions = {}) {
  const settledShelfExpanded = options.settledShelfExpanded ?? false;
  const now = options.now ?? NOW;
  const layout = buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now,
    workingShelfEnabled: true,
    workingShelfExpanded: true,
    snoozedShelfExpanded: false,
    settledShelfExpanded,
  });
  const rows = buildThreadListRowItems({
    items: layout.items,
    pendingTasks: [{ key: "task", kind: "pending" } as unknown as PendingNewTask],
    workingCount: layout.workingCount,
    workingShelfExpanded: true,
    workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
    snoozedCount: layout.snoozedCount,
    snoozedShelfHeaderIndex: layout.snoozedShelfHeaderIndex,
    settledCount: layout.settledCount,
    settledShelfExpanded,
    settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
    ...(layout.groupHeadings ? { groupHeadings: layout.groupHeadings } : {}),
    ...(options.delegatedTasksByParentKey
      ? { delegatedTasksByParentKey: options.delegatedTasksByParentKey }
      : {}),
    ...(options.expandedDelegatedTaskKeys
      ? { expandedDelegatedTaskKeys: options.expandedDelegatedTaskKeys }
      : {}),
  });
  const rollup = rollUpThreadGroups({
    threads,
    open: layout.workspaceSections,
    snoozed: layout.parkedThreads.snoozed,
    settled: layout.parkedThreads.settled,
    coordination: layout.coordinationByThreadKey,
    openQuestionPaths: options.openQuestionPaths ?? [],
    pendingSyncKeys: new Set(),
    staleEnvironmentIds: new Set(),
  });
  const screen = (
    groupId: string | null,
    collapsed: ReadonlyArray<string> = [],
    expandedQuiet: ReadonlyArray<string> = [],
  ) =>
    groupScreenItems({
      rows,
      content: threadGroupContent(rollup, groupId),
      stateByThreadKey: rollup.stateByThreadKey,
      collapsedGroupIds: new Set(collapsed),
      expandedQuietCardIds: new Set(expandedQuiet),
    });
  return { rows, rollup, screen };
}

const describeItems = (items: ReadonlyArray<GroupCardItem>) =>
  items.map((item) => {
    switch (item.type) {
      case "group-card-header":
        return `[card:${item.heading.group.name} d=${item.rail.depth} n=${item.heading.count}${item.collapsed ? " folded" : ""}]`;
      case "group-card-part-header":
        return `(${item.part}:${item.count}${item.isCardTop ? " top" : ""})`;
      case "group-card-thread":
        return `${item.row.item.thread.title}@${item.part}${item.hideMachine ? "" : "+m"}${item.isCardTop ? " top" : ""}`;
      case "group-card-delegated-task":
        return `  task:${item.row.item.thread.title}`;
      case "group-card-quiet-toggle":
        return `(${item.count} quiet${item.expanded ? " open" : ""}${item.isCardTop ? " top" : ""})`;
      case "group-card-end":
        return `[/card:${item.cardId || "root"} d=${item.rail.depth}]`;
    }
  });

const threads = [
  shell("harbor-1", HARBOR),
  shell("loft-1", LOFT, running),
  shell("barn-1", BARN, done),
  shell("farm-1", FARM),
  shell("alone", null),
  shell("alone-busy", null, running),
  shell("farm-old", FARM, { settledOverride: "settled", settledAt: NOW }),
];

describe("groupScreenItems", () => {
  it("keeps a quiet Owner above Done and counts only non-leads under each heading", () => {
    const { screen, rollup } = build(
      [
        shell("Owner: Sample", FARM),
        shell("Build: Owner page", FARM, done),
        shell("Owner: Later", FARM, snoozed),
        shell("past", FARM, { hierarchyRole: "owner", settledOverride: "settled", settledAt: NOW }),
        shell("ask", BARN, { hierarchyRole: "owner" }),
        shell("Owner: Worker", BARN, { hierarchyRole: "test", ...failed }),
        shell("pin", BARN, { groupPinnedAt: NOW }),
      ],
      { openQuestionPaths: [["desk:ask"]] },
    );
    expect(describeItems(screen("farm"))).toEqual([
      "Owner: Sample@lead top",
      "(done:1)",
      "Build: Owner page@done",
      "[/card:root d=0]",
      "[card:Barn d=1 n=3]",
      "ask@lead",
      "pin@lead",
      "(needs-a-look:1)",
      "Owner: Worker@needs-a-look",
      "[/card:barn d=1]",
    ]);
    expect(screen("farm")[5]).toMatchObject({ state: "needs-you" });
    expect(rollup.tiles[0]).toMatchObject({ count: 5, needsYou: 1 });
    expect(rollup.needsYou.map((thread) => thread.id)).toEqual(["ask"]);
    expect(threadGroupContent(rollup, "farm")).toMatchObject({ settled: 1, snoozed: 1 });
    expect(screen("farm", ["barn"]).at(-1)).toMatchObject({
      type: "group-card-header",
      closesCard: true,
      stateCounts: { needsYou: 1 },
    });
  });

  it("keeps lead order through changes to all four states without adding headings", () => {
    const leads = [
      shell("Orch: B", FARM, { createdAt: NOW }),
      shell("z", FARM, { hierarchyRole: "owner", groupPinnedAt: NOW, createdAt: NOW }),
      shell("a", FARM, { hierarchyRole: "owner", createdAt: NOW }),
      shell("b", FARM, { hierarchyRole: "owner", createdAt: "2026-01-01T00:00:00.000Z" }),
      shell("Orch: A", FARM, { hierarchyRole: "orch", createdAt: NOW }),
    ];
    const states = [{}, running, approval, done];
    for (const shift of [0, 1]) {
      const items = build(
        leads.map((lead, index) => ({
          ...lead,
          ...states[(index + shift) % states.length],
        })),
      ).screen("farm");
      expect(describeItems(items)).toEqual([
        "z@lead top",
        "b@lead",
        "a@lead",
        "Orch: A@lead",
        "Orch: B@lead",
        "[/card:root d=0]",
      ]);
    }
  });

  it("builds three levels of cards with states, quiet folds, and connector rails", () => {
    const pinnedBarn: ThreadGroup = { ...BARN, pinned: true };
    const sample = [
      shell("farm-done", FARM, { ...done, updatedAt: "2026-12-20T11:55:00.000Z" }),
      shell("farm-quiet", FARM, { updatedAt: "2026-12-20T11:50:00.000Z" }),
      shell("barn-work", pinnedBarn, { ...running, updatedAt: "2026-12-20T11:45:00.000Z" }),
      shell("barn-quiet", pinnedBarn, { updatedAt: "2026-12-20T11:40:00.000Z" }),
      shell("loft-ask", LOFT, { ...approval, updatedAt: "2026-12-20T11:35:00.000Z" }),
      shell("loft-work", LOFT, { ...running, updatedAt: "2026-12-20T11:30:00.000Z" }),
      shell("shed-done", SHED, { ...done, updatedAt: "2026-12-20T11:20:00.000Z" }),
    ];
    const items = build(sample).screen("farm");
    expect(describeItems(items)).toEqual([
      "(done:1 top)",
      "farm-done@done",
      "(1 quiet)",
      "[/card:root d=0]",
      "[card:Barn d=1 n=4]",
      "(working:1)",
      "barn-work@working",
      "(1 quiet)",
      "[/card:barn d=1]",
      "[card:Loft d=2 n=2]",
      "(needs-a-look:1)",
      "loft-ask@needs-a-look",
      "(working:1)",
      "loft-work@working",
      "[/card:loft d=2]",
      "[card:Shed d=1 n=1]",
      "(done:1)",
      "shed-done@done",
      "[/card:shed d=1]",
    ]);

    const rootEnd = items.find((item) => item.type === "group-card-end" && item.cardId === "");
    const barnHeader = items.find(
      (item) => item.type === "group-card-header" && item.heading.group.id === "barn",
    );
    const loftHeader = items.find(
      (item) => item.type === "group-card-header" && item.heading.group.id === "loft",
    );
    const shedHeader = items.find(
      (item) => item.type === "group-card-header" && item.heading.group.id === "shed",
    );
    expect(rootEnd).toMatchObject({ childRailColumn: 0 });
    expect(barnHeader).toMatchObject({
      rail: { depth: 1, ancestorContinues: [], ownContinues: true },
    });
    expect(loftHeader).toMatchObject({
      rail: { depth: 2, ancestorContinues: [true], ownContinues: false },
    });
    expect(shedHeader).toMatchObject({
      rail: { depth: 1, ancestorContinues: [], ownContinues: false },
    });
  });

  it("caps indentation at level three while keeping the connector line for deeper levels", () => {
    const deep = [
      shell("farm-1", FARM, done),
      shell("barn-1", BARN, done),
      shell("loft-1", LOFT, done),
      shell("beam-1", BEAM, done),
      shell("deep-4", { id: "deep-4", name: "Deep 4", parentGroupId: "beam" }, done),
    ];
    const items = build(deep).screen("farm");
    const headers = items.filter((item) => item.type === "group-card-header");
    expect(headers.map((item) => [item.heading.group.name, item.rail.depth])).toEqual([
      ["Barn", 1],
      ["Loft", 2],
      ["Beam", 3],
      ["Deep 4", 3],
    ]);
    // Beam's rail at column 2 continues down into Deep 4, which sits at the same indent.
    expect(headers[2]!.rail.ownContinues).toBe(true);
    expect(headers[3]!.rail.ownContinues).toBe(false);
  });

  it("handles a parent group with no open thread of its own", () => {
    const sample = [
      shell("farm-old", FARM, { settledOverride: "settled", settledAt: NOW }),
      shell("barn-1", BARN, done),
      shell("loft-1", LOFT, running),
    ];
    const items = build(sample).screen("farm");
    expect(describeItems(items)).toEqual([
      "[card:Barn d=1 n=2]",
      "(done:1)",
      "barn-1@done",
      "[/card:barn d=1]",
      "[card:Loft d=2 n=1]",
      "(working:1)",
      "loft-1@working",
      "[/card:loft d=2]",
    ]);
  });

  it("handles a sub-group section with no direct threads of its own", () => {
    const sample = [
      shell("farm-1", FARM, done),
      shell("barn-1", BARN, done),
      shell("loft-1", LOFT, running),
    ];
    const built = build(sample);
    const baseContent = threadGroupContent(built.rollup, "farm");
    const barnSection = {
      ...baseContent.sections[0]!,
      threads: [],
      count: 1,
      heading: { ...baseContent.sections[0]!.heading, count: 1 },
    };
    const loftSection = baseContent.sections[1]!;
    const content: ThreadGroupContent = {
      ...baseContent,
      sections: [barnSection, loftSection],
    };
    const items = groupScreenItems({
      rows: built.rows,
      content,
      stateByThreadKey: built.rollup.stateByThreadKey,
      collapsedGroupIds: new Set(),
      expandedQuietCardIds: new Set(),
    });
    expect(describeItems(items)).toEqual([
      "(done:1 top)",
      "farm-1@done",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "[card:Loft d=2 n=1]",
      "(working:1)",
      "loft-1@working",
      "[/card:loft d=2]",
    ]);
    const barnHeader = items.find(
      (item) => item.type === "group-card-header" && item.heading.group.id === "barn",
    );
    expect(barnHeader).toMatchObject({ closesCard: true, childRailColumn: 1 });
  });

  it("keeps both rows under Needs a look when only the child contributes to the total", () => {
    const parent = shell("parent", FARM);
    const child = shell("child", FARM, { hierarchyParentThreadId: parent.id });
    const { screen, rollup } = build([parent, child], {
      openQuestionPaths: [["desk:child", "desk:parent"]],
    });
    expect(rollup.tiles[0]).toMatchObject({ needsYou: 1, count: 2 });
    expect(describeItems(screen("farm"))).toEqual(
      expect.arrayContaining(["(needs-a-look:2 top)", "parent@needs-a-look", "child@needs-a-look"]),
    );
  });

  it("sorts threads into Needs a look, Working, Done, then quiet, preserving order inside each part", () => {
    const sample = [
      shell("q-1", FARM, { updatedAt: "2026-12-20T11:50:00.000Z" }),
      shell("d-1", FARM, { ...done, updatedAt: "2026-12-20T11:40:00.000Z" }),
      shell("w-1", FARM, { ...running, updatedAt: "2026-12-20T11:30:00.000Z" }),
      shell("off-1", FARM, { ...offline, updatedAt: "2026-12-20T11:25:00.000Z" }),
      shell("lim-1", FARM, { ...limited, updatedAt: "2026-12-20T11:20:00.000Z" }),
      shell("fail-1", FARM, { ...failed, updatedAt: "2026-12-20T11:15:00.000Z" }),
      shell("ask-1", FARM, { ...approval, updatedAt: "2026-12-20T11:10:00.000Z" }),
      shell("w-2", FARM, { ...running, updatedAt: "2026-12-20T11:05:00.000Z" }),
      shell("d-2", FARM, { ...done, updatedAt: "2026-12-20T11:00:00.000Z" }),
      shell("q-2", FARM, { updatedAt: "2026-12-20T10:50:00.000Z" }),
    ];
    const closed = build(sample).screen("farm");
    expect(describeItems(closed)).toEqual([
      "(needs-a-look:4 top)",
      "ask-1@needs-a-look",
      "fail-1@needs-a-look",
      "lim-1@needs-a-look",
      "off-1@needs-a-look",
      "(working:2)",
      "w-1@working",
      "w-2@working",
      "(done:2)",
      "d-1@done",
      "d-2@done",
      "(2 quiet)",
      "[/card:root d=0]",
    ]);

    const open = build(sample).screen("farm", [], [""]);
    expect(describeItems(open)).toEqual([
      "(needs-a-look:4 top)",
      "ask-1@needs-a-look",
      "fail-1@needs-a-look",
      "lim-1@needs-a-look",
      "off-1@needs-a-look",
      "(working:2)",
      "w-1@working",
      "w-2@working",
      "(done:2)",
      "d-1@done",
      "d-2@done",
      "(2 quiet open)",
      "q-1@quiet",
      "q-2@quiet",
      "[/card:root d=0]",
    ]);
  });

  it("folds quiet threads even when a card has only quiet threads, independently per card", () => {
    const sample = [shell("farm-q1", FARM), shell("farm-q2", FARM), shell("barn-q1", BARN)];
    expect(describeItems(build(sample).screen("farm"))).toEqual([
      "(2 quiet top)",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(1 quiet)",
      "[/card:barn d=1]",
    ]);
    // Opening quiet on Barn leaves root card's quiet threads closed.
    expect(describeItems(build(sample).screen("farm", [], ["barn"]))).toEqual([
      "(2 quiet top)",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(1 quiet open)",
      "barn-q1@quiet",
      "[/card:barn d=1]",
    ]);
  });

  it("moves a thread cleanly when its part changes while keeping unaffected rows equal", () => {
    const beforeThreads = [
      shell("farm-1", FARM, running),
      shell("farm-2", FARM, done),
      shell("barn-1", BARN, running),
    ];
    const afterThreads = [shell("farm-1", FARM, done), beforeThreads[1]!, beforeThreads[2]!];
    const before = build(beforeThreads).screen("farm");
    const after = build(afterThreads).screen("farm");
    expect(describeItems(before)).toEqual([
      "(working:1 top)",
      "farm-1@working",
      "(done:1)",
      "farm-2@done",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(working:1)",
      "barn-1@working",
      "[/card:barn d=1]",
    ]);
    expect(describeItems(after)).toEqual([
      "(done:2 top)",
      "farm-1@done",
      "farm-2@done",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(working:1)",
      "barn-1@working",
      "[/card:barn d=1]",
    ]);
    const beforeFarm2 = before.find((item) => item.key === "list-thread:desk:farm-2")!;
    const afterFarm2 = after.find((item) => item.key === "list-thread:desk:farm-2")!;
    const beforeBarn1 = before.find((item) => item.key === "list-thread:desk:barn-1")!;
    const afterBarn1 = after.find((item) => item.key === "list-thread:desk:barn-1")!;
    expect(groupCardItemsAreEqual(beforeFarm2, afterFarm2)).toBe(true);
    expect(groupCardItemsAreEqual(beforeBarn1, afterBarn1)).toBe(true);
  });

  it("keeps delegated tasks directly below their thread in its part and hides them with quiet", () => {
    const workParent = shell("farm-work", FARM, running);
    const quietParent = shell("farm-quiet", FARM);
    const workChild = shell("task-work", FARM, running);
    const quietChild = shell("task-quiet", FARM);
    const delegatedTasksByParentKey = new Map<
      string,
      ReadonlyArray<DelegatedTaskItem<EnvironmentThreadShell>>
    >([
      [
        "desk:farm-work",
        [
          {
            threadKey: "desk:task-work",
            parentKey: "desk:farm-work",
            thread: workChild,
            bucket: "working",
            status: "working",
          },
        ],
      ],
      [
        "desk:farm-quiet",
        [
          {
            threadKey: "desk:task-quiet",
            parentKey: "desk:farm-quiet",
            thread: quietChild,
            bucket: "idle",
            status: "ready",
          },
        ],
      ],
    ]);
    const expandedDelegatedTaskKeys = new Set(["desk:farm-work", "desk:farm-quiet"]);
    const built = build([workParent, quietParent], {
      delegatedTasksByParentKey,
      expandedDelegatedTaskKeys,
    });
    expect(describeItems(built.screen("farm"))).toEqual([
      "(working:1 top)",
      "farm-work@working",
      "  task:task-work",
      "(1 quiet)",
      "[/card:root d=0]",
    ]);
    expect(describeItems(built.screen("farm", [], [""]))).toEqual([
      "(working:1 top)",
      "farm-work@working",
      "  task:task-work",
      "(1 quiet open)",
      "farm-quiet@quiet",
      "  task:task-quiet",
      "[/card:root d=0]",
    ]);
  });

  it("folds a sub-group card with everything below it and reports its most urgent state", () => {
    const items = build(threads).screen("farm", ["barn"]);
    expect(describeItems(items)).toEqual([
      "(1 quiet top)",
      "[/card:root d=0]",
      "[card:Barn d=1 n=2 folded]",
    ]);
    const foldedBarn = items[2]!;
    expect(foldedBarn).toMatchObject({
      type: "group-card-header",
      collapsed: true,
      closesCard: true,
      stateCounts: { working: 1, done: 1 },
    });
    if (foldedBarn.type === "group-card-header") {
      expect(mostUrgentSectionState(foldedBarn.stateCounts)).toEqual({
        kind: "working",
        count: 1,
      });
    }
    expect(
      mostUrgentSectionState({
        needsYou: 2,
        failed: 1,
        limited: 1,
        offline: 1,
        working: 1,
        done: 1,
      }),
    ).toEqual({
      kind: "needs-you",
      count: 2,
    });
    expect(
      mostUrgentSectionState({
        needsYou: 0,
        failed: 0,
        limited: 1,
        offline: 2,
        working: 3,
        done: 1,
      }),
    ).toEqual({
      kind: "limited",
      count: 1,
    });
    expect(
      mostUrgentSectionState({
        needsYou: 0,
        failed: 0,
        limited: 0,
        offline: 0,
        working: 0,
        done: 0,
      }),
    ).toBeNull();
  });

  it("lists every open thread of each tile including No group, and is empty for a missing group", () => {
    const { rollup, screen } = build(threads);
    expect(rollup.tiles.map(({ count }) => count)).toEqual([3, 1, 2]);
    for (const { groupId, count } of rollup.tiles) {
      const cardIds = ["", ...threadGroupContent(rollup, groupId).sections.map((s) => s.group.id)];
      const items = screen(groupId, [], cardIds);
      expect(items.filter(({ type }) => type === "group-card-thread")).toHaveLength(count);
    }
    expect(describeItems(screen(null))).toEqual([
      "(working:1 top)",
      "alone-busy@working",
      "(1 quiet)",
      "[/card:root d=0]",
    ]);
    expect(screen("missing")).toEqual([]);
  });

  it("hides the majority machine of the group screen and shows all machines on a tie", () => {
    const majority = [
      shell("f-1", FARM, { ...done, environmentId: DESK }),
      shell("f-2", FARM, { ...running, environmentId: DESK }),
      shell("b-1", BARN, { ...done, environmentId: LAPTOP }),
    ];
    const majorityBuilt = build(majority);
    expect(usualGroupEnvironmentId(threadGroupContent(majorityBuilt.rollup, "farm"))).toBe(DESK);
    expect(describeItems(majorityBuilt.screen("farm"))).toEqual([
      "(working:1 top)",
      "f-2@working",
      "(done:1)",
      "f-1@done",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(done:1)",
      "b-1@done+m",
      "[/card:barn d=1]",
    ]);

    const tie = [
      shell("f-1", FARM, { ...done, environmentId: DESK }),
      shell("b-1", BARN, { ...done, environmentId: LAPTOP }),
    ];
    const tieBuilt = build(tie);
    expect(usualGroupEnvironmentId(threadGroupContent(tieBuilt.rollup, "farm"))).toBeNull();
    expect(describeItems(tieBuilt.screen("farm"))).toEqual([
      "(done:1 top)",
      "f-1@done+m",
      "[/card:root d=0]",
      "[card:Barn d=1 n=1]",
      "(done:1)",
      "b-1@done+m",
      "[/card:barn d=1]",
    ]);

    const threeWayTieForFirst = [
      shell("f-1", FARM, { ...done, environmentId: DESK }),
      shell("f-2", FARM, { ...done, environmentId: DESK }),
      shell("b-1", BARN, { ...done, environmentId: LAPTOP }),
      shell("b-2", BARN, { ...done, environmentId: LAPTOP }),
      shell("l-1", LOFT, { ...done, environmentId: SERVER }),
    ];
    expect(
      usualGroupEnvironmentId(threadGroupContent(build(threeWayTieForFirst).rollup, "farm")),
    ).toBeNull();
  });

  it("brings a snoozed thread into its card as soon as its snooze ends", () => {
    const sample = [shell("farm-done", FARM, done), shell("farm-snoozed", FARM, snoozed)];
    const before = build(sample, { now: "2026-12-20T12:04:00.000Z" });
    expect(threadGroupContent(before.rollup, "farm").snoozed).toBe(1);
    expect(describeItems(before.screen("farm", [], [""]))).toEqual([
      "(done:1 top)",
      "farm-done@done",
      "[/card:root d=0]",
    ]);

    const after = build(sample, { now: "2026-12-20T12:05:00.000Z" });
    expect(threadGroupContent(after.rollup, "farm").snoozed).toBe(0);
    expect(describeItems(after.screen("farm", [], [""]))).toEqual([
      "(done:1 top)",
      "farm-done@done",
      "(1 quiet open)",
      "farm-snoozed@quiet",
      "[/card:root d=0]",
    ]);
  });

  it("keeps item identity across 60 threads and 10 sub-groups when nothing or one thread changes", () => {
    const subgroups: ThreadGroup[] = Array.from({ length: 10 }, (_, index) => ({
      id: `sub-${index}`,
      name: `Sub ${index}`,
      parentGroupId: index < 4 ? "farm" : index < 8 ? `sub-${index - 4}` : `sub-${index - 4}`,
    }));
    const sixtyThreads: EnvironmentThreadShell[] = Array.from({ length: 60 }, (_, index) => {
      const group = index < 6 ? FARM : subgroups[(index - 6) % subgroups.length]!;
      const fields =
        index % 7 === 0 ? approval : index % 5 === 0 ? running : index % 3 === 0 ? done : {};
      return shell(`t-${index}`, group, fields);
    });
    const first = build(sixtyThreads).screen("farm");
    const sameAgain = reuseEqualGroupItems(first, build(sixtyThreads).screen("farm"));
    expect(sameAgain).toBe(first);

    const changedThreads = sixtyThreads.map((thread, index) =>
      index === 10 ? { ...thread, title: "Updated thread 10" } : thread,
    );
    const afterOneChange = reuseEqualGroupItems(first, build(changedThreads).screen("farm"));
    expect(afterOneChange).not.toBe(first);
    const changedKey = "list-thread:desk:t-10";
    for (const item of afterOneChange) {
      if (item.key === changedKey) continue;
      const prev = first.find((candidate) => candidate.key === item.key);
      expect(item, item.key).toBe(prev);
    }
  });

  it("does not mutate the input ThreadListRowItem array when building group card items", () => {
    const built = build(threads);
    const snapshot: ReadonlyArray<ThreadListRowItem> = [...built.rows];
    built.screen("farm");
    expect(built.rows).toEqual(snapshot);
    expect(built.rows.some((row) => row.type === "list-group")).toBe(true);
    expect(built.rows.some((row) => row.type === "list-thread")).toBe(true);
  });
});

describe("groupCardIndentStep", () => {
  it("uses 22 dp normally, 12 dp at large text or narrow screens, and caps depth at 3", () => {
    expect(groupCardIndentStep({ width: 411, fontScale: 1 })).toBe(22);
    expect(groupCardIndentStep({ width: 360, fontScale: 1.3 })).toBe(22);
    expect(groupCardIndentStep({ width: 411, fontScale: 1.5 })).toBe(12);
    expect(groupCardIndentStep({ width: 411, fontScale: 2 })).toBe(12);
    expect(groupCardIndentStep({ width: 320, fontScale: 1 })).toBe(12);
    expect([0, 1, 2, 3, 4, 5].map(groupCardVisualDepth)).toEqual([0, 1, 2, 3, 3, 3]);
  });
});

describe("groupCardSliceOverlap", () => {
  it("covers at least two physical pixels on 1/8 dp steps without exceeding 2 dp", () => {
    for (const ratio of [1, 1.5, 2, 2.625, 3, 3.375, 4]) {
      const overlap = groupCardSliceOverlap(ratio);
      expect(overlap * ratio).toBeGreaterThanOrEqual(2);
      expect(overlap).toBeGreaterThanOrEqual(0.5);
      expect(overlap).toBeLessThanOrEqual(2);
      expect(overlap * 8).toBe(Math.round(overlap * 8));
    }
    expect(groupCardSliceOverlap(2.625)).toBe(0.875);
    expect(groupCardSliceOverlap(3.375)).toBe(0.625);
    expect(groupCardSliceOverlap(0)).toBe(2);
    expect(groupCardSliceOverlap(Number.NaN)).toBe(2);
  });
});

describe("homeTileItems", () => {
  it("puts the waiting tasks above the tiles and leaves the thread rows out", () => {
    const { rows, rollup } = build(threads);
    const items = homeTileItems(rows, rollup.tiles, 2);
    expect(items.map(({ type }) => type)).toEqual(["list-pending", "home-tiles", "home-tiles"]);
    const lines = items.filter((item): item is HomeTilesItem => item.type === "home-tiles");
    expect(lines.map(({ tiles }) => tiles.map(({ groupId }) => groupId))).toEqual([
      ["farm", "harbor"],
      [null],
    ]);
    expect(homeTileItems(rows, rollup.tiles, 1)).toHaveLength(4);
  });

  it("draws a line again only when a tile of it changed", () => {
    const line = (list: ReadonlyArray<EnvironmentThreadShell>) => {
      const { rows, rollup } = build(list);
      return homeTileItems(rows, rollup.tiles, 2)[1] as HomeTilesItem;
    };
    const before = line(threads);
    expect(homeTilesItemsAreEqual(before, line(threads.map((thread) => ({ ...thread }))))).toBe(
      true,
    );
    const busy = threads.map((thread) =>
      thread.title === "harbor-1" ? { ...thread, ...running } : thread,
    );
    expect(homeTilesItemsAreEqual(before, line(busy))).toBe(false);
  });
});

it("offers more settled threads only under a list that shows the open shelf", () => {
  const open = build(threads, { settledShelfExpanded: true });
  expect(listsOpenSettledShelf(open.rows)).toBe(true);
  expect(listsOpenSettledShelf(build(threads).rows)).toBe(false);
  // The shelf stays open in the preferences after a tap on "4 settled".
  expect(listsOpenSettledShelf(homeTileItems(open.rows, open.rollup.tiles, 2))).toBe(false);
  expect(listsOpenSettledShelf(open.screen("farm"))).toBe(false);
});

it("uses one column for large text and for a narrow screen", () => {
  expect(homeTileColumns({ width: 411, fontScale: 1 })).toBe(2);
  expect(homeTileColumns({ width: 360, fontScale: 1.3 })).toBe(2);
  expect(homeTileColumns({ width: 411, fontScale: 1.5 })).toBe(1);
  expect(homeTileColumns({ width: 320, fontScale: 1 })).toBe(1);
});
