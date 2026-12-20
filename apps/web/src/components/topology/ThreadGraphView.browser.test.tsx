import type { EnvironmentProject, EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { scopeThreadRef, scopedThreadKey } from "@deva/client-runtime/environment";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadGroupId,
  ThreadId,
  type ThreadGroup,
} from "@deva/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { makeThreadFixture, type ThreadFixtureOverrides } from "../../test-fixtures";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ThreadGraphView, type TopologySearch } from "./ThreadGraphView";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("project-alpha");

const PROJECT: EnvironmentProject = {
  id: PROJECT_ID,
  environmentId: ENV_ID,
  title: "Deva Code",
  workspaceRoot: "/workspace/deva-code",
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const ROOT_GROUP: ThreadGroup = {
  id: ThreadGroupId.make("group-release"),
  name: "Release v1",
};

const CHILD_GROUP: ThreadGroup = {
  id: ThreadGroupId.make("group-ui"),
  name: "Graph UI",
  parentGroupId: ROOT_GROUP.id,
};

function makeShell(id: string, overrides: ThreadFixtureOverrides = {}): EnvironmentThreadShell {
  return makeThreadFixture({
    environmentId: ENV_ID,
    projectId: PROJECT_ID,
    id: ThreadId.make(id),
    title: id,
    ...overrides,
  });
}

function StatefulGraphHarness(props: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly initialSearch?: TopologySearch;
  readonly onOpenThread?: (thread: EnvironmentThreadShell) => void;
}) {
  const [search, setSearch] = useState<TopologySearch>(props.initialSearch ?? {});
  return (
    <SharedTooltipProvider>
      <div style={{ width: 960, height: 640, display: "flex", flexDirection: "column" }}>
        <ThreadGraphView
          threads={props.threads}
          projects={[PROJECT]}
          environments={[{ environmentId: ENV_ID, label: "Local" }]}
          search={search}
          onSearchChange={setSearch}
          onOpenThread={props.onOpenThread}
          now="2026-06-01T12:00:00.000Z"
        />
      </div>
    </SharedTooltipProvider>
  );
}

