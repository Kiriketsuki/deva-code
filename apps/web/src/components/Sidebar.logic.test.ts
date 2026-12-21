import { presentThreadShell } from "@deva/client-runtime/state/models";
import { threadKey } from "@deva/client-runtime/state/entities";
import {
  isThreadWorking as isSidebarThreadWorking,
  sortInboxThreadsByReturn,
} from "@deva/client-runtime/state/thread-inbox";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { AsyncResult } from "effect/reactivity";
import {
  hasUnseenCompletion,
  resolveThreadListStatus,
  shouldRecedeThreadListRow,
} from "@deva/client-runtime/state/thread-status";
import { buildSidebarThreadMenuItems, type SidebarThreadMenuState } from "./threadActionMenu.logic";
import {
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  deleteSelectedThreadEntries,
  getFallbackThreadIdAfterDelete,
  pinOrderKeyBetween,
  resolveSidebarSweepKeys,
  resolveThreadStatusPill,
  resolveSidebarDropTarget,
  sidebarMarkerId,
  planSidebarGroupMove,
  planSidebarGroupNest,
  planSidebarThreadDrop,
  applySidebarThreadDrop,
  applySidebarThreadGroupDrop,
  resolveSidebarReorderableThreadKeys,
  sortPinnedThreadsForSidebar,
  shouldNavigateAfterThreadPark,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
  resolveSidebarDropVerb,
  groupSidebarThreadsByProject,
  threadGroupDestinations,
  threadGroupWithParent,
  withoutRemovedCheckout,
} from "./Sidebar.logic";
import { sidebarRegroupPending, sidebarRegroupWrites } from "./Sidebar.groupNest";
import { scopeThreadRef, scopedThreadKey } from "@deva/client-runtime/environment";
import {
  activeThreadSortKey,
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
} from "@deva/client-runtime/state/thread-sort";
import { adjacentGroupMembers, placePinnedGroups } from "@deva/client-runtime/state/thread-groups";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@deva/contracts";

import { DEFAULT_INTERACTION_MODE, DEFAULT_RUNTIME_MODE, type Thread } from "../types";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../test-fixtures";
import { resolveSidebarRouteReveal } from "./sidebar/routeReveal";

const localEnvironmentId = EnvironmentId.make("environment-local");

describe("deleteSelectedThreadEntries", () => {
  const entries = [{ threadKey: "one" }, { threadKey: "two" }, { threadKey: "three" }] as const;
  const success = AsyncResult.success(undefined);

  it("waits for each delete and excludes only earlier successes from worktree checks", async () => {
    let resolveDelete!: (result: typeof success) => void;
    const pendingDelete = new Promise<typeof success>((resolve) => {
      resolveDelete = resolve;
    });
    const worktreeChecks: { threadKey: string; deletedThreadKeys: string[] }[] = [];
    const deletion = deleteSelectedThreadEntries({
      entries,
      delete: async ({ threadKey }, deletedThreadKeys) => {
        worktreeChecks.push({ threadKey, deletedThreadKeys: [...deletedThreadKeys] });
        return threadKey === "one" ? pendingDelete : success;
      },
    });

    expect(worktreeChecks).toEqual([{ threadKey: "one", deletedThreadKeys: [] }]);
    resolveDelete(success);
    const outcome = await deletion;

    expect(worktreeChecks).toEqual([
      { threadKey: "one", deletedThreadKeys: [] },
      { threadKey: "two", deletedThreadKeys: ["one"] },
      { threadKey: "three", deletedThreadKeys: ["one", "two"] },
    ]);
    expect(outcome).toEqual({
      deletedThreadKeys: new Set(["one", "two", "three"]),
      firstFailure: null,
    });
  });
});

function makeLatestRun(overrides?: {
  completedAt?: string | null;
  startedAt?: string | null;
}): NonNullable<Thread["latestRun"]> {
  return {
    runId: "turn-1" as never,
    status: "completed",
    assistantMessageId: null,
    requestedAt: "2026-03-09T10:00:00.000Z",
    startedAt:
      overrides?.startedAt !== undefined ? overrides.startedAt : "2026-03-09T10:00:00.000Z",
    completedAt:
      overrides?.completedAt !== undefined ? overrides.completedAt : "2026-03-09T10:05:00.000Z",
  };
}

describe("withoutRemovedCheckout", () => {
  const worktree = { branch: "t3/task", worktreePath: "/worktrees/task" };
  const removed = { branch: null, worktreePath: null };

  it.each([
    { why: "a live checkout", thread: worktree, isRepo: true, project: null, to: worktree },
    { why: "a removed worktree", thread: worktree, isRepo: false, project: null, to: removed },
  ])("$why", ({ thread, isRepo, project, to }) => {
    expect(withoutRemovedCheckout(thread, { isRepo }, project)).toEqual(to);
  });
});

describe("resolveThreadStatusPill", () => {
  const baseThread = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "plan" as const,
    latestRun: null,
    lastVisitedAt: undefined,
    runtime: {
      status: "running" as const,
      providerName: "Codex",
      providerInstanceId: ProviderInstanceId.make("codex"),
      activeRunId: "turn-1" as never,
      lastError: null,
      updatedAt: "2026-03-09T10:00:00.000Z",
    },
  };

  it.each([
    ["connecting", "connecting", "Connecting"],
    ["reconnecting", "reconnecting", "Reconnecting"],
    ["offline", "offline", "Offline"],
    ["connected", "working", "Working"],
  ] as const)(
    "presents cached running work with connection phase %s",
    (connectionPhase, status, label) => {
      const thread = { ...baseThread, connectionPhase };
      expect(resolveThreadListStatus(thread)).toBe(status);
      expect(resolveThreadStatusPill({ thread })).toMatchObject({
        label,
        pulse: status === "working",
      });
      expect(thread.runtime.status).toBe("running");
    },
  );

  it("keeps cached requests and terminal outcomes when the connection is lost", () => {
    const thread = { ...baseThread, connectionPhase: "reconnecting" as const };
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingApprovals: true } })?.label,
    ).toBe("Pending Approval");
    expect(
      resolveThreadStatusPill({ thread: { ...thread, hasPendingUserInput: true } })?.label,
    ).toBe("Awaiting Input");
    for (const status of ["failed", "completed", "cancelled", "interrupted", "idle"] as const) {
      const online = {
        ...baseThread,
        runtime: { ...baseThread.runtime, status, activeRunId: null },
      };
      const disconnected = { ...online, connectionPhase: "reconnecting" as const };
      expect(resolveThreadListStatus(disconnected)).toBe(resolveThreadListStatus(online));
      expect(resolveThreadStatusPill({ thread: disconnected })).toEqual(
        resolveThreadStatusPill({ thread: online }),
      );
    }
  });

  it("shows plan ready when a settled plan turn has a proposed plan ready for follow-up", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          hasActionableProposedPlan: true,
          latestRun: makeLatestRun(),
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Plan Ready", pulse: false });
  });

  it("shows completed when there is an unseen completion and no active blocker", () => {
    expect(
      resolveThreadStatusPill({
        thread: {
          ...baseThread,
          interactionMode: "default",
          latestRun: makeLatestRun(),
          lastVisitedAt: "2026-03-09T10:04:00.000Z",
          runtime: {
            ...baseThread.runtime,
            status: "completed",
            activeRunId: null,
          },
        },
      }),
    ).toMatchObject({ label: "Completed", pulse: false });
  });

  it("shows failed, not completed, when the unseen run failed", () => {
    const failed = {
      ...baseThread,
      interactionMode: "default" as const,
      latestRun: { ...makeLatestRun(), status: "failed" as const },
      lastVisitedAt: "2026-03-09T10:04:00.000Z",
      runtime: {
        ...baseThread.runtime,
        status: "failed" as const,
        activeRunId: null,
        lastError: "Provider turn failed.",
      },
    };
    expect(resolveThreadStatusPill({ thread: failed })).toMatchObject({
      label: "Failed",
      pulse: false,
    });
    // The failure sends the thread to the inbox, so its pill must not say it is still waiting.
    const watching = {
      ...failed,
      pendingBackgroundTasks: [
        {
          taskId: "pr-watch",
          description: "Watching pull request #7",
          kind: "monitor" as const,
          awaited: true as const,
        },
      ],
    };
    expect(isSidebarThreadWorking(watching)).toBe(false);
    expect(resolveThreadStatusPill({ thread: watching })).toMatchObject({ label: "Failed" });
    // A run blocked on another thread is still waiting, as its sidebar row says.
    const blocked = {
      ...watching,
      runtime: { ...failed.runtime, status: "running" as const },
      blockedOnThreadWait: true,
    };
    expect(resolveThreadListStatus(blocked)).toBe("waiting");
    expect(resolveThreadStatusPill({ thread: blocked })).toMatchObject({ label: "Waiting" });
  });
});

