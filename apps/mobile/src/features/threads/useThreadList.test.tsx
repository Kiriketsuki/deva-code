import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { OlderSettledShelfEnvironment } from "@deva/client-runtime/state/threads";
import {
  rollUpThreadGroups,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import { presentThreadShell, type EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { resolveDelegatedTasksByParent } from "@deva/client-runtime/state/thread-topology";
import * as DateTime from "effect/DateTime";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ServerConfig,
  type ThreadGroup,
} from "@deva/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { createThreadListEnvironmentsAtom } from "../../state/thread-list-environments";
import { olderSettledThreads } from "../../state/threads";
import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { groupScreenItems } from "../home/home-group-items";
import { useThreadRowProviderInstanceResolver } from "./thread-provider-instance";
import {
  buildThreadListItems,
  buildThreadListRowItems,
  threadListRowsAreEqual,
} from "./threadList";
import {
  isSimpleActiveInsertion,
  shouldRestoreScrollAnchorItem,
  useThreadListScrollAnchor,
} from "./thread-list-scroll-anchor";
import { useThreadList, useThreadListSnoozePresets } from "./useThreadList";

vi.mock("../../state/threads", () => ({
  olderSettledThreads: { shelfAtom: vi.fn() },
  threadFamilies: { mountRows: () => () => {} },
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: undefined }));

it("reuses a large thread list across tab renders and updates when its inputs change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const shelfAtom = Atom.make<ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>>(new Map());
  vi.mocked(olderSettledThreads.shelfAtom).mockReturnValue(shelfAtom);
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  const environmentId = EnvironmentId.make("environment-1");
  const otherEnvironmentId = EnvironmentId.make("environment-2");
  const threads = Array.from({ length: 1200 }, (_, index) =>
    presentThreadShell(
      index % 2 === 0 ? environmentId : otherEnvironmentId,
      makeRawThreadShell({
        id: ThreadId.make(`thread-${index}`),
        title: `Thread ${index}`,
        settledOverride: index < 150 ? "active" : "settled",
        settledAt: index < 150 ? null : DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      }),
    ),
  );
  const environmentIds = new Set([environmentId, otherEnvironmentId]);
  const input: Parameters<typeof useThreadList>[0] = {
    threads,
    pendingTasks: [],
    environmentId: null,
    projectRefs: null,
    searchQuery: "",
    searchMatches: new Map(),
    settlementEnvironmentIds: environmentIds,
    snoozeEnvironmentIds: environmentIds,
    pinReorderEnvironmentIds: environmentIds,
    activeReorderEnvironmentIds: environmentIds,
    queuedThreadKeys: new Set(),
    settledLimit: 10,
    now: "2026-01-02T00:00:00.000Z",
    pendingOrder: null,
    shelfPreferencesLoaded: true,
    workingShelfEnabled: true,
    workingShelfExpanded: false,
    snoozedShelfExpanded: false,
    settledShelfExpanded: true,
    selectedThreadKey: null,
  };
  const seen: Array<ReturnType<typeof useThreadList>> = [];
  function Probe(props: { input: typeof input; tab: string }) {
    return (
      <RegistryContext value={registry}>
        <ListProbe {...props} />
      </RegistryContext>
    );
  }
  function ListProbe(props: { input: typeof input; tab: string }) {
    const result = useThreadList(props.input);
    useLayoutEffect(() => {
      seen.push(result);
    });
    return <div>{props.tab}</div>;
  }

  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () => root.render(<Probe input={{ ...input }} tab="chats" />));
  const initial = seen.at(-1)!;
  expect(initial.layout.items).toHaveLength(160);
  expect(initial.layout.settledCount).toBe(1050);

  for (const tab of ["pullRequests", "chats", "settings", "chats"]) {
    await act(async () => root.render(<Probe input={{ ...input }} tab={tab} />));
    expect(seen.at(-1)!.olderSettledShelf.isListed).toBe(initial.olderSettledShelf.isListed);
    expect(seen.at(-1)!.olderSettledShelf.unloadedCount).toBe(
      initial.olderSettledShelf.unloadedCount,
    );
    expect(seen.at(-1)!.layout).toBe(initial.layout);
    expect(seen.at(-1)!.items).toBe(initial.items);
  }

  const nextMinute = { ...input, now: "2026-01-02T00:01:00.000Z" };
  await act(async () => root.render(<Probe input={nextMinute} tab="chats" />));
  expect(seen.at(-1)!.layout).toBe(initial.layout);
  expect(seen.at(-1)!.items).not.toBe(initial.items);
  expect(seen.at(-1)!.items.find((item) => item.type === "list-thread")).toMatchObject({
    snoozePresetMinute: nextMinute.now,
  });

  await act(async () => root.render(<Probe input={{ ...input, environmentId }} tab="chats" />));
  expect(seen.at(-1)!.layout.items).toHaveLength(85);
  expect(seen.at(-1)!.layout.settledCount).toBe(525);
  expect(
    seen.at(-1)!.layout.items.every((item) => item.thread.environmentId === environmentId),
  ).toBe(true);

  const openItemRows = new Set([`${environmentId}:thread-150`]);
  await act(async () => root.render(<Probe input={{ ...input, openItemRows }} tab="chats" />));
  const asking = seen.at(-1)!;
  expect(asking.layout.settledCount).toBe(1049);
  expect(
    asking.items.find(
      (item) => item.type === "list-thread" && item.item.thread.id === "thread-150",
    ),
  ).toMatchObject({ hasQueuedMessages: false, item: { variant: "card" } });

  const queuedThreadKeys = new Set([`${environmentId}:thread-150`]);
  await act(async () => root.render(<Probe input={{ ...input, queuedThreadKeys }} tab="chats" />));
  const queued = seen.at(-1)!;
  expect(queued.layout.items).toHaveLength(161);
  expect(queued.layout.settledCount).toBe(1049);
  expect(
    queued.items.find(
      (item) => item.type === "list-thread" && item.item.thread.id === "thread-150",
    ),
  ).toMatchObject({ hasQueuedMessages: true, item: { variant: "card" } });

  await act(async () => root.render(<Probe input={{ ...input, settledLimit: 35 }} tab="chats" />));
  expect(seen.at(-1)!.layout.items).toHaveLength(185);

  const updatedThreads = threads.map((thread) =>
    thread.id === "thread-0" ? { ...thread, title: "Updated title" } : thread,
  );
  await act(async () =>
    root.render(<Probe input={{ ...input, threads: updatedThreads }} tab="chats" />),
  );
  expect(
    seen.at(-1)!.layout.items.find((item) => item.thread.id === "thread-0")?.thread.title,
  ).toBe("Updated title");

  await act(async () =>
    root.render(
      <Probe
        input={{ ...input, threads: updatedThreads, searchQuery: "Updated title" }}
        tab="chats"
      />,
    ),
  );
  expect(seen.at(-1)!.layout.items.map((item) => item.thread.title)).toEqual(["Updated title"]);
  const search = seen.at(-1)!;
  await act(async () =>
    root.render(
      <Probe
        input={{ ...nextMinute, threads: updatedThreads, searchQuery: "Updated title" }}
        tab="chats"
      />,
    ),
  );
  expect(seen.at(-1)!.layout).not.toBe(search.layout);
  expect(seen.at(-1)!.layout.items.map((item) => item.thread.title)).toEqual(["Updated title"]);

  const clockThreads = threads.map((thread) =>
    thread.id === "thread-0" ? { ...thread, snoozedUntil: "2026-01-02T00:00:30.000Z" } : thread,
  );
  const clockInput = { ...input, threads: clockThreads, snoozedShelfExpanded: true };
  await act(async () => root.render(<Probe input={clockInput} tab="chats" />));
  const beforeClock = seen.at(-1)!;
  expect(beforeClock.layout.snoozedCount).toBe(1);
  expect(beforeClock.layout.items.find((item) => item.thread.id === "thread-0")?.snoozed).toBe(
    true,
  );
  await act(async () => root.render(<Probe input={clockInput} tab="settings" />));
  expect(seen.at(-1)!.items).toBe(beforeClock.items);

  await act(async () =>
    root.render(<Probe input={{ ...clockInput, now: "2026-01-02T00:00:10.000Z" }} tab="chats" />),
  );
  expect(seen.at(-1)!.layout).toBe(beforeClock.layout);
  expect(seen.at(-1)!.layout.snoozedCount).toBe(1);

  await act(async () =>
    root.render(<Probe input={{ ...clockInput, now: "2026-01-02T00:01:00.000Z" }} tab="chats" />),
  );
  const afterClock = seen.at(-1)!;
  expect(afterClock.items).not.toBe(beforeClock.items);
  expect(afterClock.layout.snoozedCount).toBe(0);
  expect(afterClock.layout.items.find((item) => item.thread.id === "thread-0")?.snoozed).toBe(
    false,
  );
  await act(async () =>
    root.render(<Probe input={{ ...clockInput, now: "2026-01-02T00:02:00.000Z" }} tab="chats" />),
  );
  expect(seen.at(-1)!.layout).toBe(afterClock.layout);
  expect(seen.at(-1)!.items).not.toBe(afterClock.items);

  await act(async () =>
    root.render(<Probe input={{ ...clockInput, now: "2026-01-02T00:00:20.000Z" }} tab="chats" />),
  );
  expect(seen.at(-1)!.layout.snoozedCount).toBe(1);
  expect(seen.at(-1)!.layout.items.find((item) => item.thread.id === "thread-0")?.snoozed).toBe(
    true,
  );
  await act(async () => root.render(<Probe input={input} tab="chats" />));
  const before = "2026-01-01T12:00:00.000Z";
  const older = {
    before,
    beforeMs: Date.parse(before),
    counts: new Map([[ProjectId.make("project-test"), 575]]),
  };
  await act(async () => {
    registry.set(
      shelfAtom,
      new Map([
        [
          environmentId,
          {
            older,
            pages: { reads: [], frontier: { settledAt: before }, status: "pending" },
          },
        ],
      ]),
    );
  });
  const loading = seen.at(-1)!;
  expect(loading.layout.settledCount).toBe(1100);
  expect(loading.layout.listedSettledThreads).toHaveLength(0);
  expect(loading.layout.items).toHaveLength(150);
  expect(loading.olderSettledShelf.isListed(threads[150]!)).toBe(false);
  await act(async () => root.render(<Probe input={input} tab="settings" />));
  expect(seen.at(-1)!.items).toBe(loading.items);

  await act(async () => {
    registry.set(
      shelfAtom,
      new Map([
        [
          environmentId,
          {
            older,
            pages: { reads: [], frontier: null, status: "ready" },
          },
        ],
      ]),
    );
  });
  const loaded = seen.at(-1)!;
  expect(loaded.layout.settledCount).toBe(1100);
  expect(loaded.layout.items).toHaveLength(160);
  expect(loaded.olderSettledShelf.isListed(threads[150]!)).toBe(true);
  expect(loaded.items).not.toBe(loading.items);
});

