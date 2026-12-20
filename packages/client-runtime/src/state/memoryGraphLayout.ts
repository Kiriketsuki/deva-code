import type { SirkeAxisOrEmpty } from "@deva/contracts";

import type {
  MemoryGraphEdge,
  MemoryGraphEdgeKind,
  MemoryGraphLayer,
  MemoryGraphNode,
  MemoryGraphNodeKind,
  MemoryGraphViewModel,
} from "./memoryGraphViewModel.ts";

export interface MemoryViewportRect {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface MemoryLayoutNode {
  readonly id: string;
  readonly kind: MemoryGraphNodeKind;
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly pinned: boolean;
  readonly anchorX: number;
  readonly anchorY: number;
}

export interface MemoryLayoutOptions {
  readonly damping?: number;
  readonly maxIterations?: number;
  readonly repulsion?: number;
  readonly springStrength?: number;
  readonly springLength?: number;
  readonly anchorStrength?: number;
  readonly maxVelocity?: number;
  readonly cellSize?: number;
  readonly settleDisplacement?: number;
  readonly settleEnergy?: number;
}

export interface MemoryLayoutState {
  readonly layer: MemoryGraphLayer;
  readonly nodes: ReadonlyArray<MemoryLayoutNode>;
  readonly nodeIndexById: ReadonlyMap<string, number>;
  readonly edges: ReadonlyArray<MemoryGraphEdge>;
  readonly iteration: number;
  readonly maxIterations: number;
  readonly alpha: number;
  readonly kineticEnergy: number;
  readonly maxDisplacement: number;
  readonly settled: boolean;
  readonly bounds: MemoryViewportRect;
}

export interface MemoryCulledViewport {
  readonly nodes: ReadonlyArray<MemoryLayoutNode>;
  readonly edges: ReadonlyArray<MemoryGraphEdge>;
  readonly visibleNodeIds: ReadonlySet<string>;
}

const DEFAULT_DAMPING = 0.82;
const DEFAULT_MAX_ITERATIONS = 240;
const DEFAULT_REPULSION = 1800;
const DEFAULT_SPRING_STRENGTH = 0.045;
const DEFAULT_SPRING_LENGTH = 110;
const DEFAULT_MAX_VELOCITY = 24;
const DEFAULT_CELL_SIZE = 180;
const DEFAULT_SETTLE_DISPLACEMENT = 0.15;
const DEFAULT_SETTLE_ENERGY = 0.05;
const SPATIAL_GRID_THRESHOLD = 60;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const WARM_START_ALPHA = 0.35;

function sortedUniqueNonEmpty(values: Iterable<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length > 0) seen.add(trimmed);
  }
  return [...seen].sort((a, b) => a.localeCompare(b));
}

const SIRKE_AXIS_SECTOR: Readonly<Record<SirkeAxisOrEmpty, number>> = {
  A: 0,
  B: 1,
  C: 2,
  D: 3,
  E: 4,
  F: 5,
  "": 0,
};

function hashStringUnit(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function computeBounds(nodes: ReadonlyArray<MemoryLayoutNode>): MemoryViewportRect {
  if (nodes.length === 0) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const node of nodes) {
    minX = Math.min(minX, node.x - node.radius);
    minY = Math.min(minY, node.y - node.radius);
    maxX = Math.max(maxX, node.x + node.radius);
    maxY = Math.max(maxY, node.y + node.radius);
  }
  return { minX, minY, maxX, maxY };
}

function springRestLength(kind: MemoryGraphEdgeKind, baseLength: number): number {
  switch (kind) {
    case "sirke_record_parent":
      return baseLength * 0.72;
    case "sirke_loop_record":
      return baseLength * 0.82;
    case "problem_attempt":
      return baseLength * 0.88;
    case "problem_sirke_loop":
      return baseLength * 1.2;
    case "relates_to":
    case "supersedes":
    case "contradicts":
    case "belongs_to":
      return baseLength;
  }
}

/**
 * Builds the first layout for a view model. Pass `previous` to keep the position and pin of
 * every node that is still present, so an edit does not undo the user's dragged layout.
 */
