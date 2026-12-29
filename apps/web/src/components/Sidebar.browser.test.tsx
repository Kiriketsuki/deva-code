import appCss from "../index.css?inline";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { EnvironmentServerConfig } from "@deva/client-runtime/connection";
import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@deva/client-runtime/environment";
import * as ThreadUndo from "@deva/client-runtime/state/thread-undo";
import * as shelfHooks from "../state/olderSettledShelf";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  CoordinatorDecisionId,
  CoordinatorNeedsYouId,
  CoordinatorWaitId,
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  IsoDateTime,
  IssueTrackerKind,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  RunId,
  ThreadId,
  type CoordinatorQueueSnapshot,
  type ScopedThreadRef,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { isMacPlatform } from "@deva/shared/keybindings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { createFixtureSnapshot, createPanelTestHarness } from "../../test/coordinatorQueuesHarness";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { openCommandPalette } from "../commandPaletteBus";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { I18nProvider } from "../i18n/I18nProvider";
import {
  readEnvironmentServerConfigLoaded,
  readEnvironmentThreadGroupsEnabled,
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import { environmentCatalog } from "../connection/catalog";
import { projectFaviconUrlAtom } from "../state/assets";
import { CoordinatorQueuesRuntimeContext } from "../state/coordinatorQueues";
import { useConnectedEnvironmentIds, useEnvironmentIdentities } from "../state/environments";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useThreadRunningTerminalIds } from "../state/terminalSessions";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "./Sidebar.logic";
import { SortableThreadRow } from "./sidebar/SidebarThreadRow";
import { SharedTooltipProvider } from "./ui/shared-tooltip";
import { SidebarProvider } from "./ui/sidebar";

vi.mock(import("../state/olderSettledShelf"), async (original) => {
  const actual = await original();
  return { ...actual, useOlderSettledShelf: vi.fn(actual.useOlderSettledShelf) };
});
vi.mock("../state/assets", { spy: true });
vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarThreadRow", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@deva/shared/keybindings");
  // The desktop defaults: holding Mod alone already matches a thread jump.
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
    { key: "mod+2", command: "thread.jump.2" },
    { key: "mod+shift+[", command: "thread.previous" },
  ]);
  return { ...(await original()), primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("sidebar header new thread", () => {
  it.each([
    { mode: "normal", count: 2, shift: false, picker: true },
    { mode: "boring", count: 1, shift: false, picker: false },
  ] as const)("$mode sidebar, $count projects, shift=$shift: picker=$picker", async (scenario) => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: scenario.mode === "boring",
    });
    const projects = [project("active"), project("idle")].slice(0, scenario.count);
    const currentProjectRef = {
      environmentId: projects[0]!.environmentId,
      projectId: projects[0]!.id,
    };
    const startThread = vi.fn().mockResolvedValue(null);
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: currentProjectRef,
      defaultProjectFallbackReady: true,
      handleNewThread: startThread,
      routeDraftId: null,
      routeThreadRef: null,
    });
    vi.mocked(openCommandPalette).mockClear();
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "New thread", exact: true }), {
      modifiers: scenario.shift ? ["Shift"] : [],
    });

    if (scenario.picker) {
      expect(openCommandPalette).toHaveBeenCalledExactlyOnceWith({ open: "new-thread-in" });
      expect(startThread).not.toHaveBeenCalled();
    } else {
      expect(openCommandPalette).not.toHaveBeenCalled();
      expect(startThread).toHaveBeenCalledExactlyOnceWith(currentProjectRef);
    }
  });
});

it("hides and restores an environment's threads and drafts from the project picker", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const ui = useUiStateStore.getState();
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => useUiStateStore.setState(ui, true));
  stack.defer(() => useComposerDraftStore.setState(drafts, true));
  useUiStateStore.setState({ sidebarProjectScopeKeys: [], sidebarExcludedEnvironmentIds: [] });
  const local = project("web");
  const remote = { ...project("api"), environmentId: EnvironmentId.make("remote") };
  vi.mocked(useEnvironmentIdentities).mockReturnValue([
    { environmentId: local.environmentId, label: "Laptop" },
    { environmentId: remote.environmentId, label: "Studio" },
  ]);
  vi.mocked(useProjects).mockReturnValue([local, remote]);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    threadShell(local.id, 0),
    { ...threadShell(remote.id, 1), environmentId: remote.environmentId },
  ]);
  stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
  stack.defer(() => vi.mocked(useProjects).mockRestore());
  stack.defer(() => vi.mocked(useQuietThreadShells).mockRestore());
  const draftId = DraftId.make("studio-draft");
  drafts.setProjectDraftThreadId(scopeProjectRef(remote.environmentId, remote.id), draftId, {
    threadId: ThreadId.make("studio-thread"),
  });
  drafts.setPrompt(draftId, "Unsent on Studio");

  await using screen = await render(
    <SidebarProvider>
      <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
    </SidebarProvider>,
  );
  const draft = screen.getByTestId("sidebar-draft-row");
  const remoteThread = screen.getByText("Thread 1").first();
  await expect.element(draft).toBeInTheDocument();
  await expect.element(remoteThread).toBeInTheDocument();
  await screen.getByRole("combobox", { name: "Projects", exact: true }).click();
  await page.getByRole("button", { name: "All environments" }).click();
  await page.getByRole("checkbox", { name: "Studio" }).click();
  await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
  await expect.element(remoteThread).not.toBeInTheDocument();
  await expect.element(draft).not.toBeInTheDocument();
  await page.getByRole("checkbox", { name: "All environments" }).click();
  await expect.element(remoteThread).toBeInTheDocument();
  await expect.element(draft).toBeInTheDocument();
});

// regression: #38623 unsent drafts are listed above threads but mod+1..9 skipped them
describe("sidebar numbered jumps", () => {
  it("numbers the unsent draft at the top before the threads below it", async () => {
    const initial = useComposerDraftStore.getState();
    using stack = new DisposableStack();
    stack.defer(() => useComposerDraftStore.setState(initial, true));
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const web = project("web");
    vi.mocked(useProjects).mockReturnValue([web]);
    const thread = threadShell(web.id, 0);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: null,
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn(),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const draftId = DraftId.make("unsent-draft");
    initial.setProjectDraftThreadId(scopeProjectRef(web.environmentId, web.id), draftId, {
      threadId: ThreadId.make("unsent-draft-thread"),
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    initial.setPrompt(draftId, "Unsent prompt");

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const draftRow = screen.getByTestId("sidebar-draft-row");
    await expect.element(draftRow).toBeInTheDocument();
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.keyboard("{Control>}");
    await expect.element(screen.getByText("Ctrl+1")).toBeVisible();
    await expect.element(draftRow.getByText("Ctrl+1")).toBeVisible();
    await expect.element(screen.getByText("Ctrl+2")).toBeVisible();
    await userEvent.keyboard("{/Control}");

    // Previous thread from the open thread steps up to the draft above it.
    await userEvent.keyboard("{Control>}{Shift>}{BracketLeft}{/Shift}{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}2{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).not.toBe(`/draft/${draftId}`),
    );
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/draft/${draftId}`),
    );
  });
});

function threadShell(projectId: ProjectId, index: number): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: EnvironmentId.make("local"),
    id: ThreadId.make(`thread-${index}`),
    projectId,
    title: `Thread ${index}`,
  });
}

describe("sidebar render isolation", () => {
  // regression: #33100 Cmd+J re-rendered every sidebar row, which took hundreds of ms with many threads
  it("does not re-render thread rows when a quick Mod shortcut opens and focuses the terminal", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const threads = Array.from({ length: 5 }, (_, index) => threadShell(activeProject.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    threads.unshift(threadShell(activeProject.id, 100));
    // A real wall-clock minute tick mid-test re-renders every row and reads as a leak.
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    const terminal = document.createElement("div");
    terminal.dataset.terminalOwner = "drawer";
    const terminalInput = document.createElement("textarea");
    terminal.append(terminalInput);
    document.body.append(terminal);
    stack.defer(() => terminal.remove());
    stack.defer(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, false));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeShortcut = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => useTerminalUiStateStore.getState().setTerminalOpen(routeThreadRef, true));
    await act(() => terminalInput.focus());
    await userEvent.keyboard(`{/${modifier}}`);
    await act(() => terminalInput.blur());
    expect(
      rowRenders() - beforeShortcut,
      "thread rows re-rendered while opening the terminal with a quick Mod shortcut",
    ).toBe(0);

    const jumpLabelsSince = (start: number) =>
      vi
        .mocked(SortableThreadRow)
        .mock.calls.slice(start)
        .map(([props]) => props.jumpLabel)
        .filter((label) => label !== null);
    const beforeHold = rowRenders();
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    expect(jumpLabelsSince(beforeHold), "holding Mod showed no jump hints").toHaveLength(2);
    expect(rowRenders() - beforeHold, "rows without a jump hint re-rendered").toBe(2);
    const beforeRelease = rowRenders();
    await userEvent.keyboard(`{/${modifier}}`);
    expect(rowRenders()).toBeGreaterThan(beforeRelease);
    expect(jumpLabelsSince(beforeRelease)).toEqual([]);
  });

  // regression: #27 review F2, hierarchy cues were rebuilt each render and broke row memoization
  it("keeps hierarchy rows still while holding Mod", async () => {
    const activeProject = project("active");
    const owner = { ...threadShell(activeProject.id, 0), hierarchyRole: "owner" as const };
    const threads = [
      owner,
      ...[1, 2, 3, 4].map((index) => ({
        ...threadShell(activeProject.id, index),
        hierarchyParentThreadId: owner.id,
      })),
    ];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: owner.id,
    };
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 4").first()).toBeInTheDocument();
    const calls = () => vi.mocked(SortableThreadRow).mock.calls;
    expect(
      calls().some(([props]) => props.hierarchyCue !== undefined),
      "fixture rows carry no hierarchy cue",
    ).toBe(true);

    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeHold = calls().length;
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    const rendered = calls().slice(beforeHold);
    await userEvent.keyboard(`{/${modifier}}`);
    expect(
      rendered.filter(([props]) => props.jumpLabel === null),
      "rows without a jump hint re-rendered",
    ).toEqual([]);
  });

  // regression: #27 review F3, a child's request showed as the parent's own Approval status.
  it("shows a child's request as the coordination pill, not as the parent's Approval", async () => {
    const activeProject = project("active");
    const parent: EnvironmentThreadShell = {
      ...threadShell(activeProject.id, 0),
      pendingSubagentRequest: "approval",
    };
    const child = { ...threadShell(activeProject.id, 1), hierarchyParentThreadId: parent.id };
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: child.id,
    };
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([parent, child]);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    const parentKey = scopedThreadKey(scopeThreadRef(parent.environmentId, parent.id));
    const parentRow = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${parentKey}"]`,
    )!;
    expect(parentRow).not.toBeNull();
    const pill = parentRow.querySelector<HTMLElement>('[data-testid="sidebar-coordination-pill"]');
    expect(pill?.dataset.coordinationStatus).toBe("child_needs_attention");
    expect(pill?.getAttribute("aria-label")).toBe("Child needs you");
    expect(parentRow.textContent).not.toContain("Approval");
  });

  it("virtualizes a large projects menu, isolates thread rows, and defers offscreen and flyby favicons", async () => {
    using stack = new DisposableStack();
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());

    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarProjectSortOrder: "manual" });

    const previousScopeKeys = useUiStateStore.getState().sidebarProjectScopeKeys;
    useUiStateStore.getState().setSidebarProjectScopeKeys([]);
    stack.defer(() => useUiStateStore.getState().setSidebarProjectScopeKeys(previousScopeKeys));

    const projects = Array.from({ length: 120 }, (_, index) =>
      project(`project-${String(index).padStart(3, "0")}`),
    );
    const threads = Array.from({ length: 4 }, (_, index) => threadShell(projects[0]!.id, index));
    const routeThreadRef: ScopedThreadRef = {
      environmentId: projects[0]!.environmentId,
      threadId: threads[0]!.id,
    };

    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue(projects);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: projects[0]!.environmentId,
        projectId: projects[0]!.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    vi.mocked(projectFaviconUrlAtom).mockClear();
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-[640px] w-72 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 3").first()).toBeInTheDocument();

    const requestedMenuProjectCwds = () =>
      new Set(
        vi
          .mocked(projectFaviconUrlAtom)
          .mock.calls.map(([target]) => target.cwd)
          .filter((cwd) => cwd !== projects[0]!.workspaceRoot),
      );
    expect(requestedMenuProjectCwds().size).toBe(0);

    const rowRenders = () => vi.mocked(SortableThreadRow).mock.calls.length;
    const beforeOpen = rowRenders();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects", exact: true }));
    const searchInput = page.getByPlaceholder("Search projects...");
    await expect.element(searchInput).toBeVisible();

    await vi.waitFor(() => {
      const items = document.querySelectorAll('[data-slot="combobox-item"]');
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThan(35);
      expect(requestedMenuProjectCwds().size).toBeGreaterThan(0);
    });
    expect(rowRenders() - beforeOpen, "opening Projects menu re-rendered thread rows").toBe(0);

    const mountedOnOpen = document.querySelectorAll('[data-slot="combobox-item"]');
    expect(mountedOnOpen[0]?.getAttribute("aria-setsize")).toBe("122");
    expect(requestedMenuProjectCwds().size).toBeLessThan(mountedOnOpen.length);

    // Highlight an early option via keyboard before manually scrolling far away;
    // aria-activedescendant must keep resolving to that same mounted option.
    const searchInputEl = searchInput.element() as HTMLInputElement;
    await userEvent.keyboard("{ArrowDown}");
    let activeIdBeforeScroll = "";
    await vi.waitFor(() => {
      const activeId = searchInputEl.getAttribute("aria-activedescendant");
      expect(activeId).toBeTruthy();
      const activeOption = document.getElementById(activeId!);
      expect(activeOption?.textContent).toContain("project-000");
      activeIdBeforeScroll = activeId!;
    });

    // Jumping past middle rows settles on the destination without fetching skipped rows.
    const listRoot = document.querySelector<HTMLElement>('[data-slot="combobox-list"]')!;
    const scrollEl = Array.from(listRoot.querySelectorAll<HTMLElement>("*")).find(
      (element) => element.scrollHeight > element.clientHeight,
    )!;
    await act(() => {
      scrollEl.scrollTop = 960;
      scrollEl.dispatchEvent(new Event("scroll"));
      scrollEl.scrollTop = 2560;
      scrollEl.dispatchEvent(new Event("scroll"));
    });

    await vi.waitFor(() => {
      const hasDeepLoaded = Array.from(requestedMenuProjectCwds()).some((cwd) => {
        const match = /^\/projects\/project-(\d+)$/.exec(cwd);
        return match !== null && Number(match[1]) >= 65;
      });
      expect(hasDeepLoaded).toBe(true);
    });
    expect(requestedMenuProjectCwds().has("/projects/project-030")).toBe(false);
    expect(searchInputEl.getAttribute("aria-activedescendant")).toBe(activeIdBeforeScroll);
    const activeOptionAfterScroll = document.getElementById(activeIdBeforeScroll);
    expect(activeOptionAfterScroll).not.toBeNull();
    expect(activeOptionAfterScroll?.textContent).toContain("project-000");
    // Only the active row stays pinned offscreen; neighboring top rows still unmount.
    expect(
      Array.from(document.querySelectorAll('[data-slot="combobox-item"]')).some((item) =>
        item.textContent?.includes("project-002"),
      ),
    ).toBe(false);

    // Search stays isolated from thread rows, commits via Enter, and deep reopen skips row 0..5.
    const beforeSearch = rowRenders();
    await userEvent.type(searchInput, "project-095");
    await expect.element(page.getByText("project-095")).toBeVisible();
    expect(rowRenders() - beforeSearch, "searching projects re-rendered thread rows").toBe(0);
    await userEvent.keyboard("{Enter}");
    await expect.element(searchInput).not.toBeInTheDocument();
    expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
      "local:/projects/project-095",
    ]);

    vi.mocked(projectFaviconUrlAtom).mockClear();
    await userEvent.click(screen.getByRole("combobox", { name: "Projects: project-095" }));
    const reopenedSearch = page.getByPlaceholder("Search projects...");
    await expect.element(page.getByText("project-095")).toBeVisible();
    await vi.waitFor(() => expect(requestedMenuProjectCwds().size).toBeGreaterThan(0));
    expect(requestedMenuProjectCwds().has("/projects/project-002")).toBe(false);

    await userEvent.type(reopenedSearch, "project-001");
    await expect.element(page.getByText("project-001")).toBeVisible();
    await userEvent.clear(reopenedSearch);
    await expect.element(page.getByText("project-095")).toBeVisible();

    await userEvent.keyboard("{ArrowDown}{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() =>
      expect(useUiStateStore.getState().sidebarProjectScopeKeys).toEqual([
        "local:/projects/project-095",
        "local:/projects/project-096",
      ]),
    );
    await expect.element(reopenedSearch).toBeVisible();
  });

  it("only re-renders affected thread rows when switching threads", async () => {
    // Keep visibility subscriptions fixed while counting route-driven renders.
    using _observer = stubGlobal("IntersectionObserver", undefined);
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    const settledThread = threads[1]!;
    const selection = useThreadSelectionStore.getState();
    selection.clearSelection();
    stack.defer(() => selection.clearSelection());
    stack.defer(() => ThreadUndo.invalidate("settle", keys[1]!));

    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReset();
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    vi.mocked(readThreadShell).mockImplementation((ref) =>
      ref.threadId === settledThread.id && settle.mock.calls.length > 0
        ? { ...settledThread, settledOverride: "settled", settledAt: settledThread.createdAt }
        : (threads.find((thread) => thread.id === ref.threadId) ?? null),
    );
    stack.defer(() => {
      vi.mocked(useNowMinute).mockReset();
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
      vi.mocked(readThreadShell).mockReset();
    });

    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      ),
    });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/" }),
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: ["/local/thread-0"] }),
      disableGlobalCatchBoundary: true,
    });
    vi.mocked(useThreadRunningTerminalIds).mockClear();
    await using screen = await render(
      <I18nProvider>
        <RouterProvider router={router} />
      </I18nProvider>,
      {
        // The sidebar needs real route params for each navigation.
        router: false,
      },
    );
    const row = (index: number) =>
      page.elementLocator(screen.container.querySelector(`[data-sidebar-row="${keys[index]}"]`)!);
    const unaffectedRowRenders = () =>
      vi.mocked(useThreadRunningTerminalIds).mock.calls.filter(([ref]) => {
        return ref.threadId === threads[2]!.id || ref.threadId === threads[3]!.id;
      }).length;
    await expect.element(row(0)).toHaveAttribute("aria-current", "page");
    const beforeSwitch = unaffectedRowRenders();
    expect(beforeSwitch).toBeGreaterThan(0);

    await userEvent.click(screen.getByText("Thread 1", { exact: true }));
    await expect.element(row(1)).toHaveAttribute("aria-current", "page");
    expect(unaffectedRowRenders() - beforeSwitch, "unaffected row renders").toBe(0);

    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    await userEvent.click(screen.getByText("Thread 3", { exact: true }), { modifiers: [modifier] });
    expect(useThreadSelectionStore.getState().selectedThreadKeys).toEqual(
      new Set([keys[1], keys[3]]),
    );
    expect(router.state.location.pathname).toBe("/local/thread-1");

    await act(() => selection.clearSelection());
    await userEvent.click(row(1).getByRole("button", { name: "Settle thread", exact: true }));
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      environmentId: settledThread.environmentId,
      input: { threadId: settledThread.id },
    });
    await expect.element(row(2)).toHaveAttribute("aria-current", "page");
  });
});