describe("ThreadGraphView", () => {
  it("renders nested group clusters, parent-child edges, disconnected roots, and lineage highlights", async () => {
    const parentThread = makeShell("thread-orch", {
      title: "Orch: topology",
      group: ROOT_GROUP,
      hierarchyRole: "orch",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const childThread = makeShell("thread-build", {
      title: "Build: graph view",
      group: CHILD_GROUP,
      hierarchyParentThreadId: parentThread.id,
      hierarchyRole: "build",
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    const singletonThread = makeShell("thread-solo", {
      title: "Standalone scratch",
      createdAt: "2026-01-01T00:03:00.000Z",
    });

    await using screen = await render(
      <StatefulGraphHarness
        threads={[parentThread, childThread, singletonThread]}
        initialSearch={{ dir: "LR" }}
      />,
    );

    const outerGroup = screen.container.querySelector<SVGGElement>(
      `[data-topology-group="${ROOT_GROUP.id}"]`,
    );
    const innerGroup = screen.container.querySelector<SVGGElement>(
      `[data-topology-group="${CHILD_GROUP.id}"]`,
    );
    expect(outerGroup).not.toBeNull();
    expect(innerGroup).not.toBeNull();
    expect(outerGroup?.dataset.groupDepth).toBe("0");
    expect(innerGroup?.dataset.groupDepth).toBe("1");

    const outerRect = outerGroup!.querySelector("rect")!;
    const innerRect = innerGroup!.querySelector("rect")!;
    expect(Number(innerRect.getAttribute("x"))).toBeGreaterThanOrEqual(
      Number(outerRect.getAttribute("x")),
    );
    expect(Number(innerRect.getAttribute("y"))).toBeGreaterThanOrEqual(
      Number(outerRect.getAttribute("y")),
    );

    const parentKey = scopedThreadKey(scopeThreadRef(ENV_ID, parentThread.id));
    const childKey = scopedThreadKey(scopeThreadRef(ENV_ID, childThread.id));
    const soloKey = scopedThreadKey(scopeThreadRef(ENV_ID, singletonThread.id));

    const edge = screen.container.querySelector<SVGPathElement>(
      `[data-topology-edge="${parentKey}->${childKey}"]`,
    );
    expect(edge).not.toBeNull();
    expect(edge?.dataset.edgeKind).toBe("child");

    expect(screen.container.querySelector(`[data-topology-node="${soloKey}"]`)).not.toBeNull();
    expect(screen.getByTestId("topology-counts").element().textContent).toContain("3 threads");
    expect(screen.getByTestId("topology-counts").element().textContent).toContain("2 groups");

    const childButton = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${childKey}"]`,
    )!;
    await userEvent.hover(childButton);
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${parentKey}"]`)
          ?.dataset.lineageHighlighted,
      ).toBe("true");
      expect(edge?.dataset.edgeHighlighted).toBe("true");
      expect(
        screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${soloKey}"]`)
          ?.dataset.lineageHighlighted,
      ).toBe("false");
    });
  });

  it("toggles direction (RADIAL/LR/TB), scope (Active/All), zoom/fit controls, and clicks to navigate", async () => {
    const activeParent = makeShell("thread-parent", {
      title: "Active parent",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const activeChild = makeShell("thread-child", {
      title: "Active child",
      hierarchyParentThreadId: activeParent.id,
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    const settledThread = makeShell("thread-settled", {
      title: "Settled thread",
      settledOverride: "settled",
      createdAt: "2026-01-01T00:03:00.000Z",
    });

    const onOpenThread = vi.fn<(thread: EnvironmentThreadShell) => void>();

    await using screen = await render(
      <StatefulGraphHarness
        threads={[activeParent, activeChild, settledThread]}
        onOpenThread={onOpenThread}
      />,
    );

    const canvas = screen.getByTestId("topology-canvas").element();
    expect(canvas.getAttribute("data-direction")).toBe("RADIAL");
    expect(canvas.getAttribute("data-scope")).toBe("active");

    const settledKey = scopedThreadKey(scopeThreadRef(ENV_ID, settledThread.id));
    const parentKey = scopedThreadKey(scopeThreadRef(ENV_ID, activeParent.id));
    const childKey = scopedThreadKey(scopeThreadRef(ENV_ID, activeChild.id));

    expect(screen.container.querySelector(`[data-topology-node="${settledKey}"]`)).toBeNull();

    // Switch scope to All -> settled thread appears.
    await userEvent.click(screen.getByRole("button", { name: "All" }));
    await vi.waitFor(() => {
      expect(canvas.getAttribute("data-scope")).toBe("all");
      expect(screen.container.querySelector(`[data-topology-node="${settledKey}"]`)).not.toBeNull();
    });

    // Switch direction to LR, then to TB -> child moves below parent instead of to its right.
    await userEvent.click(screen.getByRole("button", { name: "Left to right layout" }));
    await vi.waitFor(() => {
      expect(canvas.getAttribute("data-direction")).toBe("LR");
      expect(screen.container.querySelector('[data-testid="topology-radial-ring"]')).toBeNull();
    });
    const parentBefore = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${parentKey}"]`,
    )!.style.transform;
    const childBefore = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${childKey}"]`,
    )!.style.transform;
    expect(parentBefore).not.toBe(childBefore);

    await userEvent.click(screen.getByRole("button", { name: "Top to bottom layout" }));
    await vi.waitFor(() => {
      expect(canvas.getAttribute("data-direction")).toBe("TB");
      const childAfter = screen.container.querySelector<HTMLButtonElement>(
        `[data-topology-node="${childKey}"]`,
      )!.style.transform;
      expect(childAfter).not.toBe(childBefore);
    });

    // Zoom in, zoom out, and fit to view.
    const zoomEl = screen.getByTestId("topology-zoom-percent").element();
    const initialZoom = zoomEl.textContent;
    await userEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    await vi.waitFor(() => {
      expect(zoomEl.textContent).not.toBe(initialZoom);
    });
    const zoomedIn = zoomEl.textContent;
    await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await vi.waitFor(() => {
      expect(zoomEl.textContent).not.toBe(zoomedIn);
    });
    await userEvent.click(screen.getByRole("button", { name: "Fit graph to view" }));
    await vi.waitFor(() => {
      expect(zoomEl.textContent).toBe(initialZoom);
    });

    // Single click navigates to the thread.
    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${parentKey}"]`)!,
    );
    expect(onOpenThread).toHaveBeenCalledTimes(1);
    expect(onOpenThread.mock.calls[0]?.[0].id).toBe(activeParent.id);
  });

  it("defaults to the radial nexus with rings, group halos, hub spokes, and lineage highlights", async () => {
    const orch = makeShell("thread-orch", {
      title: "Orch: radial",
      group: ROOT_GROUP,
      hierarchyRole: "orch",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const build = makeShell("thread-build", {
      title: "Build: rings",
      group: CHILD_GROUP,
      hierarchyParentThreadId: orch.id,
      hierarchyRole: "build",
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    const solo = makeShell("thread-solo", {
      title: "Standalone scratch",
      createdAt: "2026-01-01T00:03:00.000Z",
    });
    const searches: TopologySearch[] = [];
    function RecordingHarness() {
      const [search, setSearch] = useState<TopologySearch>({ dir: "LR" });
      return (
        <SharedTooltipProvider>
          <div style={{ width: 960, height: 640, display: "flex", flexDirection: "column" }}>
            <ThreadGraphView
              threads={[orch, build, solo]}
              projects={[PROJECT]}
              environments={[{ environmentId: ENV_ID, label: "Local" }]}
              search={search}
              onSearchChange={(next) => {
                searches.push(next);
                setSearch(next);
              }}
              now="2026-06-01T12:00:00.000Z"
            />
          </div>
        </SharedTooltipProvider>
      );
    }

    await using screen = await render(<RecordingHarness />);
    const canvas = screen.getByTestId("topology-canvas").element();
    expect(canvas.getAttribute("data-direction")).toBe("LR");

    // Picking Radial drops `dir` from the search, because RADIAL is the default.
    await userEvent.click(screen.getByRole("button", { name: "Radial nexus layout" }));
    await vi.waitFor(() => {
      expect(canvas.getAttribute("data-direction")).toBe("RADIAL");
    });
    expect(searches.at(-1)?.dir).toBeUndefined();

    expect(
      screen.container.querySelectorAll('[data-testid="topology-radial-ring"]').length,
    ).toBeGreaterThan(0);
    const sectors = screen.container.querySelectorAll<SVGGElement>(
      '[data-testid="topology-radial-group-sector"]',
    );
    expect([...sectors].map((sector) => sector.dataset.topologyGroup).sort()).toEqual(
      [CHILD_GROUP.id, ROOT_GROUP.id].sort(),
    );
    expect(screen.getByTestId("topology-counts").element().textContent).toContain("2 groups");
    expect(screen.container.querySelector('[data-testid="topology-nexus-hub"]')).not.toBeNull();
    expect(
      screen.container.querySelectorAll('[data-testid="topology-radial-hub-edge"]'),
    ).toHaveLength(2);

    const orchKey = scopedThreadKey(scopeThreadRef(ENV_ID, orch.id));
    const buildKey = scopedThreadKey(scopeThreadRef(ENV_ID, build.id));
    const soloKey = scopedThreadKey(scopeThreadRef(ENV_ID, solo.id));
    const edge = screen.container.querySelector<SVGPathElement>(
      `[data-topology-edge="${orchKey}->${buildKey}"]`,
    );
    expect(edge?.getAttribute("d")).toMatch(/^M [\d.]+ [\d.]+ C /);

    await userEvent.hover(
      screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${buildKey}"]`)!,
    );
    await vi.waitFor(() => {
      expect(edge?.dataset.edgeHighlighted).toBe("true");
      expect(
        screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${orchKey}"]`)
          ?.dataset.lineageHighlighted,
      ).toBe("true");
      expect(
        screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${soloKey}"]`)
          ?.dataset.lineageHighlighted,
      ).toBe("false");
      const lineageSectorsLit = [...sectors].every(
        (sector) => sector.getAttribute("opacity") === "1",
      );
      expect(lineageSectorsLit).toBe(true);
    });
  });

  it("centers a single root without a nexus hub in radial mode", async () => {
    const root = makeShell("thread-root", { title: "Owner: root" });
    const child = makeShell("thread-child", {
      title: "Child",
      hierarchyParentThreadId: root.id,
    });
    await using screen = await render(<StatefulGraphHarness threads={[root, child]} />);
    expect(screen.getByTestId("topology-canvas").element().getAttribute("data-direction")).toBe(
      "RADIAL",
    );
    expect(screen.container.querySelector('[data-testid="topology-nexus-hub"]')).toBeNull();
    expect(screen.container.querySelectorAll('[data-testid="topology-radial-ring"]')).toHaveLength(
      1,
    );
  });

  it("renders a subtle pin badge on group-pinned threads and omits it on unpinned threads", async () => {
    const ownerThread = makeShell("thread-owner", {
      title: "Owner: release",
      group: ROOT_GROUP,
      groupPinnedAt: "2026-06-01T10:00:00.000Z",
      hierarchyRole: "owner",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const workerThread = makeShell("thread-worker", {
      title: "Build: task",
      group: CHILD_GROUP,
      hierarchyParentThreadId: ownerThread.id,
      hierarchyRole: "build",
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    const staleUngrouped = makeShell("thread-stale", {
      title: "Stale ungrouped",
      groupPinnedAt: "2026-06-01T10:00:00.000Z",
      createdAt: "2026-01-01T00:03:00.000Z",
    });

    await using screen = await render(
      <StatefulGraphHarness threads={[ownerThread, workerThread, staleUngrouped]} />,
    );

    const ownerKey = scopedThreadKey(scopeThreadRef(ENV_ID, ownerThread.id));
    const workerKey = scopedThreadKey(scopeThreadRef(ENV_ID, workerThread.id));
    const staleKey = scopedThreadKey(scopeThreadRef(ENV_ID, staleUngrouped.id));

    const ownerNode = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${ownerKey}"]`,
    )!;
    const workerNode = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${workerKey}"]`,
    )!;
    const staleNode = screen.container.querySelector<HTMLButtonElement>(
      `[data-topology-node="${staleKey}"]`,
    )!;

    const pinBadge = ownerNode.querySelector('[data-testid="topology-node-pinned"]');
    expect(pinBadge).not.toBeNull();
    expect(pinBadge?.textContent).toBe("Pinned to top of Release v1");
    expect(workerNode.querySelector('[data-testid="topology-node-pinned"]')).toBeNull();
    expect(staleNode.querySelector('[data-testid="topology-node-pinned"]')).toBeNull();
  });

  it("displays Waiting · N children and Child needs you coordination chips with child details tooltip", async () => {
    const runningRuntime = {
      status: "running" as const,
      activeRunId: RunId.make("run-active"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex",
      lastError: null,
      updatedAt: "2026-06-01T12:00:00.000Z",
    };

    const waitingParent = makeShell("parent-waiting", {
      title: "Orch: waiting parent",
      hierarchyRole: "orch",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const workingChildA = makeShell("child-work-a", {
      title: "Build: api worker",
      hierarchyParentThreadId: waitingParent.id,
      hierarchyRole: "build",
      runtime: runningRuntime,
      createdAt: "2026-01-01T00:02:00.000Z",
    });
    const workingChildB = makeShell("child-work-b", {
      title: "Test: integration suite",
      hierarchyParentThreadId: waitingParent.id,
      hierarchyRole: "test",
      runtime: runningRuntime,
      createdAt: "2026-01-01T00:03:00.000Z",
    });

    const attentionParent = makeShell("parent-attention", {
      title: "Owner: release",
      hierarchyRole: "owner",
      createdAt: "2026-01-01T00:04:00.000Z",
    });
    const approvalChild = makeShell("child-approval", {
      title: "Build: deploy gate",
      hierarchyParentThreadId: attentionParent.id,
      hierarchyRole: "build",
      hasPendingApprovals: true,
      createdAt: "2026-01-01T00:05:00.000Z",
    });

    await using screen = await render(
      <StatefulGraphHarness
        threads={[waitingParent, workingChildA, workingChildB, attentionParent, approvalChild]}
      />,
    );

    const waitingParentKey = scopedThreadKey(scopeThreadRef(ENV_ID, waitingParent.id));
    const attentionParentKey = scopedThreadKey(scopeThreadRef(ENV_ID, attentionParent.id));

    const waitingStatusChip = screen.container.querySelector<HTMLElement>(
      `[data-topology-node="${waitingParentKey}"] [data-testid="topology-node-status"]`,
    )!;
    expect(waitingStatusChip).not.toBeNull();
    expect(waitingStatusChip.textContent).toBe("Waiting · 2 children");

    const attentionStatusChip = screen.container.querySelector<HTMLElement>(
      `[data-topology-node="${attentionParentKey}"] [data-testid="topology-node-status"]`,
    )!;
    expect(attentionStatusChip).not.toBeNull();
    expect(attentionStatusChip.textContent).toBe("Child needs you");

    // Hovering the waiting parent's chip opens the shared tooltip with active child titles & states.
    await userEvent.hover(waitingStatusChip);
    await vi.waitFor(
      () => {
        const tooltipPopup = document.querySelector('[data-slot="tooltip-popup"]');
        const tooltipText = tooltipPopup?.textContent ?? "";
        expect(tooltipText).toContain("Waiting on 2 active children");
        expect(tooltipText).toContain("Build: api worker");
        expect(tooltipText).toContain("Test: integration suite");
        expect(tooltipText).toContain("Working");
      },
      { timeout: 2000 },
    );

    // Hovering the attention parent's chip updates the tooltip to show the child awaiting approval.
    await userEvent.hover(attentionStatusChip);
    await vi.waitFor(
      () => {
        const tooltipPopup = document.querySelector('[data-slot="tooltip-popup"]');
        const tooltipText = tooltipPopup?.textContent ?? "";
        expect(tooltipText).toContain("Child needs you");
        expect(tooltipText).toContain("Build: deploy gate");
        expect(tooltipText).toContain("Approval");
      },
      { timeout: 2000 },
    );
  });

  // regression: #27 review F1 and F5, rolled-up child fields became the parent's own chip.
  it("labels parents by their children's state, not by rolled-up proxy fields", async () => {
    const owner = makeShell("owner", {
      title: "Owner: release",
      hierarchyRole: "owner",
      createdAt: "2026-01-01T00:01:00.000Z",
    });
    const approvalOrch: EnvironmentThreadShell = {
      ...makeShell("orch-approval", {
        title: "Orch: approvals",
        hierarchyParentThreadId: owner.id,
        hierarchyRole: "orch",
        createdAt: "2026-01-01T00:02:00.000Z",
      }),
      pendingSubagentRequest: "approval",
    };
    const subagent = makeShell("subagent", {
      title: "Subagent: lint",
      lineage: {
        parentThreadId: approvalOrch.id,
        relationshipToParent: "subagent",
        rootThreadId: approvalOrch.id,
      },
      hasPendingApprovals: true,
      createdAt: "2026-01-01T00:03:00.000Z",
    });
    const remoteOrch: EnvironmentThreadShell = {
      ...makeShell("orch-remote", {
        title: "Orch: remote",
        hierarchyParentThreadId: owner.id,
        hierarchyRole: "orch",
        createdAt: "2026-01-01T00:04:00.000Z",
      }),
      remoteWorking: true,
    };
    const remoteChild = makeShell("remote-child", {
      title: "Build: remote",
      delegatedFrom: { environmentId: ENV_ID, threadId: remoteOrch.id, title: "Orch: remote" },
      runtime: {
        status: "running",
        activeRunId: RunId.make("run-remote"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: "Codex",
        lastError: null,
        updatedAt: "2026-06-01T12:00:00.000Z",
      },
      createdAt: "2026-01-01T00:05:00.000Z",
    });
    const idleRemoteParent: EnvironmentThreadShell = {
      ...makeShell("idle-remote", {
        title: "Idle remote parent",
        createdAt: "2026-01-01T00:06:00.000Z",
      }),
      remoteWorking: true,
    };
    const idleRequestParent: EnvironmentThreadShell = {
      ...makeShell("idle-request", {
        title: "Idle request parent",
        createdAt: "2026-01-01T00:07:00.000Z",
      }),
      pendingSubagentRequest: "approval",
    };

    await using screen = await render(
      <StatefulGraphHarness
        threads={[
          owner,
          approvalOrch,
          subagent,
          remoteOrch,
          remoteChild,
          idleRemoteParent,
          idleRequestParent,
        ]}
      />,
    );
    const chip = (thread: EnvironmentThreadShell) =>
      screen.container.querySelector<HTMLElement>(
        `[data-topology-node="${scopedThreadKey(scopeThreadRef(ENV_ID, thread.id))}"] [data-testid="topology-node-status"]`,
      )!;

    expect(chip(approvalOrch).textContent).toBe("Child needs you");
    expect(chip(remoteOrch).textContent).toBe("Waiting · 1 child");
    expect(chip(idleRemoteParent).textContent).toBe("Waiting · 1 child");
    expect(chip(idleRequestParent).textContent).toBe("Child needs you");
    expect(chip(owner).textContent).toBe("Child needs you");

    for (const thread of [owner, approvalOrch, remoteOrch]) {
      const card = chip(thread).closest<HTMLElement>("[data-topology-node]")!;
      expect(chip(thread).getBoundingClientRect().right).toBeLessThanOrEqual(
        card.getBoundingClientRect().right,
      );
    }
  });

  // regression: #27 review F4, snoozed and settled nodes read "Waiting on PR".
  it("shows Snoozed and Settled before a watched PR wait", async () => {
    const watchedPr = {
      host: "github.com",
      repository: "deva/deva-code",
      number: 7,
      url: "https://github.com/deva/deva-code/pull/7",
      source: "created" as const,
      linkedAt: "2026-06-01T10:00:00.000Z",
      snapshot: null,
      stack: null,
      watch: {
        startedAt: "2026-06-01T10:00:00.000Z",
        headSha: "abc123",
        failedChecks: [],
        passed: false,
        passedChecks: [],
        remarksThrough: "2026-06-01T10:00:00.000Z",
        remarkIds: [],
        conflicting: false,
        wakes: 0,
      },
    };
    const snoozed: EnvironmentThreadShell = {
      ...makeShell("snoozed-pr", { title: "Snoozed PR thread" }),
      snoozedUntil: "2026-06-02T09:00:00.000Z",
      snoozedAt: "2026-06-01T11:00:00.000Z",
      pullRequests: [watchedPr],
    };
    const settled: EnvironmentThreadShell = {
      ...makeShell("settled-pr", { title: "Settled PR thread" }),
      settledOverride: "settled",
      pullRequests: [watchedPr],
    };
    const waiting: EnvironmentThreadShell = {
      ...makeShell("waiting-pr", { title: "Waiting PR thread" }),
      pullRequests: [watchedPr],
    };

    await using screen = await render(
      <StatefulGraphHarness
        threads={[snoozed, settled, waiting]}
        initialSearch={{ scope: "all" }}
      />,
    );
    const chip = (thread: EnvironmentThreadShell) =>
      screen.container.querySelector<HTMLElement>(
        `[data-topology-node="${scopedThreadKey(scopeThreadRef(ENV_ID, thread.id))}"] [data-testid="topology-node-status"]`,
      )!;

    expect(chip(snoozed).textContent).toBe("Snoozed");
    expect(chip(settled).textContent).toBe("Settled");
    expect(chip(waiting).textContent).toBe("Waiting on PR");
  });

  describe("delegated tasks versus provider lookups", () => {
    const keyOf = (thread: EnvironmentThreadShell) =>
      scopedThreadKey(scopeThreadRef(ENV_ID, thread.id));

    function makeChild(
      id: string,
      parent: EnvironmentThreadShell,
      creationSource: "server" | "provider",
      overrides: ThreadFixtureOverrides = {},
    ): EnvironmentThreadShell {
      const base = makeShell(id, {
        lineage: {
          rootThreadId: parent.id,
          parentThreadId: parent.id,
          relationshipToParent: "subagent",
        },
        ...overrides,
      });
      return { ...base, source: { ...base.source, creationSource } };
    }

    it("shows tasks by default, hides lookups until the toggle is on, and labels each", async () => {
      const parent = makeShell("parent", { title: "Orch: parent", hierarchyRole: "orch" });
      const task = makeChild("task", parent, "server", { title: "Task child" });
      const lookup = makeChild("lookup", parent, "provider", { title: "Lookup child" });

      await using screen = await render(<StatefulGraphHarness threads={[parent, task, lookup]} />);
      const node = (thread: EnvironmentThreadShell) =>
        screen.container.querySelector<HTMLElement>(`[data-topology-node="${keyOf(thread)}"]`);

      expect(node(task)).not.toBeNull();
      expect(node(lookup)).toBeNull();
      const taskBadge = node(task)!.querySelector<HTMLElement>(
        '[data-testid="topology-node-origin"]',
      );
      expect(taskBadge?.dataset.originKind).toBe("task");
      expect(taskBadge?.textContent).toBe("Task");

      await userEvent.click(screen.getByRole("button", { name: "Show provider lookups" }));

      const lookupBadge = node(lookup)?.querySelector<HTMLElement>(
        '[data-testid="topology-node-origin"]',
      );
      expect(lookupBadge?.dataset.originKind).toBe("lookup");
      expect(lookupBadge?.textContent).toBe("Lookup");
      expect(node(task)).not.toBeNull();
    });

    it("opens a task node when it is clicked", async () => {
      const parent = makeShell("parent", { title: "Orch: parent" });
      const task = makeChild("task", parent, "server", { title: "Task child" });
      const onOpenThread = vi.fn();

      await using screen = await render(
        <StatefulGraphHarness threads={[parent, task]} onOpenThread={onOpenThread} />,
      );
      await userEvent.click(
        screen.container.querySelector<HTMLButtonElement>(`[data-topology-node="${keyOf(task)}"]`)!,
      );

      expect(onOpenThread).toHaveBeenCalledWith(expect.objectContaining({ id: task.id }));
    });

    it("keeps ungrouped tasks and their descendants inside a group filter", async () => {
      const member = makeShell("member", { title: "Orch: member", group: ROOT_GROUP });
      const task = makeChild("task", member, "server", { title: "Task child" });
      const subTask = makeChild("sub-task", task, "server", { title: "Task grandchild" });
      const outsider = makeShell("outsider", { title: "Outside the group" });

      await using screen = await render(
        <StatefulGraphHarness
          threads={[member, task, subTask, outsider]}
          initialSearch={{ group: ROOT_GROUP.id }}
        />,
      );
      const has = (thread: EnvironmentThreadShell) =>
        screen.container.querySelector(`[data-topology-node="${keyOf(thread)}"]`) !== null;

      expect(has(member)).toBe(true);
      expect(has(task)).toBe(true);
      expect(has(subTask)).toBe(true);
      expect(has(outsider)).toBe(false);
    });
  });

  it("fits a dense 260-node radial graph cleanly inside a 960x640 canvas without clamping overflow", async () => {
    const threads: EnvironmentThreadShell[] = [];
    for (let i = 0; i < 260; i += 1) {
      const parentIndex = i === 0 ? null : Math.floor((i - 1) / 4);
      threads.push(
        makeShell(`radial-260-${i}`, {
          title: `Thread ${i}`,
          ...(parentIndex !== null
            ? { hierarchyParentThreadId: ThreadId.make(`radial-260-${parentIndex}`) }
            : {}),
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        }),
      );
    }

    await using screen = await render(<StatefulGraphHarness threads={threads} />);

    const canvas = screen.getByTestId("topology-canvas").element() as HTMLElement;
    expect(canvas.dataset.direction).toBe("RADIAL");

    // 260-node radial bounds (~18,084px) require ~3.1% scale at 960x640, below MIN_SCALE (5%).
    const zoomEl = screen.getByTestId("topology-zoom-percent").element();
    await vi.waitFor(() => {
      const pct = Number.parseInt(zoomEl.textContent ?? "100", 10);
      expect(pct).toBeGreaterThanOrEqual(1);
      expect(pct).toBeLessThan(5);
    });
    const zoomOutBtn = screen.getByRole("button", { name: "Zoom out" }).element();
    expect(zoomOutBtn).toBeDisabled();
  });
});