export function createMemoryLayoutState(
  viewModel: MemoryGraphViewModel,
  options: MemoryLayoutOptions = {},
  previous?: MemoryLayoutState,
): MemoryLayoutState {
  const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
  const nodeIndexById = new Map<string, number>();

  if (viewModel.nodes.length === 0) {
    return {
      layer: viewModel.layer,
      nodes: [],
      nodeIndexById,
      edges: viewModel.edges,
      iteration: 0,
      maxIterations,
      alpha: 0,
      kineticEnergy: 0,
      maxDisplacement: 0,
      settled: true,
      bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  }

  const anchors = new Map<string, { readonly x: number; readonly y: number }>();

  // 1. Place fact cluster wells (for `facts` and `combined` modes).
  const factClusterKeys = sortedUniqueNonEmpty(
    viewModel.nodes.filter((node) => node.kind === "fact").map((node) => node.clusterKey),
  );
  const clusterWellCenter = new Map<string, { readonly x: number; readonly y: number }>();
  const clusterRingRadius =
    factClusterKeys.length <= 1 ? 0 : Math.max(180, factClusterKeys.length * 64);
  for (let i = 0; i < factClusterKeys.length; i += 1) {
    const key = factClusterKeys[i]!;
    const angle = (i / Math.max(1, factClusterKeys.length)) * Math.PI * 2;
    clusterWellCenter.set(key, {
      x: Math.cos(angle) * clusterRingRadius,
      y: Math.sin(angle) * clusterRingRadius,
    });
  }

  // 2. Place Problem hubs & standalone Sirke loops radially for `attempts` / `combined`.
  const problemNodes = viewModel.nodes.filter((node) => node.kind === "problem");
  const standaloneLoopNodes = viewModel.nodes.filter(
    (node) => node.kind === "sirke_loop" && node.sirkeLoop.problemId === null,
  );
  const hubOffsetX = viewModel.layer === "combined" && factClusterKeys.length > 0 ? 340 : 0;
  const hubNodes = [...problemNodes, ...standaloneLoopNodes];
  const hubRingRadius = hubNodes.length <= 1 ? 0 : Math.max(240, hubNodes.length * 110);
  for (let i = 0; i < hubNodes.length; i += 1) {
    const hub = hubNodes[i]!;
    const angle = (i / Math.max(1, hubNodes.length)) * Math.PI * 2 - Math.PI / 2;
    anchors.set(hub.id, {
      x: hubOffsetX + Math.cos(angle) * hubRingRadius,
      y: Math.sin(angle) * hubRingRadius,
    });
  }

  // 3. Place Attempts and problem-attached Sirke loops around their Problem hubs.
  const attemptsByProblem = new Map<string, Array<MemoryGraphNode>>();
  const loopsByProblem = new Map<string, Array<MemoryGraphNode>>();
  for (const node of viewModel.nodes) {
    if (node.kind === "attempt") {
      const list = attemptsByProblem.get(node.attempt.problem) ?? [];
      list.push(node);
      attemptsByProblem.set(node.attempt.problem, list);
    } else if (node.kind === "sirke_loop" && node.sirkeLoop.problemId !== null) {
      const list = loopsByProblem.get(node.sirkeLoop.problemId) ?? [];
      list.push(node);
      loopsByProblem.set(node.sirkeLoop.problemId, list);
    }
  }

  for (const [problemId, list] of attemptsByProblem) {
    const hub = anchors.get(problemId) ?? { x: hubOffsetX, y: 0 };
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      const angle = ((i + 0.5) / Math.max(1, list.length)) * Math.PI + Math.PI;
      anchors.set(node.id, {
        x: hub.x + Math.cos(angle) * 115,
        y: hub.y + Math.sin(angle) * 115,
      });
    }
  }

  for (const [problemId, list] of loopsByProblem) {
    const hub = anchors.get(problemId) ?? { x: hubOffsetX, y: 0 };
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i]!;
      const angle = ((i + 0.5) / Math.max(1, list.length)) * Math.PI;
      anchors.set(node.id, {
        x: hub.x + Math.cos(angle) * 155,
        y: hub.y + Math.sin(angle) * 155,
      });
    }
  }

  // 4. Place Sirke records by depth (0..3) and orthogonal axis (A..F) around their loop.
  const recordsByLoop = new Map<
    string,
    Array<Extract<MemoryGraphNode, { kind: "sirke_record" }>>
  >();
  for (const node of viewModel.nodes) {
    if (node.kind !== "sirke_record") continue;
    const list = recordsByLoop.get(node.sirkeRecord.sirkeId) ?? [];
    list.push(node);
    recordsByLoop.set(node.sirkeRecord.sirkeId, list);
  }

  for (const [loopId, records] of recordsByLoop) {
    const loopCenter = anchors.get(loopId) ?? { x: hubOffsetX, y: 0 };
    const ordered = [...records].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
    const siblingsByBucket = new Map<string, number>();
    for (const record of ordered) {
      const sector = SIRKE_AXIS_SECTOR[record.axis];
      const bucketKey = `${record.depth}:${record.axis}`;
      const siblingIndex = siblingsByBucket.get(bucketKey) ?? 0;
      siblingsByBucket.set(bucketKey, siblingIndex + 1);
      const baseAngle =
        record.axis === ""
          ? hashStringUnit(record.id) * Math.PI * 2
          : (sector / 6) * Math.PI * 2 + (siblingIndex * 0.24 - 0.12);
      const radius = 85 * (record.depth + 1);
      anchors.set(record.id, {
        x: loopCenter.x + Math.cos(baseAngle) * radius,
        y: loopCenter.y + Math.sin(baseAngle) * radius,
      });
    }
  }

  // 5. Build deterministic initial layout nodes with seeded spiral jitter around anchors.
  const factIndexPerCluster = new Map<string, number>();
  const layoutNodes: Array<MemoryLayoutNode> = viewModel.nodes.map((node, index) => {
    nodeIndexById.set(node.id, index);
    if (node.kind === "fact") {
      const well = clusterWellCenter.get(node.clusterKey) ?? { x: 0, y: 0 };
      const localIndex = factIndexPerCluster.get(node.clusterKey) ?? 0;
      factIndexPerCluster.set(node.clusterKey, localIndex + 1);
      const angle = localIndex * GOLDEN_ANGLE + hashStringUnit(node.id) * 0.5;
      const dist = 28 * Math.sqrt(localIndex + 1);
      return {
        id: node.id,
        kind: node.kind,
        x: well.x + Math.cos(angle) * dist,
        y: well.y + Math.sin(angle) * dist,
        vx: 0,
        vy: 0,
        radius: node.radius,
        pinned: false,
        anchorX: well.x,
        anchorY: well.y,
      };
    }

    const anchor = anchors.get(node.id) ?? { x: 0, y: 0 };
    const jitterAngle = hashStringUnit(`${node.id}:a`) * Math.PI * 2;
    const jitterRadius = 6 + hashStringUnit(`${node.id}:r`) * 12;
    return {
      id: node.id,
      kind: node.kind,
      x: anchor.x + Math.cos(jitterAngle) * jitterRadius,
      y: anchor.y + Math.sin(jitterAngle) * jitterRadius,
      vx: 0,
      vy: 0,
      radius: node.radius,
      pinned: false,
      anchorX: anchor.x,
      anchorY: anchor.y,
    };
  });

  // 6. Carry over positions of nodes that survive an edit or a filter change. Only new nodes
  // take the seeded spot, and a warm start needs less energy than a cold one.
  const previousIndex =
    previous !== undefined && previous.layer === viewModel.layer ? previous.nodeIndexById : null;
  let carried = 0;
  const placedNodes =
    previous === undefined || previousIndex === null
      ? layoutNodes
      : layoutNodes.map((node) => {
          const index = previousIndex.get(node.id);
          const before = index === undefined ? undefined : previous.nodes[index];
          if (before === undefined) return node;
          carried += 1;
          return { ...node, x: before.x, y: before.y, pinned: before.pinned };
        });
  const warm = carried > 0;

  return {
    layer: viewModel.layer,
    nodes: placedNodes,
    nodeIndexById,
    edges: viewModel.edges,
    iteration: 0,
    maxIterations,
    alpha: warm ? WARM_START_ALPHA : 1.0,
    kineticEnergy: 1.0,
    maxDisplacement: 1.0,
    settled: false,
    bounds: computeBounds(placedNodes),
  };
}