function makeThread(overrides: ThreadFixtureOverrides = {}): Thread {
  return makeThreadFixture({
    id: ThreadId.make("thread-1"),
    environmentId: localEnvironmentId,
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      ...overrides?.modelSelection,
    },
    runtimeMode: DEFAULT_RUNTIME_MODE,
    interactionMode: DEFAULT_INTERACTION_MODE,
    runtime: null,
    messages: [],
    proposedPlans: [],
    createdAt: "2026-03-09T10:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
    latestRun: null,
    branch: null,
    worktreePath: null,
    ...overrides,
  });
}

describe("getFallbackThreadIdAfterDelete", () => {
  it("skips other threads being deleted in the same action", () => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-active"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:05:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-newest"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:10:00.000Z",
          messages: [],
        }),
        makeThread({
          id: ThreadId.make("thread-next"),
          projectId: ProjectId.make("project-1"),
          createdAt: "2026-03-09T10:07:00.000Z",
          messages: [],
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      deletedThreadIds: new Set([ThreadId.make("thread-active"), ThreadId.make("thread-newest")]),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set(),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-next"));
  });

  it.each([
    ["settled", { settledOverride: "settled", settledAt: "2026-03-09T10:06:00.000Z" }],
    [
      "subagent",
      {
        lineage: {
          rootThreadId: ThreadId.make("thread-visible"),
          parentThreadId: ThreadId.make("thread-visible"),
          relationshipToParent: "subagent",
        },
      },
    ],
  ] as const)("skips a %s thread the sidebar does not list", (_state, parked) => {
    const fallbackThreadId = getFallbackThreadIdAfterDelete({
      threads: [
        makeThread({
          id: ThreadId.make("thread-visible"),
          createdAt: "2026-03-09T10:01:00.000Z",
          updatedAt: "2026-03-09T10:01:00.000Z",
        }),
        makeThread({
          id: ThreadId.make("thread-parked"),
          createdAt: "2026-03-09T10:02:00.000Z",
          updatedAt: "2026-03-09T10:06:00.000Z",
          ...parked,
        }),
        makeThread({
          id: ThreadId.make("thread-active"),
          createdAt: "2026-03-09T10:03:00.000Z",
          updatedAt: "2026-03-09T10:03:00.000Z",
        }),
      ],
      deletedThreadId: ThreadId.make("thread-active"),
      sortOrder: "created_at",
      now: "2026-03-09T10:10:00.000Z",
      delegatedUnderParent: new Set([
        threadKey({
          environmentId: localEnvironmentId,
          threadId: ThreadId.make("thread-delegated"),
        }),
      ]),
    });

    expect(fallbackThreadId).toBe(ThreadId.make("thread-visible"));
  });
});

describe("pinOrderKeyBetween", () => {
  it("stays strictly ordered under repeated top insertion", () => {
    let head: string | null = null;
    const keys: string[] = [];
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(null, head)!;
      expect(key).not.toBeNull();
      if (head !== null) expect(key < head).toBe(true);
      keys.push(key);
      head = key;
    }
    expect(new Set(keys).size).toBe(100);
  });

  it("stays strictly ordered under repeated middle insertion", () => {
    let low = pinOrderKeyBetween(null, null)!;
    let high = pinOrderKeyBetween(low, null)!;
    for (let i = 0; i < 100; i += 1) {
      const key: string = pinOrderKeyBetween(low, high)!;
      expect(low < key && key < high).toBe(true);
      if (i % 2 === 0) low = key;
      else high = key;
    }
  });
});

describe("sortPinnedThreadsForSidebar", () => {
  const pinnable = (input: { id: string; createdAt: string; pinOrderKey?: string | null }) => ({
    id: input.id,
    createdAt: input.createdAt,
    pinOrderKey: input.pinOrderKey ?? null,
  });

  it("sorts keyed threads by key ahead of keyless threads in creation order", () => {
    const sorted = sortPinnedThreadsForSidebar([
      pinnable({ id: "keyless-old", createdAt: "2026-03-09T08:00:00.000Z" }),
      pinnable({ id: "second", createdAt: "2026-03-09T09:00:00.000Z", pinOrderKey: "t" }),
      pinnable({ id: "keyless-new", createdAt: "2026-03-09T12:00:00.000Z" }),
      pinnable({ id: "first", createdAt: "2026-03-09T07:00:00.000Z", pinOrderKey: "g" }),
    ]);

    expect(sorted.map((thread) => thread.id)).toEqual([
      "first",
      "second",
      "keyless-new",
      "keyless-old",
    ]);
  });
});

describe("resolveSidebarSweepKeys", () => {
  const ordered = ["a", "b", "c", "d", "blocked"];
  const canSettle = (key: string) => key !== "blocked";

  it("leaves out rows that cannot settle and rows that left the list", () => {
    expect(resolveSidebarSweepKeys(ordered, "c", "blocked", canSettle)).toEqual(["c", "d"]);
    expect(resolveSidebarSweepKeys(ordered, "gone", "a", canSettle)).toEqual([]);
  });
});

describe("navigation after parking a thread", () => {
  it.each([
    ["settle", "settled", null, "thread", true],
    ["settle", "settled", null, "other-thread", false],
    ["snooze", null, "2099-01-01T00:00:00.000Z", "thread", true],
  ] as const)(
    "%s with state %s / %s on %s navigates: %s",
    (
      action,
      settledOverride,
      snoozedUntil,
      currentThreadKey,
      expected,
      hasPendingApprovals: boolean = false,
    ) => {
      expect(
        shouldNavigateAfterThreadPark({
          threadKey: "thread",
          currentThreadKey,
          action,
          now: "2026-09-12T10:00:00.000Z",
          thread: {
            settledOverride,
            snoozedUntil,
            snoozedAt: null,
            session: null,
            latestTurn: null,
            hasPendingApprovals,
            hasPendingUserInput: false,
          },
        }),
      ).toBe(expected);
    },
  );
});

describe("unseen completion with background work", () => {
  it.each([
    {
      roster: "dev server",
      task: { kind: "command" },
      status: "ready",
      receded: false,
      pill: "Completed",
    },
    {
      roster: "awaited command",
      task: { kind: "command", awaited: true },
      status: "waiting",
      receded: true,
      pill: "Waiting",
    },
  ] as const)("presents a completed thread with a $roster roster", (expected) => {
    const thread = presentThreadShell(localEnvironmentId, {
      ...makeThreadFixture().source,
      latestRunId: RunId.make("run-background-completion"),
      status: "completed",
      latestRunCompletedAt: DateTime.makeUnsafe("2026-06-20T01:00:00.000Z"),
      lastVisitedAt: DateTime.makeUnsafe("2026-06-20T00:59:00.000Z"),
      pendingBackgroundTasks: [{ taskId: "background-work", ...expected.task }],
    });
    const status = resolveThreadListStatus(thread);
    const isUnread = hasUnseenCompletion(thread);

    expect(isUnread).toBe(true);
    expect(status).toBe(expected.status);
    expect(
      shouldRecedeThreadListRow({
        status,
        isUnread,
        isWoke: false,
        isActive: false,
        isSelected: false,
      }),
    ).toBe(expected.receded);
    expect(isSidebarThreadWorking(thread)).toBe(expected.receded);
    expect(resolveThreadStatusPill({ thread })).toMatchObject({ label: expected.pill });
  });
});

