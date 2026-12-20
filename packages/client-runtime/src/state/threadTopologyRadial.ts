import { THREAD_GROUP_MAX_DEPTH, type ThreadGroup } from "@deva/contracts";

/**
 * Radial Nexus layout. A pure geometry pass: the caller resolves the hierarchy, orders roots
 * and children, and maps group members to thread keys. This file only places them.
 */

export type RadialHubKind = "root" | "nexus";

export interface RadialHub {
  readonly kind: RadialHubKind;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
  /** The centered root thread for `"root"`. Null for the virtual nexus. */
  readonly threadKey: string | null;
}

export interface RadialRing {
  readonly ring: number;
  readonly cx: number;
  readonly cy: number;
  readonly radius: number;
}

export interface RadialHubEdge {
  readonly id: string;
  readonly targetKey: string;
  readonly path: string;
}

export interface RadialGroupSector {
  readonly groupId: string;
  readonly group: ThreadGroup;
  readonly parentGroupId: string | null;
  readonly depth: number;
  readonly path: string;
  readonly isFullCircle: boolean;
  readonly cx: number;
  readonly cy: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
  readonly labelX: number;
  readonly labelY: number;
  readonly memberKeys: readonly string[];
  readonly totalMemberCount: number;
}

export interface RadialTopologyGeometry {
  readonly hub: RadialHub;
  readonly rings: readonly RadialRing[];
  readonly hubEdges: readonly RadialHubEdge[];
  readonly groupSectors: readonly RadialGroupSector[];
}

export interface RadialLayoutGroupInput {
  readonly groupId: string;
  readonly group: ThreadGroup;
  readonly parentGroupId: string | null;
  readonly depth: number;
  readonly memberKeys: readonly string[];
  readonly totalMemberCount: number;
}

export interface RadialLayoutInput {
  /** Roots in display order. Same-group roots must be adjacent. */
  readonly rootKeys: readonly string[];
  /** Children in display order for every placed key. */
  readonly childKeysByKey: ReadonlyMap<string, readonly string[]>;
  /** Groups in pre-order. */
  readonly groups: readonly RadialLayoutGroupInput[];
  readonly nodeWidth: number;
  readonly nodeHeight: number;
  readonly nodeGap: number;
  readonly rankGap: number;
  readonly groupPadding: number;
}

export interface RadialNodePlacement {
  readonly x: number;
  readonly y: number;
  readonly ring: number;
  readonly componentIndex: number;
}

export interface RadialLayoutResult {
  readonly placements: ReadonlyMap<string, RadialNodePlacement>;
  /** Edge path keyed by the child key. Each placed child has one parent. */
  readonly edgePathByTargetKey: ReadonlyMap<string, string>;
  readonly geometry: RadialTopologyGeometry;
  readonly bounds: { readonly width: number; readonly height: number };
}

const TAU = Math.PI * 2;
const START_ANGLE = -Math.PI / 2;
const NEXUS_HUB_RADIUS = 28;
const LAYOUT_PADDING = 40;
const LABEL_OFFSET = 14;
const LABEL_MIN_DX = 140;
const LABEL_MIN_DY = 16;
// Absorbs the 0.1px rounding of final coordinates so separated cards never touch.
const SEPARATION_EPSILON = 1;
const SPOKE_BEND = 0.2;

interface Point {
  readonly x: number;
  readonly y: number;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function fmt(point: Point): string {
  return `${round(point.x)} ${round(point.y)}`;
}

function polar(cx: number, cy: number, radius: number, angle: number): Point {
  return { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) };
}

