import {
  createMemoryLayoutState,
  cullMemoryLayoutViewport,
  getMemoryNodeNeighborhood,
  pinMemoryLayoutNode,
  reheatMemoryLayout,
  releaseMemoryLayoutNode,
  stepMemoryLayout,
  type MemoryGraphEdge,
  type MemoryGraphEdgeKind,
  type MemoryGraphNode,
  type MemoryGraphViewModel,
  type MemoryLayoutNode,
  type MemoryLayoutState,
  type MemoryViewportRect,
} from "@deva/client-runtime/state/memoryGraph";
import type { KiokuSirkeRecordStatus } from "@deva/contracts";
import { part, plural, T, useGT, Var } from "gt-react";
import { Maximize2Icon, MinusIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

interface CameraState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

type DragInteraction =
  | {
      readonly kind: "pan";
      readonly pointerId: number;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startPanX: number;
      readonly startPanY: number;
      moved: boolean;
    }
  | {
      readonly kind: "node";
      readonly pointerId: number;
      readonly nodeId: string;
      readonly startClientX: number;
      readonly startClientY: number;
      moved: boolean;
    };

const DEFAULT_VIEWPORT: ViewportSize = { width: 920, height: 600 };
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 2.6;
const STEPS_PER_FRAME = 8;
const DRAG_THRESHOLD_PX = 4;

function clampZoom(value: number): number {
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, value));
}

function computeFitCamera(bounds: MemoryViewportRect, viewport: ViewportSize): CameraState {
  const padding = 72;
  const contentWidth = Math.max(80, bounds.maxX - bounds.minX);
  const contentHeight = Math.max(80, bounds.maxY - bounds.minY);
  const availWidth = Math.max(160, viewport.width - padding * 2);
  const availHeight = Math.max(160, viewport.height - padding * 2);
  const zoom = clampZoom(Math.min(1.25, availWidth / contentWidth, availHeight / contentHeight));
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  return {
    x: viewport.width / 2 - centerX * zoom,
    y: viewport.height / 2 - centerY * zoom,
    zoom,
  };
}

