import { useAtomValue } from "@effect/atom-react";
import { coordinatorQueuesGlobal } from "~/state/coordinatorQueues";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import type { EnvironmentProject, EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { effectiveSnoozed } from "@deva/client-runtime/state/thread-settled";
import {
  buildThreadGroupTree,
  formatGroupBreadcrumb,
  groupSubtreeIds,
  layoutThreadTopologyGraph,
  resolveThreadCoordinationStates,
  withDelegatedTaskDescendants,
  type ThreadTopologyGraphLayout,
  type TopologyGraphDirection,
  type TopologyGraphNode,
} from "@deva/client-runtime/state/thread-topology";
import type { EnvironmentId, ScopedThreadRef } from "@deva/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { isElectron } from "~/env";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { isEditableFocused } from "../../lib/editableFocus";
import { observeResize } from "../../lib/observeResize";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { useProjects, useQuietThreadShells } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { isThreadPoppedOut, revealThreadPopout } from "../../threadPopoutStore";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { SidebarInset } from "../ui/sidebar";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ThreadGraphNode } from "./ThreadGraphNode";
import { ThreadGraphRadialBackdrop, ThreadGraphRadialHub } from "./ThreadGraphRadialLayers";
import {
  ThreadGraphToolbar,
  type TopologyEnvironmentOption,
  type TopologyGraphScope,
  type TopologyGroupOption,
} from "./ThreadGraphToolbar";

export interface TopologySearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly group?: string | undefined;
  readonly focus?: string | undefined;
  readonly scope?: TopologyGraphScope | undefined;
  readonly subagents?: boolean | undefined;
  readonly dir?: TopologyGraphDirection | undefined;
}

const MIN_SCALE = 0.05;
const FIT_MIN_SCALE = 0.01;
const MAX_SCALE = 1.75;
const ZOOM_STEP = 1.2;
const KEYBOARD_PAN_STEP = 80;
const FIT_PADDING = 40;
const CULLING_NODE_THRESHOLD = 80;
const CULLING_OVERSCAN_PX = 240;
const GRAPH_GROUP_PADDING = 28;

