import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type ContextMenuItem,
} from "@deva/contracts";
import { AsyncResult } from "effect/reactivity";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { ThreadActionMenuId } from "../components/threadActionMenu.logic";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

const state = vi.hoisted(() => ({
  broadcast: vi.fn(),
  childEnvironment: null as string | null,
  granted: new Set<string>(),
  effects: [] as string[],
  latestRun: null as { readonly status: string; readonly completedAt: string | null } | null,
  threadGroup: null as {
    readonly id: string;
    readonly name: string;
    readonly parentGroupId?: string | null;
  } | null,
  groupPinnedAt: null as string | null,
  commandPayloads: [] as Array<unknown>,
  handheldSession: null as { readonly status: string } | null,
  completed: deferred<void>(),
  show: vi.fn<
    (
      items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
      position: { x: number; y: number },
    ) => Promise<ThreadActionMenuId | null>
  >(),
}));

function recordEffect(action: string) {
  state.effects.push(action);
  state.completed.resolve();
}

vi.mock("gt-react", async (importOriginal) => {
  const gt = await importOriginal<typeof import("gt-react")>();
  return { ...gt, useMessages: () => gt.mSource };
});
vi.mock("../components/customSnoozeDialogStore", () => ({
  requestCustomSnooze: async () => ({ snoozedUntil: "2099-01-02T00:00:00Z" }),
}));
vi.mock("../components/chat/roleChoice", () => ({ roleChoiceContext: vi.fn() }));
vi.mock("../components/HierarchyBroadcastDialog", () => ({ openHierarchyDialog: state.broadcast }));
vi.mock("../components/ThreadGroupDialog", () => ({
  joinableGroups: () => [],
  openThreadGroupDialog: vi.fn(),
  ungrouped: vi.fn(),
  useSetThreadGroups: () => vi.fn(),
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useCallback: (callback: unknown) => callback,
    useMemo: (factory: () => unknown) => factory(),
  };
});
vi.mock("../threadPopoutActions", () => ({ popOutThread: vi.fn() }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({
    navigate: async (options: { readonly to?: string }) =>
      recordEffect(options.to === "/topology" ? "reveal-in-graph" : "project-settings"),
  }),
}));
vi.mock("../state/session", () => ({
  readEnvironmentScope: (environmentId: string, scope: string) =>
    scope === AuthOrchestrationOperateScope && state.granted.has(environmentId),
  readEnvironmentScopeDenied: (environmentId: string) => !state.granted.has(environmentId),
}));
vi.mock("../state/entities", () => ({
  readEnvironmentProviders: () => null,
  readEnvironmentServerConfigLoaded: () => true,
  readEnvironmentSettings: () => null,
  readEnvironmentSupportsSettlePolicy: () => true,
  readEnvironmentSupportsThreadTopology: () => false,
  readThreadShells: () =>
    state.childEnvironment
      ? [
          {
            environmentId: state.childEnvironment,
            id: "child",
            hierarchyParentThreadId: "thread",
            lineage: { relationshipToParent: null, parentThreadId: null },
          },
        ]
      : [],
  readThreadShell: () => ({
    id: "thread",
    environmentId: "secondary",
    projectId: "project",
    title: "Thread",
    branch: "main",
    worktreePath: null,
    lineage: { relationshipToParent: null },
    runtime: null,
    latestRun: state.latestRun,
    group: state.threadGroup,
    groupPinnedAt: state.groupPinnedAt,
  }),
  readProjects: () => [{ id: "project", environmentId: "secondary" }],
}));
vi.mock("../state/threadWorkspace", () => ({
  openThreadWorkspaceDialog: () => recordEffect("move-workspace"),
  readCanMoveThreadWorkspace: (environmentId: string) => state.granted.has(environmentId),
}));
vi.mock("../state/threadHandoff", () => ({
  openThreadHandoffDialog: () => {},
  readCanMoveThreads: () => false,
}));
vi.mock("../state/handheldCompaction", () => ({
  handheldCompactionEnvironment: { start: "handheld-start" },
  readCanRunHandheldCompaction: () => true,
  readHandheldCompactionSession: () => state.handheldSession,
}));
vi.mock("../state/server", () => ({
  environmentServerConfigsAtom: { _tag: "mock" },
}));
vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: { get: () => new Map() },
}));
vi.mock("../components/chat/ChatOverlayHosts", () => ({
  openHandheldCompactionSheet: () => recordEffect("open-handheld-sheet"),
}));
vi.mock("../state/environments", () => ({ usePrimaryEnvironmentId: () => "primary" }));
vi.mock("../state/threads", () => ({
  threadEnvironment: {
    updateMetadata: "metadata",
    setToolOverrides: "tool-overrides",
    setGroupPinned: "set-group-pinned",
    setHierarchy: "set-hierarchy",
    regenerateTitle: "regenerate-title",
  },
}));
vi.mock("../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => async (payload: unknown) => {
    state.commandPayloads.push({ command, payload });
    recordEffect(typeof command === "string" ? command : "metadata");
    return AsyncResult.success(undefined);
  },
}));
vi.mock("../localApi", () => ({
  readLocalApi: () => ({
    contextMenu: { show: state.show, close: () => {} },
    dialogs: {
      confirm: async () => {
        recordEffect("confirm");
        return false;
      },
    },
  }),
}));
vi.mock("@deva/client-runtime/state/project-grouping", () => ({
  deriveLogicalProjectKeyFromSettings: () => "project",
  derivePhysicalProjectKey: () => "project",
  selectProjectGroupingSettings: () => ({}),
}));
vi.mock("../sidebarProjectGrouping", () => ({
  buildPhysicalToLogicalProjectKeyMap: () => new Map(),
}));
vi.mock("../uiStateStore", () => ({
  useUiStateStore: (select: (store: unknown) => unknown) =>
    select({
      markThreadUnread: () => recordEffect("mark-unread"),
    }),
}));
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: () => state.completed.resolve() },
}));
vi.mock("../components/Sidebar.snooze", () => ({
  resolveSnoozePresets: () => [
    { id: "hour", label: "In 1 hour", whenLabel: "3 PM", snoozedUntil: "2099-01-01T00:00:00Z" },
  ],
  pickSnoozePreset: (presets: ReadonlyArray<{ readonly id: string }>, id: string) =>
    presets.find((preset) => preset.id === id),
  snoozeWakeDescription: () => "later",
}));
vi.mock("./useCopyToClipboard", () => ({
  useCopyToClipboard: () => ({ copyToClipboard: () => recordEffect("copy") }),
}));
vi.mock("./useHandleNewThread", () => ({
  useNewThreadHandler: () => async () => recordEffect("draft"),
}));
vi.mock("./useSettings", () => ({
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      confirmThreadDelete: true,
      confirmThreadArchive: true,
      timestampFormat: "12-hour",
    }),
}));
vi.mock("./useThreadActions", () => ({
  canTurnThreadIntoProject: () => false,
  useThreadActions: () =>
    Object.fromEntries(
      [
        "markThreadUnread",
        "settleThread",
        "unsettleThread",
        "snoozeThread",
        "unsnoozeThread",
        "pinThread",
        "confirmAndUnpinThread",
        "archiveThread",
        "deleteThread",
      ].map((action) => [
        action,
        async () => {
          recordEffect(action === "markThreadUnread" ? "mark-unread" : action);
          return AsyncResult.success(undefined);
        },
      ]),
    ),
}));