it("keeps list layout, resolvers, and unaffected rows stable across 12 hosts becoming ready while updating real changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const shelfAtom = Atom.make<ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>>(new Map());
  vi.mocked(olderSettledThreads.shelfAtom).mockReturnValue(shelfAtom);
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };

  const hostIds = Array.from({ length: 12 }, (_, index) =>
    EnvironmentId.make(`host-${String(index + 1).padStart(2, "0")}`),
  );
  const makeServerConfig = (
    hostNumber: number,
    overrides?: { readonly displayName?: string; readonly snoozeMinutes?: number },
  ) =>
    ({
      providers: [
        {
          instanceId: "codex",
          driver: "codex",
          enabled: true,
          displayName: overrides?.displayName ?? `Codex ${hostNumber}`,
          accentColor: "#3b82f6",
        },
      ],
      environment: { capabilities: {}, platform: { machine: "laptop" } },
      settings: {
        snoozePresets: [{ kind: "after", minutes: overrides?.snoozeMinutes ?? 60 }],
      },
    }) as unknown as ServerConfig;

  const configsAtom = Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(
    new Map(hostIds.map((id, index) => [id, makeServerConfig(index + 1)])),
  );
  const connectedAtom = Atom.make<ReadonlyArray<EnvironmentId>>([]);
  const environmentsAtom = createThreadListEnvironmentsAtom(configsAtom, connectedAtom);

  // Only the last two hosts hold pinned rows; the first ten hold only active rows.
  const threads = hostIds.flatMap((environmentId, hostIndex) =>
    Array.from({ length: 4 }, (_, threadIndex) =>
      presentThreadShell(
        environmentId,
        makeRawThreadShell({
          id: ThreadId.make(`thread-${hostIndex + 1}-${threadIndex}`),
          title: `Host ${hostIndex + 1} thread ${threadIndex}`,
          pinnedAt:
            hostIndex >= 10 && threadIndex === 0
              ? DateTime.makeUnsafe(`2026-01-01T00:${String(hostIndex).padStart(2, "0")}:00.000Z`)
              : null,
          settledOverride: "active",
          settledAt: null,
        }),
      ),
    ),
  );
  const pendingTasks: Parameters<typeof useThreadList>[0]["pendingTasks"] = [];
  const searchMatches = new Map<string, unknown>();
  const queuedThreadKeys = new Set<string>();
  const now = "2026-01-02T00:00:00.000Z";

  interface Seen {
    readonly list: ReturnType<typeof useThreadList>;
    readonly snoozePresets: ReturnType<typeof useThreadListSnoozePresets>["presetsByEnvironment"];
    readonly providerResolver: ReturnType<typeof useThreadRowProviderInstanceResolver>;
    readonly firstProvider: ReturnType<ReturnType<typeof useThreadRowProviderInstanceResolver>>;
  }
  const seen: Seen[] = [];

  function Probe(props: { workingShelfEnabled: boolean }) {
    const envs = useAtomValue(environmentsAtom);
    const { presetsByEnvironment: snoozePresets } = useThreadListSnoozePresets(
      envs.snoozePresetsByEnvironmentId,
      now,
    );
    const providerResolver = useThreadRowProviderInstanceResolver(envs.providersByEnvironmentId);
    const firstProvider = providerResolver(threads[0]!);
    const list = useThreadList({
      threads,
      pendingTasks,
      environmentId: null,
      projectRefs: null,
      searchQuery: "",
      searchMatches,
      settlementEnvironmentIds: envs.settlementEnvironmentIds,
      snoozeEnvironmentIds: envs.snoozeEnvironmentIds,
      pinReorderEnvironmentIds: envs.pinReorderEnvironmentIds,
      activeReorderEnvironmentIds: envs.activeReorderEnvironmentIds,
      queuedThreadKeys,
      settledLimit: 10,
      now,
      pendingOrder: null,
      shelfPreferencesLoaded: true,
      workingShelfEnabled: props.workingShelfEnabled,
      workingShelfExpanded: false,
      snoozedShelfExpanded: false,
      settledShelfExpanded: false,
      selectedThreadKey: null,
    });
    useLayoutEffect(() => {
      seen.push({ list, snoozePresets, providerResolver, firstProvider });
    });
    return null;
  }

  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe workingShelfEnabled={true} />
      </RegistryContext>,
    ),
  );
  const initial = seen.at(-1)!;
  expect(initial.firstProvider?.displayName).toBe("Codex 1");

  const pinnedRow = (items: Seen["list"]["items"], hostId: EnvironmentId, threadId: string) =>
    items.find(
      (item) =>
        item.type === "list-thread" &&
        item.item.thread.environmentId === hostId &&
        item.item.thread.id === threadId,
    );

  expect(pinnedRow(initial.list.items, hostIds[10]!, "thread-11-0")).toMatchObject({
    reorderSupported: false,
    canMoveUp: false,
    canMoveDown: false,
  });

  // First 10 hosts have no pinned rows: becoming ready keeps layout, items, presets, and provider resolver identical.
  for (let index = 0; index < 10; index += 1) {
    await act(async () => registry.set(connectedAtom, hostIds.slice(0, index + 1)));
    const current = seen.at(-1)!;
    expect(current.list.layout).toBe(initial.list.layout);
    expect(current.list.items).toBe(initial.list.items);
    expect(current.list.olderSettledShelf.unloadedCount).toBe(
      initial.list.olderSettledShelf.unloadedCount,
    );
    expect(current.snoozePresets).toBe(initial.snoozePresets);
    expect(current.providerResolver).toBe(initial.providerResolver);
    expect(current.firstProvider).toBe(initial.firstProvider);
  }

  // Hosts 11 and 12 hold the two pinned rows: layout still stays stable while reorderSupported and move availability update.
  for (let index = 10; index < 12; index += 1) {
    await act(async () => registry.set(connectedAtom, hostIds.slice(0, index + 1)));
    const current = seen.at(-1)!;
    expect(current.list.layout).toBe(initial.list.layout);
    expect(current.snoozePresets).toBe(initial.snoozePresets);
    expect(current.providerResolver).toBe(initial.providerResolver);
  }
  const allReady = seen.at(-1)!;
  expect(allReady.list.items).not.toBe(initial.list.items);
  expect(pinnedRow(allReady.list.items, hostIds[10]!, "thread-11-0")).toMatchObject({
    reorderSupported: true,
    canMoveUp: false,
    canMoveDown: true,
  });
  expect(pinnedRow(allReady.list.items, hostIds[11]!, "thread-12-0")).toMatchObject({
    reorderSupported: true,
    canMoveUp: true,
    canMoveDown: false,
  });
  expect(pinnedRow(allReady.list.items, hostIds[0]!, "thread-1-0")).toMatchObject({
    reorderSupported: false,
  });

  // With the working shelf off, active rows can reorder: disconnecting a host keeps layout stable and updates items.
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe workingShelfEnabled={false} />
      </RegistryContext>,
    ),
  );
  const activeReorderBefore = seen.at(-1)!;
  expect(pinnedRow(activeReorderBefore.list.items, hostIds[0]!, "thread-1-0")).toMatchObject({
    reorderSupported: true,
  });
  await act(async () => registry.set(connectedAtom, hostIds.slice(1)));
  const activeReorderAfter = seen.at(-1)!;
  expect(activeReorderAfter.list.layout).toBe(activeReorderBefore.list.layout);
  expect(activeReorderAfter.list.items).not.toBe(activeReorderBefore.list.items);
  expect(pinnedRow(activeReorderAfter.list.items, hostIds[0]!, "thread-1-0")).toMatchObject({
    reorderSupported: false,
    canMoveUp: false,
    canMoveDown: false,
  });
  expect(pinnedRow(activeReorderAfter.list.items, hostIds[1]!, "thread-2-0")).toMatchObject({
    reorderSupported: true,
  });

  // Real provider and snooze preset changes propagate immediately.
  const updatedConfigs = new Map(registry.get(configsAtom));
  updatedConfigs.set(
    hostIds[0]!,
    makeServerConfig(1, { displayName: "Renamed", snoozeMinutes: 90 }),
  );
  await act(async () => registry.set(configsAtom, updatedConfigs));
  const afterConfigChange = seen.at(-1)!;
  expect(afterConfigChange.providerResolver).not.toBe(initial.providerResolver);
  expect(afterConfigChange.firstProvider?.displayName).toBe("Renamed");
  expect(afterConfigChange.snoozePresets).not.toBe(initial.snoozePresets);
});

