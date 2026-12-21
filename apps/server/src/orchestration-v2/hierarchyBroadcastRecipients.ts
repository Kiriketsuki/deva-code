import {
  collectThreadGroups,
  threadGroupAncestors,
  threadHierarchyAncestors,
  THREAD_HIERARCHY_MAX_DEPTH,
  type HierarchyBroadcastPreviewInput,
  type HierarchyBroadcastPreviewResult,
  type HierarchyBroadcastSkipReason,
  type ThreadId,
  type ThreadGroup,
  type ThreadHierarchyRole,
  type RunId,
} from "@deva/contracts";

export interface HierarchyCandidate {
  readonly id: ThreadId;
  readonly title: string;
  readonly parentId: ThreadId | null;
  readonly hierarchyRole: ThreadHierarchyRole | null;
  readonly group: ThreadGroup | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly settled: boolean;
  readonly activeRunId: RunId | null;
  readonly humanTurn: boolean;
  readonly supportsActiveSteering: boolean;
}

export function skipReason(
  row: HierarchyCandidate,
  input: HierarchyBroadcastPreviewInput,
): HierarchyBroadcastSkipReason | undefined {
  if (row.archivedAt !== null || row.deletedAt !== null) return "archived";
  if (row.settled && !input.includeSettled) return "settled";
  if (input.delivery === "steer_active_only") {
    if (row.activeRunId === null || !row.supportsActiveSteering) return "idle";
    if (row.humanTurn) return "human_turn";
  }
  return undefined;
}

export function resolveHierarchyRecipients(
  input: HierarchyBroadcastPreviewInput,
  rows: readonly HierarchyCandidate[],
  {
    recipientCap = 50,
    depthCap = THREAD_HIERARCHY_MAX_DEPTH,
    groupMap,
  }: {
    recipientCap?: number;
    depthCap?: number;
    groupMap?: ReadonlyMap<string, ThreadGroup> | undefined;
  } = {},
): HierarchyBroadcastPreviewResult {
  const { root, scope } = input;
  const recipients: Array<HierarchyBroadcastPreviewResult["recipients"][number]> = [];
  const skipped: Array<HierarchyBroadcastPreviewResult["skipped"][number]> = [];
  const skippedCounts: Partial<Record<HierarchyBroadcastSkipReason, number>> = {};
  let skippedTotal = 0;
  const consider = (row: HierarchyCandidate, depth: number) => {
    const filter = skipReason(row, input);
    const reason =
      depth > depthCap && filter !== "archived"
        ? "depth_cap"
        : (filter ?? (recipients.length >= recipientCap ? "recipient_cap" : undefined));
    const item = { threadId: row.id, title: row.title };
    if (reason) {
      skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
      skippedTotal++;
      if (skipped.length < 50) skipped.push({ ...item, reason });
    } else
      recipients.push({
        ...item,
        ...(row.hierarchyRole ? { hierarchyRole: row.hierarchyRole } : {}),
        status: row.activeRunId ? "active" : row.settled ? "settled" : "idle",
      });
  };
  if (root.kind === "group") {
    const groups = groupMap ?? collectThreadGroups(rows);
    for (const row of rows) {
      if (!row.group) continue;
      if (row.group.id === root.groupId) consider(row, 1);
      else if (scope === "all_descendants") {
        const distance = threadGroupAncestors(row.group.id, groups).indexOf(root.groupId);
        if (distance !== -1) consider(row, distance + 2);
      }
    }
  } else {
    const parents = new Map(rows.map((row) => [row.id, row.parentId]));
    const seen = new Set([root.threadId, ...threadHierarchyAncestors(root.threadId, parents)]);
    const children = new Map<ThreadId, HierarchyCandidate[]>();
    for (const row of rows) {
      if (!row.parentId) continue;
      const list = children.get(row.parentId) ?? [];
      list.push(row);
      children.set(row.parentId, list);
    }
    const queue = [{ id: root.threadId, depth: 0 }];
    for (const { id, depth } of queue) {
      for (const child of children.get(id) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        consider(child, depth + 1);
        if (scope === "all_descendants" && depth + 1 <= depthCap)
          queue.push({ id: child.id, depth: depth + 1 });
      }
    }
  }
  return { recipients, skipped, recipientCount: recipients.length, skippedCounts, skippedTotal };
}