describe("Working shelf (beta)", () => {
  const runtime = {
    status: "running" as const,
    activeRunId: null,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerName: "Codex",
    lastError: null,
    updatedAt: "2026-03-09T10:00:00.000Z",
  };
  const backgroundTask = {
    taskId: "bg-1",
    description: "Watch build",
    kind: "monitor" as const,
    awaited: true as const,
  };
  const idle = {
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    interactionMode: "default" as const,
    latestRun: makeLatestRun(),
    runtime: null,
  };
  const waiting = {
    ...idle,
    runtime: { ...runtime, status: "idle" as const },
    pendingBackgroundTasks: [backgroundTask],
  };

  it("folds away running threads and threads waiting on background work only", () => {
    expect(isSidebarThreadWorking({ ...idle, runtime })).toBe(true);
    expect(isSidebarThreadWorking(waiting)).toBe(true);
    expect(isSidebarThreadWorking(idle)).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingApprovals: true })).toBe(false);
    expect(isSidebarThreadWorking({ ...idle, runtime, hasPendingUserInput: true })).toBe(false);
    expect(
      isSidebarThreadWorking({
        ...waiting,
        runtime: { ...runtime, status: "failed" as const, lastError: "boom" },
      }),
    ).toBe(false);
  });

  describe("sortInboxThreadsByReturn", () => {
    const thread = (
      id: string,
      input: { createdAt: string; completedAt?: string | null; unsettledAt?: string },
    ) => ({
      id: ThreadId.make(id),
      environmentId: localEnvironmentId,
      createdAt: input.createdAt,
      unsettledAt: input.unsettledAt ?? null,
      latestRun:
        input.completedAt === undefined
          ? null
          : { ...makeLatestRun({ completedAt: input.completedAt }), requestedAt: input.createdAt },
    });

    it("puts the thread that finished last on top, whatever its age", () => {
      const sorted = sortInboxThreadsByReturn([
        thread("new", { createdAt: "2026-03-09T11:00:00.000Z" }),
        thread("old-finished-now", {
          createdAt: "2026-03-01T09:00:00.000Z",
          completedAt: "2026-03-09T12:00:00.000Z",
        }),
        thread("reopened", {
          createdAt: "2026-03-02T09:00:00.000Z",
          unsettledAt: "2026-03-09T11:30:00.000Z",
        }),
      ]);
      expect(sorted.map((entry) => entry.id)).toEqual(["old-finished-now", "reopened", "new"]);
    });
  });

  describe("dragging", () => {
    const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
    const row = (key: string, section: SidebarSection): SidebarListItem => ({
      kind: "thread",
      key,
      section,
    });
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      row("p1", "pinned"),
      marker("pinned-divider"),
      row("a1", "active"),
      row("a2", "active"),
      marker("working-header"),
      row("w1", "working"),
      marker("settled-header"),
      row("s1", "settled"),
    ];

    it("never drops into the Working shelf, and keeps it out of the inbox order", () => {
      expect(resolveSidebarDropTarget(items, "a1", "w1")).toBeNull();
      expect(resolveSidebarDropTarget(items, "p1", "a2")).toMatchObject({
        section: "active",
        pinnedOrder: [],
        activeOrder: ["a1", "a2", "p1"],
      });
      expect(resolveSidebarDropVerb("active", "working")).toBeNull();
    });

    describe("thread groups", () => {
      const member = (key: string, group: string, hidden = false): SidebarListItem => ({
        kind: "thread",
        key,
        section: "active",
        group,
        ...(hidden ? { hidden: true } : {}),
      });
      const heading = (group: string, collapsed = false): SidebarListItem => ({
        kind: "group",
        key: `heading:${group}`,
        section: "active",
        group,
        ...(collapsed ? { collapsed: true } : {}),
      });
      // G is open. H is collapsed, so its member draws no row.
      const grouped: readonly SidebarListItem[] = [
        marker("pinned-header"),
        marker("pinned-divider"),
        heading("G"),
        member("g1", "G"),
        member("g2", "G"),
        heading("H", true),
        member("h1", "H", true),
        row("a", "active"),
        row("b", "active"),
        row("c", "active"),
        marker("settled-header"),
        row("s1", "settled"),
      ];
      // Groups sit at their first member, so the row order does not follow the keys.
      const keysById = new Map([
        ["a", "b"],
        ["g1", "d"],
        ["g2", "p"],
        ["b", "h"],
        ["h1", "m"],
        ["c", "t"],
      ]);
      const writable = new Set(keysById.keys());

      it.each([
        { name: "under a heading", drag: "a", over: "g1", group: "G", order: "a g1 g2" },
        { name: "between members", drag: "a", over: "g2", group: "G", order: "g1 a g2" },
        { name: "out of its group", drag: "g2", over: "b", group: null, order: "b g2 c" },
        { name: "last in its own group", drag: "g1", over: "g2", group: "G", order: "g2 g1 h1" },
        { name: "on a collapsed heading", drag: "c", over: "heading:H", group: "H", order: "c h1" },
      ])("a thread dropped $name ends in group $group", ({ drag, over, group, order }) => {
        const target = resolveSidebarDropTarget(grouped, drag, over)!;
        expect(target.group).toBe(group);
        expect(target.activeOrder.join(" ")).toContain(order);
        const plan = planSidebarThreadDrop({
          activeKey: drag,
          activeSection: "active",
          target,
          pinnedOrder: [],
          activeOrder: ["a", "g1", "g2", "b", "h1", "c"],
          pinnedKeysById: new Map(),
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        // The neighbor rows can hold keys out of order. Only the thread is written, plus the
        // member that takes over as first in the group it led.
        const assignments = plan.kind === "move-active" ? plan.assignments : [];
        expect(assignments.map(({ id }) => id)).toEqual(drag === "g1" ? ["g1", "g2"] : [drag]);
        const keys = new Map([...keysById, ...assignments.map((a) => [a.id, a.orderKey] as const)]);
        const groups = new Map([
          ["g1", "G"],
          ["g2", "G"],
          ["h1", "H"],
        ]);
        if (group === null) groups.delete(drag);
        else groups.set(drag, group);
        const sorted = [...keys.keys()].sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1));
        const listed = adjacentGroupMembers(
          sorted.map((key) => {
            const id = groups.get(key);
            return { key, group: id === undefined ? null : { id, name: id } };
          }),
          true,
        );
        expect(listed.map(({ key }) => key)).toEqual(target.activeOrder);
      });

      it("drops at the visible edges of a collapsed group that shows only the open thread", () => {
        const collapsed = (open: string): readonly SidebarListItem[] => [
          marker("pinned-divider"),
          row("above", "active"),
          heading("A", true),
          ...["one", "two", "three"].map((key) => member(key, "A", key !== open)),
          row("below", "active"),
        ];
        // Below the visible row, the drop lands past the hidden rows that follow it.
        expect(resolveSidebarDropTarget(collapsed("two"), "above", "two")).toMatchObject({
          group: null,
          activeOrder: ["one", "two", "three", "above", "below"],
        });
        // Up onto a collapsed heading, the drop joins the group even with the open thread visible.
        expect(resolveSidebarDropTarget(collapsed("three"), "below", "heading:A")).toMatchObject({
          group: "A",
          activeOrder: ["above", "below", "one", "two", "three"],
        });
      });

      it("offers a new thread only where one can start, and names machines when they differ", () => {
        const local = EnvironmentId.make("local");
        const remote = EnvironmentId.make("remote");
        const offline = EnvironmentId.make("offline");
        const web = ProjectId.make("web");
        const destinations = (members: ReadonlyArray<readonly [EnvironmentId, string]>) =>
          threadGroupDestinations({
            members: members.map(([environmentId, projectId]) => ({
              environmentId,
              projectId: ProjectId.make(projectId),
            })),
            // The offline machine and the archived project take no new thread.
            projectLabel: ({ environmentId, projectId }) =>
              environmentId === offline || projectId === "archived" ? null : `Project ${projectId}`,
            environmentLabel: (environmentId) => `Machine ${environmentId}`,
          });

        // One place to start: the menu item opens its draft with no submenu.
        expect(
          destinations([
            [local, "web"],
            [local, "web"],
            [offline, "web"],
            [local, "archived"],
          ]),
        ).toEqual([
          {
            projectRef: { environmentId: local, projectId: web },
            projectLabel: "Project web",
            environmentLabel: null,
          },
        ]);
        expect(
          destinations([
            [local, "web"],
            [remote, "web"],
          ]).map((destination) => `${destination.projectLabel} on ${destination.environmentLabel}`),
        ).toEqual(["Project web on Machine local", "Project web on Machine remote"]);
      });

      it("moves a group as one block, past another group and never into it", () => {
        expect(resolveSidebarDropTarget(grouped, "heading:G", "s1")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "heading:G", "b")).toBeNull();
        expect(resolveSidebarDropTarget(grouped, "g1", "heading:G")).toBeNull();
        const open = grouped.map((item, index) =>
          index === 5 ? heading("H") : index === 6 ? member("h1", "H") : item,
        );
        expect(resolveSidebarDropTarget(open, "h1", "heading:H")).toMatchObject({ group: null });
        const target = resolveSidebarDropTarget(grouped, "heading:G", "heading:H")!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        const assignments = planSidebarGroupMove({
          members: ["g1", "g2"],
          target,
          keysById,
          reorderableKeys: writable,
        })!;
        const [first, second] = assignments.map(({ orderKey }) => orderKey);
        expect("m" < first! && first! < second!).toBe(true);
        expect(
          planSidebarGroupMove({
            members: ["g1", "g2"],
            target,
            keysById,
            reorderableKeys: new Set(["g1"]),
          }),
        ).toBeNull();
      });

      // regression: a pinned group also lists its unpinned members, which hold no pin key. A drop
      // beside one did nothing, and a drop of one on its own row pinned it and the members above.
      it("moves threads in a pinned group that has unpinned members", () => {
        const thread = (id: string, hour: number, pinOrderKey: string | null, group?: string) => ({
          id,
          createdAt: `2026-03-09T0${hour}:00:00.000Z`,
          pinnedAt: pinOrderKey === null ? null : "2026-03-10T00:00:00.000Z",
          pinOrderKey,
          group: group === undefined ? null : { id: group, name: group },
        });
        const threads = [
          thread("p1", 1, "f"),
          thread("g1", 2, "h", "G"),
          thread("g2", 4, "p", "G"),
          thread("u1", 0, null, "G"),
          thread("u2", 6, null, "G"),
          // Another machine gave this pin the key of g1. Equal keys order by id: g1, g1b, g2.
          thread("g1b", 7, "h"),
        ];
        const listPinned = (rows: typeof threads) => {
          const pinned = rows.filter((entry) => entry.pinnedAt !== null);
          placePinnedGroups(
            pinned,
            rows.filter((entry) => entry.pinnedAt === null),
          );
          return adjacentGroupMembers(sortPinnedThreadsByOrderKey(pinned)).map((entry) => entry.id);
        };
        const listed = listPinned(threads);
        expect(listed).toEqual(["p1", "g1", "g2", "u1", "u2", "g1b"]);
        const member = (key: string) =>
          ({ kind: "thread", key, section: "pinned", group: "G" }) as const;
        const list = [
          marker("pinned-header"),
          row("p1", "pinned"),
          { kind: "group", key: "heading", section: "pinned", group: "G" } as const,
          ...listed.slice(1, -1).map(member),
          row("g1b", "pinned"),
          marker("pinned-divider"),
        ];
        /** Drops `drag` on `over`, and checks that the sort lists the order the drop shows. */
        const drop = (drag: string, over: string) => {
          const target = resolveSidebarDropTarget(list, drag, over)!;
          const plan = planSidebarThreadDrop({
            activeKey: drag,
            activeSection: drag.startsWith("u") ? "active" : "pinned",
            target,
            pinnedOrder: listed,
            activeOrder: [],
            pinnedKeysById: new Map(threads.map((entry) => [entry.id, entry.pinOrderKey])),
            activeKeysById: new Map(),
            reorderableKeys: new Set(listed),
          });
          const keys = new Map(
            (plan.kind === "reorder-pinned"
              ? plan.assignments
              : plan.kind === "pin" && plan.orderKey !== undefined
                ? [{ id: drag, orderKey: plan.orderKey }, ...plan.extraAssignments]
                : []
            ).map(({ id, orderKey }) => [id, orderKey]),
          );
          // The sidebar pins an unpinned thread that takes a key.
          const dropped = threads.map((entry) => {
            const pinOrderKey = keys.get(entry.id);
            return pinOrderKey === undefined
              ? entry
              : { ...entry, pinnedAt: "2026-03-11T00:00:00.000Z", pinOrderKey };
          });
          expect(listPinned(dropped)).toEqual(target.pinnedOrder);
          return { order: target.pinnedOrder.join(" "), wrote: [...keys.keys()].sort() };
        };
        expect(drop("u1", "u2")).toEqual({ order: "p1 g1 g2 u2 u1 g1b", wrote: ["u1", "u2"] });
        // The first member leaves its place: the next member takes a key that holds it, above g1b.
        expect(drop("g1", "u1")).toEqual({
          order: "p1 g2 u1 g1 u2 g1b",
          wrote: ["g1", "g2", "u1"],
        });
        // A drop on its own row moves nothing, so it pins nothing.
        expect(drop("u2", "u2")).toEqual({ order: "p1 g1 g2 u1 u2 g1b", wrote: [] });
      });

      // regression: the list holds a hidden placeholder before the first Active row. A drop on it
      // lost the row below as a bound, so the keys sorted the group below every other thread.
      it("keeps the first row as a bound when a drop lands on the marker above it", () => {
        const listed = [...grouped.slice(0, 2), marker("active-placeholder"), ...grouped.slice(2)];
        const top = sidebarMarkerId("active-placeholder");
        const target = resolveSidebarDropTarget(listed, "heading:H", top)!;
        expect(target.activeOrder).toEqual(["h1", "g1", "g2", "a", "b", "c"]);
        expect(target.bounds).toEqual({ before: null, after: "g1" });
        const [first] = planSidebarGroupMove({
          members: ["h1"],
          target,
          keysById,
          reorderableKeys: writable,
        })!.map(({ orderKey }) => orderKey);
        expect(first! < keysById.get("g1")!).toBe(true);
        // An ungrouped thread stays below every group.
        expect(resolveSidebarDropTarget(listed, "c", top)).toBeNull();
      });

      it("carries a parent group's entire nested sub-group subtree atomically on drag", () => {
        const nested: SidebarListItem[] = [
          marker("pinned-header"),
          marker("pinned-divider"),
          {
            kind: "group",
            key: "heading:P",
            section: "active",
            group: "P",
            depth: 0,
            parentGroupId: null,
          },
          { kind: "thread", key: "p1", section: "active", group: "P", ancestorGroups: ["P"] },
          {
            kind: "group",
            key: "heading:C",
            section: "active",
            group: "C",
            depth: 1,
            parentGroupId: "P",
            ancestorGroups: ["P"],
          },
          { kind: "thread", key: "c1", section: "active", group: "C", ancestorGroups: ["P", "C"] },
          {
            kind: "group",
            key: "heading:Q",
            section: "active",
            group: "Q",
            depth: 0,
            parentGroupId: null,
          },
          { kind: "thread", key: "q1", section: "active", group: "Q", ancestorGroups: ["Q"] },
          marker("settled-header"),
        ];

        // Dragging P below Q moves heading:P, p1, heading:C, and c1 together past Q.
        const movedDown = resolveSidebarDropTarget(nested, "heading:P", "q1")!;
        expect(movedDown.rows).toEqual(["heading:Q", "q1", "heading:P", "p1", "heading:C", "c1"]);
        expect(movedDown.activeOrder).toEqual(["q1", "p1", "c1"]);

        // Dragging Q above P moves heading:Q and q1 before heading:P without splitting P/C.
        const movedUp = resolveSidebarDropTarget(nested, "heading:Q", "c1")!;
        expect(movedUp.rows).toEqual(["heading:Q", "q1", "heading:P", "p1", "heading:C", "c1"]);
        expect(movedUp.activeOrder).toEqual(["q1", "p1", "c1"]);
      });
    });

    describe("reordering with cached offline configuration", () => {
      const onlineEnvironmentId = EnvironmentId.make("online");
      const offlineEnvironmentId = EnvironmentId.make("offline");
      const capabilities = {
        repositoryIdentity: true,
        threadPinning: true,
        threadPinReorder: true,
        threadActiveReorder: true,
      };
      const config = (environmentId: EnvironmentId) => ({
        environment: {
          environmentId,
          label: environmentId,
          platform: { os: "linux" as const, arch: "x64" as const },
          serverVersion: "0.1.1",
          capabilities,
        },
      });
      const serverConfigs = new Map([
        [onlineEnvironmentId, config(onlineEnvironmentId)],
        [offlineEnvironmentId, config(offlineEnvironmentId)],
      ]);
      const thread = (
        id: string,
        environmentId = onlineEnvironmentId,
        key: string | null = null,
      ) => ({
        id: ThreadId.make(id),
        environmentId,
        createdAt: `2026-03-09T${id === "offline" ? "12" : id === "online" ? "11" : "10"}:00:00.000Z`,
        activeOrderKey: key,
        pinOrderKey: key,
      });
      const keyOf = (entry: ReturnType<typeof thread>) =>
        scopedThreadKey(scopeThreadRef(entry.environmentId, entry.id));
      const planDrop = (input: {
        section: "active" | "pinned";
        rows: ReturnType<typeof thread>[];
        moved: ReturnType<typeof thread>;
        order: ReturnType<typeof thread>[];
        from?: "active" | "pinned";
        connectedEnvironmentIds?: EnvironmentId[];
      }) => {
        const writable = resolveSidebarReorderableThreadKeys({
          threads: input.rows,
          serverConfigs,
          connectedEnvironmentIds: input.connectedEnvironmentIds ?? [onlineEnvironmentId],
        });
        const sort = (rows: typeof input.rows) =>
          input.section === "active"
            ? sortActiveThreadsByOrderKey(rows)
            : sortPinnedThreadsByOrderKey(rows);
        const originalOrder = sort(input.rows).map(keyOf);
        const targetOrder = input.order.map(keyOf);
        const keysById = new Map(
          input.rows.map((entry) => [
            keyOf(entry),
            input.section === "active" ? activeThreadSortKey(entry) : entry.pinOrderKey,
          ]),
        );
        const plan = planSidebarThreadDrop({
          activeKey: keyOf(input.moved),
          activeSection: input.from ?? input.section,
          target: { section: input.section, pinnedOrder: targetOrder, activeOrder: targetOrder },
          pinnedOrder: originalOrder,
          activeOrder: originalOrder,
          pinnedKeysById: keysById,
          activeKeysById: keysById,
          reorderableKeys: writable,
        });
        const assignments =
          plan.kind === "move-active" || plan.kind === "reorder-pinned"
            ? plan.assignments
            : plan.kind === "pin"
              ? [
                  ...plan.extraAssignments,
                  ...(plan.orderKey === undefined
                    ? []
                    : [{ id: keyOf(input.moved), orderKey: plan.orderKey }]),
                ]
              : [];
        const assignedKeys = new Map(assignments.map(({ id, orderKey }) => [id, orderKey]));
        const actualOrder = sort(
          input.rows.map((entry) => ({
            ...entry,
            activeOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.activeOrderKey,
            pinOrderKey: assignedKeys.get(keyOf(entry)) ?? entry.pinOrderKey,
          })),
        ).map(keyOf);

        return { plan, assignments, actualOrder, targetOrder };
      };

      it.each(["active", "pinned"] as const)("preserves a keyed offline bound in %s", (section) => {
        const bound = thread("offline", offlineEnvironmentId, "m");
        const moved = thread("online", onlineEnvironmentId, "t");
        const result = planDrop({ section, rows: [bound, moved], moved, order: [moved, bound] });

        expect(result.plan.kind).toBe(section === "active" ? "move-active" : "reorder-pinned");
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });

      it("splits matching pin keys without writing to the offline environment", () => {
        const offline = thread("a", offlineEnvironmentId, "m");
        const online = thread("b", onlineEnvironmentId, "m");
        const moved = thread("c", onlineEnvironmentId, "z");
        const result = planDrop({
          section: "pinned",
          rows: [offline, online, moved],
          moved,
          order: [offline, moved, online],
        });
        expect(result.assignments.map(({ id }) => id)).toEqual([keyOf(moved), keyOf(online)]);
        expect(result.actualOrder).toEqual(result.targetOrder);
      });
    });
  });
});

