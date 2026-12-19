import type { SwarmBoardMember, SwarmBoardMentionEdge } from "@deva/contracts";
import {
  computeMentionGraphLayout,
  type SwarmGraphEdge,
} from "@deva/client-runtime/state/swarm-board";
import { T, useGT } from "gt-react";
import { useId, type KeyboardEvent } from "react";

import { cn } from "~/lib/utils";

import { swarmStateFillClass } from "./swarmBoard.logic";

const GRAPH_WIDTH = 320;
const GRAPH_HEIGHT = 260;
const NODE_RADIUS = 14;

/**
 * The edge moved sideways when its reverse edge exists, so A to B and B to A draw as two lines.
 * The normal flips with the direction, so the pair moves apart. The label sits past the middle.
 */
function placeEdge(edge: SwarmGraphEdge, reciprocal: boolean) {
  const dx = edge.x2 - edge.x1;
  const dy = edge.y2 - edge.y1;
  const length = Math.hypot(dx, dy) || 1;
  const nx = -dy / length;
  const ny = dx / length;
  const shift = reciprocal ? 3 : 0;
  return {
    x1: edge.x1 + nx * shift,
    y1: edge.y1 + ny * shift,
    x2: edge.x2 + nx * shift,
    y2: edge.y2 + ny * shift,
    labelX: edge.x1 + dx * 0.62 + nx * (shift + 7),
    labelY: edge.y1 + dy * 0.62 + ny * (shift + 7),
  };
}

export function SwarmMentionGraph(props: {
  readonly members: ReadonlyArray<SwarmBoardMember>;
  readonly edges: ReadonlyArray<SwarmBoardMentionEdge>;
  readonly hideInactive: boolean;
  readonly onSelectMember: (name: string) => void;
}) {
  const gt = useGT();
  // React ids hold characters that a `url(#...)` reference cannot carry.
  const markerId = `swarm-arrow-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const layout = computeMentionGraphLayout(props.members, props.edges, {
    width: GRAPH_WIDTH,
    height: GRAPH_HEIGHT,
    nodeRadius: NODE_RADIUS,
    padding: NODE_RADIUS * 2 + 4,
    hideInactive: props.hideInactive,
  });
  if (layout.nodes.length === 0) {
    return (
      <p className="py-6 text-center text-muted-foreground text-xs">
        <T>No members to draw yet.</T>
      </p>
    );
  }
  const linked = new Set(layout.edges.map((edge) => `${edge.from}>${edge.to}`));
  const selectOnKey = (event: KeyboardEvent<SVGGElement>, name: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.onSelectMember(name);
  };
  return (
    <svg
      data-slot="swarm-mention-graph"
      role="group"
      aria-label={gt`Mention graph`}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="h-auto w-full text-muted-foreground"
    >
      <defs>
        <marker
          id={markerId}
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M0,0 L8,4 L0,8 z" className="fill-muted-foreground" />
        </marker>
      </defs>
      {layout.edges.map((edge) => {
        const placed = placeEdge(edge, linked.has(`${edge.to}>${edge.from}`));
        const allOnly = edge.direct === 0 && edge.viaAll > 0;
        return (
          <g
            key={`${edge.from}>${edge.to}`}
            data-slot="swarm-graph-edge"
            data-all-only={allOnly ? "" : undefined}
          >
            <line
              x1={placed.x1}
              y1={placed.y1}
              x2={placed.x2}
              y2={placed.y2}
              markerEnd={`url(#${markerId})`}
              strokeWidth={1 + Math.min(edge.count, 6) * 0.35}
              strokeDasharray={allOnly ? "3 3" : undefined}
              className="stroke-muted-foreground/60"
            />
            <text
              x={placed.labelX}
              y={placed.labelY}
              textAnchor="middle"
              dominantBaseline="middle"
              className="fill-muted-foreground font-mono text-4xs"
            >
              {edge.count}
            </text>
          </g>
        );
      })}
      {layout.nodes.map((node) => (
        <g
          key={node.name}
          role="button"
          tabIndex={0}
          data-slot="swarm-graph-node"
          aria-label={gt`Show posts for ${{ name: node.name }}`}
          onClick={() => props.onSelectMember(node.name)}
          onKeyDown={(event) => selectOnKey(event, node.name)}
          className="cursor-pointer outline-none [&:focus-visible>circle:first-child]:stroke-ring"
        >
          <circle
            cx={node.x}
            cy={node.y}
            r={node.r}
            strokeWidth={node.isCoordinator ? 2 : 1}
            className={cn(
              "fill-card",
              node.isCoordinator ? "stroke-foreground/70" : "stroke-border",
            )}
          />
          <circle
            cx={node.x + node.r * 0.7}
            cy={node.y - node.r * 0.7}
            r={3.5}
            className={cn("stroke-card", swarmStateFillClass(node.state))}
          />
          <text
            x={node.x}
            y={node.y + node.r + 7}
            textAnchor="middle"
            dominantBaseline="hanging"
            className="fill-foreground text-3xs"
          >
            {node.name}
          </text>
        </g>
      ))}
    </svg>
  );
}