export function stepMemoryLayout(
  state: MemoryLayoutState,
  options: MemoryLayoutOptions = {},
): MemoryLayoutState {
  if (state.settled) {
    return state;
  }

  const count = state.nodes.length;
  if (count === 0) {
    return { ...state, settled: true, kineticEnergy: 0, maxDisplacement: 0 };
  }

  const damping = options.damping ?? DEFAULT_DAMPING;
  const maxIterations = options.maxIterations ?? state.maxIterations;
  const repulsion = options.repulsion ?? DEFAULT_REPULSION;
  const springStrength = options.springStrength ?? DEFAULT_SPRING_STRENGTH;
  const baseSpringLength = options.springLength ?? DEFAULT_SPRING_LENGTH;
  const anchorStrength = options.anchorStrength ?? (state.layer === "attempts" ? 0.14 : 0.06);
  const maxVelocity = options.maxVelocity ?? DEFAULT_MAX_VELOCITY;
  const cellSize = Math.max(48, options.cellSize ?? DEFAULT_CELL_SIZE);
  const settleDisplacement = options.settleDisplacement ?? DEFAULT_SETTLE_DISPLACEMENT;
  const settleEnergy = options.settleEnergy ?? DEFAULT_SETTLE_ENERGY;

  const fx = new Float64Array(count);
  const fy = new Float64Array(count);

  const applyPairRepulsion = (i: number, j: number) => {
    const a = state.nodes[i]!;
    const b = state.nodes[j]!;
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let distSq = dx * dx + dy * dy;
    if (distSq === 0) {
      const deterministicAngle = ((i * 31 + j * 17) % 360) * (Math.PI / 180);
      dx = Math.cos(deterministicAngle) * 0.5;
      dy = Math.sin(deterministicAngle) * 0.5;
      distSq = 0.25;
    }
    const maxRange = cellSize * 2.5;
    if (distSq > maxRange * maxRange) return;

    const dist = Math.sqrt(distSq);
    const softenedDistSq = Math.max(distSq, 256);
    let force = repulsion / softenedDistSq;

    const minSpacing = a.radius + b.radius + 14;
    if (dist < minSpacing) {
      force += (minSpacing - dist) * 0.35;
    }

    const ux = dx / dist;
    const uy = dy / dist;
    const pushX = ux * force;
    const pushY = uy * force;
    fx[i] = fx[i]! - pushX;
    fy[i] = fy[i]! - pushY;
    fx[j] = fx[j]! + pushX;
    fy[j] = fy[j]! + pushY;
  };

  if (count <= SPATIAL_GRID_THRESHOLD) {
    for (let i = 0; i < count; i += 1) {
      for (let j = i + 1; j < count; j += 1) {
        applyPairRepulsion(i, j);
      }
    }
  } else {
    const grid = new Map<string, Array<number>>();
    const cellCoordsX = new Int32Array(count);
    const cellCoordsY = new Int32Array(count);
    for (let i = 0; i < count; i += 1) {
      const node = state.nodes[i]!;
      const cx = Math.floor(node.x / cellSize);
      const cy = Math.floor(node.y / cellSize);
      cellCoordsX[i] = cx;
      cellCoordsY[i] = cy;
      const key = `${cx},${cy}`;
      const bucket = grid.get(key);
      if (bucket === undefined) {
        grid.set(key, [i]);
      } else {
        bucket.push(i);
      }
    }

    for (let i = 0; i < count; i += 1) {
      const cx = cellCoordsX[i]!;
      const cy = cellCoordsY[i]!;
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.get(`${cx + ox},${cy + oy}`);
          if (bucket === undefined) continue;
          for (let b = 0; b < bucket.length; b += 1) {
            const j = bucket[b]!;
            if (j > i) applyPairRepulsion(i, j);
          }
        }
      }
    }
  }

  // Spring attraction along edges.
  for (const edge of state.edges) {
    const srcIdx = state.nodeIndexById.get(edge.source);
    const tgtIdx = state.nodeIndexById.get(edge.target);
    if (srcIdx === undefined || tgtIdx === undefined || srcIdx === tgtIdx) continue;
    const src = state.nodes[srcIdx]!;
    const tgt = state.nodes[tgtIdx]!;
    const dx = tgt.x - src.x;
    const dy = tgt.y - src.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-4) continue;
    const targetLen = springRestLength(edge.kind, baseSpringLength);
    const force = (dist - targetLen) * springStrength * Math.max(0.2, edge.weight);
    const pullX = (dx / dist) * force;
    const pullY = (dy / dist) * force;
    fx[srcIdx] = fx[srcIdx]! + pullX;
    fy[srcIdx] = fy[srcIdx]! + pullY;
    fx[tgtIdx] = fx[tgtIdx]! - pullX;
    fy[tgtIdx] = fy[tgtIdx]! - pullY;
  }

  // Anchor gravity keeps clusters & tree levels legible without fighting local springs.
  for (let i = 0; i < count; i += 1) {
    const node = state.nodes[i]!;
    if (node.pinned) continue;
    fx[i] = fx[i]! + (node.anchorX - node.x) * anchorStrength;
    fy[i] = fy[i]! + (node.anchorY - node.y) * anchorStrength;
  }

  const nextAlpha = Math.max(0.01, state.alpha * 0.96);
  const nextIteration = state.iteration + 1;
  let maxDisplacement = 0;
  let totalEnergy = 0;

  const integratedNodes: Array<MemoryLayoutNode> = new Array<MemoryLayoutNode>(count);
  for (let i = 0; i < count; i += 1) {
    const node = state.nodes[i]!;
    if (node.pinned) {
      integratedNodes[i] = node.vx === 0 && node.vy === 0 ? node : { ...node, vx: 0, vy: 0 };
      continue;
    }
    let vx = (node.vx + fx[i]! * nextAlpha) * damping;
    let vy = (node.vy + fy[i]! * nextAlpha) * damping;
    const speed = Math.hypot(vx, vy);
    if (speed > maxVelocity) {
      const scale = maxVelocity / speed;
      vx *= scale;
      vy *= scale;
    }
    const displacement = Math.hypot(vx, vy);
    if (displacement > maxDisplacement) maxDisplacement = displacement;
    totalEnergy += 0.5 * (vx * vx + vy * vy);
    integratedNodes[i] = {
      ...node,
      x: node.x + vx,
      y: node.y + vy,
      vx,
      vy,
    };
  }

  const kineticEnergy = totalEnergy / count;
  const settled =
    (nextIteration >= 8 && maxDisplacement < settleDisplacement && kineticEnergy < settleEnergy) ||
    nextIteration >= maxIterations;

  const finalNodes = settled
    ? integratedNodes.map((node) =>
        node.vx === 0 && node.vy === 0 ? node : { ...node, vx: 0, vy: 0 },
      )
    : integratedNodes;

  return {
    layer: state.layer,
    nodes: finalNodes,
    nodeIndexById: state.nodeIndexById,
    edges: state.edges,
    iteration: nextIteration,
    maxIterations,
    alpha: settled ? 0 : nextAlpha,
    kineticEnergy: settled ? 0 : kineticEnergy,
    maxDisplacement: settled ? 0 : maxDisplacement,
    settled,
    bounds: computeBounds(finalNodes),
  };
}