function truncateLabel(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(1, maxLength - 1))}…`;
}

function hexagonPoints(radius: number): string {
  const points: Array<string> = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i - Math.PI / 6;
    points.push(
      `${(Math.cos(angle) * radius).toFixed(2)},${(Math.sin(angle) * radius).toFixed(2)}`,
    );
  }
  return points.join(" ");
}

function sirkeStatusClasses(status: KiokuSirkeRecordStatus): {
  readonly fill: string;
  readonly stroke: string;
  readonly dashed: boolean;
} {
  switch (status) {
    case "winner":
    case "go":
    case "passed":
    case "merged-in":
      return {
        fill: "fill-success/20",
        stroke: "stroke-success",
        dashed: false,
      };
    case "pruned":
    case "no-go":
    case "failed":
    case "closed":
      return {
        fill: "fill-destructive/15",
        stroke: "stroke-destructive/80",
        dashed: status === "pruned" || status === "closed",
      };
    case "escalated":
    case "parked":
      return {
        fill: "fill-warning/20",
        stroke: "stroke-warning",
        dashed: false,
      };
    case "running":
    case "open":
      return {
        fill: "fill-info/20",
        stroke: "stroke-info",
        dashed: false,
      };
  }
}

function nodeToneClasses(node: MemoryGraphNode): {
  readonly fill: string;
  readonly stroke: string;
  readonly dashed: boolean;
} {
  switch (node.kind) {
    case "fact": {
      if (node.fact.retired) {
        return {
          fill: "fill-muted/60",
          stroke: "stroke-muted-foreground/60",
          dashed: true,
        };
      }
      switch (node.fact.type) {
        case "decision":
          return {
            fill: "fill-primary/20",
            stroke: "stroke-primary",
            dashed: false,
          };
        case "project":
          return {
            fill: "fill-info/20",
            stroke: "stroke-info",
            dashed: false,
          };
        case "reference":
          return {
            fill: "fill-success/20",
            stroke: "stroke-success",
            dashed: false,
          };
        case "user":
          return {
            fill: "fill-warning/20",
            stroke: "stroke-warning",
            dashed: false,
          };
      }
    }
    case "problem": {
      switch (node.problem.status) {
        case "open":
          return {
            fill: "fill-destructive/20",
            stroke: "stroke-destructive",
            dashed: false,
          };
        case "resolved":
          return {
            fill: "fill-success/20",
            stroke: "stroke-success",
            dashed: false,
          };
        case "closed":
          return {
            fill: "fill-muted/60",
            stroke: "stroke-muted-foreground/70",
            dashed: true,
          };
      }
    }
    case "attempt": {
      if (node.attempt.status === "pending") {
        return {
          fill: "fill-warning/20",
          stroke: "stroke-warning",
          dashed: true,
        };
      }
      switch (node.attempt.verdict) {
        case "pass":
          return {
            fill: "fill-success/20",
            stroke: "stroke-success",
            dashed: false,
          };
        case "fail":
          return {
            fill: "fill-destructive/20",
            stroke: "stroke-destructive",
            dashed: false,
          };
        case "partial":
          return {
            fill: "fill-info/20",
            stroke: "stroke-info",
            dashed: false,
          };
        default:
          return {
            fill: "fill-muted/70",
            stroke: "stroke-muted-foreground",
            dashed: false,
          };
      }
    }
    case "sirke_loop":
      return {
        fill: "fill-info/20",
        stroke: "stroke-info",
        dashed: false,
      };
    case "sirke_record":
      return sirkeStatusClasses(node.sirkeRecord.status);
  }
}

function edgeToneClass(kind: MemoryGraphEdgeKind): {
  readonly stroke: string;
  readonly dashArray?: string;
} {
  switch (kind) {
    case "contradicts":
      return { stroke: "stroke-destructive/75", dashArray: "5 4" };
    case "supersedes":
      return { stroke: "stroke-warning/80" };
    case "belongs_to":
      return { stroke: "stroke-primary/70" };
    case "relates_to":
      return { stroke: "stroke-foreground/45" };
    case "shared_tag":
      return { stroke: "stroke-muted-foreground/35", dashArray: "2 4" };
    case "problem_attempt":
      return { stroke: "stroke-warning/65" };
    case "problem_sirke_loop":
      return { stroke: "stroke-primary/65" };
    case "sirke_loop_record":
    case "sirke_record_parent":
      return { stroke: "stroke-info/65" };
  }
}

function edgeShortLabel(edge: MemoryGraphEdge): string {
  if (edge.label && edge.label.trim().length > 0) {
    return truncateLabel(edge.label.trim(), 22);
  }
  switch (edge.kind) {
    case "relates_to":
    case "supersedes":
    case "contradicts":
    case "belongs_to":
      return edge.kind.replace("_", " ");
    case "shared_tag":
    case "problem_attempt":
    case "problem_sirke_loop":
    case "sirke_loop_record":
    case "sirke_record_parent":
      return "";
  }
}

function viewModelLayoutKey(viewModel: MemoryGraphViewModel): string {
  const nodePart = viewModel.nodes
    .map((node) => `${node.id}:${node.kind}:${node.retired ? 1 : 0}`)
    .join(",");
  const edgePart = viewModel.edges.map((edge) => edge.id).join(",");
  return `${viewModel.layer}|${nodePart}|${edgePart}`;
}

export interface MemoryGraphCanvasProps {
  readonly viewModel: MemoryGraphViewModel;
  readonly selectedNodeId: string | null;
  readonly onSelectNode: (nodeId: string | null) => void;
}

export function MemoryGraphCanvas({
  viewModel,
  selectedNodeId,
  onSelectNode,
}: MemoryGraphCanvasProps) {
  const gt = useGT();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragInteraction | null>(null);
  const cameraRef = useRef<CameraState>({
    x: DEFAULT_VIEWPORT.width / 2,
    y: DEFAULT_VIEWPORT.height / 2,
    zoom: 1,
  });
  const fittedLayoutKeyRef = useRef<string | null>(null);

  const [viewport, setViewport] = useState<ViewportSize>(DEFAULT_VIEWPORT);
  const [camera, setCamera] = useState<CameraState>(() => ({
    x: DEFAULT_VIEWPORT.width / 2,
    y: DEFAULT_VIEWPORT.height / 2,
    zoom: 1,
  }));
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);

  const layoutKey = viewModelLayoutKey(viewModel);
  const [trackedLayoutKey, setTrackedLayoutKey] = useState(layoutKey);
  const [layoutState, setLayoutState] = useState<MemoryLayoutState>(() =>
    createMemoryLayoutState(viewModel),
  );
  if (trackedLayoutKey !== layoutKey) {
    setTrackedLayoutKey(layoutKey);
    setLayoutState(createMemoryLayoutState(viewModel));
  }

  // Keep cameraRef aligned for wheel/drag handlers without touching refs during render.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- syncs latest camera coordinates into ref for imperative wheel and drag handlers
  useEffect(() => {
    cameraRef.current = camera;
  }, [camera]);

  // Measure the canvas viewport so culling and fit-to-view track panel resizes.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- subscribes to external ResizeObserver on the canvas container
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const syncSize = (width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      setViewport((prev) =>
        Math.abs(prev.width - width) < 1 && Math.abs(prev.height - height) < 1
          ? prev
          : { width, height },
      );
    };
    const rect = element.getBoundingClientRect();
    syncSize(rect.width, rect.height);
    return observeResize(element, ([entry]) => {
      if (!entry) return;
      syncSize(entry.contentRect.width, entry.contentRect.height);
    });
  }, []);

  // Bounded damped physics loop: schedules a single rAF only while unsettled and stops immediately on settle.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- steps bounded layout simulation frames and cancels immediately once settled
  useEffect(() => {
    if (layoutState.settled) return;
    const frameId = window.requestAnimationFrame(() => {
      setLayoutState((current) => {
        if (current.settled) return current;
        let next = current;
        for (let step = 0; step < STEPS_PER_FRAME && !next.settled; step += 1) {
          next = stepMemoryLayout(next);
        }
        return next;
      });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [layoutState]);

  // Fit the camera once per graph topology after its initial settle so nodes start centered in view.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- aligns initial camera viewport to settled graph bounds once per graph topology
  useEffect(() => {
    if (!layoutState.settled || layoutState.nodes.length === 0) return;
    if (fittedLayoutKeyRef.current === layoutKey) return;
    fittedLayoutKeyRef.current = layoutKey;
    setCamera(computeFitCamera(layoutState.bounds, viewport));
  }, [layoutState.settled, layoutState.bounds, layoutState.nodes.length, layoutKey, viewport]);

  // Non-passive wheel zoom centered on cursor coordinates.
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- registers non-passive wheel listener on the SVG container for cursor-centered zoom
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const cursorX = event.clientX - rect.left;
      const cursorY = event.clientY - rect.top;
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setCamera((current) => {
        const nextZoom = clampZoom(current.zoom * factor);
        const ratio = nextZoom / current.zoom;
        return {
          x: cursorX - (cursorX - current.x) * ratio,
          y: cursorY - (cursorY - current.y) * ratio,
          zoom: nextZoom,
        };
      });
    };
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const worldViewport: MemoryViewportRect = {
    minX: -camera.x / camera.zoom,
    minY: -camera.y / camera.zoom,
    maxX: (viewport.width - camera.x) / camera.zoom,
    maxY: (viewport.height - camera.y) / camera.zoom,
  };

  const culled = cullMemoryLayoutViewport(layoutState, viewModel.edges, worldViewport, 96);
  const activeHoverId =
    hoveredNodeId !== null && viewModel.nodeById.has(hoveredNodeId) ? hoveredNodeId : null;
  const neighborhood = getMemoryNodeNeighborhood(viewModel.edges, activeHoverId);

  const layoutNodeById = new Map<string, MemoryLayoutNode>();
  for (const node of layoutState.nodes) {
    layoutNodeById.set(node.id, node);
  }

  const clientToWorld = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const current = cameraRef.current;
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - current.x) / current.zoom,
      y: (clientY - rect.top - current.y) / current.zoom,
    };
  };

  const handleCanvasPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    if (event.target !== event.currentTarget) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const current = cameraRef.current;
    dragRef.current = {
      kind: "pan",
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPanX: current.x,
      startPanY: current.y,
      moved: false,
    };
  };

  const handleNodePointerDown = (nodeId: string, event: PointerEvent<SVGGElement>) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    svgRef.current?.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind: "node",
      pointerId: event.pointerId,
      nodeId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      moved: false,
    };
  };

  const handleCanvasPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startClientX;
    const dy = event.clientY - drag.startClientY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    drag.moved = true;

    if (drag.kind === "pan") {
      setCamera((current) => ({
        ...current,
        x: drag.startPanX + dx,
        y: drag.startPanY + dy,
      }));
      return;
    }

    const world = clientToWorld(event.clientX, event.clientY);
    setLayoutState((current) => pinMemoryLayoutNode(current, drag.nodeId, world.x, world.y));
  };

  const finishDrag = (event: PointerEvent<SVGSVGElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    if (drag === null || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    if (drag.kind === "node") {
      if (drag.moved) {
        setLayoutState((current) => releaseMemoryLayoutNode(current, drag.nodeId));
      } else if (!cancelled) {
        onSelectNode(drag.nodeId);
      }
      return;
    }

    if (!drag.moved && !cancelled) {
      onSelectNode(null);
    }
  };

  const handleNodeKeyDown = (nodeId: string, event: KeyboardEvent<SVGGElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelectNode(nodeId);
    }
  };

  const zoomBy = (factor: number) => {
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    setCamera((current) => {
      const nextZoom = clampZoom(current.zoom * factor);
      const ratio = nextZoom / current.zoom;
      return {
        x: cx - (cx - current.x) * ratio,
        y: cy - (cy - current.y) * ratio,
        zoom: nextZoom,
      };
    });
  };

  const handleFitView = () => {
    if (layoutState.nodes.length === 0) return;
    setCamera(computeFitCamera(layoutState.bounds, viewport));
  };

  const handleReheat = () => {
    setLayoutState((current) => reheatMemoryLayout(current, 0.55));
  };

  const zoomPercent = Math.round(camera.zoom * 100);
  const nodeCount = viewModel.nodes.length;
  const edgeCount = viewModel.edges.length;

  return (
    <div
      ref={containerRef}
      data-testid="memory-graph-canvas"
      data-settled={layoutState.settled ? "true" : "false"}
      data-iterations={String(layoutState.iteration)}
      data-layer={viewModel.layer}
      className="relative flex min-h-0 flex-1 select-none overflow-hidden bg-background"
    >
      <svg
        ref={svgRef}
        role="img"
        aria-label={gt`Memory mindmap graph`}
        className="size-full cursor-grab touch-none active:cursor-grabbing"
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={(event) => finishDrag(event, false)}
        onPointerCancel={(event) => finishDrag(event, true)}
      >
        <defs>
          <pattern
            id="memory-dot-grid"
            width={28}
            height={28}
            patternUnits="userSpaceOnUse"
            patternTransform={`translate(${camera.x % 28}, ${camera.y % 28})`}
          >
            <circle cx={1} cy={1} r={1} className="fill-border/60" />
          </pattern>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="url(#memory-dot-grid)"
          className="pointer-events-none"
        />
        <g transform={`translate(${camera.x}, ${camera.y}) scale(${camera.zoom})`}>
          <g data-memory-edges="true">
            {culled.edges.map((edge) => {
              const source = layoutNodeById.get(edge.source);
              const target = layoutNodeById.get(edge.target);
              if (source === undefined || target === undefined) return null;
              const focusState =
                activeHoverId === null
                  ? "idle"
                  : neighborhood.edgeIds.has(edge.id)
                    ? "incident"
                    : "dimmed";
              const tone = edgeToneClass(edge.kind);
              const label = edgeShortLabel(edge);
              const showLabel =
                label.length > 0 &&
                (focusState === "incident" || (!edge.derived && camera.zoom >= 0.85));
              const midX = (source.x + target.x) / 2;
              const midY = (source.y + target.y) / 2;
              return (
                <g
                  key={edge.id}
                  data-edge-id={edge.id}
                  data-edge-kind={edge.kind}
                  data-focus-state={focusState}
                  className={cn(
                    "pointer-events-none transition-opacity duration-150",
                    focusState === "dimmed"
                      ? "opacity-10"
                      : focusState === "incident"
                        ? "opacity-100"
                        : edge.derived
                          ? "opacity-45"
                          : "opacity-75",
                  )}
                >
                  <line
                    x1={source.x}
                    y1={source.y}
                    x2={target.x}
                    y2={target.y}
                    strokeWidth={focusState === "incident" ? 2.2 : edge.derived ? 1 : 1.5}
                    strokeDasharray={tone.dashArray}
                    className={tone.stroke}
                  />
                  {showLabel ? (
                    <text
                      x={midX}
                      y={midY - 4}
                      textAnchor="middle"
                      className="fill-muted-foreground font-mono text-3xs font-medium"
                    >
                      {label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>

          <g data-memory-nodes="true">
            {culled.nodes.map((layoutNode) => {
              const node = viewModel.nodeById.get(layoutNode.id);
              if (node === undefined) return null;
              const isSelected = selectedNodeId === node.id;
              const focusState =
                activeHoverId === null
                  ? "idle"
                  : node.id === activeHoverId
                    ? "focused"
                    : neighborhood.neighborIds.has(node.id)
                      ? "neighbor"
                      : "dimmed";
              const tone = nodeToneClasses(node);
              const r = layoutNode.radius;
              const shortTitle = truncateLabel(node.label, 28);
              const aliasCount = node.kind === "problem" ? node.problem.aliases.length : 0;

              return (
                <g
                  key={node.id}
                  transform={`translate(${layoutNode.x}, ${layoutNode.y})`}
                  data-testid={`memory-node-${node.id}`}
                  data-node-id={node.id}
                  data-node-kind={node.kind}
                  data-focus-state={focusState}
                  data-selected={isSelected ? "true" : "false"}
                  data-retired={node.retired ? "true" : "false"}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.id}: ${node.label}`}
                  className={cn(
                    "cursor-pointer outline-none transition-opacity duration-150 focus-visible:opacity-100",
                    focusState === "dimmed"
                      ? "opacity-20"
                      : node.retired && focusState === "idle" && !isSelected
                        ? "opacity-65"
                        : "opacity-100",
                  )}
                  onPointerDown={(event) => handleNodePointerDown(node.id, event)}
                  onPointerEnter={() => setHoveredNodeId(node.id)}
                  onPointerLeave={() =>
                    setHoveredNodeId((current) => (current === node.id ? null : current))
                  }
                  onKeyDown={(event) => handleNodeKeyDown(node.id, event)}
                >
                  <title>{`${node.id} · ${node.label} (${node.subtitle})`}</title>
                  {isSelected || focusState === "focused" ? (
                    <circle
                      r={r + 6}
                      fill="none"
                      className="stroke-primary/70"
                      strokeWidth={isSelected ? 2.2 : 1.6}
                    />
                  ) : null}

                  {node.kind === "fact" ? (
                    <circle
                      r={r}
                      strokeWidth={isSelected || focusState === "neighbor" ? 2.2 : 1.6}
                      strokeDasharray={tone.dashed ? "4 3" : undefined}
                      className={cn(tone.fill, tone.stroke)}
                    />
                  ) : node.kind === "problem" ? (
                    <polygon
                      points={hexagonPoints(r)}
                      strokeWidth={isSelected || focusState === "neighbor" ? 2.4 : 1.8}
                      strokeDasharray={tone.dashed ? "4 3" : undefined}
                      className={cn(tone.fill, tone.stroke)}
                    />
                  ) : node.kind === "attempt" ? (
                    <rect
                      x={-r}
                      y={-r * 0.78}
                      width={r * 2}
                      height={r * 1.56}
                      rx={5}
                      strokeWidth={isSelected || focusState === "neighbor" ? 2.2 : 1.6}
                      strokeDasharray={tone.dashed ? "4 3" : undefined}
                      className={cn(tone.fill, tone.stroke)}
                    />
                  ) : node.kind === "sirke_loop" ? (
                    <>
                      <circle
                        r={r + 3}
                        fill="none"
                        strokeWidth={1.2}
                        strokeDasharray="3 3"
                        className="stroke-info/55"
                      />
                      <circle
                        r={r - 1}
                        strokeWidth={isSelected || focusState === "neighbor" ? 2.2 : 1.6}
                        className={cn(tone.fill, tone.stroke)}
                      />
                    </>
                  ) : (
                    <rect
                      x={-r * 1.15}
                      y={-r * 0.85}
                      width={r * 2.3}
                      height={r * 1.7}
                      rx={7}
                      strokeWidth={isSelected || focusState === "neighbor" ? 2.2 : 1.6}
                      strokeDasharray={tone.dashed ? "4 3" : undefined}
                      className={cn(tone.fill, tone.stroke)}
                    />
                  )}

                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="pointer-events-none fill-foreground font-mono text-3xs font-semibold"
                  >
                    {node.kind === "sirke_record" && node.axis
                      ? node.axis
                      : truncateLabel(node.id, 6)}
                  </text>

                  {aliasCount > 0 ? (
                    <g transform={`translate(${r - 2}, ${-r + 2})`} className="pointer-events-none">
                      <circle r={8} className="fill-background stroke-border" strokeWidth={1} />
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        className="fill-foreground font-mono text-4xs font-semibold"
                      >
                        {`+${aliasCount}`}
                      </text>
                    </g>
                  ) : null}

                  <text
                    y={r + 13}
                    textAnchor="middle"
                    className={cn(
                      "pointer-events-none text-2xs",
                      isSelected || focusState === "focused" || focusState === "neighbor"
                        ? "fill-foreground font-medium"
                        : "fill-muted-foreground font-normal",
                    )}
                  >
                    {shortTitle}
                  </text>
                </g>
              );
            })}
          </g>
        </g>
      </svg>

      <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/90 px-2.5 py-1.5 text-xs text-muted-foreground shadow-xs backdrop-blur-xs">
        <span className="font-mono tabular-nums">
          {gt`${plural(
            { count: nodeCount },
            { one: part`${{ count: nodeCount }} node`, other: part`${{ count: nodeCount }} nodes` },
          )}`}
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">
          {gt`${plural(
            { count: edgeCount },
            { one: part`${{ count: edgeCount }} edge`, other: part`${{ count: edgeCount }} edges` },
          )}`}
        </span>
        <span aria-hidden="true">·</span>
        <span className="font-mono tabular-nums">{`${zoomPercent}%`}</span>
        {layoutState.settled ? (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-success-foreground">
              <T>Settled</T>
            </span>
          </>
        ) : (
          <>
            <span aria-hidden="true">·</span>
            <span>
              <T>
                Settling (<Var>{layoutState.iteration}</Var>)
              </T>
            </span>
          </>
        )}
      </div>

      <div className="absolute right-3 bottom-3 flex items-center gap-1 rounded-lg border border-border/70 bg-background/90 p-1 shadow-xs backdrop-blur-xs">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={gt`Zoom in`}
          onClick={() => zoomBy(1.2)}
        >
          <PlusIcon />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={gt`Zoom out`}
          onClick={() => zoomBy(1 / 1.2)}
        >
          <MinusIcon />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={gt`Fit to view`}
          onClick={handleFitView}
        >
          <Maximize2Icon />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={gt`Reheat layout`}
          onClick={handleReheat}
        >
          <RefreshCwIcon />
        </Button>
      </div>
    </div>
  );
}