describe("sidebar settle sweep", () => {
  // regression: #53960 dragging off the Settle button into the chat pane settled every row the cursor's y crossed
  it("settles nothing when the press is released outside the sidebar", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const activeProject = project("active");
    const threads = ["aa", "ba", "ca", "da"].map((activeOrderKey, index) => ({
      ...threadShell(activeProject.id, index),
      activeOrderKey,
    }));
    const keys = threads.map((thread) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
    );
    stack.defer(() => {
      for (const key of keys) ThreadUndo.invalidate("settle", key);
    });
    const settle = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(settle);
    stack.defer(() => {
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
    });

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/" },
    );
    const rowAt = (index: number) =>
      screen.container.querySelector<HTMLElement>(`[data-sidebar-row="${keys[index]}"]`)!;
    await expect.element(page.elementLocator(rowAt(3))).toBeInTheDocument();
    const button = rowAt(0).querySelector<HTMLElement>('button[aria-label="Settle thread"]')!;
    const start = button.getBoundingClientRect();
    const outsideX = rowAt(0).getBoundingClientRect().right + 400;
    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });

    await act(() => {
      button.dispatchEvent(pointer("pointerdown", start.x + 4, start.y + 4, 1));
      document.dispatchEvent(pointer("pointermove", outsideX, start.y + 4, 1));
      const below = rowAt(2).getBoundingClientRect();
      document.dispatchEvent(pointer("pointermove", outsideX, below.y + 10, 1));
      document.dispatchEvent(pointer("pointerup", outsideX, below.y + 10, 0));
    });

    expect(settle).not.toHaveBeenCalled();
  });
});

describe("sidebar thread click", () => {
  // regression: #40715 macOS counts quick clicks on different rows, so the next row got detail 2 and was ignored
  it("opens another thread when the click arrives with a double-click count", async () => {
    const activeProject = project("active");
    const threads = [threadShell(activeProject.id, 0), threadShell(activeProject.id, 1)];
    const routeThreadRef: ScopedThreadRef = {
      environmentId: activeProject.environmentId,
      threadId: threads[0]!.id,
    };
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef: routeThreadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
      { router: "/local/thread-0" },
    );
    const navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

    const openRow = screen.getByText("Thread 0").first().element();
    await act(() => {
      openRow.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }),
      );
    });
    expect(navigate).not.toHaveBeenCalled();

    const row = screen.getByText("Thread 1").first().element();
    await act(() => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 2 }));
    });

    expect(navigate).toHaveBeenCalledWith(
      expect.objectContaining({ params: expect.objectContaining({ threadId: "thread-1" }) }),
    );
  });
});

describe("sidebar settled pagination", () => {
  it("retries a failed page without revealing another one", async () => {
    // Threads below `loaded` are listed; a page past them fails while `failing` is set.
    let loaded = 0;
    let failing = false;
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => {
      const [, setVersion] = useState(0);
      if (!failing) loaded = Math.max(loaded, input.visibleCount);
      return {
        ...originalShelf(input),
        isListed: (thread) => Number(thread.id.split("-")[1]) < loaded,
        failed: input.visibleCount > loaded,
        retry: () => {
          if (input.visibleCount <= loaded) return;
          failing = false;
          setVersion((version) => version + 1);
        },
      };
    });
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const retryButton = screen.getByRole("button", {
      name: "Could not load older threads. Retry",
      exact: true,
    });
    const moreButton = screen.getByRole("button", { name: /^Show \d+ more$/ });

    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);

    failing = true;
    await act(() => (moreButton.element() as HTMLButtonElement).click());
    await expect.element(retryButton).toBeInTheDocument();
    expect(settledRows()).toBe(10);
    await act(() => (retryButton.element() as HTMLButtonElement).click());
    await expect.element(moreButton).toBeInTheDocument();
    expect(settledRows()).toBe(35);
  });

  // regression: #55393 one offline environment's failed page blocked revealing rows other environments already loaded
  it("reveals loaded rows while another environment's page has failed", async () => {
    const originalShelf = vi.mocked(shelfHooks.useOlderSettledShelf).getMockImplementation()!;
    using _shelf = vi.spyOn(shelfHooks, "useOlderSettledShelf").mockImplementation((input) => ({
      ...originalShelf(input),
      isListed: () => true,
      failed: true,
      retry: () => {},
    }));
    const activeProject = project("active");
    const threads = Array.from({ length: 70 }, (_, index) =>
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make(`settled-${String(index).padStart(2, "0")}`),
        title: `Settled thread ${index}`,
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          {
            scratchWorkspaceRoot: null,
            shellThreadFamilies: false,
          } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-row="shelf:settled"]',
    )!;
    if (shelf.getAttribute("aria-expanded") === "false") await act(() => shelf.click());
    const settledRows = () =>
      screen.container.querySelectorAll(
        '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
      ).length;
    const more = () =>
      screen.container.querySelector<HTMLButtonElement>('[data-sidebar-row="settled:more"]')!;
    await expect.poll(() => more()).not.toBeNull();
    expect(settledRows()).toBe(10);

    await act(() => more().click());

    await expect.poll(settledRows).toBe(35);
  });
});

describe("sidebar settled placement", () => {
  // regression: #57384 a settled thread showed in Active while its environment's config was missing
  it("keeps a settled thread in Settled while its environment's config has not loaded", async () => {
    const activeProject = project("active");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
        id: ThreadId.make("settled-thread"),
        title: "Settled thread",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(new Map());
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    const shelf = () =>
      screen.container.querySelector<HTMLElement>('[data-sidebar-row="shelf:settled"]');
    await expect.poll(shelf).not.toBeNull();
    if (shelf()!.getAttribute("aria-expanded") === "false") await act(() => shelf()!.click());

    await expect
      .poll(
        () =>
          screen.container.querySelectorAll(
            '[data-sidebar-parent="shelf:settled"][data-sidebar-row]:not([data-sidebar-row="settled:more"])',
          ).length,
      )
      .toBe(1);
  });
});

async function useDesktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return { [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height) };
}

/** Elements that poke out of the card, which would paint over the card next to it. */
function overflowingParts(card: HTMLElement) {
  const box = card.getBoundingClientRect();
  return [...card.querySelectorAll<HTMLElement>("*")].flatMap((node) => {
    const rect = node.getBoundingClientRect();
    const past = Math.max(
      rect.right - box.right,
      box.left - rect.left,
      rect.bottom - box.bottom,
      box.top - rect.top,
    );
    return rect.width > 0 && rect.height > 0 && past > 0.5
      ? [`${Math.round(past)}px ${node.outerHTML.slice(0, 60)}`]
      : [];
  });
}