import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { useThreadActionMenu } from "./useThreadActionMenu";

const target = {
  environmentId: EnvironmentId.make("secondary"),
  threadId: ThreadId.make("thread"),
};
const position = { x: 10, y: 20 };
const createMenu = (options: { readonly onFind?: (threadRef: typeof target) => void } = {}) =>
  useThreadActionMenu({
    threadRef: target,
    projectCwd: "/project",
    onStartRename: () => recordEffect("rename"),
    onFind: options.onFind,
  });

beforeEach(() => {
  state.broadcast.mockClear();
  state.childEnvironment = null;
  state.granted = new Set(["primary"]);
  state.effects = [];
  state.latestRun = null;
  state.threadGroup = null;
  state.groupPinnedAt = null;
  state.commandPayloads = [];
  state.handheldSession = null;
  state.completed = deferred<void>();
  state.show.mockReset().mockResolvedValue(null);
});

describe("thread menu permissions", () => {
  it("limits child discovery and delivery to the selected machine", async () => {
    state.granted.add("secondary");
    state.childEnvironment = "primary";
    const menu = createMenu();
    expect(menu.readMenu()?.items.some((item) => item.id === "broadcast")).toBe(false);
    state.childEnvironment = "secondary";
    const parent = menu.readMenu()!;
    expect(parent.items.some((item) => item.id === "broadcast")).toBe(true);
    await parent.run("broadcast");
    expect(state.broadcast).toHaveBeenCalledWith({
      mode: "broadcast",
      environmentId: target.environmentId,
      root: { kind: "thread", threadId: target.threadId },
      title: "Thread",
    });
  });

  it.each(["delete"] as const)("%s rechecks after the native menu closes", async (action) => {
    state.granted.add("secondary");
    const choice = deferred<ThreadActionMenuId | null>();
    state.show.mockReturnValue(choice.promise);
    createMenu().openMenu(position);
    state.granted.delete("secondary");
    choice.resolve(action);
    await state.completed.promise;
    expect(state.effects).toEqual([]);
  });
});