interface ViewportState {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

interface CanvasSize {
  readonly width: number;
  readonly height: number;
}

interface DragPanState {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly originX: number;
  readonly originY: number;
  readonly scale: number;
  nextX: number;
  nextY: number;
  rafId: number;
}

function clampScale(scale: number, minScale = MIN_SCALE): number {
  return Math.min(MAX_SCALE, Math.max(minScale, Math.round(scale * 1000) / 1000));
}

function computeFitViewport(
  bounds: { readonly width: number; readonly height: number },
  canvasSize: CanvasSize,
): ViewportState {
  if (bounds.width <= 0 || bounds.height <= 0 || canvasSize.width <= 0 || canvasSize.height <= 0) {
    return { x: FIT_PADDING, y: FIT_PADDING, scale: 1 };
  }
  const availableW = Math.max(120, canvasSize.width - FIT_PADDING * 2);
  const availableH = Math.max(120, canvasSize.height - FIT_PADDING * 2);
  const raw = Math.min(1, availableW / bounds.width, availableH / bounds.height);
  // Floor to thousandths so rounding never pushes wide radial bounds past the canvas edge.
  const scale = Math.min(MAX_SCALE, Math.max(FIT_MIN_SCALE, Math.floor(raw * 1000) / 1000));
  const x = Math.round((canvasSize.width - bounds.width * scale) / 2);
  const y = Math.round((canvasSize.height - bounds.height * scale) / 2);
  return { x, y, scale };
}

function computeFocusViewport(
  node: Pick<TopologyGraphNode<EnvironmentThreadShell>, "x" | "y" | "width" | "height">,
  canvasSize: CanvasSize,
  scale = 1,
): ViewportState {
  const clamped = clampScale(scale);
  const centerX = node.x + node.width / 2;
  const centerY = node.y + node.height / 2;
  return {
    x: Math.round(canvasSize.width / 2 - centerX * clamped),
    y: Math.round(canvasSize.height / 2 - centerY * clamped),
    scale: clamped,
  };
}

function collectLineageKeys(
  layout: ThreadTopologyGraphLayout<EnvironmentThreadShell>,
  rootKey: string | null,
): ReadonlySet<string> | null {
  if (rootKey === null || !layout.hierarchy.nodesByKey.has(rootKey)) return null;
  const result = new Set<string>([rootKey]);
  let cursor = layout.hierarchy.nodesByKey.get(rootKey)?.parentKey ?? null;
  while (cursor !== null && !result.has(cursor)) {
    result.add(cursor);
    cursor = layout.hierarchy.nodesByKey.get(cursor)?.parentKey ?? null;
  }
  const stack = [...(layout.hierarchy.nodesByKey.get(rootKey)?.childKeys ?? [])];
  while (stack.length > 0) {
    const childKey = stack.pop()!;
    if (result.has(childKey)) continue;
    result.add(childKey);
    const childNode = layout.hierarchy.nodesByKey.get(childKey);
    if (childNode) {
      for (const grandChildKey of childNode.childKeys) {
        stack.push(grandChildKey);
      }
    }
  }
  return result;
}

function rectsIntersect(
  a: { readonly minX: number; readonly maxX: number; readonly minY: number; readonly maxY: number },
  b: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): boolean {
  return b.x + b.width >= a.minX && b.x <= a.maxX && b.y + b.height >= a.minY && b.y <= a.maxY;
}

function collectOrderedGroupOptions(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<TopologyGroupOption> {
  const tree = buildThreadGroupTree(threads);
  const options: TopologyGroupOption[] = [];
  const visit = (groupId: string) => {
    const node = tree.nodesById.get(groupId);
    if (!node) return;
    options.push({
      id: groupId,
      label: formatGroupBreadcrumb(groupId, tree),
    });
    for (const childId of node.childGroupIds) {
      visit(childId);
    }
  };
  for (const rootId of tree.rootGroupIds) {
    visit(rootId);
  }
  return options;
}

export interface ThreadGraphViewProps {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly search: TopologySearch;
  readonly onSearchChange: (next: TopologySearch) => void;
  readonly onOpenThread?: ((thread: EnvironmentThreadShell) => void) | undefined;
  readonly onContextMenuThread?:
    | ((thread: EnvironmentThreadShell, position: { x: number; y: number }) => void)
    | undefined;
  readonly now?: string | undefined;
}

export function ThreadGraphView({
  threads,
  projects,
  environments,
  search,
  onSearchChange,
  onOpenThread,
  onContextMenuThread,
  now: nowProp,
}: ThreadGraphViewProps) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = nowProp ?? `${nowMinute}:00.000Z`;
  const direction: TopologyGraphDirection =
    search.dir === "LR" || search.dir === "TB" ? search.dir : "RADIAL";
  const scope: TopologyGraphScope = search.scope === "all" ? "all" : "active";
  const showSubagents = search.subagents === true;
  const activeEnvId = search.env ?? null;
  const activeProjectId = search.project ?? null;
  const activeGroupId = search.group ?? null;
  const focusedKey = search.focus ?? null;

  const projectByScopedKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByScopedKey.set(`${project.environmentId}:${project.id}`, project);
  }
  const environmentLabelById = new Map<string, string>();
  const environmentOptions: TopologyEnvironmentOption[] = environments.map((environment) => {
    environmentLabelById.set(environment.environmentId, environment.label);
    return { id: environment.environmentId, label: environment.label };
  });
  const showEnvironmentBadge = environments.length > 1;

  const baseThreads = threads.filter((thread) => {
    if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
    if (activeEnvId !== null && thread.environmentId !== activeEnvId) return false;
    if (activeProjectId !== null && thread.projectId !== activeProjectId) return false;
    if (scope === "active") {
      if (thread.settledOverride === "settled") return false;
      if (effectiveSnoozed(thread, { now })) return false;
    }
    return true;
  });