it("computes per-row reorderSupported accurately across single pinned, active, settled, snoozed, filtered, search, offline, and unusual IDs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const shelfAtom = Atom.make<ReadonlyMap<EnvironmentId, OlderSettledShelfEnvironment>>(new Map());
  vi.mocked(olderSettledThreads.shelfAtom).mockReturnValue(shelfAtom);
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };

  const onlineEnvId = EnvironmentId.make('env:alpha,beta\n["1"]');
  const offlineEnvId = EnvironmentId.make('env:gamma:delta\n["2"]');
  const allEnvIds = new Set([onlineEnvId, offlineEnvId]);
  const onlineOnly = new Set([onlineEnvId]);
  const now = "2026-01-02T00:00:00.000Z";

  const threads = [
    presentThreadShell(
      onlineEnvId,
      makeRawThreadShell({
        id: ThreadId.make("single-pinned"),
        title: "Match Single Pinned",
        pinnedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
        settledOverride: "active",
        settledAt: null,
      }),
    ),
    presentThreadShell(
      onlineEnvId,
      makeRawThreadShell({
        id: ThreadId.make("online-active"),
        title: "Match Online Active",
        settledOverride: "active",
        settledAt: null,
      }),
    ),
    presentThreadShell(
      onlineEnvId,
      makeRawThreadShell({
        id: ThreadId.make("online-settled"),
        title: "Match Online Settled",
        settledOverride: "settled",
        settledAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      }),
    ),
    presentThreadShell(
      onlineEnvId,
      makeRawThreadShell({
        id: ThreadId.make("online-snoozed"),
        title: "Match Online Snoozed",
        settledOverride: "active",
        settledAt: null,
        snoozedUntil: DateTime.makeUnsafe("2026-01-02T02:00:00.000Z"),
      }),
    ),
    presentThreadShell(
      offlineEnvId,
      makeRawThreadShell({
        id: ThreadId.make("offline-active"),
        title: "Match Offline Active",
        settledOverride: "active",
        settledAt: null,
      }),
    ),
  ];

  const pendingTasks: Parameters<typeof useThreadList>[0]["pendingTasks"] = [];
  const searchMatches = new Map<string, unknown>();
  const queuedThreadKeys = new Set<string>();
  let latest: ReturnType<typeof useThreadList> | undefined;
  function Probe(props: {
    readonly workingShelfEnabled: boolean;
    readonly environmentId: EnvironmentId | null;
    readonly searchQuery: string;
    readonly pinReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
    readonly activeReorderEnvironmentIds: ReadonlySet<EnvironmentId>;
  }) {
    const result = useThreadList({
      threads,
      pendingTasks,
      environmentId: props.environmentId,
      projectRefs: null,
      searchQuery: props.searchQuery,
      searchMatches,
      settlementEnvironmentIds: allEnvIds,
      snoozeEnvironmentIds: allEnvIds,
      pinReorderEnvironmentIds: props.pinReorderEnvironmentIds,
      activeReorderEnvironmentIds: props.activeReorderEnvironmentIds,
      queuedThreadKeys,
      settledLimit: 10,
      now,
      pendingOrder: null,
      shelfPreferencesLoaded: true,
      workingShelfEnabled: props.workingShelfEnabled,
      workingShelfExpanded: false,
      snoozedShelfExpanded: true,
      settledShelfExpanded: true,
      selectedThreadKey: null,
    });
    useLayoutEffect(() => {
      latest = result;
    });
    return null;
  }

  const reorderFlags = () =>
    Object.fromEntries(
      latest!.items
        .filter((entry) => entry.type === "list-thread")
        .map((entry) => [entry.item.thread.id, entry.reorderSupported]),
    );

  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };

  // Working shelf on: only the single online pinned row supports reorder (even though canMoveUp/Down are false).
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={true}
          environmentId={null}
          searchQuery=""
          pinReorderEnvironmentIds={onlineOnly}
          activeReorderEnvironmentIds={onlineOnly}
        />
      </RegistryContext>,
    ),
  );
  expect(reorderFlags()).toEqual({
    "single-pinned": true,
    "online-active": false,
    "online-settled": false,
    "online-snoozed": false,
    "offline-active": false,
  });

  // Working shelf off: online pinned, active, and settled rows support reorder; snoozed and offline rows do not.
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={false}
          environmentId={null}
          searchQuery=""
          pinReorderEnvironmentIds={onlineOnly}
          activeReorderEnvironmentIds={onlineOnly}
        />
      </RegistryContext>,
    ),
  );
  expect(reorderFlags()).toEqual({
    "single-pinned": true,
    "online-active": true,
    "online-settled": true,
    "online-snoozed": false,
    "offline-active": false,
  });

  // Filtered to offline host with working shelf on: online single-pin reconnect does not rebuild items.
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={true}
          environmentId={offlineEnvId}
          searchQuery=""
          pinReorderEnvironmentIds={new Set()}
          activeReorderEnvironmentIds={new Set()}
        />
      </RegistryContext>,
    ),
  );
  const filteredBefore = latest!.items;
  expect(reorderFlags()).toEqual({ "offline-active": false });
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={true}
          environmentId={offlineEnvId}
          searchQuery=""
          pinReorderEnvironmentIds={onlineOnly}
          activeReorderEnvironmentIds={onlineOnly}
        />
      </RegistryContext>,
    ),
  );
  expect(latest!.items).toBe(filteredBefore);

  // Filtered to offline host with working shelf off: item equality still holds when the online host reconnects.
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={false}
          environmentId={offlineEnvId}
          searchQuery=""
          pinReorderEnvironmentIds={new Set()}
          activeReorderEnvironmentIds={new Set()}
        />
      </RegistryContext>,
    ),
  );
  const filteredActiveBefore = latest!.items;
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={false}
          environmentId={offlineEnvId}
          searchQuery=""
          pinReorderEnvironmentIds={onlineOnly}
          activeReorderEnvironmentIds={onlineOnly}
        />
      </RegistryContext>,
    ),
  );
  expect(threadListRowsAreEqual(filteredActiveBefore[0]!, latest!.items[0]!)).toBe(true);

  // Search results preserve exact per-row reorderSupported rights.
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <Probe
          workingShelfEnabled={false}
          environmentId={null}
          searchQuery="Match"
          pinReorderEnvironmentIds={onlineOnly}
          activeReorderEnvironmentIds={onlineOnly}
        />
      </RegistryContext>,
    ),
  );
  expect(reorderFlags()).toEqual({
    "single-pinned": true,
    "online-active": true,
    "online-settled": true,
    "online-snoozed": false,
    "offline-active": false,
  });
});