/** Where the ray from the card center toward `target` leaves the card border. */
function anchorOnCard(center: Point, halfW: number, halfH: number, target: Point): Point {
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  if (dx === 0 && dy === 0) return center;
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : halfW / Math.abs(dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : halfH / Math.abs(dy);
  const t = Math.min(1, tx, ty);
  return { x: center.x + dx * t, y: center.y + dy * t };
}

function unit(dx: number, dy: number): Point {
  const length = Math.hypot(dx, dy);
  return length === 0 ? { x: 0, y: 0 } : { x: dx / length, y: dy / length };
}

function cubicPath(start: Point, c1: Point, c2: Point, end: Point): string {
  return `M ${fmt(start)} C ${fmt(c1)}, ${fmt(c2)}, ${fmt(end)}`;
}

/** Smallest radius at which every pair of same-ring cards has disjoint AABBs. */
function sameRingRadius(angles: readonly number[], needX: number, needY: number): number {
  let required = 0;
  for (let i = 0; i < angles.length; i += 1) {
    const ci = Math.cos(angles[i]!);
    const si = Math.sin(angles[i]!);
    for (let j = i + 1; j < angles.length; j += 1) {
      const dc = Math.abs(ci - Math.cos(angles[j]!));
      const ds = Math.abs(si - Math.sin(angles[j]!));
      // Card offsets scale linearly with the radius, so either axis gap may separate them.
      const byX = dc > 1e-9 ? needX / dc : Number.POSITIVE_INFINITY;
      const byY = ds > 1e-9 ? needY / ds : Number.POSITIVE_INFINITY;
      const pair = Math.min(byX, byY);
      if (pair > required) required = pair;
    }
  }
  return Number.isFinite(required) ? required : 0;
}

interface SectorShape {
  readonly isFullCircle: boolean;
  readonly startAngle: number;
  readonly span: number;
  readonly innerRadius: number;
  readonly outerRadius: number;
}

interface MemberPolar {
  readonly angle: number;
  readonly radius: number;
}

function sectorShape(
  members: readonly MemberPolar[],
  halfDiag: number,
  pad: number,
  minInnerRadius: number,
): SectorShape {
  let inner = Number.POSITIVE_INFINITY;
  let outer = 0;
  let touchesCenter = false;
  for (const member of members) {
    inner = Math.min(inner, member.radius - halfDiag - pad);
    outer = Math.max(outer, member.radius + halfDiag + pad);
    if (member.radius === 0) touchesCenter = true;
  }
  const innerRadius = touchesCenter || inner <= minInnerRadius ? 0 : inner;
  if (touchesCenter) {
    return {
      isFullCircle: true,
      startAngle: START_ANGLE,
      span: TAU,
      innerRadius,
      outerRadius: outer,
    };
  }

  const normalized = members
    .map((member) => ({
      center: ((member.angle % TAU) + TAU) % TAU,
      half: Math.asin(Math.min(1, (halfDiag + pad) / member.radius)),
    }))
    .sort((a, b) => a.center - b.center);
  // Start right after the widest empty gap between member centers so the arc never wraps.
  let gapIndex = 0;
  let widestGap = -1;
  for (let i = 0; i < normalized.length; i += 1) {
    const next =
      i + 1 < normalized.length ? normalized[i + 1]!.center : normalized[0]!.center + TAU;
    const gap = next - normalized[i]!.center;
    if (gap > widestGap) {
      widestGap = gap;
      gapIndex = (i + 1) % normalized.length;
    }
  }
  const reference = normalized[gapIndex]!.center;
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  for (const item of normalized) {
    const unwrapped = reference + ((((item.center - reference) % TAU) + TAU) % TAU);
    start = Math.min(start, unwrapped - item.half);
    end = Math.max(end, unwrapped + item.half);
  }
  const span = end - start;
  if (span >= TAU - 1e-6) {
    return {
      isFullCircle: true,
      startAngle: START_ANGLE,
      span: TAU,
      innerRadius,
      outerRadius: outer,
    };
  }
  return { isFullCircle: false, startAngle: start, span, innerRadius, outerRadius: outer };
}

function circlePath(cx: number, cy: number, radius: number, sweep: 0 | 1): string {
  const r = round(radius);
  return (
    `M ${fmt({ x: cx + radius, y: cy })} A ${r} ${r} 0 1 ${sweep} ${fmt({ x: cx - radius, y: cy })} ` +
    `A ${r} ${r} 0 1 ${sweep} ${fmt({ x: cx + radius, y: cy })} Z`
  );
}

function sectorPath(cx: number, cy: number, shape: SectorShape): string {
  if (shape.isFullCircle) {
    const outer = circlePath(cx, cy, shape.outerRadius, 1);
    // The inner circle runs the other way, so `evenodd` and `nonzero` both cut the hole.
    return shape.innerRadius > 0 ? `${outer} ${circlePath(cx, cy, shape.innerRadius, 0)}` : outer;
  }
  const end = shape.startAngle + shape.span;
  const large = shape.span > Math.PI ? 1 : 0;
  const ro = round(shape.outerRadius);
  const outerStart = polar(cx, cy, shape.outerRadius, shape.startAngle);
  const outerEnd = polar(cx, cy, shape.outerRadius, end);
  if (shape.innerRadius <= 0) {
    return `M ${fmt({ x: cx, y: cy })} L ${fmt(outerStart)} A ${ro} ${ro} 0 ${large} 1 ${fmt(outerEnd)} Z`;
  }
  const ri = round(shape.innerRadius);
  const innerEnd = polar(cx, cy, shape.innerRadius, end);
  const innerStart = polar(cx, cy, shape.innerRadius, shape.startAngle);
  return (
    `M ${fmt(outerStart)} A ${ro} ${ro} 0 ${large} 1 ${fmt(outerEnd)} ` +
    `L ${fmt(innerEnd)} A ${ri} ${ri} 0 ${large} 0 ${fmt(innerStart)} Z`
  );
}

/** Pushes a label outward along its angle until no earlier label sits on it. */
function placeLabel(
  angle: number,
  radius: number,
  placed: readonly Point[],
): { readonly point: Point; readonly radius: number } {
  let r = radius;
  let point = polar(0, 0, r, angle);
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const clash = placed.some(
      (other) =>
        Math.abs(other.x - point.x) < LABEL_MIN_DX && Math.abs(other.y - point.y) < LABEL_MIN_DY,
    );
    if (!clash) break;
    r += LABEL_MIN_DY;
    point = polar(0, 0, r, angle);
  }
  return { point, radius: r };
}