describe("resolveSidebarRouteReveal", () => {
  const scopedProjectKeys = new Set(["environment-test:project-scoped"]);
  const hidden = makeThreadFixture({ projectId: ProjectId.make("project-other") });
  const hiddenKey = "environment-test:thread-test";
  const findThread = (key: string) => (key === hiddenKey ? hidden : undefined);

  it("widens the scope for a newly opened thread the scope hides", () => {
    expect(
      resolveSidebarRouteReveal({
        reveal: { observedKey: "environment-test:other", pendingKey: null },
        routeKey: hiddenKey,
        routeKeyInPlace: false,
        isSearching: false,
        scopedProjectKeys,
        delegatedUnderParent: new Set(),
        findThread,
      }),
    ).toEqual({ pendingKey: hiddenKey, widensScope: true });
  });
});

describe("groupSidebarThreadsByProject", () => {
  it("puts each thread in its project's folder and drops empty projects unless kept", () => {
    const remoteEnvironmentId = EnvironmentId.make("environment-remote");
    const t3code = ProjectId.make("t3code");
    const t3codeRemote = ProjectId.make("t3code-remote");
    const fleet = ProjectId.make("fleet");
    const thread = (id: string, environmentId: EnvironmentId, projectId: ProjectId) => ({
      id,
      environmentId,
      projectId,
    });
    const groups = [
      {
        projectKey: "t3code",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: t3code },
          { environmentId: remoteEnvironmentId, projectId: t3codeRemote },
        ],
      },
      {
        projectKey: "fleet",
        memberProjectRefs: [{ environmentId: localEnvironmentId, projectId: fleet }],
      },
      {
        projectKey: "notes",
        memberProjectRefs: [
          { environmentId: localEnvironmentId, projectId: ProjectId.make("notes") },
        ],
      },
    ];

    const threads = [
      thread("a", localEnvironmentId, t3code),
      thread("orphan", localEnvironmentId, ProjectId.make("deleted")),
      thread("b", remoteEnvironmentId, t3codeRemote),
    ];
    const summarize = (keepEmpty: (group: (typeof groups)[number]) => boolean) =>
      groupSidebarThreadsByProject(groups, threads, keepEmpty).map((folder) => ({
        projectKey: folder.group.projectKey,
        threads: folder.threads.map((entry) => entry.id),
      }));

    expect(summarize(() => true)).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
      { projectKey: "notes", threads: [] },
    ]);
    expect(summarize(() => false)).toEqual([{ projectKey: "t3code", threads: ["a", "b"] }]);
    // A pinned project keeps its empty folder while other empty projects drop out.
    expect(summarize((group) => group.projectKey === "fleet")).toEqual([
      { projectKey: "t3code", threads: ["a", "b"] },
      { projectKey: "fleet", threads: [] },
    ]);
  });
});

