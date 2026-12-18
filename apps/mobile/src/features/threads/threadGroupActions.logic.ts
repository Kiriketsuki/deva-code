import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { threadGroupEditTargets } from "@deva/client-runtime/state/thread-groups";
import type { ThreadGroup } from "@deva/contracts";

type Thread = EnvironmentThreadShell;

export interface ThreadGroupChange {
  readonly thread: Thread;
  readonly group: ThreadGroup | null;
}

/** Builds rename updates preserving `icon` and `parentGroupId` across all active members. */
export function planRenameThreadGroup(
  allThreads: ReadonlyArray<Thread>,
  group: ThreadGroup,
  nextName: string,
): ThreadGroupChange[] {
  const members = threadGroupEditTargets(allThreads, group.id);
  const icon = members.find((thread) => thread.group?.icon)?.group?.icon ?? group.icon;
  const parentGroupId =
    members.find((thread) => thread.group?.parentGroupId != null)?.group?.parentGroupId ??
    group.parentGroupId;
  const targets = members.filter((thread) => thread.group?.name !== nextName);
  return targets.map((thread) => ({
    thread,
    group: {
      id: group.id,
      name: nextName,
      ...(icon ? { icon } : {}),
      ...(parentGroupId !== undefined ? { parentGroupId } : {}),
    },
  }));
}

/**
 * Builds ungroup updates: direct members become ungrouped and direct child sub-groups are promoted
 * to `group.parentGroupId ?? null`.
 */
export function planUngroupThreadGroup(
  allThreads: ReadonlyArray<Thread>,
  group: ThreadGroup,
): { readonly changes: ThreadGroupChange[]; readonly promotedChildCount: number } {
  const promotedParentId = group.parentGroupId ?? null;
  const changes: ThreadGroupChange[] = [];
  const promotedChildGroupIds = new Set<string>();
  for (const thread of allThreads) {
    if (thread.archivedAt !== null || !thread.group) continue;
    if (thread.group.id === group.id) {
      changes.push({ thread, group: null });
    } else if (thread.group.parentGroupId === group.id) {
      promotedChildGroupIds.add(thread.group.id);
      changes.push({
        thread,
        group: {
          id: thread.group.id,
          name: thread.group.name,
          ...(thread.group.icon ? { icon: thread.group.icon } : {}),
          parentGroupId: promotedParentId,
        },
      });
    }
  }
  return { changes, promotedChildCount: promotedChildGroupIds.size };
}