it("anchors a scrolled thread list only when new active chats are inserted", () => {
  const env = EnvironmentId.make("environment-1");
  const row = (id: string, variant: "card" | "slim" = "card", pinned = false) => ({
    thread: presentThreadShell(env, makeRawThreadShell({ id: ThreadId.make(id), title: id })),
    variant,
    snoozed: false,
    pinned,
    wokeAt: null,
    isLast: false,
  });
  const list = (ids: ReadonlyArray<ReturnType<typeof row>>) =>
    buildThreadListRowItems({
      items: ids,
      pendingTasks: [],
      settledCount: 1,
      settledShelfExpanded: true,
      settledShelfHeaderIndex: ids.length - 1,
    });
  const [pinned, a1, a2, settled] = [
    row("p1", "card", true),
    row("a1"),
    row("a2"),
    row("s1", "slim"),
  ];
  const base = list([pinned, a1, a2, settled]);

  expect(isSimpleActiveInsertion(base, list([pinned, row("n1"), row("n2"), a1, a2, settled]))).toBe(
    true,
  );
  // A removal, a new pin or a moved row changes rows the reader sees, so the list does not anchor.
  expect(isSimpleActiveInsertion(base, list([pinned, row("n1"), a2, settled]))).toBe(false);
  expect(
    isSimpleActiveInsertion(base, list([pinned, row("p2", "card", true), a1, a2, settled])),
  ).toBe(false);
  expect(isSimpleActiveInsertion(base, list([pinned, row("n1"), a2, a1, settled]))).toBe(false);
});