describe("shouldCreateNewThreadInCurrentProject", () => {
  it("opens the picker when several projects are open, or only archived ones exist", () => {
    expect(shouldCreateNewThreadInCurrentProject(false, 2, 3)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 2)).toBe(false);
    expect(shouldCreateNewThreadInCurrentProject(false, 1, 3)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(false, 0, 0)).toBe(true);
    expect(shouldCreateNewThreadInCurrentProject(true, 0, 0)).toBe(false);
  });
});

describe("resolveScopedNewThreadProjectRef", () => {
  const local = { environmentId: "env-local", projectId: "api" };
  const remote = { environmentId: "env-remote", projectId: "api-remote" };
  const api = { environmentId: "env-local", id: "api", memberProjectRefs: [local, remote] };
  const viewedWeb = { environmentId: "env-local", projectId: "web" };

  it("starts in the one scoped project even while another project's thread is open", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: viewedWeb,
      }),
    ).toBe(local);
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: null,
      }),
    ).toBe(local);
  });

  it("keeps the viewed thread's environment when that thread is in the scoped project", () => {
    expect(
      resolveScopedNewThreadProjectRef({
        shiftKey: false,
        scopedProjectGroups: [api],
        viewed: { environmentId: "env-remote", projectId: "api-remote" },
      }),
    ).toBe(remote);
  });
});

describe("applySidebarThreadDrop", () => {
  it("settling a group origin dragged below another group keeps the group below it", () => {
    const groupA = { id: "a", name: "A" };
    const groupB = { id: "b", name: "B" };
    const lifecycle = {
      pinnedAt: null,
      pinOrderKey: null,
      activeOrderKey: null,
      snoozedAt: null,
      snoozedUntil: null,
      settledAt: null,
      settledOverride: null,
      unsettledAt: null,
    };
    const b1 = { ...lifecycle, id: "b1", createdAt: "2026-06-02T09:00:00.000Z", group: groupB };
    // Reopened after B formed, then its heading was dragged below B.
    const a1 = {
      ...lifecycle,
      id: "a1",
      createdAt: "2026-06-01T09:00:00.000Z",
      settledOverride: "active" as const,
      unsettledAt: "2026-06-03T09:00:00.000Z",
      activeOrderKey: pinOrderKeyBetween(activeThreadSortKey(b1), null)!,
      activeOrderAt: "2026-06-04T09:00:00.000Z",
      group: groupA,
    };
    const a2 = { ...lifecycle, id: "a2", createdAt: "2026-06-05T09:00:00.000Z", group: groupA };
    expect(sortActiveThreadsByOrderKey([a1, b1, a2]).map((thread) => thread.id)).toEqual([
      "b1",
      "a1",
      "a2",
    ]);

    const settled = applySidebarThreadDrop(a1, "settled", "2026-06-06T09:00:00.000Z");
    expect(
      sortActiveThreadsByOrderKey([b1, a2], undefined, [settled, b1, a2]).map(
        (thread) => thread.id,
      ),
    ).toEqual(["b1", "a2"]);
  });
});

