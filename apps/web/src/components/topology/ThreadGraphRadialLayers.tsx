import type { RadialTopologyGeometry } from "@deva/client-runtime/state/thread-topology";

interface RadialLayerProps {
  readonly radial: RadialTopologyGeometry;
  readonly highlightedKeys: ReadonlySet<string> | null;
}

/** Static guide rings and group halos. They sit under the edges and never animate. */
export function ThreadGraphRadialBackdrop({ radial, highlightedKeys }: RadialLayerProps) {
  return (
    <g data-testid="topology-radial-backdrop">
      {radial.rings.map((ring) => (
        <circle
          key={ring.ring}
          data-testid="topology-radial-ring"
          data-ring={ring.ring}
          cx={ring.cx}
          cy={ring.cy}
          r={ring.radius}
          fill="none"
          stroke="var(--color-border)"
          strokeOpacity={0.7}
          strokeDasharray="2 6"
        />
      ))}
      {radial.groupSectors.map((sector) => {
        const isActive =
          highlightedKeys !== null && sector.memberKeys.some((key) => highlightedKeys.has(key));
        const isDimmed = highlightedKeys !== null && !isActive;
        return (
          <g
            key={sector.groupId}
            data-testid="topology-radial-group-sector"
            data-topology-group={sector.groupId}
            data-group-depth={sector.depth}
            data-full-circle={sector.isFullCircle ? "true" : "false"}
            opacity={isDimmed ? 0.45 : 1}
          >
            <path
              d={sector.path}
              fillRule="evenodd"
              fill="var(--color-muted)"
              fillOpacity={sector.depth === 0 ? 0.22 : 0.34}
              stroke={isActive ? "var(--color-primary)" : "var(--color-border)"}
              strokeOpacity={isActive ? 0.65 : 0.9}
              strokeWidth={isActive ? 1.5 : 1}
            />
            <text
              x={sector.labelX}
              y={sector.labelY}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="var(--color-muted-foreground)"
              fontSize={11}
              fontWeight={600}
            >
              {`${sector.group.name} (${sector.totalMemberCount})`}
            </text>
          </g>
        );
      })}
    </g>
  );
}

interface RadialHubLayerProps extends RadialLayerProps {
  readonly visibleKeys: ReadonlySet<string> | null;
}

/** Nexus spokes and the hub emblem. Only a multi-root graph has a virtual hub. */
export function ThreadGraphRadialHub({
  radial,
  highlightedKeys,
  visibleKeys,
}: RadialHubLayerProps) {
  if (radial.hub.kind !== "nexus") return null;
  const { cx, cy, radius } = radial.hub;
  return (
    <g data-testid="topology-radial-hub-layer">
      {radial.hubEdges.map((edge) => {
        if (visibleKeys !== null && !visibleKeys.has(edge.targetKey)) return null;
        const isHighlighted = highlightedKeys !== null && highlightedKeys.has(edge.targetKey);
        const isDimmed = highlightedKeys !== null && !isHighlighted;
        return (
          <path
            key={edge.id}
            data-testid="topology-radial-hub-edge"
            data-edge-highlighted={isHighlighted ? "true" : "false"}
            d={edge.path}
            fill="none"
            stroke={isHighlighted ? "var(--color-primary)" : "var(--color-muted-foreground)"}
            strokeWidth={isHighlighted ? 1.75 : 1.25}
            strokeOpacity={isHighlighted ? 0.85 : isDimmed ? 0.12 : 0.35}
            strokeDasharray="1 5"
            strokeLinecap="round"
          />
        );
      })}
      <g data-testid="topology-nexus-hub">
        <circle
          cx={cx}
          cy={cy}
          r={radius}
          fill="var(--color-background)"
          stroke="var(--color-border)"
          strokeWidth={1.5}
        />
        <circle
          cx={cx}
          cy={cy}
          r={radius * 0.55}
          fill="none"
          stroke="var(--color-muted-foreground)"
          strokeOpacity={0.5}
        />
        <circle cx={cx} cy={cy} r={radius * 0.2} fill="var(--color-primary)" fillOpacity={0.8} />
      </g>
    </g>
  );
}