export function runMemoryLayoutToConvergence(
  viewModel: MemoryGraphViewModel,
  options: MemoryLayoutOptions = {},
): MemoryLayoutState {
  let state = createMemoryLayoutState(viewModel, options);
  while (!state.settled) {
    state = stepMemoryLayout(state, options);
  }
  return state;
}

export function pinMemoryLayoutNode(
  state: MemoryLayoutState,
  nodeId: string,
  x: number,
  y: number,
): MemoryLayoutState {
  const index = state.nodeIndexById.get(nodeId);
  if (index === undefined) return state;
  const nextNodes = state.nodes.map((node, idx) =>
    idx === index ? { ...node, x, y, vx: 0, vy: 0, pinned: true } : node,
  );
  return {
    ...state,
    nodes: nextNodes,
    iteration: Math.min(state.iteration, Math.max(0, state.maxIterations - 60)),
    alpha: Math.max(state.alpha, 0.35),
    settled: false,
    bounds: computeBounds(nextNodes),
  };
}

export function releaseMemoryLayoutNode(
  state: MemoryLayoutState,
  nodeId: string,
): MemoryLayoutState {
  const index = state.nodeIndexById.get(nodeId);
  if (index === undefined) return state;
  const current = state.nodes[index]!;
  if (!current.pinned) return state;
  const nextNodes = state.nodes.map((node, idx) =>
    idx === index ? { ...node, pinned: false } : node,
  );
  return {
    ...state,
    nodes: nextNodes,
    iteration: Math.min(state.iteration, Math.max(0, state.maxIterations - 60)),
    alpha: Math.max(state.alpha, 0.25),
    settled: false,
  };
}

