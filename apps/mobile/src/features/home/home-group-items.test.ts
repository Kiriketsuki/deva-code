import {
  rollUpThreadGroups,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { EnvironmentId, ProviderInstanceId, ThreadId, type ThreadGroup } from "@deva/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems, buildThreadListRowItems } from "../threads/threadList";
import {
  groupScreenItems,
  homeTileColumns,
  homeTileItems,
  homeTilesItemsAreEqual,
  listsOpenSettledShelf,
  type HomeTilesItem,
} from "./home-group-items";

const DESK = EnvironmentId.make("desk");
const NOW = "2026-12-20T12:00:00.000Z";
const FARM: ThreadGroup = { id: "farm", name: "Farm" };
const BARN: ThreadGroup = { id: "barn", name: "Barn", parentGroupId: "farm" };
const LOFT: ThreadGroup = { id: "loft", name: "Loft", parentGroupId: "barn" };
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

/** The list as a group screen asks for it: nothing folded away. */
function build(threads: ReadonlyArray<EnvironmentThreadShell>, settledShelfExpanded = false) {
  const layout = buildThreadListItems({
    threads,
    environmentId: null,
    searchQuery: "",
    now: NOW,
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
  });
  const rollup = rollUpThreadGroups({
    threads,
    open: layout.workspaceSections,
    snoozed: layout.parkedThreads.snoozed,
    settled: layout.parkedThreads.settled,
    coordination: layout.coordinationByThreadKey,
    openQuestionCounts: new Map(),
    pendingSyncKeys: new Set(),
    staleEnvironmentIds: new Set(),
  });
  const screen = (groupId: string | null, collapsed: ReadonlyArray<string> = []) =>
    groupScreenItems({
      rows,
      content: threadGroupContent(rollup, groupId),
      collapsedGroupIds: new Set(collapsed),
    });
  return { rows, rollup, screen };
}

const names = (items: ReturnType<typeof groupScreenItems>) =>
  items.map((item) =>
    item.type === "list-group"
      ? `[${item.heading.group.name} ${item.heading.count}]`
      : item.type === "list-thread"
        ? item.item.thread.title
        : item.type,
  );

const threads = [
  shell("harbor-1", HARBOR),
  shell("loft-1", LOFT, running),
  shell("barn-1", BARN),
  shell("farm-1", FARM),
  shell("alone", null),
  shell("alone-busy", null, running),
  shell("farm-old", FARM, { settledOverride: "settled", settledAt: NOW }),
];

describe("groupScreenItems", () => {
  it("lists the group first, then a section for each sub-group", () => {
    expect(names(build(threads).screen("farm"))).toEqual([
      "farm-1",
      "[Barn 2]",
      "barn-1",
      "[Loft 1]",
      "loft-1",
    ]);
  });

  it("lists as many rows as each tile counts, also for the threads with no group", () => {
    const { rollup, screen } = build(threads);
    expect(rollup.tiles.map(({ count }) => count)).toEqual([3, 1, 2]);
    for (const { groupId, count } of rollup.tiles) {
      expect(screen(groupId).filter(({ type }) => type === "list-thread")).toHaveLength(count);
    }
  });

  it("closes a section with everything below it, and shows its state on the heading", () => {
    const items = build(threads).screen("farm", ["barn"]);
    expect(names(items)).toEqual(["farm-1", "[Barn 2]"]);
    expect(items[1]).toMatchObject({ heading: { collapsed: true, dot: "working" } });
    expect(names(build(threads).screen("farm", ["loft"]))).toEqual([
      "farm-1",
      "[Barn 2]",
      "barn-1",
      "[Loft 1]",
    ]);
  });

  it("is empty for a group that does not exist", () => {
    expect(build(threads).screen("missing")).toEqual([]);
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
  const open = build(threads, true);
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