describe("sidebar thread card layout", () => {
  const states = ["plain", "long", "linked", "working", "pinned"] as const;
  const RUNNING_TERMINALS = ["term-1"];
  // Heights per thread state, in the order above, including the li's py-0.5.
  it.each([
    { name: "default", layout: {}, heights: [82, 82, 82, 82, 82] },
    // Heights are measured back at the 16px default, so the card must scale with its contents.
    {
      name: "default, 20px interface font",
      layout: {},
      fontSize: 20,
      heights: [82, 82, 82, 82, 82],
    },
    {
      name: "everything on one line",
      layout: {
        top: [
          "projectIcon",
          "projectName",
          "title",
          "branch",
          "terminals",
          "pullRequest",
          "issues",
          "agents",
          "spacer",
          "time",
        ],
        middle: [],
        bottom: [],
        hidden: ["environment"],
      },
      heights: [40, 40, 40, 40, 40],
    },
    {
      name: "fixed height",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "agents"],
        // An older layout that kept only one line still means a fixed height.
        keep: ["bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A kept line with nothing on it still folds.
      name: "fixed height, title on top, empty middle",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
        hidden: ["projectName", "terminals", "issues"],
        keep: ["middle", "bottom"],
      },
      heights: [58, 58, 58, 58, 58],
    },
    {
      name: "fixed height with only the title",
      layout: {
        top: [],
        middle: ["title"],
        bottom: [],
        hidden: [
          "projectIcon",
          "projectName",
          "branch",
          "agents",
          "environment",
          "terminals",
          "subagents",
          "pullRequest",
          "issues",
        ],
        keep: ["middle", "bottom"],
      },
      heights: [64, 64, 64, 64, 64],
    },
    {
      name: "fixed height with only agents under the title",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["spacer", "agents"],
        hidden: ["branch", "terminals", "pullRequest", "issues", "time"],
        keep: ["middle", "bottom"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // The time keeps a sparse card's last line, so that line never folds.
      name: "time on the bottom line",
      layout: {
        top: ["projectIcon", "projectName"],
        middle: ["title"],
        bottom: ["branch", "spacer", "time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // Under Fit, only the long title takes a second line; the hint stays at one line.
      name: "title wrapping onto two lines",
      layout: { middle: ["title:wrap"] },
      heights: [82, 102, 82, 82, 82],
      reserved: [82, 82, 82, 82, 82],
    },
    {
      // Same height reserves the second line on every card.
      name: "title wrapping, same height",
      layout: { middle: ["title:wrap"], keep: ["middle", "bottom"] },
      heights: [102, 102, 102, 102, 102],
    },
    {
      // On the top line hover controls narrow the title, so it reserves both lines to not jump.
      name: "title wrapping on the top line",
      layout: {
        top: ["projectIcon", "title:wrap", "time"],
        middle: [],
        bottom: ["environment:wide", "spacer", "pullRequest", "agents"],
        hidden: ["projectName"],
      },
      heights: [78, 78, 78, 78, 78],
    },
    {
      // With the time hidden, a status still shows, at the end of the top line.
      name: "time hidden",
      layout: {
        top: ["projectIcon", "projectName", "spacer"],
        middle: ["title"],
        bottom: ["branch", "spacer", "terminals", "pullRequest", "issues", "agents"],
        hidden: ["time"],
      },
      heights: [82, 82, 82, 82, 82],
    },
    {
      // A time that ends the top line sits in the status slot, even after agents fold into it.
      name: "title on top, agents folding into its line",
      layout: {
        top: ["projectIcon", "title", "time"],
        middle: [],
        bottom: ["branch", "agents"],
        hidden: ["projectName", "terminals", "pullRequest", "issues", "environment"],
      },
      heights: [40, 58, 58, 58, 58],
    },
    {
      name: "compact forms",
      layout: {
        top: ["projectIcon", "projectName", "branch:compact", "spacer", "time"],
        middle: ["title", "environment:compact"],
        bottom: ["terminals", "pullRequest", "issues", "spacer", "agents"],
      },
      heights: [64, 64, 82, 64, 64],
    },
    {
      name: "empty middle, title on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: [],
        bottom: ["title", "branch", "pullRequest", "issues", "agents"],
      },
      heights: [62, 62, 62, 62, 62],
    },
    // Threads on two machines show the environment; the long thread lives on the second one.
    {
      name: "two environments, wide environment on the bottom line",
      layout: {
        top: ["projectIcon", "projectName", "spacer", "time"],
        middle: ["title"],
        bottom: ["environment:wide", "branch", "spacer", "pullRequest", "issues", "agents"],
      },
      heights: [82, 82, 82, 82, 82],
      environments: 2,
    },
    {
      name: "two environments, wide environment crowding the title's line",
      layout: {
        top: ["projectIcon", "title", "environment:wide", "spacer", "time"],
        middle: [],
        bottom: ["branch", "spacer", "pullRequest", "agents"],
      },
      heights: [40, 58, 58, 58, 58],
      environments: 2,
    },
  ])("$name: every card fits the height it reserves", async (row) => {
    const { layout, heights } = row;
    const environments = "environments" in row ? row.environments : 1;
    const scale = ("fontSize" in row ? row.fontSize : 16) / 16;
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const root = document.documentElement;
    const previousFontSize = root.style.fontSize;
    root.style.fontSize = `${16 * scale}px`;
    stack.defer(() => {
      root.style.fontSize = previousFontSize;
    });
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarRowLayout: layout });
    const shortProject = project("web");
    const longName = "a-project-name-long-enough-to-crowd-any-line-it-is-placed-on";
    const remoteId = EnvironmentId.make("remote");
    const remoteLabel = "Studio Mac mini in the back office";
    const longProject = {
      ...project("long"),
      title: longName,
      ...(environments === 2 && { environmentId: remoteId }),
    };
    const environmentId = shortProject.environmentId;
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId, label: "This Mac" },
      ...(environments === 2 ? [{ environmentId: remoteId, label: remoteLabel }] : []),
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    const thread = (state: (typeof states)[number]) =>
      makeThreadFixture({
        environmentId: state === "long" ? longProject.environmentId : environmentId,
        id: ThreadId.make(`thread-${state}`),
        projectId: state === "long" ? longProject.id : shortProject.id,
        title:
          state === "long"
            ? "A thread title long enough that it can never fit on one sidebar line at all"
            : `Thread ${state}`,
        branch:
          state === "long"
            ? "feature/a-branch-name-long-enough-to-crowd-the-line-it-sits-on-too"
            : state === "plain"
              ? null
              : "fix/login",
        pinnedAt: state === "pinned" ? "2026-01-01T00:00:00.000Z" : null,
        ...(state === "working" && {
          runtime: {
            status: "running" as const,
            activeRunId: null,
            providerInstanceId: ProviderInstanceId.make("codex"),
            providerName: "Codex",
            lastError: null,
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        }),
        ...(state === "linked" && {
          pullRequests: [
            {
              host: "github.com",
              repository: "pingdotgg/t3code",
              number: 4242,
              url: "https://github.com/pingdotgg/t3code/pull/4242",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              snapshot: null,
              stack: null,
            },
          ],
          issues: [
            {
              tracker: IssueTrackerKind.make("linear"),
              host: "linear.app",
              scope: "example",
              key: "ABCDE-1234",
              projectId: shortProject.id,
              url: "https://linear.app/example/issue/ABCDE-1234",
              source: "manual" as const,
              linkedAt: "2026-01-01T00:00:00.000Z",
              displayKey: "ABCDE-1234",
              title: "Login redirect loops",
            },
          ],
        }),
      });
    vi.mocked(useThreadRunningTerminalIds).mockImplementation(({ threadId }) =>
      threadId === ThreadId.make("thread-linked") ? RUNNING_TERMINALS : [],
    );
    stack.defer(() => vi.mocked(useThreadRunningTerminalIds).mockRestore());
    // A server config is what lets rows show linked pull requests and issues.
    const serverConfig = {
      environment: { capabilities: {} },
    } as unknown as EnvironmentServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [environmentId, serverConfig],
        [remoteId, serverConfig],
      ]),
    );
    vi.mocked(useProjects).mockReturnValue([shortProject, longProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(states.map(thread));
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: shortProject.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    await using screen = await render(
      <SidebarProvider>
        {/* The app sidebar's width, so crowded lines have to fit it. */}
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );
    const working = screen.getByRole("button", { name: "Working 1" });
    if (working.element().getAttribute("aria-expanded") !== "true") await userEvent.click(working);
    for (const state of states) {
      await expect.element(screen.getByText(thread(state).title).first()).toBeVisible();
    }
    if (!("hidden" in layout && layout.hidden.includes("pullRequest"))) {
      await expect.element(screen.getByRole("link", { name: /PR #4242/ })).toBeInTheDocument();
    }
    for (const [index, state] of states.entries()) {
      const item = screen.container.querySelector<HTMLElement>(
        `[data-thread-item$="thread-${state}"]`,
      )!;
      const card = item.querySelector<HTMLElement>("[data-testid=sidebar-row-card] > div")!;
      const reserved =
        Number.parseFloat(getComputedStyle(item).containIntrinsicSize.replace("auto ", "")) / scale;
      expect(Math.round(item.getBoundingClientRect().height / scale), state).toBe(heights[index]);
      expect(reserved + 4, `${state} reserved`).toBe(
        ("reserved" in row ? row.reserved : heights)[index],
      );
      expect(overflowingParts(card), state).toEqual([]);
      const issueKey = card.querySelector<HTMLElement>(
        '[aria-label^="Issue ABCDE-1234"] span > span',
      );
      if (issueKey) {
        const button = issueKey.closest("button")!;
        const siblings = [...button.parentElement!.children].filter((child) => child !== button);
        // Past its old 64px cap (78px with the icon) the key takes only room the line's other
        // text leaves over.
        const grown = button.getBoundingClientRect().width / scale - 78;
        const clippedText = siblings.filter(
          (child) =>
            child.classList.contains("basis-0") &&
            [child, ...child.querySelectorAll("*")].some(
              (node) => node.scrollWidth > node.clientWidth,
            ),
        );
        if (clippedText.length > 0)
          expect(grown, `${state}: issue key took a label's room`).toBeLessThan(1.5);
        // And it is clipped only when it got at least the spacers' share of that room.
        if (issueKey.scrollWidth > issueKey.clientWidth) {
          const freeRoom = siblings
            .filter((child) => child.classList.contains("flex-1"))
            .reduce((sum, child) => sum + child.getBoundingClientRect().width / scale, 0);
          expect(freeRoom, `${state}: issue key clipped beside free room`).toBeLessThanOrEqual(
            Math.max(grown, 0) + 1,
          );
        }
      }
      if ("top" in layout && layout.top.at(-1) === "time") {
        const inlineTime = card.querySelector(":scope > div:first-child > .tabular-nums");
        expect(inlineTime, `${state}: time outside the status slot`).toBeNull();
      }
      if (state === "working") {
        // The status takes the time's place: on its line, or the top line when the time is hidden.
        const timeLine =
          (["middle", "bottom"] as const).find(
            (line) =>
              line in layout && (layout as Record<string, string[]>)[line]!.includes("time"),
          ) ?? "top";
        const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
        let working: Node | null = null;
        while (working === null && walker.nextNode()) {
          if (walker.currentNode.textContent === "Working") working = walker.currentNode;
        }
        const lines = [...card.children];
        const statusLine = lines.findIndex((line) => line.contains(working));
        expect(statusLine, "working: line holding the status").toBe(
          timeLine === "top" ? 0 : timeLine === "bottom" ? lines.length - 1 : 1,
        );
      }
      // The environment shows wherever the layout places it, as on main, even with one machine.
      const resolved = resolveSidebarRowLayout(layout);
      const placesEnvironment = (["top", "middle", "bottom"] as const).some((line) =>
        resolved[line].some((token) => token.id === "environment"),
      );
      const environmentLabel = state === "long" && environments === 2 ? remoteLabel : "This Mac";
      const showsEnvironment =
        card.querySelector(`[aria-label="${environmentLabel}"]`) !== null ||
        card.textContent?.includes(environmentLabel) === true;
      expect(showsEnvironment, `${state}: environment shown`).toBe(placesEnvironment);
      const title = screen.getByText(thread(state).title, { exact: true }).first().element();
      expect(title.getBoundingClientRect().width, state).toBeGreaterThan(0);
      // Hover swaps the status label for the row's controls.
      await userEvent.hover(card);
      expect(overflowingParts(card), `${state} hovered`).toEqual([]);
    }
  });

  it("shows the running subagents badge on a Working thread with no pending background tasks", async () => {
    await using _viewport = await useDesktopViewport();
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    const proj = project("t3code");
    const workingWithSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-subagents"),
      projectId: proj.id,
      title: "J: Three-Tier Telemetry Privacy Audit",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-active"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-active"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
      runningSubagentCount: 4,
    });
    const workingWithoutSubagents = makeThreadFixture({
      environmentId: proj.environmentId,
      id: ThreadId.make("thread-working-solo"),
      projectId: proj.id,
      title: "Solo working thread",
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-solo"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "codex",
        lastError: null,
        updatedAt: "2026-06-20T00:05:00.000Z",
      },
      latestRun: {
        runId: RunId.make("run-solo"),
        status: "running",
        requestedAt: "2026-06-20T00:00:00.000Z",
        startedAt: "2026-06-20T00:00:00.000Z",
        completedAt: null,
        assistantMessageId: null,
      },
      pendingBackgroundTasks: [],
    });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      workingWithSubagents,
      workingWithoutSubagents,
    ]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const workingToggle = screen.getByRole("button", { name: /^Working\s*2$/ });
    if (workingToggle.element().getAttribute("aria-expanded") !== "true") {
      await userEvent.click(workingToggle);
    }

    await expect.element(screen.getByText(workingWithSubagents.title)).toBeVisible();
    await expect.element(screen.getByText(workingWithoutSubagents.title)).toBeVisible();

    const withBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-subagents"]',
    )!;
    const withoutBadgeRow = screen.container.querySelector<HTMLElement>(
      '[data-thread-item$="thread-working-solo"]',
    )!;

    const badge = withBadgeRow.querySelector('[role="img"][aria-label="4 subagents running"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("4");
    expect(withoutBadgeRow.querySelector('[role="img"][aria-label*="subagent"]')).toBeNull();
  });
});