export function reheatMemoryLayout(state: MemoryLayoutState, alpha = 0.5): MemoryLayoutState {
  if (state.nodes.length === 0) return state;
  const clampedAlpha = Math.max(0.05, Math.min(1.0, alpha));
  return {
    ...state,
    iteration: 0,
    alpha: clampedAlpha,
    settled: false,
  };
}

export function cullMemoryLayoutViewport(
  state: MemoryLayoutState,
  edges: ReadonlyArray<MemoryGraphEdge>,
  viewport: MemoryViewportRect,
  padding = 48,
): MemoryCulledViewport {
  const minX = viewport.minX - padding;
  const minY = viewport.minY - padding;
  const maxX = viewport.maxX + padding;
  const maxY = viewport.maxY + padding;

  const visibleNodes: Array<MemoryLayoutNode> = [];
  const visibleNodeIds = new Set<string>();

  for (const node of state.nodes) {
    if (
      node.x + node.radius >= minX &&
      node.x - node.radius <= maxX &&
      node.y + node.radius >= minY &&
      node.y - node.radius <= maxY
    ) {
      visibleNodes.push(node);
      visibleNodeIds.add(node.id);
    }
  }

  const visibleEdges = edges.filter(
    (edge) => visibleNodeIds.has(edge.source) || visibleNodeIds.has(edge.target),
  );

  return {
    nodes: visibleNodes,
    edges: visibleEdges,
    visibleNodeIds,
  };
}