describe("group-level and sub-group-level pinning in sidebar logic", () => {
  it("anchors group-pinned threads at the top of groups/sub-groups and pinned sub-groups above unpinned siblings", () => {
    const root = { id: "root", name: "Root" };
    const subA = { id: "sub-a", name: "Sub A", parentGroupId: "root" };
    const subBPinned = { id: "sub-b", name: "Sub B", parentGroupId: "root", pinned: true };
    const threads = [
      makeThreadFixture({ id: ThreadId.make("root-worker"), group: root }),
      makeThreadFixture({
        id: ThreadId.make("root-owner"),
        group: root,
        groupPinnedAt: "2026-06-01T12:00:00.000Z",
      }),
      makeThreadFixture({ id: ThreadId.make("sub-a-worker"), group: subA }),
      makeThreadFixture({ id: ThreadId.make("sub-b-worker"), group: subBPinned }),
      makeThreadFixture({
        id: ThreadId.make("sub-b-owner"),
        group: subBPinned,
        groupPinnedAt: "2026-06-01T13:00:00.000Z",
      }),
    ];

    expect(adjacentGroupMembers(threads, true).map((t) => t.id)).toEqual([
      "root-owner",
      "root-worker",
      "sub-b-owner",
      "sub-b-worker",
      "sub-a-worker",
    ]);
  });

  it("keeps a newly launched third-level group together after a direct move", () => {
    const root = { id: "root", name: "Root" };
    const mid = { id: "mid", name: "Mid", parentGroupId: root.id };
    const leaf = { id: "leaf", name: "Leaf", parentGroupId: mid.id, pinned: true };
    const worker = makeThreadFixture({
      id: ThreadId.make("worker"),
      group: root,
      groupPinnedAt: "2026-06-01T13:00:00.000Z",
    });
    const members = [
      makeThreadFixture({ id: ThreadId.make("owner"), group: root }),
      makeThreadFixture({ id: ThreadId.make("orch"), group: mid }),
      makeThreadFixture({
        id: ThreadId.make("sibling"),
        group: { id: "other", name: "Other", parentGroupId: mid.id },
      }),
      makeThreadFixture({
        id: ThreadId.make("lead"),
        group: leaf,
        groupPinnedAt: "2026-06-01T12:00:00.000Z",
      }),
    ];
    const moved = applySidebarThreadGroupDrop(worker, leaf);
    expect(moved.groupPinnedAt).toBeNull();
    expect(adjacentGroupMembers([moved, ...members], true).map((row) => row.id)).toEqual([
      "owner",
      "orch",
      "lead",
      "worker",
      "sibling",
    ]);
  });

  it("offers pin-in-group and unpin-in-group sidebar menu actions with group vs sub-group labels", () => {
    const base: SidebarThreadMenuState = {
      canOperate: true,
      grouped: true,
      branch: null,
      isPinned: false,
      isSettled: false,
      isSnoozed: false,
      canSnoozeNow: true,
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: false,
      supports: { settlement: true, snooze: true, pinning: true, titleRegeneration: true },
      snoozePresets: [],
      confirmsDelete: false,
    };

    const rootItems = buildSidebarThreadMenuItems({
      ...base,
      isGroupPinned: false,
      isInSubgroup: false,
    });
    expect(rootItems.find((item) => item.id === "pin-in-group")?.label).toBe("Pin to top of group");

    const subPinnedItems = buildSidebarThreadMenuItems({
      ...base,
      isGroupPinned: true,
      isInSubgroup: true,
    });
    expect(subPinnedItems.find((item) => item.id === "unpin-in-group")?.label).toBe(
      "Unpin from sub-group",
    );

    const ungroupedItems = buildSidebarThreadMenuItems({ ...base, grouped: false });
    expect(
      ungroupedItems.some((item) => item.id === "pin-in-group" || item.id === "unpin-in-group"),
    ).toBe(false);
  });

  it("handles drag-and-drop cleanly with group-pinned threads (valid drop, cross-tier clamp, neighbor lead, optimistic group change)", () => {
    const marker = (m: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: m });
    const list: SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      { kind: "group", key: "heading:G", section: "active", group: "G" },
      { kind: "thread", key: "owner", section: "active", group: "G", groupPinned: true },
      { kind: "thread", key: "w1", section: "active", group: "G" },
      { kind: "thread", key: "w2", section: "active", group: "G" },
      { kind: "group", key: "heading:K", section: "active", group: "K" },
      { kind: "thread", key: "k1", section: "active", group: "K" },
      { kind: "group", key: "heading:H", section: "active", group: "H" },
      { kind: "thread", key: "h1", section: "active", group: "H" },
      { kind: "thread", key: "u1", section: "active" },
      marker("settled-header"),
    ];
    // Older group-pinned owner has activeOrderKey "z", while unpinned siblings have "b" and "m".
    const activeKeysById = new Map<string, string | null>([
      ["owner", "z"],
      ["w1", "b"],
      ["w2", "m"],
      ["k1", "f"],
      ["h1", "p"],
      ["u1", "x"],
    ]);
    const activeOrder = ["owner", "w1", "w2", "k1", "h1", "u1"];
    const writable = new Set(activeOrder);

    // 1. Valid drop of w2 ("m") right below group-pinned owner ("z") and above w1 ("b")
    //    must ignore owner's out-of-order key "z" and assign a key strictly before "b".
    const belowPinnedTarget = resolveSidebarDropTarget(list, "w2", "w1")!;
    expect(belowPinnedTarget.bounds).toEqual({ before: null, after: "w1" });
    const belowPinnedPlan = planSidebarThreadDrop({
      activeKey: "w2",
      activeSection: "active",
      target: belowPinnedTarget,
      pinnedOrder: [],
      pinnedKeysById: new Map(),
      activeOrder,
      activeKeysById,
      reorderableKeys: writable,
    });
    expect(belowPinnedPlan.kind).toBe("move-active");
    if (belowPinnedPlan.kind === "move-active") {
      const assigned = belowPinnedPlan.assignments.find((entry) => entry.id === "w2")!.orderKey;
      expect(assigned < "b").toBe(true);
    }

    // 2a. Cross-tier drag of first unpinned w1 above group-pinned owner in the same group
    //     clamps back to w1's own place and emits { kind: "none" } (no snap-back reorder).
    const upAcrossTarget = resolveSidebarDropTarget(list, "w1", "owner")!;
    expect(upAcrossTarget.stays).toBe(true);
    expect(
      planSidebarThreadDrop({
        activeKey: "w1",
        activeSection: "active",
        target: upAcrossTarget,
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder,
        activeKeysById,
        reorderableKeys: writable,
      }),
    ).toEqual({ kind: "none" });

    // 2b. Cross-tier drag of second unpinned w2 above group-pinned owner clamps to top of the
    //     unpinned tier (after owner, before w1) and reorders cleanly within the unpinned tier.
    const secondUpAcrossTarget = resolveSidebarDropTarget(list, "w2", "owner")!;
    expect(secondUpAcrossTarget.stays).toBeUndefined();
    expect(secondUpAcrossTarget.activeOrder).toEqual(["owner", "w2", "w1", "k1", "h1", "u1"]);
    const secondUpAcrossPlan = planSidebarThreadDrop({
      activeKey: "w2",
      activeSection: "active",
      target: secondUpAcrossTarget,
      pinnedOrder: [],
      pinnedKeysById: new Map(),
      activeOrder,
      activeKeysById,
      reorderableKeys: writable,
    });
    expect(secondUpAcrossPlan.kind).toBe("move-active");

    // 2c. Cross-tier drag of sole group-pinned owner below unpinned w1 in the same group
    //     clamps back to pinned tier and emits { kind: "none" }.
    const pinnedDownTarget = resolveSidebarDropTarget(list, "owner", "w1")!;
    expect(pinnedDownTarget.stays).toBe(true);
    expect(
      planSidebarThreadDrop({
        activeKey: "owner",
        activeSection: "active",
        target: pinnedDownTarget,
        pinnedOrder: [],
        pinnedKeysById: new Map(),
        activeOrder,
        activeKeysById,
        reorderableKeys: writable,
      }),
    ).toEqual({ kind: "none" });

    // 3a. Neighbor-group lead bound: dragging H above G uses G's actual leading key ("b"),
    //     not the out-of-order group-pinned owner ("z").
    const groupAboveG = resolveSidebarDropTarget(list, "heading:H", "heading:G")!;
    const moveAboveG = planSidebarGroupMove({
      members: ["h1"],
      target: groupAboveG,
      keysById: activeKeysById,
      reorderableKeys: writable,
    });
    expect(moveAboveG).not.toBeNull();
    expect(moveAboveG![0]!.orderKey < "b").toBe(true);

    // 3b. Neighbor-group lead bound: dragging H between G (lead "b", owner "z") and K ("f")
    //     places h1 strictly between "b" and "f" instead of failing on "z" > "f".
    const groupBetweenGAndK = resolveSidebarDropTarget(list, "heading:H", "heading:K")!;
    const moveBetweenGAndK = planSidebarGroupMove({
      members: ["h1"],
      target: groupBetweenGAndK,
      keysById: activeKeysById,
      reorderableKeys: writable,
    });
    expect(moveBetweenGAndK).not.toBeNull();
    expect(moveBetweenGAndK![0]!.orderKey > "b").toBe(true);
    expect(moveBetweenGAndK![0]!.orderKey < "f").toBe(true);

    // 4. Optimistic group drop clears groupPinnedAt on cross-group or ungroup moves, and preserves
    //    it when staying in the same group.
    const pinnedThread = makeThreadFixture({
      id: ThreadId.make("owner"),
      group: { id: "G", name: "Group G" },
      groupPinnedAt: "2026-06-01T12:00:00.000Z",
    });
    expect(
      applySidebarThreadGroupDrop(pinnedThread, { id: "H", name: "Group H" }).groupPinnedAt,
    ).toBeNull();
    expect(applySidebarThreadGroupDrop(pinnedThread, null).groupPinnedAt).toBeNull();
    expect(
      applySidebarThreadGroupDrop(pinnedThread, { id: "G", name: "Group G Renamed" }).groupPinnedAt,
    ).toBe("2026-06-01T12:00:00.000Z");
  });
});