describe("sidebar thread group collapse", () => {
  // regression: #51884 toggling a group in Snoozed collapsed the same group in Active above it
  it("expands a group in Snoozed without collapsing it in Active", async () => {
    using stack = new DisposableStack();
    for (const key of ["deva:sidebar:collapsed-groups", "deva:sidebar:snoozed-expanded"]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
    }
    window.localStorage.removeItem("deva:sidebar:collapsed-groups");
    window.localStorage.setItem("deva:sidebar:snoozed-expanded", "true");

    const proj = project("t3code");
    const group = { id: "shared-group", name: "Shared Group" };
    const thread = (id: string, snoozed: boolean) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        group,
        ...(snoozed
          ? { snoozedAt: "2026-01-01T00:00:00.000Z", snoozedUntil: "2099-01-01T00:00:00.000Z" }
          : {}),
      });

    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      thread("active-1", false),
      thread("active-2", false),
      thread("snoozed-1", true),
      thread("snoozed-2", true),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [proj.environmentId, { environment: { environmentId: proj.environmentId } } as never],
      ]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex w-64 min-w-0 flex-col overflow-hidden">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const heading = (section: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row="group:${section}:shared-group"]`,
      )!;
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(heading("snoozed"));
    await expect.element(heading("snoozed")).toHaveAttribute("aria-expanded", "true");
    expect(heading("active").getAttribute("aria-expanded")).toBe("true");
  });
});