describe("thread menu settle", () => {
  it("settles through the sidebar so it can move to the next thread", async () => {
    state.granted.add("secondary");
    const settled: unknown[] = [];
    const unregister = registerSettleAndAdvance((threadRef) => {
      settled.push(threadRef);
      recordEffect("settle-and-advance");
    });
    state.show.mockResolvedValue("settle");
    createMenu().openMenu(position);
    await state.completed.promise;
    unregister();
    expect(state.effects).toEqual(["settle-and-advance"]);
    expect(settled).toEqual([target]);
  });

  it("settles in place when no sidebar is mounted", async () => {
    state.granted.add("secondary");
    state.show.mockResolvedValue("settle");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toEqual(["settleThread"]);
  });
});

describe("thread menu snooze", () => {
  it.each([
    ["snooze:hour", "2099-01-01T00:00:00Z"],
    ["snooze:custom", "2099-01-02T00:00:00Z"],
  ] as const)(
    "%s snoozes through the sidebar so it can move to the next thread",
    async (action, snoozedUntil) => {
      state.granted.add("secondary");
      const snoozed: unknown[] = [];
      const unregister = registerSnoozeAndAdvance((threadRef, choice) => {
        snoozed.push([threadRef, choice.snoozedUntil]);
        recordEffect("snooze-and-advance");
      });
      state.show.mockResolvedValue(action);
      createMenu().openMenu(position);
      await state.completed.promise;
      unregister();
      expect(state.effects).toEqual(["snooze-and-advance"]);
      expect(snoozed).toEqual([[target, snoozedUntil]]);
    },
  );

  it("snoozes in place when no sidebar is mounted", async () => {
    state.granted.add("secondary");
    state.show.mockResolvedValue("snooze:hour");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toEqual(["snoozeThread"]);
  });
});

describe("thread menu topology", () => {
  it("reveals the thread in the topology graph even without operate scope", async () => {
    state.show.mockResolvedValue("reveal-in-graph");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toEqual(["reveal-in-graph"]);
  });

  it("offers pin-in-group for root groups and unpin-in-group for sub-groups and dispatches setGroupPinned", async () => {
    state.granted.add("secondary");

    // Ungrouped thread omits group pin actions.
    const ungroupedMenu = createMenu().readMenu();
    expect(
      ungroupedMenu?.items.some(
        (item) => item.id === "pin-in-group" || item.id === "unpin-in-group",
      ),
    ).toBe(false);

    // Grouped thread offers "Pin to top of group" and dispatches pinned: true.
    state.threadGroup = { id: "g1", name: "Alpha" };
    state.groupPinnedAt = null;
    const groupedMenu = createMenu().readMenu()!;
    expect(groupedMenu.items.find((item) => item.id === "pin-in-group")?.label).toBe(
      "Pin to top of group",
    );
    await groupedMenu.run("pin-in-group");
    expect(state.commandPayloads.at(-1)).toEqual({
      command: "set-group-pinned",
      payload: {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, pinned: true },
      },
    });

    // Sub-group pinned thread offers "Unpin from sub-group" and dispatches pinned: false.
    state.threadGroup = { id: "g2", name: "Sub", parentGroupId: "g1" };
    state.groupPinnedAt = "2026-06-01T12:00:00.000Z";
    const subPinnedMenu = createMenu().readMenu()!;
    expect(subPinnedMenu.items.find((item) => item.id === "unpin-in-group")?.label).toBe(
      "Unpin from sub-group",
    );
    await subPinnedMenu.run("unpin-in-group");
    expect(state.commandPayloads.at(-1)).toEqual({
      command: "set-group-pinned",
      payload: {
        environmentId: target.environmentId,
        input: { threadId: target.threadId, pinned: false },
      },
    });
  });
});

describe("thread menu handheld compaction (F10)", () => {
  it("opens HandheldCompactionSheet instead of starting a new session when existing session failed", async () => {
    state.granted.add("secondary");
    state.handheldSession = { status: "failed" };
    state.show.mockResolvedValue("handheld-compact");
    createMenu().openMenu(position);
    await state.completed.promise;
    expect(state.effects).toEqual(["open-handheld-sheet"]);
  });
});
