import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  resolveThreadHierarchy,
  type ThreadHierarchyNode,
} from "@deva/client-runtime/state/thread-topology";

import type { WorkspaceSections } from "./workspaceOverview.logic";

export type NexusNode = ThreadHierarchyNode<EnvironmentThreadShell>;
type NexusIndex = ReturnType<typeof buildNexus>;

export function buildNexus(sections: WorkspaceSections) {
  return resolveThreadHierarchy(sections.flat());
}

export interface NexusPosition {
  readonly branchKey: string | null;
  readonly selectedKey: string | null;
  readonly page: number;
}

const ROOTS: NexusPosition = { branchKey: null, selectedKey: null, page: 0 };
const REPORTS_PER_PAGE = 3;
const ROOTS_PER_PAGE = 6;

export function initialNexusPosition(index: NexusIndex): NexusPosition {
  const branchKey = index.rootKeys.find((key) => index.nodesByKey.get(key)?.childKeys.length);
  return branchKey === undefined ? ROOTS : { ...ROOTS, branchKey };
}

export function showNexusParent(index: NexusIndex, node: NexusNode): NexusPosition {
  const parent = node.parentKey === null ? null : index.nodesByKey.get(node.parentKey);
  const peers = parent?.childKeys ?? index.rootKeys;
  const size = parent ? REPORTS_PER_PAGE : ROOTS_PER_PAGE;
  return {
    branchKey: parent?.threadKey ?? null,
    selectedKey: node.threadKey,
    page: Math.floor(Math.max(0, peers.indexOf(node.threadKey)) / size),
  };
}

export function nexusFrame(index: NexusIndex, position: NexusPosition) {
  const branch = position.branchKey === null ? null : index.nodesByKey.get(position.branchKey);
  const keys = branch?.childKeys ?? index.rootKeys;
  const size = branch ? REPORTS_PER_PAGE : ROOTS_PER_PAGE;
  const pages = Math.max(1, Math.ceil(keys.length / size));
  const page = Math.max(0, Math.min(position.page, pages - 1));
  const resolve = (key: string) => index.nodesByKey.get(key)!;
  const slice = keys.slice(page * size, (page + 1) * size).map(resolve);
  const rows: NexusNode[][] = [];
  if (branch) {
    rows.push([branch]);
    if (slice.length > 0) rows.push(slice);
    // A second generation only fits if every visible report can show all its children.
    const grandchildren = slice.reduce((total, node) => total + node.childKeys.length, 0);
    if (slice.length < 3 && grandchildren > 0 && grandchildren <= 3) {
      rows.push(slice.flatMap((node) => node.childKeys.map(resolve)));
    }
  } else {
    if (slice.length > 0) rows.push(slice.slice(0, 3));
    if (slice.length > 3) rows.push(slice.slice(3));
  }
  const points = rows.flatMap((row, level) =>
    row.map((node, i) => ({
      node,
      x: (i + 0.5) / row.length,
      level,
    })),
  );
  const selected =
    points.find(({ node }) => node.threadKey === position.selectedKey)?.node ?? points[0]?.node;
  return { branch, selected, page, pages, points, levels: rows.length };
}

export type NexusFrame = ReturnType<typeof nexusFrame>;