/**
 * Places cards on concentric rings around a hub. Each subtree gets an angular sector weighted
 * by its leaf count. Ring radii come from the card size, so no two card AABBs intersect:
 * same-ring pairs pass an exact AABB test, and adjacent rings sit one card diagonal plus a gap
 * apart, so cards on different rings are always farther apart than a card diagonal.
 */
export function computeRadialLayout(input: RadialLayoutInput): RadialLayoutResult {
  const { nodeWidth, nodeHeight, nodeGap, rankGap, groupPadding } = input;
  const halfW = nodeWidth / 2;
  const halfH = nodeHeight / 2;
  const halfDiag = Math.hypot(nodeWidth, nodeHeight) / 2;
  const ringStep = 2 * halfDiag + Math.max(nodeGap, rankGap);
  const childrenOf = (key: string) => input.childKeysByKey.get(key) ?? [];

  const leafCount = new Map<string, number>();
  const countLeaves = (key: string): number => {
    const children = childrenOf(key);
    let total = 0;
    for (const child of children) total += countLeaves(child);
    const leaves = Math.max(1, total);
    leafCount.set(key, leaves);
    return leaves;
  };
  let totalLeaves = 0;
  for (const rootKey of input.rootKeys) totalLeaves += countLeaves(rootKey);

  const hubKind: RadialHubKind = input.rootKeys.length === 1 ? "root" : "nexus";
  const angleByKey = new Map<string, number>();
  const ringByKey = new Map<string, number>();
  const componentByKey = new Map<string, number>();
  const parentByKey = new Map<string, string>();
  const orderedKeys: string[] = [];

  const assignChildren = (key: string, ring: number, start: number, span: number, comp: number) => {
    const children = childrenOf(key);
    const parentLeaves = children.reduce((sum, child) => sum + leafCount.get(child)!, 0);
    let cursor = start;
    for (const child of children) {
      const childSpan = (span * leafCount.get(child)!) / parentLeaves;
      parentByKey.set(child, key);
      assign(child, ring, cursor, childSpan, comp);
      cursor += childSpan;
    }
  };
  const assign = (key: string, ring: number, start: number, span: number, comp: number) => {
    angleByKey.set(key, start + span / 2);
    ringByKey.set(key, ring);
    componentByKey.set(key, comp);
    orderedKeys.push(key);
    assignChildren(key, ring + 1, start, span, comp);
  };

  if (hubKind === "root") {
    const rootKey = input.rootKeys[0]!;
    angleByKey.set(rootKey, START_ANGLE);
    ringByKey.set(rootKey, 0);
    componentByKey.set(rootKey, 0);
    orderedKeys.push(rootKey);
    const children = childrenOf(rootKey);
    const firstSpan =
      children.length > 0 ? (TAU * leafCount.get(children[0]!)!) / leafCount.get(rootKey)! : 0;
    // Center the first child sector on top, so a lone child sits straight above the root.
    assignChildren(rootKey, 1, START_ANGLE - firstSpan / 2, TAU, 0);
  } else {
    const firstSpan =
      input.rootKeys.length > 0 ? (TAU * leafCount.get(input.rootKeys[0]!)!) / totalLeaves : 0;
    let cursor = START_ANGLE - firstSpan / 2;
    input.rootKeys.forEach((rootKey, index) => {
      const span = (TAU * leafCount.get(rootKey)!) / totalLeaves;
      assign(rootKey, 1, cursor, span, index);
      cursor += span;
    });
  }

  let maxRing = 0;
  const anglesByRing = new Map<number, number[]>();
  for (const key of orderedKeys) {
    const ring = ringByKey.get(key)!;
    if (ring > maxRing) maxRing = ring;
    const list = anglesByRing.get(ring);
    if (list) list.push(angleByKey.get(key)!);
    else anglesByRing.set(ring, [angleByKey.get(key)!]);
  }

  const radii: number[] = [0];
  const needX = nodeWidth + nodeGap + SEPARATION_EPSILON;
  const needY = nodeHeight + nodeGap + SEPARATION_EPSILON;
  const firstRingMin =
    hubKind === "root" ? ringStep : NEXUS_HUB_RADIUS + halfDiag + Math.max(nodeGap, rankGap);
  for (let ring = 1; ring <= maxRing; ring += 1) {
    const floor = ring === 1 ? firstRingMin : radii[ring - 1]! + ringStep;
    radii.push(Math.max(floor, sameRingRadius(anglesByRing.get(ring) ?? [], needX, needY)));
  }

  const centered = new Map<string, Point>();
  for (const key of orderedKeys) {
    centered.set(key, polar(0, 0, radii[ringByKey.get(key)!]!, angleByKey.get(key)!));
  }

  const minInnerRadius = hubKind === "nexus" ? NEXUS_HUB_RADIUS : 0;
  const sectorShapes = [...input.groups]
    .map((group, preOrder) => ({ group, preOrder }))
    .sort((a, b) => a.group.depth - b.group.depth || a.preOrder - b.preOrder)
    .flatMap(({ group }) => {
      const memberKeys = group.memberKeys.filter((memberKey) => centered.has(memberKey));
      if (memberKeys.length === 0) return [];
      // Shallower groups pad wider, so a parent halo encloses its sub-groups.
      const pad =
        (groupPadding *
          (THREAD_GROUP_MAX_DEPTH + 1 - Math.min(group.depth, THREAD_GROUP_MAX_DEPTH))) /
        2;
      const members = memberKeys.map((memberKey) => ({
        angle: angleByKey.get(memberKey)!,
        radius: radii[ringByKey.get(memberKey)!]!,
      }));
      return [{ group, memberKeys, shape: sectorShape(members, halfDiag, pad, minInnerRadius) }];
    });

  const placedLabels: Point[] = [];
  const labels = sectorShapes.map(({ shape }) => {
    const angle = shape.isFullCircle ? START_ANGLE : shape.startAngle + shape.span / 2;
    const label = placeLabel(angle, shape.outerRadius + LABEL_OFFSET, placedLabels);
    placedLabels.push(label.point);
    return label.point;
  });

  let extent = hubKind === "nexus" ? NEXUS_HUB_RADIUS : 0;
  for (const point of centered.values()) {
    extent = Math.max(extent, Math.abs(point.x) + halfW, Math.abs(point.y) + halfH);
  }
  for (const radius of radii) extent = Math.max(extent, radius);
  for (const { shape } of sectorShapes) extent = Math.max(extent, shape.outerRadius);
  for (const label of labels) {
    extent = Math.max(
      extent,
      Math.abs(label.x) + LABEL_MIN_DX / 2,
      Math.abs(label.y) + LABEL_MIN_DY,
    );
  }
  const c = round(extent + LAYOUT_PADDING);
  const shift = (point: Point): Point => ({ x: point.x + c, y: point.y + c });

  const placements = new Map<string, RadialNodePlacement>();
  const cardCenter = new Map<string, Point>();
  for (const key of orderedKeys) {
    const center = shift(centered.get(key)!);
    const x = round(center.x - halfW);
    const y = round(center.y - halfH);
    cardCenter.set(key, { x: x + halfW, y: y + halfH });
    placements.set(key, {
      x,
      y,
      ring: ringByKey.get(key)!,
      componentIndex: componentByKey.get(key)!,
    });
  }

  const hubCenter: Point = { x: c, y: c };
  const radialDir = (point: Point, fallback: Point) => {
    const dir = unit(point.x - hubCenter.x, point.y - hubCenter.y);
    return dir.x === 0 && dir.y === 0 ? fallback : dir;
  };

  const edgePathByTargetKey = new Map<string, string>();
  for (const [childKey, parentKey] of parentByKey) {
    const source = cardCenter.get(parentKey)!;
    const target = cardCenter.get(childKey)!;
    const start = anchorOnCard(source, halfW, halfH, target);
    const end = anchorOnCard(target, halfW, halfH, source);
    const reach = Math.hypot(end.x - start.x, end.y - start.y) * 0.4;
    const u1 = radialDir(source, unit(target.x - source.x, target.y - source.y));
    const u2 = radialDir(target, u1);
    edgePathByTargetKey.set(
      childKey,
      cubicPath(
        start,
        { x: start.x + u1.x * reach, y: start.y + u1.y * reach },
        { x: end.x - u2.x * reach, y: end.y - u2.y * reach },
        end,
      ),
    );
  }

  const hubEdges: RadialHubEdge[] =
    hubKind === "nexus"
      ? input.rootKeys.map((rootKey) => {
          const target = cardCenter.get(rootKey)!;
          const angle = angleByKey.get(rootKey)!;
          const start = polar(c, c, NEXUS_HUB_RADIUS, angle);
          const end = anchorOnCard(target, halfW, halfH, hubCenter);
          const reach = Math.hypot(end.x - start.x, end.y - start.y) * 0.45;
          // A slight tangential bend reads as a spoke spline instead of a ruler line.
          const c1 = polar(start.x - c, start.y - c, reach, angle - SPOKE_BEND);
          const c2 = polar(end.x - c, end.y - c, -reach, angle + SPOKE_BEND);
          return {
            id: `nexus->${rootKey}`,
            targetKey: rootKey,
            path: cubicPath(start, shift(c1), shift(c2), end),
          };
        })
      : [];

  const rings: RadialRing[] = [];
  for (let ring = 1; ring <= maxRing; ring += 1) {
    rings.push({ ring, cx: c, cy: c, radius: round(radii[ring]!) });
  }

  const groupSectors: RadialGroupSector[] = sectorShapes.map(
    ({ group, memberKeys, shape }, index) => {
      const label = shift(labels[index]!);
      return {
        groupId: group.groupId,
        group: group.group,
        parentGroupId: group.parentGroupId,
        depth: group.depth,
        path: sectorPath(c, c, shape),
        isFullCircle: shape.isFullCircle,
        cx: c,
        cy: c,
        innerRadius: round(shape.innerRadius),
        outerRadius: round(shape.outerRadius),
        labelX: round(label.x),
        labelY: round(label.y),
        memberKeys,
        totalMemberCount: group.totalMemberCount,
      };
    },
  );

  const hubKey = hubKind === "root" ? input.rootKeys[0]! : null;
  return {
    placements,
    edgePathByTargetKey,
    geometry: {
      hub: {
        kind: hubKind,
        cx: c,
        cy: c,
        radius: hubKind === "nexus" ? NEXUS_HUB_RADIUS : round(halfDiag),
        threadKey: hubKey,
      },
      rings,
      hubEdges,
      groupSectors,
    },
    bounds: { width: round(2 * c), height: round(2 * c) },
  };
}