describe("sidebar Rails + Focus", () => {
  const FOCUS_KEY = "deva:sidebar:group-focus";

  async function renderGroupedSidebar(
    groupCount: number,
    options: {
      readonly routeId?: string;
      readonly collapsed?: readonly string[];
      readonly desktop?: boolean;
      /** Adds a snoozed thread to this top-level group and shows the Snoozed shelf. */
      readonly snoozedIn?: number;
      /** With `snoozedIn`, that group has no Active thread. */
      readonly snoozedOnly?: boolean;
      /** Extra threads in each of the first two top-level groups. */
      readonly fill?: number;
      /** Lists an unsent new-thread draft above the threads. */
      readonly draft?: boolean;
      readonly width?: number;
      /** The top-level group that holds the nested "Audit" group. */
      readonly nestedIn?: number;
    } = {},
  ) {
    await using stack = new AsyncDisposableStack();
    // Layout cases need the app's CSS, or rows and the scroll viewport have no real size.
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    // Rails + Focus is a desktop layout. The default test viewport is a phone.
    if (options.desktop !== false) {
      await page.viewport(1280, 800);
      stack.defer(async () => {
        await page.viewport(414, 896);
      });
    }
    for (const key of [
      FOCUS_KEY,
      "deva:sidebar:collapsed-groups",
      "deva:sidebar:snoozed-expanded",
    ]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
      if (key !== FOCUS_KEY || options.desktop !== false) window.localStorage.removeItem(key);
    }
    const drafts = useComposerDraftStore.getState();
    stack.defer(() => {
      useComposerDraftStore.setState(drafts, true);
    });
    stack.defer(() => {
      useThreadSelectionStore.getState().clearSelection();
    });
    if (options.snoozedIn !== undefined)
      window.localStorage.setItem("deva:sidebar:snoozed-expanded", "true");
    if (options.collapsed)
      window.localStorage.setItem(
        "deva:sidebar:collapsed-groups",
        JSON.stringify(options.collapsed),
      );
    const proj = project("t3code");
    const roots = Array.from({ length: groupCount }, (_, index) => ({
      id: `root-${index}`,
      name: index === 0 ? "AutoConnect" : `Group ${index} with a long descriptive name`,
      icon: { kind: "lucide" as const, name: "car" as never, color: "green" as const },
    }));
    const nested = {
      id: "audit",
      name: "Audit",
      parentGroupId: `root-${options.nestedIn ?? 0}`,
    };
    const thread = (id: string, group?: { id: string; name: string }) =>
      makeThreadFixture({
        environmentId: proj.environmentId,
        id: ThreadId.make(id),
        projectId: proj.id,
        title: id,
        ...(group ? { group } : {}),
      });
    const threads = [
      thread("open-thread", roots[0]),
      ...(groupCount > 0 ? [thread("audit-thread", nested)] : []),
      thread("loose-thread"),
      ...roots
        .slice(1)
        .flatMap((group, index) =>
          options.snoozedOnly && options.snoozedIn === index + 1
            ? []
            : [thread(`other-${index + 1}`, group)],
        ),
      ...roots
        .slice(0, 2)
        .flatMap((group, groupIndex) =>
          Array.from({ length: options.fill ?? 0 }, (_, index) =>
            thread(`fill-${groupIndex}-${index}`, group),
          ),
        ),
      ...(options.snoozedIn === undefined
        ? []
        : [
            makeThreadFixture({
              environmentId: proj.environmentId,
              id: ThreadId.make("snoozed-thread"),
              projectId: proj.id,
              title: "snoozed-thread",
              group: roots[options.snoozedIn]!,
              snoozedAt: "2026-01-01T00:00:00.000Z",
              snoozedUntil: "2099-01-01T00:00:00.000Z",
            }),
          ]),
    ];
    if (options.draft) {
      const draftId = DraftId.make("unsent-draft");
      drafts.setProjectDraftThreadId(scopeProjectRef(proj.environmentId, proj.id), draftId, {
        threadId: ThreadId.make("unsent-draft-thread"),
        createdAt: "2026-01-02T00:00:00.000Z",
      });
      drafts.setPrompt(draftId, "Unsent prompt");
    }
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [proj.environmentId, { environment: { environmentId: proj.environmentId } } as never],
      ]),
    );
    const threadRef = scopeThreadRef(
      proj.environmentId,
      ThreadId.make(options.routeId ?? "open-thread"),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue({ kind: "server", threadRef });
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId: proj.environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: threadRef,
    });
    const view = () => (
      <SidebarProvider>
        <div
          className="flex min-w-0 flex-col overflow-hidden"
          style={{ height: 480, width: options.width ?? 256 }}
        >
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>
    );
    const screen = stack.use(await render(view()));
    const row = (id: string) =>
      screen.container.querySelector<HTMLElement>(
        `[data-thread-item="${scopedThreadKey(scopeThreadRef(proj.environmentId, ThreadId.make(id)))}"]`,
      );
    return { screen, row, view, threads, stack: stack.move() };
  }

  const checkedEntry = () =>
    document.querySelector<HTMLElement>('[data-sidebar-focus-index] [aria-current="true"]');

  it("mounts only the row menus a user reaches, including after Escape restores All", async () => {
    const { screen, row, stack } = await renderGroupedSidebar(3, { fill: 8 });
    await using _stack = stack;
    // Base UI assigns each mounted menu trigger an id to link its popup.
    const triggers = () =>
      screen.container.querySelectorAll(
        '[data-thread-item] [aria-haspopup="menu"][id], [data-group-item] [aria-haspopup="menu"][id]',
      );
    const snooze = () =>
      row("other-2")?.querySelector<HTMLButtonElement>('[aria-label="Snooze thread"]');
    await expect.poll(snooze).toBeTruthy();
    expect(triggers()).toHaveLength(0);

    // An assistive click can reach an offscreen action without a pointer or Tab first.
    snooze()!.click();
    await expect.element(page.getByRole("menu")).toBeVisible();
    expect(triggers()).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.activeElement).toBe(snooze());

    await userEvent.click(
      page.getByRole("button", { name: "Focus Group 1 with a long descriptive name" }),
    );
    await expect.poll(() => row("other-2")).toBeNull();
    checkedEntry()!.focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(snooze).toBeTruthy();
    expect(triggers()).toHaveLength(0);
    const actions = page.getByRole("button", {
      name: "Group actions for Group 1 with a long descriptive name",
    });
    actions.element().focus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(actions).toHaveFocus();
    const first = page.getByRole("button", {
      name: "Group actions for Group 2 with a long descriptive name",
    });
    await userEvent.click(first);
    await expect.element(page.getByRole("menu")).toBeVisible();
    await userEvent.keyboard("{Escape}");
  });

  it("focuses a group from its heading by keyboard, shows the group once, and Escape restores All", async () => {
    const { screen, row, stack } = await renderGroupedSidebar(2);
    await using _stack = stack;

    await expect.element(page.getByTestId("sidebar-group-focus")).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(row("loose-thread")).not.toBeNull();
    // All shows one rail per top-level group, each heading with a focus button.
    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-group-focus-button"]'),
    ).toHaveLength(2);
    expect(
      screen.container.querySelectorAll('[data-testid="sidebar-group-root-rail"]'),
    ).toHaveLength(2);

    page
      .getByRole("button", { name: "Focus Group 1 with a long descriptive name" })
      .element()
      .focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("button", { name: "Focus", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    expect(row("other-1")).not.toBeNull();
    expect(row("open-thread")).toBeNull();
    expect(row("loose-thread")).toBeNull();
    // The heading moved into the index as the checked entry, so the group shows once and keeps
    // its menu. Keyboard focus follows it there.
    expect(checkedEntry()?.textContent).toContain("Group 1");
    await expect
      .poll(() => screen.container.querySelector('[data-group-item="root-1"]'))
      .toBeNull();
    await expect
      .element(
        page.getByRole("button", {
          name: "Group actions for Group 1 with a long descriptive name",
        }),
      )
      .toBeInTheDocument();
    await expect.poll(() => document.activeElement).toBe(checkedEntry());
    expect(
      screen.container.querySelector('[data-testid="sidebar-focus-rail-start"]'),
    ).not.toBeNull();

    // Escape from the index restores All at once and returns focus to the group's heading.
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => row("loose-thread")).not.toBeNull();
    await expect
      .poll(() =>
        document.activeElement?.closest("[data-group-item]")?.getAttribute("data-group-item"),
      )
      .toBe("root-1");
  });

  it("returns to an open thread in a collapsed branch and opens a collapsed focused group", async () => {
    const { row, stack } = await renderGroupedSidebar(2, {
      routeId: "audit-thread",
      collapsed: ["audit", "root-1"],
    });
    await using _stack = stack;

    await userEvent.click(
      page.getByRole("button", { name: "Focus Group 1 with a long descriptive name" }),
    );
    // Focus opens a collapsed group, so its threads show.
    await expect.poll(() => row("other-1")).not.toBeNull();
    expect(row("audit-thread")).toBeNull();

    await userEvent.click(page.getByTestId("sidebar-return-to-thread"));
    await expect.poll(() => row("audit-thread")).not.toBeNull();
    expect(row("other-1")).toBeNull();
    expect(document.querySelector('[data-testid="sidebar-return-to-thread"]')).toBeNull();
    // The return reveals the open row and gives it keyboard focus.
    await expect
      .poll(() => document.activeElement?.closest("[data-thread-item]"))
      .toBe(row("audit-thread"));

    // Escape inside the sidebar tree leaves Focus.
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => row("loose-thread")).not.toBeNull();
  });

  it("keeps range selection and arrow keys inside the focused group", async () => {
    const { row, stack } = await renderGroupedSidebar(2);
    await using _stack = stack;
    using _selection = {
      [Symbol.dispose]: () => useThreadSelectionStore.getState().clearSelection(),
    };
    const keyOf = (id: string) =>
      scopedThreadKey(scopeThreadRef(EnvironmentId.make("local"), ThreadId.make(id)));

    await userEvent.click(
      page.getByRole("button", { name: "Focus Group 1 with a long descriptive name" }),
    );
    await expect.poll(() => document.activeElement).toBe(checkedEntry());

    // ArrowRight enters the group's rows, and ArrowLeft returns to its heading in the index.
    await userEvent.keyboard("{ArrowRight}");
    await expect
      .poll(() => document.activeElement?.closest("[data-thread-item]"))
      .toBe(row("other-1"));
    await userEvent.keyboard("{ArrowLeft}");
    await expect.poll(() => document.activeElement).toBe(checkedEntry());

    // The open thread is in a hidden group, so it cannot anchor a range across hidden rows.
    await userEvent.keyboard("{Shift>}");
    await userEvent.click(row("other-1")!.querySelector<HTMLElement>("[data-sidebar-row]")!);
    await userEvent.keyboard("{/Shift}");
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    for (const hidden of ["open-thread", "audit-thread", "loose-thread"])
      expect(selected.has(keyOf(hidden))).toBe(false);
  });

  it("keeps each section's own collapse for a focused group that spans sections", async () => {
    const { screen, row, stack } = await renderGroupedSidebar(2, { snoozedIn: 1 });
    await using _stack = stack;
    const heading = (section: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row="group:${section}:root-1"]`,
      );
    await expect.poll(() => heading("snoozed")).not.toBeNull();
    const snoozedExpanded = heading("snoozed")!.getAttribute("aria-expanded");

    await userEvent.click(
      page.getByRole("button", { name: "Focus Group 1 with a long descriptive name" }).first(),
    );
    await expect.poll(() => row("loose-thread")).toBeNull();
    // Both real headings stay in the tree, so the index entry is a plain checked entry.
    expect(screen.container.querySelector("[data-group-index-anchor]")).toBeNull();
    expect(checkedEntry()?.textContent).toContain("Group 1");
    expect(heading("active")?.getAttribute("aria-expanded")).toBe("true");
    expect(heading("snoozed")?.getAttribute("aria-expanded")).toBe(snoozedExpanded);
    expect(row("snoozed-thread") !== null).toBe(snoozedExpanded === "true");

    // Collapsing the Active heading in Focus collapses that section only.
    await userEvent.click(heading("active")!);
    await expect.poll(() => heading("active")?.getAttribute("aria-expanded")).toBe("false");
    await expect.poll(() => row("other-1")).toBeNull();
    expect(heading("snoozed")?.getAttribute("aria-expanded")).toBe(snoozedExpanded);
  });

  it("keeps the narrow sheet free of Focus controls and colored rails", async () => {
    const previous = window.localStorage.getItem(FOCUS_KEY);
    using _focus = {
      [Symbol.dispose]: () =>
        previous === null
          ? window.localStorage.removeItem(FOCUS_KEY)
          : window.localStorage.setItem(FOCUS_KEY, previous),
    };
    window.localStorage.setItem(FOCUS_KEY, JSON.stringify({ mode: "focus", groupId: "root-1" }));
    const { screen, row, stack } = await renderGroupedSidebar(2, { desktop: false });
    await using _stack = stack;
    await expect.poll(() => row("loose-thread")).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-group-focus"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-group-focus-button"]')).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-group-root-rail"]')).toBeNull();
    expect(row("open-thread")).not.toBeNull();
  });

  it("reaches the ninth group from the Groups menu by keyboard and falls back to All when the group goes", async () => {
    // regression: #179 review RF9, the mode switch ran past a 208 px sidebar beside the menu.
    const { screen, row, stack, threads, view } = await renderGroupedSidebar(9, { width: 208 });
    await using _stack = stack;
    const expectBarFits = () => {
      const bar = page.getByTestId("sidebar-group-focus").element().getBoundingClientRect();
      for (const control of [
        page.getByRole("button", { name: "Groups: choose a group to focus" }).element(),
        page.getByRole("button", { name: "All", exact: true }).element(),
        page.getByRole("button", { name: "Focus", exact: true }).element(),
      ]) {
        const box = control.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(bar.left - 0.5);
        expect(box.right).toBeLessThanOrEqual(bar.right + 0.5);
        // The label shows in full.
        expect(control.scrollWidth).toBeLessThanOrEqual(control.clientWidth + 1);
      }
    };
    await expect.element(page.getByTestId("sidebar-group-focus")).toBeVisible();
    expectBarFits();

    page.getByRole("button", { name: "Focus", exact: true }).element().focus();
    await userEvent.keyboard("{Enter}");
    // Focus starts on the open thread's group, and the index stays short.
    await expect
      .poll(() => document.querySelectorAll("[data-sidebar-focus-index] > li").length)
      .toBe(3);
    expect(checkedEntry()?.textContent).toContain("AutoConnect");
    expectBarFits();
    const groupsMenu = "Groups: choose a group to focus";
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    if (document.activeElement?.getAttribute("aria-label") !== groupsMenu)
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(groupsMenu);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.querySelectorAll('[role="menuitemradio"]').length).toBe(9);
    const items = [...document.querySelectorAll('[role="menuitemradio"]')];
    const lastName = items.at(-1)!.textContent!.replace(/\d+$/, "").trim();
    await userEvent.keyboard("{End}");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => checkedEntry()?.textContent ?? "").toContain(lastName);
    // Choosing a group closes the menu.
    await expect.poll(() => document.querySelectorAll('[role="menuitemradio"]').length).toBe(0);
    expect(row("open-thread")).toBeNull();

    // A removed group cannot stay focused.
    const focusedId = JSON.parse(window.localStorage.getItem(FOCUS_KEY) ?? "{}").groupId as string;
    vi.mocked(useQuietThreadShells).mockReturnValue(
      threads.filter((thread) => thread.group?.id !== focusedId),
    );
    await screen.rerender(view());
    await expect.poll(() => row("loose-thread")).not.toBeNull();
    await expect
      .element(page.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
  });

  // regression: #179 review RF5, a selection made in All reached hidden rows from Focus.
  it("clears a selection when the view changes, so bulk actions reach no hidden row", async () => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const { screen, row, stack } = await renderGroupedSidebar(2);
    await using _stack = stack;
    const selected = () => useThreadSelectionStore.getState().selectedThreadKeys.size;

    await userEvent.keyboard("{Control>}");
    await userEvent.click(row("audit-thread")!.querySelector<HTMLElement>("[data-sidebar-row]")!);
    await userEvent.click(row("other-1")!.querySelector<HTMLElement>("[data-sidebar-row]")!);
    await userEvent.keyboard("{/Control}");
    // A first Ctrl-click also keeps the open thread, as the list's selection model does.
    await expect.poll(selected).toBeGreaterThanOrEqual(2);

    screen.container
      .querySelector<HTMLElement>(
        '[data-group-item="root-1"] [data-testid="sidebar-group-focus-button"]',
      )!
      .click();
    await expect.poll(() => row("loose-thread")).toBeNull();
    expect(selected()).toBe(0);

    // Switching to another top-level group clears a Focus selection too.
    await userEvent.keyboard("{Control>}");
    await userEvent.click(row("other-1")!.querySelector<HTMLElement>("[data-sidebar-row]")!);
    await userEvent.keyboard("{/Control}");
    await expect.poll(selected).toBeGreaterThanOrEqual(1);
    document.querySelector<HTMLElement>('[data-testid="sidebar-group-index-item"]')!.click();
    await expect.poll(() => row("open-thread")).not.toBeNull();
    expect(selected()).toBe(0);
  });

  it("keeps each view's scroll position and reveals the heading that Escape focuses", async () => {
    const { row, stack } = await renderGroupedSidebar(2, { fill: 30 });
    await using _stack = stack;
    await expect.poll(() => row("fill-0-29")).not.toBeNull();
    const viewport = row("fill-0-29")!.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
    const scrollTo = async (top: number) => {
      viewport.scrollTop = top;
      await expect.poll(() => viewport.scrollTop).toBeGreaterThan(0);
      return viewport.scrollTop;
    };
    const indexEntry = (name: string) =>
      [...document.querySelectorAll<HTMLElement>('[data-testid="sidebar-group-index-item"]')].find(
        (entry) => entry.textContent?.includes(name),
      )!;

    const allTop = await scrollTo(viewport.scrollHeight);
    document
      .querySelector<HTMLElement>(
        '[data-group-item="root-1"] [data-testid="sidebar-group-focus-button"]',
      )!
      .click();
    await expect.poll(() => row("fill-0-0")).toBeNull();
    expect(viewport.scrollTop).toBe(0);
    const groupOneTop = await scrollTo(200);

    indexEntry("AutoConnect").click();
    await expect.poll(() => row("fill-0-0")).not.toBeNull();
    expect(viewport.scrollTop).toBe(0);
    await scrollTo(120);

    indexEntry("Group 1").click();
    await expect.poll(() => row("fill-1-0")).not.toBeNull();
    await expect.poll(() => viewport.scrollTop).toBe(groupOneTop);

    // Escape lands on Group 1's heading in All, which keeps its own scroll position. The heading
    // is revealed, so keyboard focus never sits offscreen.
    document
      .querySelector<HTMLElement>('[data-sidebar-focus-index] [aria-current="true"]')!
      .focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => row("loose-thread")).not.toBeNull();
    const heading = document.activeElement as HTMLElement;
    expect(heading.closest("[data-group-item]")?.getAttribute("data-group-item")).toBe("root-1");
    const box = heading.getBoundingClientRect();
    const port = viewport.getBoundingClientRect();
    expect(box.top).toBeGreaterThanOrEqual(port.top - 1);
    expect(box.bottom).toBeLessThanOrEqual(port.bottom + 1);
    expect(allTop).toBeGreaterThan(0);
  });

  // regression: #179 review RF3a, Escape from a row that stays in the list restored All at the
  // top and left keyboard focus on that row out of view.
  it("keeps a retained tree row in view when Escape restores All", async () => {
    const { row, stack } = await renderGroupedSidebar(2, { fill: 30, nestedIn: 1 });
    await using _stack = stack;
    await expect.poll(() => row("fill-1-29")).not.toBeNull();
    await expect.poll(() => row("audit-thread")).not.toBeNull();
    const viewport = row("audit-thread")!.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
    viewport.scrollTop = 0;
    const inView = (element: Element) => {
      const box = element.getBoundingClientRect();
      const port = viewport.getBoundingClientRect();
      return box.top >= port.top - 1 && box.bottom <= port.bottom + 1;
    };
    // All starts at the top, where the nested row of the lower group is out of view.
    expect(inView(row("audit-thread")!)).toBe(false);

    document
      .querySelector<HTMLElement>(
        '[data-group-item="root-1"] [data-testid="sidebar-group-focus-button"]',
      )!
      .click();
    await expect.poll(() => row("fill-0-0")).toBeNull();
    const nestedRow = row("audit-thread")!.querySelector<HTMLElement>("[data-sidebar-row]")!;
    nestedRow.focus();
    // The row's hover card trigger claims Escape in the bubble phase, so Focus reads it first.
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => row("fill-0-0")).not.toBeNull();
    // The same row keeps keyboard focus, and the list scrolls only as far as needed to show it.
    expect(document.activeElement).toBe(nestedRow);
    await expect.poll(() => inView(nestedRow)).toBe(true);
    expect(window.scrollY).toBe(0);
  });

  it("lists an unsent draft below the focused group, so the rail runs straight into its rows", async () => {
    const { screen, row, stack } = await renderGroupedSidebar(2, { draft: true });
    await using _stack = stack;
    const draft = () => screen.container.querySelector('[data-testid="sidebar-draft-row"]');
    await expect.poll(draft).not.toBeNull();
    const before = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(before(draft()!, row("open-thread")!)).toBe(true);

    screen.container
      .querySelector<HTMLElement>(
        '[data-group-item="root-0"] [data-testid="sidebar-group-focus-button"]',
      )!
      .click();
    await expect.poll(() => row("loose-thread")).toBeNull();
    await expect.poll(() => (draft() ? before(row("audit-thread")!, draft()!) : false)).toBe(true);
    expect(
      screen.container.querySelector('[data-testid="sidebar-focus-rail-start"]'),
    ).not.toBeNull();
  });

  it("keeps the heading of a group found only in a shelf in the list, with no index rail", async () => {
    const { screen, row, stack } = await renderGroupedSidebar(2, {
      snoozedIn: 1,
      snoozedOnly: true,
    });
    await using _stack = stack;
    // Snoozed lists its groups closed, so the heading shows before its row.
    await expect
      .poll(() => screen.container.querySelector('[data-group-item="root-1"]'))
      .not.toBeNull();
    screen.container
      .querySelector<HTMLElement>(
        '[data-group-item="root-1"] [data-testid="sidebar-group-focus-button"]',
      )!
      .click();
    await expect.poll(() => row("loose-thread")).toBeNull();
    expect(screen.container.querySelector("[data-group-index-anchor]")).toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-focus-rail-start"]')).toBeNull();
    expect(
      screen.container.querySelector('button[data-sidebar-row="group:snoozed:root-1"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-sidebar-focus-index] [aria-current="true"]')?.textContent,
    ).toContain("1");
  });

  it("keeps the checked entry's count, check and actions visible at 208 px", async () => {
    const { stack } = await renderGroupedSidebar(2, { width: 208 });
    await using _stack = stack;
    await userEvent.click(page.getByRole("button", { name: "Focus", exact: true }));
    const anchor = () => document.querySelector<HTMLElement>("[data-group-index-anchor]");
    await expect.poll(anchor).not.toBeNull();
    await userEvent.hover(anchor()!);
    const actions = page.getByRole("button", { name: "Group actions for AutoConnect" });
    await expect.element(actions).toBeVisible();
    const button = anchor()!.querySelector<HTMLElement>('[aria-current="true"]')!;
    const check = button.querySelector<SVGElement>("svg.lucide-check, svg[class*='check']");
    expect(button.textContent).toContain("2");
    expect(check).not.toBeNull();
    const actionBox = actions.element().getBoundingClientRect();
    const buttonBox = button.getBoundingClientRect();
    // The action slot sits after the entry's own button, so it covers neither count nor check.
    expect(actionBox.left).toBeGreaterThanOrEqual(buttonBox.right - 1);
    for (const element of button.querySelectorAll<HTMLElement>("span"))
      expect(getComputedStyle(element).opacity).not.toBe("0");
  });

  it("restores All on Escape from the return shortcut", async () => {
    const { row, stack } = await renderGroupedSidebar(2);
    await using _stack = stack;
    await userEvent.click(
      page.getByRole("button", { name: "Focus Group 1 with a long descriptive name" }),
    );
    await expect.poll(() => row("open-thread")).toBeNull();
    page.getByTestId("sidebar-return-to-thread").element().focus();
    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByRole("button", { name: "All", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => row("loose-thread")).not.toBeNull();
  });

  it("shows no group bar when no thread has a group", async () => {
    const { screen, stack } = await renderGroupedSidebar(0);
    await using _stack = stack;
    await expect.poll(() => screen.container.querySelector("[data-thread-item]")).not.toBeNull();
    expect(screen.container.querySelector('[data-testid="sidebar-group-focus"]')).toBeNull();
  });
});

describe("sidebar thread hover card", () => {
  it("lays a right-to-left machine name out right to left", async () => {
    using stack = new DisposableStack();
    const activeProject = project("active");
    const machineName = "حاسوب المكتب الرئيسي في الطابق الثاني";
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(activeProject.id, 0)]);
    vi.mocked(useEnvironmentIdentities).mockReturnValue([
      { environmentId: activeProject.environmentId, label: machineName },
    ]);
    stack.defer(() => vi.mocked(useEnvironmentIdentities).mockRestore());
    await using screen = await render(
      <SharedTooltipProvider>
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>
      </SharedTooltipProvider>,
    );

    await userEvent.hover(screen.getByText("Thread 0").first());

    const cardLine = () =>
      Array.from(document.querySelectorAll('[data-slot="tooltip-popup"] .truncate')).find(
        (element) => element.textContent === machineName,
      );
    await expect.poll(() => cardLine()?.getAttribute("dir")).toBe("rtl");
  });
});

describe("sidebar thread project name", () => {
  // regression: #57096 a thread in a repository's subfolder project showed the repository's name
  it("names a subfolder project, not its repository group, on the thread row", async () => {
    const repositoryIdentity = {
      canonicalKey: "github.com/example-org/demo-repo",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example-org/demo-repo.git",
      },
      provider: SourceControlProviderKind.make("github"),
      owner: "example-org",
      name: "demo-repo",
      displayName: "example-org/demo-repo",
      rootPath: "/projects/demo-repo",
    };
    const root = {
      ...project("demo-repo"),
      workspaceRoot: "/projects/demo-repo",
      repositoryIdentity,
    };
    const storefront = {
      ...project("storefront"),
      workspaceRoot: "/projects/demo-repo/apps/storefront",
      repositoryIdentity,
    };
    vi.mocked(useProjects).mockReturnValue([root, storefront]);
    vi.mocked(useQuietThreadShells).mockReturnValue([threadShell(storefront.id, 0)]);
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Thread 0").first()).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Thread 0, storefront" }))
      .toBeInTheDocument();
  });
});

describe("sidebar delegated tasks", () => {
  const activeProject = project("active");
  const parent = threadShell(activeProject.id, 0);

  function task(
    index: number,
    creationSource: "server" | "provider",
    overrides: Partial<EnvironmentThreadShell> = {},
    parentId: ThreadId = parent.id,
  ): EnvironmentThreadShell {
    const base = threadShell(activeProject.id, index);
    return {
      ...base,
      title: `${creationSource === "provider" ? "Lookup" : "Task"} ${index}`,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parentId,
        relationshipToParent: "subagent",
      },
      source: { ...base.source, creationSource },
      ...overrides,
    };
  }

  function mountMocks(threads: EnvironmentThreadShell[], routeThreadRef: ScopedThreadRef | null) {
    vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
    vi.mocked(useProjects).mockReturnValue([activeProject]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useThreadRouteTarget).mockReturnValue(
      routeThreadRef === null ? null : { kind: "server", threadRef: routeThreadRef },
    );
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: {
        environmentId: activeProject.environmentId,
        projectId: activeProject.id,
      },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef,
    });
  }

  const refOf = (thread: EnvironmentThreadShell): ScopedThreadRef =>
    scopeThreadRef(thread.environmentId, thread.id);
  const keyOf = (thread: EnvironmentThreadShell) => scopedThreadKey(refOf(thread));
  const rowFor = (container: HTMLElement, thread: EnvironmentThreadShell) =>
    container.querySelector<HTMLElement>(`[data-sidebar-row="${keyOf(thread)}"]`);
  const toggleOf = (container: HTMLElement, thread: EnvironmentThreadShell) =>
    rowFor(container, thread)?.querySelector<HTMLElement>(
      '[data-testid="sidebar-delegated-tasks-toggle"]',
    ) ?? null;

  it("opens a nested task from the parent rollup without activating the parent", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: false });

    const runtime = {
      status: "running" as const,
      activeRunId: RunId.make("running"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const direct = task(1, "server", { runtime });
    const nested = task(2, "server", { runtime }, direct.id);
    const idle = threadShell(activeProject.id, 3);
    const working = { ...threadShell(activeProject.id, 4), runtime };
    const worker = {
      ...threadShell(activeProject.id, 5),
      runtime,
      hierarchyParentThreadId: working.id,
    };
    mountMocks([parent, direct, nested, idle, working, worker], null);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    const pill = (thread: EnvironmentThreadShell) =>
      rowFor(screen.container, thread)!.querySelector<HTMLButtonElement>(
        '[data-testid="sidebar-coordination-pill"]',
      );
    expect(pill(idle)).toBeNull();
    expect(pill(working)?.dataset.coordinationStatus).toBe("working");
    const trigger = pill(parent)!;
    expect(trigger.dataset.coordinationStatus).toBe("waiting_on_children");
    expect(trigger.dataset.directCount).toBe("1");
    expect(trigger.dataset.nestedCount).toBe("1");
    expect(trigger.textContent).toBe("1+1");
    const initial = screen.router!.state.location.pathname;
    await userEvent.click(trigger);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Direct children · 1")).toBeVisible();
    await expect.element(dialog.getByText("Grandchildren & deeper · 1")).toBeVisible();
    expect(screen.router!.state.location.pathname).toBe(initial);
    await dialog.getByText("via Task 1").click();
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toContain(String(nested.id)),
    );
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("keeps tasks collapsed, hides provider lookups, and expands on the toggle", async () => {
    const delegated = task(1, "server");
    const lookup = task(2, "provider");
    mountMocks([parent, delegated, lookup], null);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    const toggle = toggleOf(screen.container, parent)!;
    expect(toggle).not.toBeNull();
    expect(toggle.getAttribute("aria-label")).toBe("1 task");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(rowFor(screen.container, delegated)).toBeNull();

    await userEvent.click(toggle);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());
    expect(toggleOf(screen.container, parent)!.getAttribute("aria-expanded")).toBe("true");
    expect(rowFor(screen.container, delegated)!.textContent).toContain("Task 1");
    // A provider lookup is never a nested row and never a root row.
    expect(rowFor(screen.container, lookup)).toBeNull();
    expect(screen.container.textContent).not.toContain("Lookup 2");

    await userEvent.click(toggleOf(screen.container, parent)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).toBeNull());
  });

  it("opens a task thread when its nested row is clicked", async () => {
    const delegated = task(1, "server");
    mountMocks([parent, delegated], null);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await userEvent.click(toggleOf(screen.container, parent)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());
    await userEvent.click(rowFor(screen.container, delegated)!);
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toContain(String(delegated.id)),
    );
  });

  it("opens the parent on its own when the route is inside a task, and lets the user close it", async () => {
    const delegated = task(1, "server");
    const nested = task(2, "server", {}, delegated.id);
    mountMocks([parent, delegated, nested], refOf(nested));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await vi.waitFor(() => expect(rowFor(screen.container, nested)).not.toBeNull());
    expect(rowFor(screen.container, delegated)).not.toBeNull();
    expect(rowFor(screen.container, nested)!.getAttribute("aria-current")).toBe("page");

    await userEvent.click(toggleOf(screen.container, parent)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).toBeNull());
    expect(rowFor(screen.container, nested)).toBeNull();
  });

  it("nests grandchildren under an expanded task and stops at two levels", async () => {
    const level1 = task(1, "server");
    const level2 = task(2, "server", {}, level1.id);
    const level3 = task(3, "server", {}, level2.id);
    mountMocks([parent, level1, level2, level3], refOf(level2));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    await vi.waitFor(() => expect(rowFor(screen.container, level2)).not.toBeNull());
    expect(rowFor(screen.container, level1)).not.toBeNull();
    // The third level has no row under a depth-two task.
    expect(rowFor(screen.container, level3)).toBeNull();
    expect(toggleOf(screen.container, level2)).toBeNull();
  });

  it("shows the task toggle in place of a duplicate working pill, and keeps the attention pill", async () => {
    const working = task(1, "server", {
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-1"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    mountMocks([parent, working], null);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    expect(toggleOf(screen.container, parent)!.dataset.taskTone).toBe("running");
    expect(
      rowFor(screen.container, parent)!.querySelector('[data-testid="sidebar-coordination-pill"]'),
      "a running task counted twice",
    ).toBeNull();
  });

  it("opens the subagent awaiting approval from the attention pill beside the task toggle", async () => {
    const approval = task(1, "server", { hasPendingApprovals: true });
    mountMocks([parent, approval], null);
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 0").first()).toBeInTheDocument();
    expect(toggleOf(screen.container, parent)!.dataset.taskTone).toBe("attention");
    const pill = rowFor(screen.container, parent)!.querySelector<HTMLElement>(
      '[data-testid="sidebar-coordination-pill"]',
    );
    expect(pill?.dataset.coordinationStatus).toBe("child_needs_attention");
    expect(pill?.textContent).toBe("1");
    const initial = screen.router!.state.location.pathname;
    await userEvent.click(pill!);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    expect(dialog.element().textContent).toContain(approval.title);
    expect(dialog.element().textContent).toContain("Approval");
    expect(screen.router!.state.location.pathname).toBe(initial);
    await dialog.getByText(approval.title).click();
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toContain(String(approval.id)),
    );
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("keeps task rows out of the sortable list and keeps rows still while holding Mod", async () => {
    const delegated = task(1, "server");
    const other = threadShell(activeProject.id, 5);
    mountMocks([parent, delegated, other], refOf(parent));
    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Thread 5").first()).toBeInTheDocument();
    await userEvent.click(toggleOf(screen.container, parent)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());
    const sortableIds = vi.mocked(SortableThreadRow).mock.calls.map(([props]) => props.sortableId);
    expect(sortableIds).not.toContain(keyOf(delegated));

    const calls = () => vi.mocked(SortableThreadRow).mock.calls;
    using _timers = fakeTimers();
    const modifier = isMacPlatform(navigator.platform) ? "Meta" : "Control";
    const beforeHold = calls().length;
    await userEvent.keyboard(`{${modifier}>}`);
    await act(() => vi.advanceTimersByTime(THREAD_JUMP_HINT_SHOW_DELAY_MS));
    const rendered = calls().slice(beforeHold);
    await userEvent.keyboard(`{/${modifier}}`);
    expect(
      rendered.filter(([props]) => props.jumpLabel === null),
      "rows without a jump hint re-rendered",
    ).toEqual([]);
  });

  it("carries expanded task rows and following members on group drag, and hides task rows on single-row drag", async () => {
    using stack = new DisposableStack();
    const group = { id: "grp-drag", name: "Drag Group" };
    const first = { ...parent, group };
    const second = { ...threadShell(activeProject.id, 4), group };
    const third = threadShell(activeProject.id, 5);
    const delegated = task(1, "server");
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([activeProject.environmentId]);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockReset();
      vi.mocked(useEnvironmentScope).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
    });
    mountMocks([first, second, third, delegated], null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Drag Group").first()).toBeInTheDocument();
    await userEvent.click(toggleOf(screen.container, first)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());

    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });

    const headingLi = screen.container.querySelector<HTMLElement>(
      `li[data-group-item="${group.id}"]`,
    )!;
    const taskLi = screen.container.querySelector<HTMLElement>(
      `li[data-delegated-task="${keyOf(delegated)}"]`,
    )!;
    const secondLi = screen.container.querySelector<HTMLElement>(
      `li[data-thread-item="${keyOf(second)}"]`,
    )!;
    const headingRect = headingLi.getBoundingClientRect();

    await act(() => {
      headingLi.dispatchEvent(pointer("pointerdown", headingRect.x + 12, headingRect.y + 12, 1));
    });
    await act(() => {
      document.dispatchEvent(pointer("pointermove", headingRect.x + 12, headingRect.y + 42, 1));
    });
    await vi.waitFor(() => {
      expect(taskLi.style.getPropertyValue("--sidebar-group-drag-y")).not.toBe("");
      expect(secondLi.style.getPropertyValue("--sidebar-group-drag-y")).not.toBe("");
    });
    expect(taskLi.style.transform).toContain("var(--sidebar-group-drag-y, 0px)");

    await act(() => {
      document.dispatchEvent(pointer("pointercancel", headingRect.x + 12, headingRect.y + 42, 0));
    });
    await vi.waitFor(() => {
      expect(taskLi.style.getPropertyValue("--sidebar-group-drag-y")).toBe("");
      expect(secondLi.style.getPropertyValue("--sidebar-group-drag-y")).toBe("");
    });

    // Single-row drag hides the non-sortable task row during drag and restores it after release.
    const firstLi = screen.container.querySelector<HTMLElement>(
      `li[data-thread-item="${keyOf(first)}"]`,
    )!;
    const firstRect = firstLi.getBoundingClientRect();
    await act(() => {
      firstLi.dispatchEvent(pointer("pointerdown", firstRect.x + 12, firstRect.y + 12, 1));
    });
    await act(() => {
      document.dispatchEvent(pointer("pointermove", firstRect.x + 12, firstRect.y + 42, 1));
    });
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).toBeNull());
    await act(() => {
      document.dispatchEvent(pointer("pointercancel", firstRect.x + 12, firstRect.y + 42, 0));
    });
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());
  });

  it("drags a sub-group with its members and task rows, and promotes it out of its parent", async () => {
    using stack = new DisposableStack();
    const rootGroup = { id: "grp-root", name: "Root Group" };
    const subGroup = { id: "grp-sub", name: "Sub Group", parentGroupId: "grp-root" };
    const rootMember = { ...threadShell(activeProject.id, 4), group: rootGroup };
    const first = { ...parent, group: subGroup };
    const second = { ...threadShell(activeProject.id, 6), group: subGroup };
    const loose = threadShell(activeProject.id, 5);
    const delegated = task(1, "server");
    const command = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useConnectedEnvironmentIds).mockReturnValue([activeProject.environmentId]);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          activeProject.environmentId,
          { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
        ],
      ]),
    );
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    vi.mocked(readEnvironmentThreadGroupsEnabled).mockReturnValue(true);
    vi.mocked(useEnvironmentsWithScope).mockReturnValue(new Set([activeProject.environmentId]));
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(useOrchestrationCommand).mockReturnValue(command);
    stack.defer(() => {
      vi.mocked(useConnectedEnvironmentIds).mockReset();
      vi.mocked(useEnvironmentScope).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
      vi.mocked(readEnvironmentThreadGroupsEnabled).mockReset();
      vi.mocked(useEnvironmentsWithScope).mockReset();
      vi.mocked(readEnvironmentScope).mockReset();
      vi.mocked(useOrchestrationCommand).mockReset();
    });
    mountMocks([rootMember, first, second, loose, delegated], null);

    await using screen = await render(
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Sub Group").first()).toBeInTheDocument();
    await userEvent.click(toggleOf(screen.container, first)!);
    await vi.waitFor(() => expect(rowFor(screen.container, delegated)).not.toBeNull());

    const pointer = (type: string, x: number, y: number, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        pointerId: 1,
        button: 0,
        buttons,
        clientX: x,
        clientY: y,
      });
    const li = (selector: string) => screen.container.querySelector<HTMLElement>(selector)!;
    const subLi = li(`li[data-group-item="${subGroup.id}"]`);
    const taskLi = li(`li[data-delegated-task="${keyOf(delegated)}"]`);
    const secondLi = li(`li[data-thread-item="${keyOf(second)}"]`);
    const rootMemberLi = li(`li[data-thread-item="${keyOf(rootMember)}"]`);
    const subRect = subLi.getBoundingClientRect();
    const looseRect = li(`li[data-thread-item="${keyOf(loose)}"]`).getBoundingClientRect();
    const x = subRect.x + 12;
    const offset = (row: HTMLElement) => row.style.getPropertyValue("--sidebar-group-drag-y");

    await act(() => {
      subLi.dispatchEvent(pointer("pointerdown", x, subRect.y + 12, 1));
    });
    await act(() => {
      document.dispatchEvent(pointer("pointermove", x, subRect.y + 20, 1));
    });
    // The sub-group's member and its expanded task row ride with the heading. The parent's own
    // thread does not.
    await vi.waitFor(() => {
      expect(offset(taskLi)).not.toBe("");
      expect(offset(secondLi)).not.toBe("");
    });
    expect(offset(rootMemberLi)).toBe("");

    // Past the ungrouped thread below, the sub-group leaves its parent. Active lists groups first,
    // so it stays above that thread.
    const down = looseRect.height / 2 + 8;
    await act(() => {
      document.dispatchEvent(pointer("pointermove", x, subRect.y + 12 + down, 1));
    });
    await act(() => {
      document.dispatchEvent(pointer("pointermove", x, subRect.y + 13 + down, 1));
    });
    await act(() => {
      document.dispatchEvent(pointer("pointerup", x, subRect.y + 13 + down, 0));
    });
    const promoted = { id: subGroup.id, name: subGroup.name };
    await vi.waitFor(() => {
      for (const member of [first, second]) {
        expect(command).toHaveBeenCalledWith(
          expect.objectContaining({
            input: expect.objectContaining({ threadId: member.id, group: promoted }),
          }),
        );
      }
    });
  });
});

describe("sidebar thread group queues", () => {
  const environmentId = EnvironmentId.make("local");
  const proj = project("t3code");
  const LONG_NAME = "Release coordination for the quarterly mobile and desktop rollout";
  const ROOT = { id: "queue-root", name: LONG_NAME };
  const SUB = { id: "queue-sub", name: "Queue subgroup", parentGroupId: "queue-root" };
  const OTHER = { id: "queue-other", name: "Other queue group" };
  const QUIET = { id: "queue-quiet", name: "Quiet group" };
  const template = createFixtureSnapshot(ThreadId.make("template"));

  const shell = (
    id: string,
    group: { id: string; name: string; parentGroupId?: string } | null,
    fields: Partial<EnvironmentThreadShell> = {},
  ) =>
    makeThreadFixture({
      environmentId,
      id: ThreadId.make(id),
      projectId: proj.id,
      title: id,
      ...(group ? { group } : {}),
      ...fields,
    });

  type Status = "open" | "resolved";
  const question = (id: string, threadId: string, title: string, status: Status = "open") => ({
    ...template.needsYou[0]!,
    id: CoordinatorNeedsYouId.make(id),
    threadId: ThreadId.make(threadId),
    title,
    status,
    resolvedAt: status === "open" ? null : IsoDateTime.make("2026-12-18T11:00:00.000Z"),
  });
  const wait = (id: string, threadId: string, label: string, status: Status = "open") => ({
    ...template.waits[0]!,
    id: CoordinatorWaitId.make(id),
    threadId: ThreadId.make(threadId),
    label,
    status,
    resolvedAt: status === "open" ? null : IsoDateTime.make("2026-12-18T11:00:00.000Z"),
  });
  const decision = (id: string, threadId: string, title: string) => ({
    ...template.decisions[0]!,
    id: CoordinatorDecisionId.make(id),
    threadId: ThreadId.make(threadId),
    title,
  });
  function queueSnapshot(input: {
    readonly sequence: number;
    readonly needsYou: ReadonlyArray<ReturnType<typeof question>>;
    readonly waits?: ReadonlyArray<ReturnType<typeof wait>>;
    readonly decisions?: ReadonlyArray<ReturnType<typeof decision>>;
  }): CoordinatorQueueSnapshot {
    const waits = input.waits ?? [];
    const decisions = input.decisions ?? [];
    return {
      sequence: input.sequence,
      counts: {
        openNeedsYou: input.needsYou.filter((item) => item.status === "open").length,
        openWaits: waits.filter((item) => item.status === "open").length,
        activeDecisions: decisions.length,
      },
      needsYou: input.needsYou,
      waits,
      decisions,
    };
  }

  // The settled thread counts on the heading while its question brings it back into the group.
  const groupThreads = [
    shell("root-lead", ROOT),
    shell("root-subagent", null, {
      lineage: {
        parentThreadId: ThreadId.make("root-lead"),
        relationshipToParent: "subagent",
        rootThreadId: ThreadId.make("root-lead"),
      },
    }),
    shell("root-settled", ROOT, { settledOverride: "settled" }),
    shell("sub-worker", SUB),
    shell("other-worker", OTHER),
    shell("quiet-worker", QUIET),
    shell("loose-worker", null),
  ];
  const groupItems = (sequence: number, answered: ReadonlySet<string> = new Set()) => {
    const status = (id: string): Status => (answered.has(id) ? "resolved" : "open");
    return queueSnapshot({
      sequence,
      needsYou: [
        question("ny-root", "root-lead", "Root question", status("ny-root")),
        question("ny-subagent", "root-subagent", "Subagent question", status("ny-subagent")),
        question("ny-sub", "sub-worker", "Sub question", status("ny-sub")),
        question("ny-settled", "root-settled", "Settled question", status("ny-settled")),
        question("ny-other", "other-worker", "Other question"),
        question("ny-loose", "loose-worker", "Loose question"),
        question("ny-idle", "idle-subagent", "Idle subagent question"),
        question("ny-done", "root-lead", "Answered root question", "resolved"),
        question("ny-other-done", "other-worker", "Answered other question", "resolved"),
      ],
      waits: [
        wait("w-sub", "sub-worker", "Sub wait"),
        wait("w-other", "other-worker", "Other wait"),
      ],
      decisions: [
        decision("dec-root", "root-lead", "Root decision"),
        decision("dec-other", "other-worker", "Other decision"),
      ],
    });
  };

  async function renderQueueSidebar(options: {
    readonly threads: ReadonlyArray<EnvironmentThreadShell>;
    readonly snapshot: CoordinatorQueueSnapshot;
    readonly width?: number;
    readonly desktop?: boolean;
    readonly touch?: boolean;
  }) {
    await using stack = new AsyncDisposableStack();
    if (options.touch) {
      const touch = async (enabled: boolean) => {
        await cdp().send("Emulation.setTouchEmulationEnabled", { enabled, maxTouchPoints: 1 });
      };
      await touch(true);
      stack.defer(() => touch(false));
    }
    const style = document.createElement("style");
    style.textContent = appCss;
    document.head.append(style);
    stack.defer(() => style.remove());
    if (options.desktop) {
      await page.viewport(1280, 800);
      stack.defer(async () => {
        await page.viewport(414, 896);
      });
    }
    for (const key of [
      "deva:sidebar:group-focus",
      "deva:sidebar:collapsed-groups",
      "deva:sidebar:snoozed-expanded",
    ]) {
      const previous = window.localStorage.getItem(key);
      stack.defer(() =>
        previous === null
          ? window.localStorage.removeItem(key)
          : window.localStorage.setItem(key, previous),
      );
      window.localStorage.removeItem(key);
    }
    const harness = stack.use(
      createPanelTestHarness({
        environmentId,
        threadId: ThreadId.make("root-lead"),
        snapshot: options.snapshot,
        listed: true,
        threadShells: options.threads,
        // The sidebar reads the app's own catalog too. An empty one starts no host discovery.
        initialValues: [
          [
            environmentCatalog.catalogValueAtom,
            { isReady: true, entries: new Map() },
            { skipInitialRun: true },
          ],
        ],
      }),
    );
    vi.mocked(useProjects).mockReturnValue([proj]);
    vi.mocked(useQuietThreadShells).mockReturnValue([...options.threads]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[environmentId, { environment: { environmentId } } as never]]),
    );
    vi.mocked(useThreadRouteTarget).mockReturnValue(null);
    vi.mocked(useHandleNewThread).mockReturnValue({
      activeDraftThread: null,
      activeThread: null,
      defaultProjectRef: { environmentId, projectId: proj.id },
      defaultProjectFallbackReady: true,
      handleNewThread: vi.fn().mockResolvedValue(null),
      routeDraftId: null,
      routeThreadRef: null,
    });
    stack.defer(() => {
      vi.mocked(useProjects).mockReset();
      vi.mocked(useQuietThreadShells).mockReset();
      vi.mocked(useServerConfigs).mockReset();
      vi.mocked(useThreadRouteTarget).mockReset();
      vi.mocked(useHandleNewThread).mockReset();
    });
    const screen = stack.use(
      await render(
        <RegistryContext value={harness.registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <SharedTooltipProvider>
              <SidebarProvider>
                <div
                  className="flex min-w-0 flex-col overflow-hidden"
                  style={{ height: 560, width: options.width ?? 256 }}
                >
                  <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
                </div>
              </SidebarProvider>
            </SharedTooltipProvider>
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      ),
    );
    const toggle = (groupId: string) =>
      screen.container.querySelector<HTMLButtonElement>(
        `button[data-sidebar-row="group:active:${groupId}"]`,
      );
    const count = (groupId: string, queue: "needs-you" | "waiting-for") =>
      toggle(groupId)
        ?.closest("li")
        ?.querySelector<HTMLButtonElement>(`button[data-group-queue="${queue}"]`) ?? null;
    const indicator = (groupId: string) =>
      toggle(groupId)?.querySelector<HTMLElement>(
        '[data-testid="sidebar-group-coordination-indicator"]',
      ) ?? null;
    return { screen, harness, toggle, count, indicator, stack: stack.move() };
  }

  it("shows a side chat question on its parent and leaves an independent fork alone", async () => {
    const parent = shell("report", null, { title: "Prepare the report" });
    const fork = {
      parentThreadId: parent.id,
      rootThreadId: parent.id,
      relationshipToParent: "fork" as const,
    };
    const { screen, harness, stack } = await renderQueueSidebar({
      desktop: true,
      width: 340,
      threads: [
        parent,
        shell("side", null, { lineage: { ...fork, sideChat: true } }),
        shell("notes", null, { title: "Project notes", lineage: fork }),
        shell("layout", null, { title: "Review the layout", settledOverride: "settled" }),
      ],
      snapshot: queueSnapshot({
        sequence: 1,
        needsYou: [
          question("one", "side", "Which section goes first?"),
          question("two", "layout", "Which layout?"),
        ],
      }),
    });
    await using _stack = stack;
    const row = (id: string) => screen.container.querySelector(`[data-thread-item$="${id}"]`);
    await expect.poll(() => row("report")?.textContent).toContain("Needs you");
    expect(row("layout")?.textContent).toContain("Needs you");
    expect(row("side")).toBeNull();
    await act(() =>
      harness.publish(
        queueSnapshot({ sequence: 2, needsYou: [question("three", "notes", "Which notes?")] }),
      ),
    );
    await expect.poll(() => row("report")?.textContent).not.toContain("Needs you");
    expect(row("notes")?.textContent).toContain("Needs you");
    // Earlier tests may leave the Settled shelf expanded.
    expect(
      screen.container.querySelector(
        '[data-thread-item$=":layout"]:not([data-sidebar-section="settled"])',
      ),
    ).toBeNull();
    expect(row("layout")?.textContent ?? "").not.toContain("Needs you");
  });

  it("counts a closed group, its sub-groups and live answers, and hides a zero count", async () => {
    const { harness, toggle, count, stack } = await renderQueueSidebar({
      threads: groupThreads,
      snapshot: groupItems(1),
    });
    await using _stack = stack;

    await expect.poll(() => count(ROOT.id, "needs-you")?.textContent).toBe("4");
    expect(count(ROOT.id, "waiting-for")?.textContent).toBe("1");
    expect(count(SUB.id, "needs-you")?.textContent).toBe("1");
    expect(count(SUB.id, "waiting-for")?.textContent).toBe("1");
    expect(count(OTHER.id, "needs-you")?.textContent).toBe("1");
    expect(toggle(QUIET.id)).not.toBeNull();
    expect(count(QUIET.id, "needs-you")).toBeNull();
    expect(count(QUIET.id, "waiting-for")).toBeNull();
    // The missing idle subagent counts only in the global queues (issue 248).
    expect(harness.registry.get(harness.runtimeValue.global.globalCountsAtom).openNeedsYou).toBe(7);

    await expect
      .element(page.getByRole("button", { name: `${LONG_NAME}, Needs You, 4 items need you` }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: `${LONG_NAME}, Waiting For, 1 wait` }))
      .toBeVisible();
    expect(toggle(ROOT.id)?.textContent).toContain("Needs You, 4 items need you");
    expect(toggle(ROOT.id)?.textContent).toContain("Waiting For, 1 wait");
    expect(toggle(QUIET.id)?.textContent).not.toContain("Needs You");

    await userEvent.click(toggle(ROOT.id)!);
    await expect.element(toggle(ROOT.id)!).toHaveAttribute("aria-expanded", "false");
    expect(count(ROOT.id, "needs-you")?.textContent).toBe("4");
    expect(count(ROOT.id, "needs-you")?.dataset.urgent).toBe("true");
    expect(count(ROOT.id, "waiting-for")?.dataset.urgent).toBe("false");

    await act(() => harness.publish(groupItems(2, new Set(["ny-root", "ny-settled"]))));
    await expect.poll(() => count(ROOT.id, "needs-you")?.textContent).toBe("2");
    await act(() =>
      harness.publish(groupItems(3, new Set(["ny-root", "ny-settled", "ny-subagent"]))),
    );
    await expect.poll(() => count(ROOT.id, "needs-you")?.textContent).toBe("1");
    // The closed heading draws its one open card in the destructive red, the waits stay muted.
    const probe = document.createElement("span");
    probe.className = "bg-destructive";
    document.body.append(probe);
    const red = getComputedStyle(probe).backgroundColor;
    probe.remove();
    expect(getComputedStyle(count(ROOT.id, "needs-you")!).backgroundColor).toBe(red);
    expect(getComputedStyle(count(ROOT.id, "waiting-for")!).backgroundColor).not.toBe(red);
    await act(() =>
      harness.publish(groupItems(4, new Set(["ny-root", "ny-settled", "ny-subagent", "ny-sub"]))),
    );
    await expect.poll(() => count(ROOT.id, "needs-you")).toBeNull();
    expect(count(ROOT.id, "waiting-for")?.textContent).toBe("1");
    expect(toggle(ROOT.id)?.textContent).not.toContain("Needs You");
  });

  it("opens only the group's queues from a count, on every tab", async () => {
    const { toggle, count, stack } = await renderQueueSidebar({
      threads: groupThreads,
      snapshot: groupItems(1),
    });
    await using _stack = stack;
    await expect.poll(() => count(ROOT.id, "needs-you")?.textContent).toBe("4");

    await userEvent.click(count(ROOT.id, "needs-you")!);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Root question").first()).toBeVisible();
    expect(toggle(ROOT.id)?.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).not.toBe(toggle(ROOT.id));
    expect(document.querySelector('[data-slot="sheet-description"]')?.textContent).toBe(
      `Decisions needing your input, active waits, and recent choices in ${LONG_NAME} and its sub-groups.`,
    );
    await expect
      .element(dialog.getByRole("button", { name: /^Needs You/ }))
      .toHaveAttribute("aria-pressed", "true");
    await expect.element(dialog.getByText("Settled question").first()).toBeVisible();
    await expect.element(dialog.getByText("Subagent question").first()).toBeVisible();
    await expect.element(dialog.getByText("Sub question").first()).toBeVisible();
    for (const hidden of ["Other question", "Loose question", "Idle subagent question"]) {
      expect(dialog.getByText(hidden).elements()).toHaveLength(0);
    }

    await userEvent.click(dialog.getByRole("button", { name: "Show resolved" }));
    await expect.element(dialog.getByText("Answered root question").first()).toBeVisible();
    expect(dialog.getByText("Answered other question").elements()).toHaveLength(0);
    await userEvent.click(dialog.getByRole("button", { name: /^Waiting For/ }));
    await expect.element(dialog.getByText("Sub wait")).toBeVisible();
    expect(dialog.getByText("Other wait").elements()).toHaveLength(0);
    await userEvent.click(dialog.getByRole("button", { name: /^Made Decisions/ }));
    await expect.element(dialog.getByText("Root decision")).toBeVisible();
    expect(dialog.getByText("Other decision").elements()).toHaveLength(0);
  });

  it("opens a count by keyboard and keeps the scope when the group leaves the list", async () => {
    const { harness, toggle, count, stack } = await renderQueueSidebar({
      threads: groupThreads,
      snapshot: groupItems(1),
    });
    await using _stack = stack;
    await expect.poll(() => count(ROOT.id, "waiting-for")?.textContent).toBe("1");

    count(ROOT.id, "waiting-for")!.focus();
    await userEvent.keyboard("{Enter}");
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Sub wait")).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: /^Waiting For/ }))
      .toHaveAttribute("aria-pressed", "true");
    expect(toggle(ROOT.id)?.getAttribute("aria-expanded")).toBe("true");

    // The sheet never falls back to every item.
    await act(() =>
      harness.setThreadShells(
        groupThreads.map((thread) =>
          thread.group?.id === ROOT.id || thread.group?.id === SUB.id
            ? { ...thread, group: null }
            : thread,
        ),
      ),
    );
    await expect
      .poll(() => document.querySelector('[data-slot="sheet-description"]')?.textContent)
      .toBe("This group is not in your thread list now.");
    expect(dialog.getByText("Sub wait").elements()).toHaveLength(0);
    expect(dialog.getByText("Other wait").elements()).toHaveLength(0);
  });

  it("lets a pointer reach both counts past Focus and the menu in a 208 px sidebar", async () => {
    const { screen, toggle, count, stack } = await renderQueueSidebar({
      threads: groupThreads,
      snapshot: groupItems(1),
      width: 208,
      desktop: true,
    });
    await using _stack = stack;
    await expect.poll(() => count(ROOT.id, "needs-you")?.textContent).toBe("4");
    const heading = toggle(ROOT.id)!.closest("li")!;
    expect(heading.querySelector('[data-testid="sidebar-group-focus-button"]')).not.toBeNull();
    const frame = screen.container.querySelector<HTMLElement>('div[style*="width: 208px"]')!;
    expect(frame.scrollWidth).toBeLessThanOrEqual(208);

    // The hover shows the menu button. A click that it or Focus took would fail here.
    await userEvent.hover(toggle(ROOT.id)!);
    await userEvent.click(count(ROOT.id, "waiting-for")!);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Sub wait")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await userEvent.hover(toggle(ROOT.id)!);
    await userEvent.click(count(ROOT.id, "needs-you")!);
    await expect.element(dialog.getByText("Root question").first()).toBeVisible();
    expect(toggle(ROOT.id)?.getAttribute("aria-expanded")).toBe("true");
  });

  it("drops a coordination indicator only while the matching count shows", async () => {
    const ATTENTION = { id: "coord-attention", name: "Attention group" };
    const WAITING = { id: "coord-waiting", name: "Waiting group" };
    const MIXED = { id: "coord-mixed", name: "Mixed group" };
    const threads = [
      shell("attention-parent", ATTENTION, { pendingSubagentRequest: "approval" }),
      shell("attention-child", ATTENTION, {
        hierarchyParentThreadId: ThreadId.make("attention-parent"),
      }),
      shell("waiting-parent", WAITING, { blockedOnThreadWait: true }),
      shell("mixed-parent", MIXED, { blockedOnThreadWait: true }),
    ];
    const items = (sequence: number, answered: boolean) =>
      queueSnapshot({
        sequence,
        needsYou: [
          question(
            "ny-attention",
            "attention-parent",
            "Attention question",
            answered ? "resolved" : "open",
          ),
          question("ny-mixed", "mixed-parent", "Mixed question"),
        ],
        waits: [
          wait("w-waiting", "waiting-parent", "Waiting wait", answered ? "resolved" : "open"),
        ],
      });
    const { harness, count, indicator, stack } = await renderQueueSidebar({
      threads,
      snapshot: items(1, false),
    });
    await using _stack = stack;

    await expect.poll(() => count(ATTENTION.id, "needs-you")?.textContent).toBe("1");
    expect(indicator(ATTENTION.id)).toBeNull();
    expect(count(WAITING.id, "waiting-for")?.textContent).toBe("1");
    expect(indicator(WAITING.id)).toBeNull();
    // A Needs You count does not stand for children that still run.
    expect(count(MIXED.id, "needs-you")?.textContent).toBe("1");
    expect(indicator(MIXED.id)?.dataset.coordinationStatus).toBe("waiting_on_children");

    await act(() => harness.publish(items(2, true)));
    await expect.poll(() => count(ATTENTION.id, "needs-you")).toBeNull();
    await expect
      .poll(() => indicator(ATTENTION.id)?.dataset.coordinationStatus)
      .toBe("child_needs_attention");
    expect(indicator(ATTENTION.id)?.getAttribute("aria-label")).toBe("Child needs you");
    await expect
      .poll(() => indicator(WAITING.id)?.dataset.coordinationStatus)
      .toBe("waiting_on_children");
    expect(count(WAITING.id, "waiting-for")).toBeNull();
  });
  it("moves the coordination details onto the count that replaces the indicator", async () => {
    const LEADS = { id: "coord-leads", name: "Leads group" };
    const running = {
      runtime: {
        status: "running" as const,
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    };
    const threads = [
      shell("lead", LEADS),
      // The review also waits for an approval, a request apart from its card.
      shell("review", LEADS, {
        hierarchyParentThreadId: ThreadId.make("lead"),
        hasPendingApprovals: true,
      }),
      shell("builder", LEADS),
      shell("build", LEADS, { hierarchyParentThreadId: ThreadId.make("builder"), ...running }),
    ];
    const items = (sequence: number, answered: boolean) =>
      queueSnapshot({
        sequence,
        needsYou: [
          question("ny-review", "review", "Review question", answered ? "resolved" : "open"),
        ],
      });
    const { harness, count, indicator, stack } = await renderQueueSidebar({
      threads,
      snapshot: items(1, false),
    });
    await using _stack = stack;

    await expect.poll(() => count(LEADS.id, "needs-you")?.textContent).toBe("1");
    expect(indicator(LEADS.id)).toBeNull();
    expect(count(LEADS.id, "waiting-for")).toBeNull();
    // The running build is not a card, so the hover over the count still names it and its status.
    await userEvent.hover(count(LEADS.id, "needs-you")!);
    const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]')?.textContent ?? "";
    await expect.poll(tooltip).toContain("Child needs you");
    await expect.poll(tooltip).toContain("build");
    await expect.poll(tooltip).toContain("Working");
    await expect.poll(tooltip).toContain("review");
    await userEvent.unhover(count(LEADS.id, "needs-you")!);
    await expect.poll(tooltip).toBe("");
    await userEvent.keyboard("{Tab}");
    count(LEADS.id, "needs-you")!.focus();
    await expect.poll(tooltip).toContain("build");

    await act(() => harness.publish(items(2, true)));
    // The answered card leaves the approval open, so the indicator comes back with both children.
    await expect.poll(() => count(LEADS.id, "needs-you")).toBeNull();
    await expect
      .poll(() => indicator(LEADS.id)?.dataset.coordinationStatus)
      .toBe("child_needs_attention");
    await userEvent.hover(indicator(LEADS.id)!);
    await expect.poll(tooltip).toContain("build");
  });

  it("lets a touch reach the edge of the menu, each count and Focus", async () => {
    const { toggle, count, stack } = await renderQueueSidebar({
      threads: groupThreads,
      snapshot: groupItems(1),
      width: 208,
      desktop: true,
      touch: true,
    });
    await using _stack = stack;
    await expect.poll(() => count(ROOT.id, "waiting-for")?.textContent).toBe("1");
    expect(window.matchMedia("(pointer: coarse)").matches).toBe(true);
    const heading = toggle(ROOT.id)!.closest("li")!;
    const targets = [
      heading.querySelector<HTMLElement>("[data-sidebar-action-for]")!,
      count(ROOT.id, "needs-you")!,
      count(ROOT.id, "waiting-for")!,
      heading.querySelector<HTMLElement>('[data-testid="sidebar-group-focus-button"]')!,
    ];
    for (const target of targets) {
      const box = target.getBoundingClientRect();
      const middle = box.top + box.height / 2;
      for (const x of [box.left + 2, box.right - 2]) {
        const hit = document.elementFromPoint(x, middle)?.closest("button");
        expect(hit, `${target.getAttribute("aria-label")} at ${x}`).toBe(target);
      }
    }
    const red = count(ROOT.id, "needs-you")!.getBoundingClientRect();
    const point = { x: red.right - 2, y: red.top + red.height / 2 };
    await cdp().send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await cdp().send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: /^Needs You/ }))
      .toHaveAttribute("aria-pressed", "true");
  });
});