  const groupOptions = collectOrderedGroupOptions(baseThreads);
  const fullGroupTree = buildThreadGroupTree(baseThreads);
  const filteredThreads =
    activeGroupId === null
      ? baseThreads
      : (() => {
          const allowedGroupIds = new Set(groupSubtreeIds(fullGroupTree, activeGroupId));
          if (allowedGroupIds.size === 0) return [];
          // A delegated task with no group follows its parent into the filtered view.
          return withDelegatedTaskDescendants(
            baseThreads,
            baseThreads.filter(
              (thread) => thread.group != null && allowedGroupIds.has(thread.group.id),
            ),
          );
        })();

  // Tasks show by default. The Subagents toggle adds provider-native lookups only.
  const layout = layoutThreadTopologyGraph(filteredThreads, {
    direction,
    includeSubagents: showSubagents,
    includeDelegatedTasks: true,
    groupPadding: GRAPH_GROUP_PADDING,
  });
  const openNeedsYouThreadKeys = useAtomValue(coordinatorQueuesGlobal.openNeedsYouThreadKeysAtom);
  const coordinationByThreadKey = resolveThreadCoordinationStates(threads, {
    now,
    openNeedsYouThreadKeys,
  });

  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [viewport, setViewport] = useState<ViewportState>({
    x: FIT_PADDING,
    y: FIT_PADDING,
    scale: 1,
  });
  const [canvasSize, setCanvasSize] = useState<CanvasSize>({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const worldRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<ViewportState>(viewport);
  const canvasSizeRef = useRef<CanvasSize>(canvasSize);
  const dragRef = useRef<DragPanState | null>(null);
  const autoFitKeyRef = useRef<string | null>(null);

  const commitViewport = useStableCallback((next: ViewportState) => {
    viewportRef.current = next;
    setViewport(next);
  });

  const fitToView = useStableCallback(() => {
    const size = canvasSizeRef.current;
    commitViewport(computeFitViewport(layout.bounds, size));
  });

  const effectiveMinScale = Math.min(
    MIN_SCALE,
    computeFitViewport(layout.bounds, canvasSize).scale,
  );

  const zoomAtPoint = useStableCallback(
    (nextScaleRaw: number, clientX?: number, clientY?: number) => {
      const current = viewportRef.current;
      const nextScale = clampScale(nextScaleRaw, effectiveMinScale);
      if (nextScale === current.scale) return;
      const canvas = canvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const pivotX =
        clientX !== undefined && rect !== undefined
          ? clientX - rect.left
          : canvasSizeRef.current.width / 2;
      const pivotY =
        clientY !== undefined && rect !== undefined
          ? clientY - rect.top
          : canvasSizeRef.current.height / 2;
      const ratio = nextScale / current.scale;
      commitViewport({
        x: Math.round(pivotX - (pivotX - current.x) * ratio),
        y: Math.round(pivotY - (pivotY - current.y) * ratio),
        scale: nextScale,
      });
    },
  );

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- tracks canvas container geometry from ResizeObserver for fit-to-view and viewport culling
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const syncSize = () => {
      const next = { width: canvas.clientWidth, height: canvas.clientHeight };
      if (
        next.width === canvasSizeRef.current.width &&
        next.height === canvasSizeRef.current.height
      ) {
        return;
      }
      canvasSizeRef.current = next;
      setCanvasSize(next);
    };
    syncSize();
    return observeResize(canvas, syncSize);
  }, []);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- attaches a non-passive wheel listener so cursor-centered zoom can prevent page scroll
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const current = viewportRef.current;
      const factor = Math.exp(-event.deltaY * 0.0018);
      zoomAtPoint(current.scale * factor, event.clientX, event.clientY);
    };
    canvas.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", handleWheel);
    };
  }, [zoomAtPoint]);

  const autoFitKey = `${direction}|${scope}|${showSubagents}|${activeEnvId ?? ""}|${activeProjectId ?? ""}|${activeGroupId ?? ""}|${focusedKey ?? ""}|${layout.nodes.length > 0 ? "1" : "0"}`;
  const focusedNode = focusedKey !== null ? (layout.nodesByKey.get(focusedKey) ?? null) : null;

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- auto-centers the viewport when layout inputs or focus change after the canvas has measured
  useEffect(() => {
    if (canvasSize.width <= 0 || canvasSize.height <= 0) return;
    if (autoFitKeyRef.current === autoFitKey) return;
    autoFitKeyRef.current = autoFitKey;
    if (focusedNode !== null) {
      commitViewport(computeFocusViewport(focusedNode, canvasSize, 1));
    } else {
      commitViewport(computeFitViewport(layout.bounds, canvasSize));
    }
  }, [autoFitKey, canvasSize, commitViewport, focusedNode, layout.bounds]);

  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- cancels any pending rAF pan frame on unmount
  useEffect(() => {
    return () => {
      const drag = dragRef.current;
      if (drag && drag.rafId !== 0) {
        cancelAnimationFrame(drag.rafId);
      }
      if (worldRef.current) {
        worldRef.current.style.willChange = "";
      }
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("[data-topology-node]")) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(event.pointerId);
    const current = viewportRef.current;
    dragRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      originX: current.x,
      originY: current.y,
      scale: current.scale,
      nextX: current.x,
      nextY: current.y,
      rafId: 0,
    };
    if (worldRef.current) {
      worldRef.current.style.willChange = "transform";
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.nextX = Math.round(drag.originX + (event.clientX - drag.startClientX));
    drag.nextY = Math.round(drag.originY + (event.clientY - drag.startClientY));
    if (drag.rafId === 0) {
      drag.rafId = requestAnimationFrame(() => {
        const activeDrag = dragRef.current;
        if (!activeDrag) return;
        activeDrag.rafId = 0;
        if (worldRef.current) {
          worldRef.current.style.transform = `translate3d(${activeDrag.nextX}px, ${activeDrag.nextY}px, 0) scale(${activeDrag.scale})`;
        }
      });
    }
  };

  const finishPointerDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.rafId !== 0) {
      cancelAnimationFrame(drag.rafId);
    }
    dragRef.current = null;
    if (worldRef.current) {
      worldRef.current.style.willChange = "";
    }
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(event.pointerId)) {
      canvas.releasePointerCapture(event.pointerId);
    }
    commitViewport({ x: drag.nextX, y: drag.nextY, scale: drag.scale });
  };

  const handleCanvasKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isEditableFocused(event.target)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    switch (event.key) {
      case "+":
      case "=":
        event.preventDefault();
        zoomAtPoint(viewportRef.current.scale * ZOOM_STEP);
        return;
      case "-":
      case "_":
        event.preventDefault();
        zoomAtPoint(viewportRef.current.scale / ZOOM_STEP);
        return;
      case "0":
        event.preventDefault();
        fitToView();
        return;
      case "ArrowUp":
        event.preventDefault();
        commitViewport({ ...viewportRef.current, y: viewportRef.current.y + KEYBOARD_PAN_STEP });
        return;
      case "ArrowDown":
        event.preventDefault();
        commitViewport({ ...viewportRef.current, y: viewportRef.current.y - KEYBOARD_PAN_STEP });
        return;
      case "ArrowLeft":
        event.preventDefault();
        commitViewport({ ...viewportRef.current, x: viewportRef.current.x + KEYBOARD_PAN_STEP });
        return;
      case "ArrowRight":
        event.preventDefault();
        commitViewport({ ...viewportRef.current, x: viewportRef.current.x - KEYBOARD_PAN_STEP });
        return;
      case "Escape":
        if (hoveredKey !== null || focusedKey !== null) {
          event.preventDefault();
          setHoveredKey(null);
          if (focusedKey !== null) {
            onSearchChange({ ...search, focus: undefined });
          }
        }
        return;
    }
  };

  const handleSelectNode = useStableCallback((node: TopologyGraphNode<EnvironmentThreadShell>) => {
    onOpenThread?.(node.thread);
  });

  const handleContextMenuNode = useStableCallback(
    (node: TopologyGraphNode<EnvironmentThreadShell>, position: { x: number; y: number }) => {
      onContextMenuThread?.(node.thread, position);
    },
  );

  const handleHoverChange = useStableCallback((threadKey: string | null) => {
    setHoveredKey(threadKey);
  });

  const activeLineageRootKey = hoveredKey ?? focusedKey;
  const highlightedKeys = collectLineageKeys(layout, activeLineageRootKey);

  const shouldCull =
    layout.nodes.length > CULLING_NODE_THRESHOLD && canvasSize.width > 0 && canvasSize.height > 0;
  const visibleWorldRect = shouldCull
    ? {
        minX: (-CULLING_OVERSCAN_PX - viewport.x) / viewport.scale,
        maxX: (canvasSize.width + CULLING_OVERSCAN_PX - viewport.x) / viewport.scale,
        minY: (-CULLING_OVERSCAN_PX - viewport.y) / viewport.scale,
        maxY: (canvasSize.height + CULLING_OVERSCAN_PX - viewport.y) / viewport.scale,
      }
    : null;

  const visibleNodes = visibleWorldRect
    ? layout.nodes.filter(
        (node) =>
          node.threadKey === focusedKey ||
          node.threadKey === hoveredKey ||
          rectsIntersect(visibleWorldRect, node),
      )
    : layout.nodes;

  const visibleNodeKeys = visibleWorldRect
    ? new Set(visibleNodes.map((node) => node.threadKey))
    : null;

  const visibleGroupBoxes = visibleWorldRect
    ? layout.groupBoxes.filter((box) => rectsIntersect(visibleWorldRect, box))
    : layout.groupBoxes;

  const visibleEdges = visibleWorldRect
    ? layout.edges.filter((edge) => {
        const source = layout.nodesByKey.get(edge.sourceKey);
        const target = layout.nodesByKey.get(edge.targetKey);
        if (!source || !target) return false;
        const minX = Math.min(source.x, target.x);
        const minY = Math.min(source.y, target.y);
        const maxX = Math.max(source.x + source.width, target.x + target.width);
        const maxY = Math.max(source.y + source.height, target.y + target.height);
        return rectsIntersect(visibleWorldRect, {
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
        });
      })
    : layout.edges;

  const hasFilters =
    activeEnvId !== null ||
    activeProjectId !== null ||
    activeGroupId !== null ||
    scope === "active";
  const svgWidth = Math.max(1, layout.bounds.width + FIT_PADDING * 2);
  const svgHeight = Math.max(1, layout.bounds.height + FIT_PADDING * 2);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <ThreadGraphToolbar
        zoomPercent={Math.round(viewport.scale * 100)}
        canZoomIn={viewport.scale < MAX_SCALE}
        canZoomOut={viewport.scale > effectiveMinScale}
        direction={direction}
        scope={scope}
        showSubagents={showSubagents}
        environmentId={activeEnvId}
        environmentOptions={environmentOptions}
        groupId={activeGroupId}
        groupOptions={groupOptions}
        visibleThreadCount={layout.nodes.length}
        visibleGroupCount={
          layout.radial !== null ? layout.radial.groupSectors.length : layout.groupBoxes.length
        }
        onFitToView={fitToView}
        onZoomIn={() => zoomAtPoint(viewportRef.current.scale * ZOOM_STEP)}
        onZoomOut={() => zoomAtPoint(viewportRef.current.scale / ZOOM_STEP)}
        onDirectionChange={(nextDir) =>
          onSearchChange({ ...search, dir: nextDir === "RADIAL" ? undefined : nextDir })
        }
        onScopeChange={(nextScope) =>
          onSearchChange({ ...search, scope: nextScope === "active" ? undefined : nextScope })
        }
        onShowSubagentsChange={(nextShow) =>
          onSearchChange({ ...search, subagents: nextShow ? true : undefined })
        }
        onEnvironmentChange={(nextEnv) =>
          onSearchChange({ ...search, env: nextEnv ?? undefined, group: undefined })
        }
        onGroupChange={(nextGroup) => onSearchChange({ ...search, group: nextGroup ?? undefined })}
      />

      {layout.nodes.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <NetworkIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No threads to map</T>
              </EmptyTitle>
              <EmptyDescription>
                {hasFilters ? (
                  <T>No threads match the current scope and filters.</T>
                ) : (
                  <T>Start a thread or group threads together to see their topology here.</T>
                )}
              </EmptyDescription>
            </EmptyHeader>
            {hasFilters ? (
              <EmptyContent className="flex-row justify-center">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    onSearchChange({
                      dir: search.dir,
                      scope: "all",
                      subagents: search.subagents,
                    })
                  }
                >
                  <T>Show all threads</T>
                </Button>
              </EmptyContent>
            ) : null}
          </Empty>
        </div>
      ) : (
        <div
          ref={canvasRef}
          data-testid="topology-canvas"
          data-direction={direction}
          data-scope={scope}
          tabIndex={0}
          role="region"
          aria-label={gt`Thread topology graph`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishPointerDrag}
          onPointerCancel={finishPointerDrag}
          onKeyDown={handleCanvasKeyDown}
          className="relative min-h-0 flex-1 cursor-grab overflow-hidden bg-background outline-none select-none active:cursor-grabbing focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <div
            ref={worldRef}
            data-testid="topology-world"
            className="absolute top-0 left-0 origin-top-left"
            style={{
              transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.scale})`,
            }}
          >
            <svg
              aria-hidden="true"
              data-testid="topology-svg-layer"
              width={svgWidth}
              height={svgHeight}
              className="pointer-events-none absolute top-0 left-0 overflow-visible"
            >
              {layout.radial !== null ? (
                <ThreadGraphRadialBackdrop
                  radial={layout.radial}
                  highlightedKeys={highlightedKeys}
                />
              ) : null}

              {visibleGroupBoxes.map((box) => {
                const isActiveGroup =
                  highlightedKeys !== null &&
                  box.memberKeys.some((key) => highlightedKeys.has(key));
                const isGroupDimmed = highlightedKeys !== null && !isActiveGroup;
                return (
                  <g
                    key={box.groupId}
                    data-topology-group={box.groupId}
                    data-group-depth={box.depth}
                    opacity={isGroupDimmed ? 0.45 : 1}
                  >
                    <rect
                      x={box.x}
                      y={box.y}
                      width={box.width}
                      height={box.height}
                      rx={12}
                      ry={12}
                      fill="var(--color-muted)"
                      fillOpacity={box.depth === 0 ? 0.28 : 0.44}
                      stroke={isActiveGroup ? "var(--color-primary)" : "var(--color-border)"}
                      strokeOpacity={isActiveGroup ? 0.65 : 0.9}
                      strokeWidth={isActiveGroup ? 1.5 : 1}
                    />
                    <text
                      x={box.x + 12}
                      y={box.y + 17}
                      fill="var(--color-muted-foreground)"
                      fontSize={11}
                      fontWeight={600}
                    >
                      {`${box.group.name} (${box.totalMemberCount})`}
                    </text>
                  </g>
                );
              })}

              {visibleEdges.map((edge) => {
                const isEdgeHighlighted =
                  highlightedKeys !== null &&
                  highlightedKeys.has(edge.sourceKey) &&
                  highlightedKeys.has(edge.targetKey);
                const isEdgeDimmed = highlightedKeys !== null && !isEdgeHighlighted;
                const dashArray =
                  edge.kind === "child" ? undefined : edge.kind === "subagent" ? "3 3" : "6 4";
                return (
                  <path
                    key={edge.id}
                    data-topology-edge={edge.id}
                    data-edge-kind={edge.kind}
                    data-edge-highlighted={isEdgeHighlighted ? "true" : "false"}
                    d={edge.path}
                    fill="none"
                    stroke={
                      isEdgeHighlighted ? "var(--color-primary)" : "var(--color-muted-foreground)"
                    }
                    strokeWidth={isEdgeHighlighted ? 2 : 1.5}
                    strokeOpacity={isEdgeHighlighted ? 0.95 : isEdgeDimmed ? 0.18 : 0.55}
                    strokeDasharray={dashArray}
                    strokeLinecap="round"
                  />
                );
              })}

              {layout.radial !== null ? (
                <ThreadGraphRadialHub
                  radial={layout.radial}
                  highlightedKeys={highlightedKeys}
                  visibleKeys={visibleNodeKeys}
                />
              ) : null}
            </svg>

            {visibleNodes.map((node) => {
              const isFocused = focusedKey !== null && node.threadKey === focusedKey;
              const isInActiveLineage =
                highlightedKeys !== null && highlightedKeys.has(node.threadKey);
              const isDimmed = highlightedKeys !== null && !isInActiveLineage;
              const project =
                projectByScopedKey.get(`${node.thread.environmentId}:${node.thread.projectId}`) ??
                null;
              const environmentLabel =
                environmentLabelById.get(node.thread.environmentId) ?? node.thread.environmentId;
              return (
                <ThreadGraphNode
                  key={node.threadKey}
                  node={node}
                  coordination={coordinationByThreadKey.get(node.threadKey)}
                  project={project}
                  environmentLabel={environmentLabel}
                  showEnvironmentBadge={showEnvironmentBadge}
                  isFocused={isFocused}
                  isInActiveLineage={isInActiveLineage}
                  isDimmed={isDimmed}
                  now={now}
                  onSelect={handleSelectNode}
                  onHoverChange={handleHoverChange}
                  onContextMenu={handleContextMenuNode}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface TopologyContextMenuTarget {
  readonly requestId: number;
  readonly threadRef: ScopedThreadRef;
  readonly projectCwd: string | null;
  readonly position: { readonly x: number; readonly y: number };
}

function ThreadGraphContextMenuHost({ target }: { readonly target: TopologyContextMenuTarget }) {
  const { openMenu, closeMenu } = useThreadActionMenu({
    threadRef: target.threadRef,
    projectCwd: target.projectCwd,
  });
  const openAtTarget = useStableCallback(() => {
    openMenu({ x: target.position.x, y: target.position.y }, "mouse");
  });
  const closeCurrent = useStableCallback(() => {
    closeMenu();
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- triggers the imperative thread context menu for the right-clicked graph node
  useEffect(() => {
    openAtTarget();
    return closeCurrent;
  }, [closeCurrent, openAtTarget]);
  return null;
}

export function TopologyPage() {
  const gt = useGT();
  const search = useSearch({ from: "/_chat/topology" });
  const navigate = useNavigate();
  const view = useOwnerWindow();
  const threads = useQuietThreadShells();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const [contextMenuTarget, setContextMenuTarget] = useState<TopologyContextMenuTarget | null>(
    null,
  );
  const contextMenuRequestIdRef = useRef(0);

  const projectByScopedKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByScopedKey.set(`${project.environmentId}:${project.id}`, project);
  }

  const handleSearchChange = (next: TopologySearch) => {
    void navigate({ to: "/topology", search: next, replace: true });
  };

  const handleOpenThread = (thread: EnvironmentThreadShell) => {
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const routeRef = resolveThreadOpenRoute(threadRef, thread, view !== window);
    if (isThreadPoppedOut(routeRef)) {
      revealThreadPopout(routeRef);
      return;
    }
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(routeRef),
    });
  };

  const handleContextMenuThread = (
    thread: EnvironmentThreadShell,
    position: { x: number; y: number },
  ) => {
    const project = projectByScopedKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null;
    contextMenuRequestIdRef.current += 1;
    setContextMenuTarget({
      requestId: contextMenuRequestIdRef.current,
      threadRef: scopeThreadRef(thread.environmentId, thread.id),
      projectCwd: project?.workspaceRoot ?? null,
      position,
    });
  };

  return (
    <SidebarInset
      {...workspaceAreaProps("topology", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Topology breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <WorkspaceBreadcrumbText>
                  <T>Thread topology</T>
                </WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <ThreadGraphView
          threads={threads}
          projects={projects}
          environments={environments.map((environment) => ({
            environmentId: environment.environmentId,
            label: environment.label,
          }))}
          search={search}
          onSearchChange={handleSearchChange}
          onOpenThread={handleOpenThread}
          onContextMenuThread={handleContextMenuThread}
        />
      </div>
      {contextMenuTarget ? (
        <ThreadGraphContextMenuHost key={contextMenuTarget.requestId} target={contextMenuTarget} />
      ) : null}
    </SidebarInset>
  );
}
