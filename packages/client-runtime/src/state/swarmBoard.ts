import {
  WS_METHODS,
  type SwarmBoardMember,
  type SwarmBoardMemberState,
  type SwarmBoardMentionEdge,
  type SwarmBoardMessage,
  type SwarmBoardSnapshot,
} from "@deva/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { resolveAssetUrl } from "./assetUrlMinter.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Live board for one thread, and a one-shot read whose `permissionAtom` gates the UI. */
export function createSwarmBoardAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  return {
    snapshotAtom: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:swarm-board:snapshot",
      tag: WS_METHODS.swarmBoardSubscribe,
      idleTtlMs: 10_000,
    }),
    refreshCommand: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:swarm-board:refresh",
      tag: WS_METHODS.swarmBoardGet,
    }),
  };
}

export interface SwarmBoardSummary {
  readonly totalMembers: number;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly killedCount: number;
  readonly roleWorkerCount: number;
  readonly unreadTotal: number;
  readonly hasFailure: boolean;
}

const EMPTY_SUMMARY: SwarmBoardSummary = {
  totalMembers: 0,
  workingCount: 0,
  waitingCount: 0,
  killedCount: 0,
  roleWorkerCount: 0,
  unreadTotal: 0,
  hasFailure: false,
};

export function summarizeSwarmBoard(snapshot: SwarmBoardSnapshot | null): SwarmBoardSummary {
  if (snapshot === null) return EMPTY_SUMMARY;
  const count = (state: SwarmBoardMemberState) =>
    snapshot.members.filter((member) => member.state === state).length;
  return {
    totalMembers: snapshot.members.length,
    workingCount: count("working"),
    waitingCount: count("waiting"),
    killedCount: count("killed"),
    roleWorkerCount: snapshot.members.filter((member) => member.isRoleWorker).length,
    unreadTotal: snapshot.members.reduce((total, member) => total + member.unreadCount, 0),
    hasFailure: snapshot.members.some((member) => member.lastStepFailed),
  };
}

const STATE_ORDER: Readonly<Record<SwarmBoardMemberState, number>> = {
  working: 0,
  waiting: 1,
  killed: 2,
};

/** Working, then waiting, then killed; the coordinator leads each group, then by name. */
export function sortSwarmMembers(
  members: ReadonlyArray<SwarmBoardMember>,
): ReadonlyArray<SwarmBoardMember> {
  return [...members].sort(
    (left, right) =>
      STATE_ORDER[left.state] - STATE_ORDER[right.state] ||
      Number(right.role === "coordinator") - Number(left.role === "coordinator") ||
      left.name.localeCompare(right.name),
  );
}

export interface SwarmMessageFilter {
  /** A member: keeps its posts and the posts that call on it, `@all` included. */
  readonly agent?: string | null;
  readonly query?: string;
}

export function filterSwarmMessages(
  messages: ReadonlyArray<SwarmBoardMessage>,
  filter: SwarmMessageFilter,
): ReadonlyArray<SwarmBoardMessage> {
  const agent = filter.agent ?? null;
  const query = filter.query?.trim().toLowerCase() ?? "";
  if (agent === null && query === "") return messages;
  return messages.filter(
    (message) =>
      (agent === null ||
        message.agent === agent ||
        message.mentionsAll ||
        message.mentions.includes(agent)) &&
      (query === "" ||
        message.text.toLowerCase().includes(query) ||
        message.agent.toLowerCase().includes(query)),
  );
}

export function resolveSwarmScreenshotUrl(httpBaseUrl: string, relativeUrl: string): string | null {
  return resolveAssetUrl(httpBaseUrl, relativeUrl);
}

export interface SwarmGraphLayoutOptions {
  readonly width: number;
  readonly height: number;
  /** Room kept free around the ring for labels. */
  readonly padding?: number;
  readonly nodeRadius?: number;
  readonly hideKilled?: boolean;
  /** Hides members with no posts and no edges. */
  readonly hideInactive?: boolean;
}

export interface SwarmGraphNode {
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly state: SwarmBoardMemberState;
  readonly isCoordinator: boolean;
}

export interface SwarmGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly count: number;
  readonly direct: number;
  readonly viaAll: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface SwarmGraphLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyArray<SwarmGraphNode>;
  readonly edges: ReadonlyArray<SwarmGraphEdge>;
}

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * Static SVG coordinates: the coordinator in the centre, the other members on a ring in name
 * order. The same input always gives the same layout, so the graph needs no animation.
 */
export function computeMentionGraphLayout(
  members: ReadonlyArray<SwarmBoardMember>,
  edges: ReadonlyArray<SwarmBoardMentionEdge>,
  options: SwarmGraphLayoutOptions,
): SwarmGraphLayout {
  const radius = options.nodeRadius ?? 18;
  const padding = options.padding ?? radius * 2;
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]));
  const visible = members
    .filter((member) => !member.isRoleWorker)
    .filter((member) => !(options.hideKilled === true && member.state === "killed"))
    .filter(
      (member) =>
        !(options.hideInactive === true && member.postCount === 0 && !linked.has(member.name)),
    )
    .sort((left, right) => left.name.localeCompare(right.name));
  const centre = visible.find((member) => member.role === "coordinator");
  const ring = visible.filter((member) => member !== centre);
  const cx = options.width / 2;
  const cy = options.height / 2;
  const ringRadius = Math.max(0, Math.min(options.width, options.height) / 2 - padding);
  const nodes: Array<SwarmGraphNode> = [];
  if (centre !== undefined) {
    nodes.push({
      name: centre.name,
      x: round(cx),
      y: round(cy),
      r: radius,
      state: centre.state,
      isCoordinator: true,
    });
  }
  for (const [index, member] of ring.entries()) {
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(1, ring.length);
    const lone = ring.length === 1 && centre === undefined;
    nodes.push({
      name: member.name,
      x: round(lone ? cx : cx + ringRadius * Math.cos(angle)),
      y: round(lone ? cy : cy + ringRadius * Math.sin(angle)),
      r: radius,
      state: member.state,
      isCoordinator: member.role === "coordinator",
    });
  }
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const placed = edges.flatMap((edge): ReadonlyArray<SwarmGraphEdge> => {
    const from = byName.get(edge.from);
    const to = byName.get(edge.to);
    if (from === undefined || to === undefined || from === to) return [];
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.hypot(dx, dy) || 1;
    // Endpoints stop at each circle's rim so an arrowhead stays visible.
    const ux = dx / length;
    const uy = dy / length;
    return [
      {
        from: edge.from,
        to: edge.to,
        count: edge.count,
        direct: edge.direct,
        viaAll: edge.viaAll,
        x1: round(from.x + ux * from.r),
        y1: round(from.y + uy * from.r),
        x2: round(to.x - ux * to.r),
        y2: round(to.y - uy * to.r),
      },
    ];
  });
  placed.sort(
    (left, right) => left.from.localeCompare(right.from) || left.to.localeCompare(right.to),
  );
  return { width: options.width, height: options.height, nodes, edges: placed };
}
