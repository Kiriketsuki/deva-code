import { PrimaryConnectionTarget } from "@deva/client-runtime/connection";
import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import {
  rollUpThreadGroups,
  threadGroupCardPart,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import { partitionThreadList } from "@deva/client-runtime/state/thread-list";
import {
  resolveThreadCoordinationStates,
  resolveThreadHierarchy,
  type ThreadHierarchyNode,
} from "@deva/client-runtime/state/thread-topology";
import { createEnvironmentThreadShellAtoms } from "@deva/client-runtime/state/threads";
import {
  EnvironmentId,
  RuntimeRequestId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
  type OrchestrationV2ShellSnapshot,
  type OrchestrationV2ThreadShell,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  countOpenQuestionsByThread,
  makeOpenQuestionPathsAtom,
  openQuestionPaths,
  openSideChatKeys,
  requestPaths,
  sideChatRequest,
} from "./openQuestionCounts";
import { makeRawThreadShell, makeThreadShellFixture } from "../test-fixtures";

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
        openQuestionPaths: paths,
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

describe("one request in a group", () => {
  const DESK = ENV;
  const LAPTOP = EnvironmentId.make("env-b");
  const NOW = "2026-12-20T12:00:00.000Z";
  const at = DateTime.makeUnsafe("2026-12-20T11:00:00.000Z");
  const farm = { id: "farm", name: "Farm" };
  const thread = (id: string, fields: Partial<OrchestrationV2ThreadShell> = {}) =>
    makeRawThreadShell({ id: ThreadId.make(id), title: id, group: farm, ...fields });
  const under = (parent: string, kind: "subagent" | "sideChat") => ({
    group: null,
    lineage: {
      rootThreadId: ThreadId.make(parent),
      parentThreadId: ThreadId.make(parent),
      ...(kind === "subagent"
        ? { relationshipToParent: kind }
        : { relationshipToParent: "fork" as const, sideChat: true }),
    },
  });
  const asks = (id: string): Partial<OrchestrationV2ThreadShell> => ({
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: { id: RuntimeRequestId.make(id), kind: "command", createdAt: at },
  });

  function phone() {
    const registry = AtomRegistry.make();
    const snapshotAtom = Atom.family((_: EnvironmentId) =>
      Atom.make<OrchestrationV2ShellSnapshot | null>(null),
    );
    const shells = createEnvironmentThreadShellAtoms({
      catalogValueAtom: Atom.make({
        isReady: true,
        entries: new Map(
          [DESK, LAPTOP].map((environmentId) => [
            environmentId,
            {
              target: new PrimaryConnectionTarget({
                environmentId,
                label: "Environment",
                httpBaseUrl: "https://example.test",
                wsBaseUrl: "wss://example.test",
              }),
              profile: Option.none(),
              enabled: true,
            },
          ]),
        ),
      }),
      connectionPhaseAtom: () => Atom.make("connected" as const),
      snapshotAtom,
      shellStateAtom: () => Atom.make({ status: "live" as const, removedAt: new Map() }),
      threadFamilyAtom: () => Atom.make(AsyncResult.initial()),
      hiddenThreadTagsAtom: () => Atom.make(null),
      threadGroupsEnabledAtom: () => Atom.make(true),
    });
    return (input: {
      readonly desk: ReadonlyArray<OrchestrationV2ThreadShell>;
      readonly laptop?: ReadonlyArray<OrchestrationV2ThreadShell>;
      readonly items?: ReadonlyArray<string>;
    }) => {
      const load = (
        threads: ReadonlyArray<OrchestrationV2ThreadShell>,
      ): OrchestrationV2ShellSnapshot => ({
        schemaVersion: 1,
        snapshotSequence: 1,
        projects: [],
        threads,
        archivedThreads: [],
      });
      registry.set(snapshotAtom(DESK), load(input.desk));
      registry.set(snapshotAtom(LAPTOP), load(input.laptop ?? []));
      const listed = registry.get(shells.navigationThreadShellsAtom);
      const list = partitionThreadList({ threads: listed, now: NOW, environmentId: null });
      const held = registry.get(shells.quietThreadShellsAtom);
      const hierarchy = () => resolveThreadHierarchy(held).nodesByKey;
      const questions = openQuestionPaths(
        snapshot({ needsYou: (input.items ?? []).map((id) => needsYou(ThreadId.make(id))) }),
        hierarchy,
      );
      const rollup = rollUpThreadGroups({
        threads: listed,
        open: [list.pinnedThreads, list.activeThreads],
        snoozed: list.snoozedThreads,
        settled: list.settledThreads,
        coordination: resolveThreadCoordinationStates(listed, { now: NOW }),
        openQuestionPaths: questions,
        requestPaths: requestPaths(held),
        pendingSyncKeys: new Set(),
        staleEnvironmentIds: new Set(),
      });
      const line = rollup.needsYou.map(({ id }) => id).toSorted();
      const look = [...rollup.stateByThreadKey]
        .filter(([, state]) => threadGroupCardPart(state) === "needs-a-look")
        .map(([key]) => key.slice(key.indexOf(":") + 1))
        .toSorted();
      // The parent's flag feeds its badge, its notification and its announcement.
      const alerts = [...registry.get(shells.pendingSubagentRequestsAtom(DESK)).keys()].toSorted();
      const chats = registry.get(shells.sideChatsAtom({ environmentId: DESK, threadId: PARENT }));
      const openKeys = openSideChatKeys(chats, countOpenQuestionsByThread(questions));
      const strip = chats.filter((chat) => sideChatRequest(chat, openKeys)).map(({ id }) => id);
      return { result: { tile: rollup.tiles[0]?.needsYou, line, look }, alerts, strip };
    };
  }
  const on = (...rows: string[]) => ({ tile: rows.length, line: rows, look: rows });
  /** The parent keeps its badge, and the total leaves it out. */
  const onTask = { tile: 1, line: ["task"], look: ["parent", "task"] };

  const parent = thread("parent");
  const helper = thread("helper", under("parent", "subagent"));
  const child = thread("child", { hierarchyParentThreadId: parent.id });

  it("shows a parent whose hidden helper asks, also when a listed child asks too", () => {
    const show = phone();
    const both = show({
      desk: [parent, { ...helper, ...asks("one") }, { ...child, ...asks("two") }],
    });
    expect(both).toMatchObject({ result: on("child", "parent"), alerts: ["parent"] });
    expect(show({ desk: [parent, helper, { ...child, ...asks("two") }] }).result).toEqual(
      on("child"),
    );
    expect(show({ desk: [parent, helper, child] })).toMatchObject({ result: on(), alerts: [] });
  });

  it("counts an item of a side chat on the row that holds the side chat", () => {
    const show = phone();
    const side = thread("side", under("parent", "sideChat"));
    const nested = thread("nested", under("side", "subagent"));
    const open = { result: on("parent"), strip: ["side"] };
    expect(show({ desk: [parent, side], items: ["side"] })).toMatchObject(open);
    expect(show({ desk: [parent, side, nested], items: ["nested"] })).toMatchObject(open);
    const closed = { result: on(), strip: [] };
    expect(show({ desk: [parent, side] })).toMatchObject(closed);
    // The user deleted the side chat, and the queue still holds its item.
    expect(show({ desk: [parent], items: ["side"] })).toMatchObject(closed);
    // A fork with its own row keeps its item.
    const fork = thread("fork", {
      lineage: { ...side.lineage, sideChat: false },
    });
    expect(show({ desk: [parent, fork], items: ["fork"] }).result).toEqual(on("fork"));
  });

  it("counts an approval on another machine once while its helper is archived", () => {
    const show = phone();
    const task = thread("task", {
      ...asks("one"),
      creationSource: "mcp",
      delegatedFrom: { environmentId: DESK, threadId: helper.id, title: helper.title },
    });
    const archived = { ...helper, archivedAt: at };
    const alerts = ["helper", "parent"];
    const hidden = { result: on("parent"), alerts };
    expect(show({ desk: [parent, helper], laptop: [task] })).toMatchObject(hidden);
    expect(show({ desk: [parent, archived], laptop: [task] })).toMatchObject({
      result: onTask,
      alerts,
    });
    // A helper of the task asks: the task is the nearest row.
    const nested = { ...thread("nested", under("task", "subagent")), ...asks("two") };
    const quietTask = { ...task, pendingRuntimeRequest: null };
    expect(show({ desk: [parent, archived], laptop: [quietTask, nested] }).result).toEqual(onTask);
    // The parent also has a request of its own, from itself or from a second helper.
    const second = { ...thread("second", under("parent", "subagent")), ...asks("three") };
    for (const desk of [
      [{ ...parent, ...asks("three") }, archived],
      [parent, archived, second],
    ]) {
      expect(show({ desk, laptop: [task] }).result).toEqual(on("parent", "task"));
    }
    // The second task has a parent of its own on its machine, and no row.
    const boss = thread("boss");
    const led = {
      ...task,
      ...asks("four"),
      id: ThreadId.make("led"),
      hierarchyParentThreadId: boss.id,
    };
    const live = thread("live", under("parent", "subagent"));
    const from = { environmentId: DESK, threadId: live.id, title: live.title };
    for (const unlisted of [
      { ...led, archivedAt: at },
      { ...led, delegatedFrom: from },
    ]) {
      expect(
        show({ desk: [parent, archived, live], laptop: [task, boss, unlisted] }).result,
      ).toEqual(on("parent", "task"));
    }
    const parked = { ...task, archivedAt: at };
    expect(show({ desk: [parent, archived], laptop: [parked] })).toMatchObject(hidden);
    expect(show({ desk: [parent, helper], laptop: [task] })).toMatchObject(hidden);
    expect(show({ desk: [parent, archived], laptop: [quietTask] })).toMatchObject({
      result: on(),
      alerts: [],
    });
  });

  it("counts all three kinds in one group", () => {
    const show = phone();
    const lead = thread("lead");
    const other = thread("other");
    const gone = thread("gone", { ...under("other", "subagent"), archivedAt: at });
    const desk = [
      parent,
      { ...helper, ...asks("one") },
      { ...child, ...asks("two") },
      lead,
      thread("side", under("lead", "sideChat")),
      other,
      gone,
    ];
    const task = thread("task", {
      ...asks("three"),
      creationSource: "mcp",
      delegatedFrom: { environmentId: DESK, threadId: gone.id, title: gone.title },
    });
    expect(show({ desk, laptop: [task], items: ["side"] }).result).toEqual({
      ...on("child", "lead", "parent", "task"),
      look: ["child", "lead", "other", "parent", "task"],
    });
  });
});