describe("sub-group drag and drop", () => {
  const marker = (name: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker: name });
  const heading = (
    group: string,
    ancestors: readonly string[],
    pinned = false,
  ): SidebarListItem => ({
    kind: "group",
    key: `heading:${group}`,
    section: "active",
    group,
    depth: ancestors.length,
    parentGroupId: ancestors.at(-1) ?? null,
    ...(ancestors.length > 0 ? { ancestorGroups: ancestors } : {}),
    ...(pinned ? { pinned: true as const } : {}),
  });
  const member = (key: string, chain: readonly string[]): SidebarListItem => ({
    kind: "thread",
    key,
    section: "active",
    ...(chain.length > 0 ? { group: chain.at(-1)!, ancestorGroups: chain } : {}),
  });
  // P holds p1 and the sub-groups S1 and S2. Q is a second root. `a` is ungrouped.
  const tree = (s1Pinned = false): readonly SidebarListItem[] => [
    marker("pinned-header"),
    marker("pinned-divider"),
    heading("P", []),
    member("p1", ["P"]),
    heading("S1", ["P"], s1Pinned),
    member("s1a", ["P", "S1"]),
    heading("S2", ["P"]),
    member("s2a", ["P", "S2"]),
    heading("Q", []),
    member("q1", ["Q"]),
    member("a", []),
    marker("settled-header"),
  ];
  const parents = new Map<string, string | null>([
    ["P", null],
    ["S1", "P"],
    ["S2", "P"],
    ["Q", null],
  ]);
  const options = { groups: parents };
  const sectionKeys = ["p1", "s1a", "s2a", "q1", "a"];

  /** Sorts the threads by key with the given parents, as the sidebar lists Active. */
  const listed = (
    keys: ReadonlyMap<string, string>,
    groupOf: ReadonlyMap<string, string | null>,
    parentOf: ReadonlyMap<string, string | null>,
  ) =>
    adjacentGroupMembers(
      [...keys.keys()]
        .sort((x, y) => (keys.get(x)! < keys.get(y)! ? -1 : 1))
        .map((key) => {
          const id = groupOf.get(key) ?? null;
          const parentGroupId = id === null ? null : (parentOf.get(id) ?? null);
          return {
            key,
            group:
              id === null
                ? null
                : { id, name: id, ...(parentGroupId === null ? {} : { parentGroupId }) },
          };
        }),
      true,
    ).map(({ key }) => key);
  const groupOf = new Map<string, string | null>([
    ["p1", "P"],
    ["s1a", "S1"],
    ["s2a", "S2"],
    ["q1", "Q"],
    ["a", null],
  ]);
  const baseKeys = new Map([
    ["p1", "d"],
    ["s1a", "f"],
    ["s2a", "h"],
    ["q1", "m"],
    ["a", "t"],
  ]);
  const applied = (
    keys: ReadonlyMap<string, string>,
    assignments: ReadonlyArray<{ readonly id: string; readonly orderKey: string }>,
  ) => new Map([...keys, ...assignments.map((entry) => [entry.id, entry.orderKey] as const)]);

  it("writes only members off the new parent and holds until each written one moves", () => {
    const group = (parentGroupId?: string) => ({
      id: "S",
      name: "S",
      ...(parentGroupId === undefined ? {} : { parentGroupId }),
    });
    const before = [
      { key: "x", group: group("P") },
      { key: "y", group: group("Q") },
      { key: "z", group: group() },
      { key: "o", group: { id: "O", name: "O" } },
    ];
    const writes = sidebarRegroupWrites(before, "S", null);
    expect([...writes]).toEqual([
      ["x", "P"],
      ["y", "Q"],
    ]);
    expect(sidebarRegroupPending(writes, "S", before)).toBe(true);
    const half = [{ key: "x", group: group() }, ...before.slice(1)];
    expect(sidebarRegroupPending(writes, "S", half)).toBe(true);
    const done = [{ key: "x", group: group() }, { key: "y", group: group() }, ...before.slice(2)];
    expect(sidebarRegroupPending(writes, "S", done)).toBe(false);
    expect(sidebarRegroupWrites(done, "S", null).size).toBe(0);
  });

  it("rejects a loose thread between two sub-groups of one parent", () => {
    expect(resolveSidebarDropTarget(tree(), "a", "heading:S2", options)).toBeNull();
    const rows = tree().filter((item) => item.kind !== "marker");
    const pinnedTree: readonly SidebarListItem[] = [
      marker("pinned-header"),
      ...rows.map((item) => ({ ...item, section: "pinned" as const })),
      marker("pinned-divider"),
      marker("settled-header"),
    ];
    expect(resolveSidebarDropTarget(pinnedTree, "a", "heading:S2", options)).toBeNull();
  });

  it("moves a root group past collapsed roots and never nests in them", () => {
    const closed = (group: string): SidebarListItem => ({
      kind: "group",
      key: `heading:${group}`,
      section: "active",
      group,
      depth: 0,
      parentGroupId: null,
      collapsed: true,
    });
    const hidden = (key: string, group: string): SidebarListItem => ({
      kind: "thread",
      key,
      section: "active",
      group,
      ancestorGroups: [group],
      hidden: true,
    });
    const roots: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      closed("G"),
      hidden("g1", "G"),
      closed("H"),
      hidden("h1", "H"),
      hidden("h2", "H"),
      closed("R"),
      hidden("r1", "R"),
      marker("settled-header"),
    ];
    const rootParents = {
      groups: new Map([
        ["G", null],
        ["H", null],
        ["R", null],
      ]),
    };
    const down = resolveSidebarDropTarget(roots, "heading:G", "heading:H", rootParents)!;
    expect(down.parentGroup).toBeNull();
    expect(down.activeOrder).toEqual(["h1", "h2", "g1", "r1"]);
    const up = resolveSidebarDropTarget(roots, "heading:R", "heading:H", rootParents)!;
    expect(up.parentGroup).toBeNull();
    expect(up.activeOrder).toEqual(["g1", "r1", "h1", "h2"]);
    for (const over of ["heading:H", "heading:R"]) {
      expect(resolveSidebarDropTarget(roots, "heading:G", over, rootParents)?.parentGroup).toBe(
        null,
      );
    }
  });

  it("promotes a sub-group past a collapsed root, never into its hidden rows", () => {
    const shut = (item: SidebarListItem): SidebarListItem =>
      item.kind === "group" && item.group === "Q"
        ? { ...item, collapsed: true }
        : item.kind === "thread" && item.key === "q1"
          ? { ...item, hidden: true }
          : item;
    const down = resolveSidebarDropTarget(tree().map(shut), "heading:S2", "heading:Q", options)!;
    expect(down.parentGroup).toBeNull();
    expect(down.rows).toEqual([
      "heading:P",
      "p1",
      "heading:S1",
      "s1a",
      "heading:Q",
      "q1",
      "heading:S2",
      "s2a",
      "a",
    ]);
    const assignments = planSidebarGroupNest({
      members: ["s2a"],
      target: down,
      keysById: baseKeys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    const promoted = new Map([...parents, ["S2", null]]);
    expect(listed(applied(baseKeys, assignments), groupOf, promoted)).toEqual(down.activeOrder);

    const closedAbove: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      { kind: "group", key: "heading:R", section: "active", group: "R", collapsed: true },
      member("r1", ["R"]),
      { kind: "thread", key: "r2", section: "active", group: "R", hidden: true },
      heading("P", []),
      member("p1", ["P"]),
      heading("S", ["P"]),
      member("s1", ["P", "S"]),
      marker("settled-header"),
    ];
    const up = resolveSidebarDropTarget(closedAbove, "heading:S", "r1", {
      groups: new Map([
        ["R", null],
        ["P", null],
        ["S", "P"],
      ]),
    })!;
    expect(up.parentGroup).toBeNull();
    expect(up.rows).toEqual(["heading:S", "s1", "heading:R", "r1", "r2", "heading:P", "p1"]);
  });

  it("nests a root group dropped up onto the last thread of an open group", () => {
    const items: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      heading("H", []),
      member("h1", ["H"]),
      member("h2", ["H"]),
      heading("G", []),
      member("g1", ["G"]),
      marker("settled-header"),
    ];
    const target = resolveSidebarDropTarget(items, "heading:G", "h2", {
      groups: new Map([
        ["H", null],
        ["G", null],
      ]),
    })!;
    expect(target.parentGroup).toBe("H");
    expect(target.rows).toEqual(["heading:H", "h1", "h2", "heading:G", "g1"]);
  });

  it("reorders a sub-group past a sibling inside its parent", () => {
    const target = resolveSidebarDropTarget(tree(), "heading:S2", "heading:S1", options)!;
    expect(target.parentGroup).toBe("P");
    expect(target.rows).toEqual([
      "heading:P",
      "p1",
      "heading:S2",
      "s2a",
      "heading:S1",
      "s1a",
      "heading:Q",
      "q1",
      "a",
    ]);
    const assignments = planSidebarGroupNest({
      members: ["s2a"],
      target,
      keysById: baseKeys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    expect(assignments.map(({ id }) => id)).toEqual(["s2a"]);
    expect(listed(applied(baseKeys, assignments), groupOf, parents)).toEqual(target.activeOrder);
  });

  it("hands the parent's leading key to the next member when the sub-group that held it moves", () => {
    const keys = new Map([...baseKeys, ["s1a", "b"]]);
    // S1 leads P with key b. It moves below S2 and stays in P.
    const target = resolveSidebarDropTarget(tree(), "heading:S1", "s2a", options)!;
    expect(target.parentGroup).toBe("P");
    expect(target.activeOrder).toEqual(["p1", "s2a", "s1a", "q1", "a"]);
    const assignments = planSidebarGroupNest({
      members: ["s1a"],
      target,
      keysById: keys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    expect(assignments.find(({ id }) => id === "p1")?.orderKey).toBe("b");
    expect(listed(applied(keys, assignments), groupOf, parents)).toEqual(target.activeOrder);
    // An offline heir cannot hold the place, so the drop does nothing.
    expect(
      planSidebarGroupNest({
        members: ["s1a"],
        target,
        keysById: keys,
        sectionKeys,
        reorderableKeys: new Set(["s1a", "s2a"]),
      }),
    ).toBeNull();
  });

  it("moves a sub-group into another group, and a root group into a group", () => {
    const target = resolveSidebarDropTarget(tree(), "heading:S2", "heading:Q", options)!;
    expect(target.parentGroup).toBe("Q");
    expect(target.rows).toEqual([
      "heading:P",
      "p1",
      "heading:S1",
      "s1a",
      "heading:Q",
      "q1",
      "heading:S2",
      "s2a",
      "a",
    ]);
    const assignments = planSidebarGroupNest({
      members: ["s2a"],
      target,
      keysById: baseKeys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    const nextParents = new Map([...parents, ["S2", "Q"]]);
    expect(listed(applied(baseKeys, assignments), groupOf, nextParents)).toEqual(
      target.activeOrder,
    );

    // A root group dropped under another group's heading nests there as its first sub-group.
    const root = resolveSidebarDropTarget(tree(), "heading:Q", "s1a", options)!;
    expect(root.parentGroup).toBe("S1");
    expect(root.activeOrder).toEqual(["p1", "s1a", "q1", "s2a", "a"]);
    const rootAssignments = planSidebarGroupNest({
      members: ["q1"],
      target: root,
      keysById: baseKeys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    expect(
      listed(applied(baseKeys, rootAssignments), groupOf, new Map([...parents, ["Q", "S1"]])),
    ).toEqual(root.activeOrder);
  });

  it("rejects a drop that would nest deeper than three levels or form a cycle", () => {
    const deep: readonly SidebarListItem[] = [
      marker("pinned-header"),
      marker("pinned-divider"),
      heading("P", []),
      heading("S1", ["P"]),
      heading("T", ["P", "S1"]),
      member("t1", ["P", "S1", "T"]),
      heading("Q", []),
      member("q1", ["Q"]),
      heading("R", []),
      heading("R1", ["R"]),
      member("r1", ["R", "R1"]),
      marker("settled-header"),
    ];
    const groups = new Map<string, string | null>([
      ["P", null],
      ["S1", "P"],
      ["T", "S1"],
      ["Q", null],
      ["R", null],
      ["R1", "R"],
    ]);
    // Inside the depth-3 group T, Q would sit at depth 4.
    expect(resolveSidebarDropTarget(deep, "heading:Q", "t1", { groups })).toBeNull();
    // R holds a sub-group, so as a sibling of T its sub-group would sit at depth 4.
    expect(resolveSidebarDropTarget(deep, "heading:R", "heading:T", { groups })).toBeNull();
    // Q is a root group here, but the stored graph puts Q under R. R cannot nest under Q.
    const stored = new Map([...groups, ["Q", "R1"]]);
    expect(resolveSidebarDropTarget(deep, "heading:R", "q1", { groups: stored })).toBeNull();
    // A depth-2 drop for a leaf group is allowed.
    expect(resolveSidebarDropTarget(deep, "heading:Q", "heading:S1", { groups })?.parentGroup).toBe(
      "P",
    );
  });

  it("promotes a sub-group to the top level past an ungrouped thread and clears its pin", () => {
    const target = resolveSidebarDropTarget(tree(true), "heading:S1", "a", options)!;
    expect(target.parentGroup).toBeNull();
    // Active lists groups above ungrouped threads, so the group lands at the end of the groups.
    expect(target.rows).toEqual([
      "heading:P",
      "p1",
      "heading:S2",
      "s2a",
      "heading:Q",
      "q1",
      "heading:S1",
      "s1a",
      "a",
    ]);
    const assignments = planSidebarGroupNest({
      members: ["s1a"],
      target,
      keysById: baseKeys,
      sectionKeys,
      reorderableKeys: new Set(sectionKeys),
    })!;
    expect(
      listed(applied(baseKeys, assignments), groupOf, new Map([...parents, ["S1", null]])),
    ).toEqual(target.activeOrder);

    const icon = { kind: "lucide", name: "rocket", color: "blue" } as const;
    expect(
      threadGroupWithParent({ id: "S1", name: "S1", icon, parentGroupId: "P", pinned: true }, null),
    ).toEqual({ id: "S1", name: "S1", icon });
    expect(
      threadGroupWithParent({ id: "S1", name: "S1", parentGroupId: "P", pinned: true }, "Q"),
    ).toEqual({ id: "S1", name: "S1", parentGroupId: "Q", pinned: true });
  });

  it("keeps a sub-group in its parent when dropped on its own place or at the end of its parent", () => {
    const own = resolveSidebarDropTarget(tree(), "heading:S2", "heading:S2", options)!;
    expect(own).toMatchObject({ parentGroup: "P", stays: true });
    // Without the stored groups, a group drag keeps the old top-level rules.
    expect(resolveSidebarDropTarget(tree(), "heading:S2", "heading:S1")?.parentGroup).toBe(
      undefined,
    );
  });

  it("drops a thread into a nested sub-group, after a parent's last member, and out to ungrouped", () => {
    // Up onto a sub-group heading, the thread lands after the parent's own members.
    const intoParent = resolveSidebarDropTarget(tree(), "a", "heading:S1", options)!;
    expect(intoParent.group).toBe("P");
    expect(intoParent.activeOrder).toEqual(["p1", "a", "s1a", "s2a", "q1"]);
    // Onto a nested member, it joins that sub-group.
    expect(resolveSidebarDropTarget(tree(), "q1", "s2a", options)?.group).toBe("S2");
    // Below the last group, a nested member leaves every group.
    expect(resolveSidebarDropTarget(tree(), "s2a", "a", options)).toMatchObject({
      group: null,
      activeOrder: ["p1", "s1a", "q1", "a", "s2a"],
    });
  });
});