it("anchors a scrolled group screen on steady items across data changes and refuses moved rows and user folds", async () => {
  const env = EnvironmentId.make("environment-1");
  const FARM: ThreadGroup = { id: "farm", name: "Farm" };
  const BARN: ThreadGroup = { id: "barn", name: "Barn", parentGroupId: "farm" };
  const NOW = "2026-12-20T12:00:00.000Z";
  const shell = (
    id: string,
    group: ThreadGroup | null,
    extra: Partial<EnvironmentThreadShell> = {},
  ): EnvironmentThreadShell =>
    makeThreadShellFixture({
      environmentId: env,
      id: ThreadId.make(id),
      title: id,
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      group,
      createdAt: NOW,
      updatedAt: NOW,
      lastVisitedAt: NOW,
      ...extra,
    });
  const working: Partial<EnvironmentThreadShell> = {
    runtime: {
      status: "running",
      activeRunId: RunId.make("run-1"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: null,
      lastError: null,
      updatedAt: NOW,
    },
    latestRun: {
      runId: RunId.make("run-1"),
      status: "running",
      requestedAt: NOW,
      startedAt: NOW,
      completedAt: null,
      assistantMessageId: null,
    },
  };
  const done: Partial<EnvironmentThreadShell> = {
    lastVisitedAt: "2026-12-20T11:00:00.000Z",
    latestRun: {
      runId: RunId.make("run-1"),
      status: "completed",
      requestedAt: "2026-12-20T11:30:00.000Z",
      startedAt: "2026-12-20T11:30:00.000Z",
      completedAt: "2026-12-20T11:45:00.000Z",
      assistantMessageId: null,
    },
  };
  const buildCards = (
    threads: ReadonlyArray<EnvironmentThreadShell>,
    options: {
      collapsed?: ReadonlyArray<string>;
      expandedQuiet?: ReadonlyArray<string>;
      tasks?: ReadonlyArray<EnvironmentThreadShell>;
      expandedTasks?: ReadonlyArray<string>;
    } = {},
  ) => {
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      workingShelfExpanded: true,
      snoozedShelfExpanded: false,
      settledShelfExpanded: false,
    });
    const rows = buildThreadListRowItems({
      items: layout.items,
      pendingTasks: [],
      snoozeLabelNow: NOW,
      snoozeEnvironmentIds: new Set(),
      delegatedTasksByParentKey: resolveDelegatedTasksByParent([
        ...threads,
        ...(options.tasks ?? []),
      ]),
      expandedDelegatedTaskKeys: new Set(options.expandedTasks),
      ...(layout.groupHeadings ? { groupHeadings: layout.groupHeadings } : {}),
    });
    const rollup = rollUpThreadGroups({
      threads,
      open: layout.workspaceSections,
      snoozed: layout.parkedThreads.snoozed,
      settled: layout.parkedThreads.settled,
      coordination: layout.coordinationByThreadKey,
      openQuestionPaths: [],
      pendingSyncKeys: new Set(),
      staleEnvironmentIds: new Set(),
    });
    return groupScreenItems({
      rows,
      content: threadGroupContent(rollup, threads[0]?.group ? "farm" : null),
      stateByThreadKey: rollup.stateByThreadKey,
      collapsedGroupIds: new Set(options.collapsed ?? []),
      expandedQuietCardIds: new Set(options.expandedQuiet ?? []),
    });
  };

  const baseThreads = [
    shell("f-done", FARM, done),
    shell("f-q1", FARM),
    shell("b-work", BARN, working),
    shell("b-done", BARN, done),
  ];
  const base = buildCards(baseThreads);
  const findItem = (items: typeof base, key: string) => {
    const found = items.find((item) => item.key === key);
    if (!found) throw new Error(`missing item ${key}`);
    return found;
  };
  const barnWorkKey = "list-thread:environment-1:b-work";
  const barnHeaderKey = "group-card-header:barn";

  // In No group a recent finish can move within Done after the working shelf releases it.
  const doneRow = (id: string) =>
    findItem(buildCards([shell(id, null, done)]), `list-thread:environment-1:${id}`);
  const a = doneRow("a");
  const b = doneRow("b");
  const c = doneRow("c");
  const finish = doneRow("finish");
  const other = doneRow("other");
  const below = doneRow("below");
  type Rows = ReadonlyArray<typeof finish>;
  const checkAnchor = (
    before: Rows,
    after: Rows,
    visible: Rows,
    steady: Rows,
    expected: typeof finish,
  ) => {
    const allowed = (row: typeof finish) => shouldRestoreScrollAnchorItem(before, after, row);
    // The list tries visible keys in their previous order and stops at the first match.
    expect(visible.find(allowed)?.key).toBe(expected.key);
    expect(after.filter(allowed).map((row) => row.key)).toEqual(steady.map((row) => row.key));
  };
  const before = [a, b, c, finish, below];
  const after = [finish, a, b, c, below];
  const steady = [a, b, c, below];
  checkAnchor(before, after, [b, c], steady, b);
  checkAnchor(before, after, [finish, below], steady, below);
  checkAnchor(before, after, [c, finish, below], steady, c);
  checkAnchor(after, before, [finish, a, b], steady, a);
  checkAnchor(
    [a, b, c, finish, other, below],
    [other, finish, a, b, c, below],
    [finish, other, below],
    steady,
    below,
  );
  checkAnchor([a, finish], [finish, a], [a, finish], [a], a);
  checkAnchor(before, [b, c, finish, below], [finish, below], [b, c, finish, below], finish);
  checkAnchor(before, [doneRow("new"), ...before], [finish, below], before, finish);

  const parent = shell("finish", null, done);
  const task = (
    id: string,
    parentThreadId: ThreadId,
    extra: Partial<EnvironmentThreadShell> = {},
  ) =>
    shell(id, null, {
      ...extra,
      lineage: { parentThreadId, rootThreadId: parent.id, relationshipToParent: "subagent" },
    });
  const child = task("child", parent.id);
  const leadRows = (state: Partial<EnvironmentThreadShell>) =>
    buildCards([shell("finish", null, { hierarchyRole: "owner", ...state })], {
      tasks: [child, task("nested", child.id)],
      expandedTasks: ["environment-1:finish", "environment-1:child"],
    }).filter(
      (item) => item.type === "group-card-thread" || item.type === "group-card-delegated-task",
    );
  const quietLead = leadRows({});
  const busyLead = leadRows(working);
  expect(quietLead.map((row) => row.part)).toEqual(["lead", "lead", "lead"]);
  checkAnchor(quietLead, busyLead, busyLead, busyLead, busyLead[0]!);
  checkAnchor(busyLead, leadRows(done), busyLead.slice(1), busyLead, busyLead[1]!);
  const withTasks = (expandedTasks: string[]) =>
    buildCards([parent], { tasks: [child, task("nested", child.id)], expandedTasks }).filter(
      (item) => item.type === "group-card-thread" || item.type === "group-card-delegated-task",
    );
  const expanded = withTasks(["environment-1:finish", "environment-1:child"]);
  expect(expanded.map((item) => item.key)).toEqual([
    finish.key,
    "list-delegated-task:environment-1:child",
    "list-delegated-task:environment-1:nested",
  ]);
  const oldRows = [a, b, c, ...expanded, below];
  const newRows = [...expanded, a, b, c, below];
  checkAnchor(oldRows, newRows, [...expanded, below], steady, below);
  checkAnchor(oldRows, newRows, [c, ...expanded, below], steady, c);
  checkAnchor(oldRows, newRows, [...expanded.slice(1), below], steady, below);
  checkAnchor(
    oldRows,
    [a, c, ...expanded, below],
    expanded.slice(1),
    [a, c, ...expanded, below],
    expanded[1]!,
  );

  // A task is an anchor only while it keeps its order, its sort rank and its steady parent row.
  const taskList = (tasks: ReadonlyArray<EnvironmentThreadShell>, owner = parent) =>
    buildCards([owner, shell("other", null, done)], {
      tasks,
      expandedTasks: ["finish", "other", "t1", "t2"].map((id) => `environment-1:${id}`),
    }).filter(
      (item) => item.type === "group-card-thread" || item.type === "group-card-delegated-task",
    );
  const idOf = (row: typeof finish) => row.key.slice(row.key.lastIndexOf(":") + 1);
  const checkTasks = (
    old: ReadonlyArray<EnvironmentThreadShell>,
    next: ReadonlyArray<EnvironmentThreadShell>,
    order: string,
    visible: string,
    steadyIds: string,
  ) => {
    const oldRows = taskList(old);
    const nextRows = taskList(next);
    expect(nextRows.map(idOf).join(" ")).toBe(order);
    const pick = (ids: string) =>
      ids.split(" ").map((id) => nextRows.find((row) => idOf(row) === id)!);
    const steadyRows = pick(steadyIds);
    const first = pick(visible).find((row) => steadyRows.includes(row))!;
    checkAnchor(oldRows, nextRows, pick(visible), steadyRows, first);
  };
  const otherId = ThreadId.make("other");
  const run = (id: string, parentId = parent.id) => task(id, parentId, working);
  const ended = (id: string, parentId = parent.id) => task(id, parentId, done);
  const t1 = run("t1");
  const t2 = run("t2");
  const t3 = run("t3");
  // The first of two running tasks ends. Then the next visible row is a task or a thread.
  checkTasks([t1, t2], [ended("t1"), t2], "finish t2 t1 other", "t1 t2", "finish t2 other");
  checkTasks([t1, t2], [ended("t1"), t2], "finish t2 t1 other", "t1 other", "finish t2 other");
  // A task that starts to wait keeps its rank and its place.
  checkTasks(
    [t1, t2],
    [{ ...t1, blockedOnThreadWait: true }, t2],
    "finish t1 t2 other",
    "t1 t2",
    "finish t1 t2 other",
  );
  // The pin of the parent row changes. Its tasks are no anchors, although no row moves.
  const unpinned = taskList([t1, t2]);
  checkAnchor(
    taskList([t1, t2], { ...parent, pinnedAt: NOW }),
    unpinned,
    unpinned,
    unpinned.slice(-1),
    unpinned.at(-1)!,
  );
  // New activity moves a task to the top and leaves its rank.
  checkTasks(
    [t1, t2, t3],
    [t1, t2, { ...t3, updatedAt: "2026-12-20T12:01:00.000Z" }],
    "finish t3 t1 t2 other",
    "t3 t1",
    "finish t1 t2 other",
  );
  // A task moves from one steady thread to another.
  checkTasks([t1, t2], [run("t1", otherId), t2], "finish t2 other t1", "t1 t2", "finish t2 other");
  // A new task on top leaves every old row steady.
  checkTasks([t2, t3], [t1, t2, t3], "finish t1 t2 t3 other", "t2 t3", "finish t2 t3 other");
  // The second level: a nested task ends, its parent task ends, and it moves up one level.
  const n1 = run("n1", t1.id);
  const n2 = run("n2", t1.id);
  checkTasks(
    [t1, t2, n1, n2],
    [t1, t2, ended("n1", t1.id), n2],
    "finish t1 n2 n1 t2 other",
    "n1 n2",
    "finish t1 n2 t2 other",
  );
  checkTasks(
    [t1, t2, n1, n2],
    [ended("t1"), t2, n1, n2],
    "finish t2 t1 n1 n2 other",
    "n1 n2 t2",
    "finish t2 other",
  );
  checkTasks(
    [t1, t2, n1, n2],
    [t1, t2, run("n1"), n2],
    "finish n1 t1 n2 t2 other",
    "n1 n2",
    "finish t1 n2 t2 other",
  );

  // A tap still takes precedence over a simultaneous move, at either task level.
  for (const folded of [withTasks([]), withTasks(["environment-1:finish"])]) {
    const foldedRows = [a, b, c, ...folded, below];
    expect(shouldRestoreScrollAnchorItem(foldedRows, newRows, below)).toBe(false);
    expect(shouldRestoreScrollAnchorItem(newRows, foldedRows, below)).toBe(false);
  }

  // 1. New thread arrives in upper card (with a new Working part heading): lower visible row anchors.
  const withNewWork = buildCards([shell("f-work", FARM, working), ...baseThreads]);
  expect(shouldRestoreScrollAnchorItem(base, withNewWork, findItem(withNewWork, barnWorkKey))).toBe(
    true,
  );
  expect(
    shouldRestoreScrollAnchorItem(base, withNewWork, findItem(withNewWork, barnHeaderKey)),
  ).toBe(true);
  expect(
    shouldRestoreScrollAnchorItem(
      base,
      withNewWork,
      findItem(withNewWork, "list-thread:environment-1:f-work"),
    ),
  ).toBe(false);

  // 2. Quiet line arrives or leaves with a thread above the reader: lower steady row still anchors.
  const noQuiet = buildCards([
    shell("f-done", FARM, done),
    shell("b-work", BARN, working),
    shell("b-done", BARN, done),
  ]);
  expect(shouldRestoreScrollAnchorItem(noQuiet, base, findItem(base, barnWorkKey))).toBe(true);
  expect(shouldRestoreScrollAnchorItem(base, noQuiet, findItem(noQuiet, barnWorkKey))).toBe(true);

  // 3. Thread leaves above the reader (along with its Done heading): lower steady row anchors.
  const upperLeft = buildCards([
    shell("f-q1", FARM),
    shell("b-work", BARN, working),
    shell("b-done", BARN, done),
  ]);
  expect(shouldRestoreScrollAnchorItem(base, upperLeft, findItem(upperLeft, barnWorkKey))).toBe(
    true,
  );

  // 4. Thread changes its part: moved thread is refused as anchor, steady visible item is accepted.
  const barnWorkFinished = buildCards([
    shell("f-done", FARM, done),
    shell("f-q1", FARM),
    shell("b-work", BARN, done),
    shell("b-done", BARN, done),
  ]);
  expect(
    shouldRestoreScrollAnchorItem(base, barnWorkFinished, findItem(barnWorkFinished, barnWorkKey)),
  ).toBe(false);
  expect(
    shouldRestoreScrollAnchorItem(
      base,
      barnWorkFinished,
      findItem(barnWorkFinished, "list-thread:environment-1:b-done"),
    ),
  ).toBe(true);

  // 5. Thread moves to another card: moved thread is refused, steady item in target card is accepted.
  const movedCard = buildCards([
    shell("f-done", BARN, done),
    shell("f-q1", FARM),
    shell("b-work", BARN, working),
    shell("b-done", BARN, done),
  ]);
  expect(
    shouldRestoreScrollAnchorItem(
      base,
      movedCard,
      findItem(movedCard, "list-thread:environment-1:f-done"),
    ),
  ).toBe(false);
  expect(shouldRestoreScrollAnchorItem(base, movedCard, findItem(movedCard, barnWorkKey))).toBe(
    true,
  );

  // 6. User folds or unfolds a sub-group card or quiet line: refuses every item so tapped line stays put.
  const foldedBarn = buildCards(baseThreads, { collapsed: ["barn"] });
  expect(shouldRestoreScrollAnchorItem(base, foldedBarn, findItem(foldedBarn, barnHeaderKey))).toBe(
    false,
  );
  expect(shouldRestoreScrollAnchorItem(foldedBarn, base, findItem(base, barnHeaderKey))).toBe(
    false,
  );
  const quietOpen = buildCards(baseThreads, { expandedQuiet: [""] });
  expect(shouldRestoreScrollAnchorItem(base, quietOpen, findItem(quietOpen, barnWorkKey))).toBe(
    false,
  );
  expect(shouldRestoreScrollAnchorItem(quietOpen, base, findItem(base, barnWorkKey))).toBe(false);

  // 7. Hook evaluates per-item during child layout effects so refusing a moved candidate still lets
  // LegendList pick the next steady visible item, and a fold refuses every visible item.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  using _globals = { [Symbol.dispose]: () => vi.unstubAllGlobals() };
  const container = document.createElement("div");
  const root = createRoot(container);
  const decisions: Array<{ readonly moved: boolean; readonly steady: boolean }> = [];
  function FakeLegendList({
    items,
    shouldRestorePosition,
  }: {
    readonly items: ReadonlyArray<(typeof base)[number]>;
    readonly shouldRestorePosition: (
      item: (typeof base)[number],
      index: number,
      data: ReadonlyArray<(typeof base)[number]>,
    ) => boolean;
  }) {
    useLayoutEffect(() => {
      if (items === barnWorkFinished) {
        // Calling moved item first (false) must NOT cache false for the steady item checked next.
        decisions.push({
          moved: shouldRestorePosition(findItem(items, barnWorkKey), 0, items),
          steady: shouldRestorePosition(
            findItem(items, "list-thread:environment-1:b-done"),
            1,
            items,
          ),
        });
      } else if (items === foldedBarn) {
        decisions.push({
          moved: shouldRestorePosition(findItem(items, barnHeaderKey), 0, items),
          steady: shouldRestorePosition(findItem(items, "group-card-quiet:"), 1, items),
        });
      }
    }, [items, shouldRestorePosition]);
    return null;
  }
  function Probe({ items }: { readonly items: ReadonlyArray<(typeof base)[number]> }) {
    const { bindContainer, maintainVisibleContentPosition } = useThreadListScrollAnchor(
      items,
      true,
      null,
      "group:farm",
      () => ({ isAtStart: false, scroll: 320 }),
    );
    return (
      <div ref={bindContainer}>
        <FakeLegendList
          items={items}
          shouldRestorePosition={maintainVisibleContentPosition.shouldRestorePosition}
        />
      </div>
    );
  }
  await act(async () => root.render(<Probe items={base} />));
  await act(async () => root.render(<Probe items={barnWorkFinished} />));
  await act(async () => root.render(<Probe items={base} />));
  await act(async () => root.render(<Probe items={foldedBarn} />));
  expect(decisions).toEqual([
    { moved: false, steady: true },
    { moved: false, steady: false },
  ]);
  await act(async () => root.unmount());
});
