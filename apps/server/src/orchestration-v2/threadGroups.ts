// oxlint-disable effecttsgo/node-builtin-import -- newGroupFor is a pure synchronous helper that mints the group id with randomUUID
import { graphemeSegmenter } from "../utils/graphemePrefix.ts";
import * as NodeCrypto from "node:crypto";

import {
  isListedThreadLineage,
  THREAD_GROUP_MAX_DEPTH,
  type ThreadGroupId,
  validateThreadGroupParent,
  type ThreadGroupParentValidationError,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
} from "@deva/contracts";

import { countProjectMonogramGraphemes } from "@deva/shared/projectMonogram";

export const groupIconProblem = (icon: ThreadGroup["icon"]) =>
  icon?.kind === "monogram" && countProjectMonogramGraphemes(icon.text, graphemeSegmenter()) > 2
    ? "Group monograms must contain at most two characters."
    : undefined;

export function threadGroupParentErrorMessage(
  reason: ThreadGroupParentValidationError,
  groupId: string,
  parentGroupId: string,
): string {
  switch (reason) {
    case "self_cycle":
      return `Thread group "${groupId}" cannot be its own parent.`;
    case "parent_not_found":
      return `Parent thread group "${parentGroupId}" was not found.`;
    case "cycle":
      return `Setting parent thread group "${parentGroupId}" on "${groupId}" would create a cycle.`;
    case "max_depth_exceeded":
      return `Thread group nesting cannot exceed depth ${THREAD_GROUP_MAX_DEPTH}.`;
  }
}

export function withCanonicalParentGroupId(
  group: ThreadGroup,
  parentGroupId: ThreadGroupId | null | undefined,
): ThreadGroup {
  const { parentGroupId: _prev, pinned, ...rest } = group;
  return {
    ...rest,
    ...(parentGroupId == null ? {} : { parentGroupId }),
    ...(parentGroupId != null && pinned === true ? { pinned: true } : {}),
  };
}

type GroupTopology = ReadonlyMap<
  ThreadGroupId,
  { readonly parentGroupId: ThreadGroupId | null; readonly memberCount: number }
>;

/** Validate a move after its source departure. A batch must not count its own new destination as a pre-existing child. */
export function validateGroupTransition(
  topology: GroupTopology,
  sourceId: ThreadGroupId | undefined,
  destination: ThreadGroup | null,
) {
  let remaining = topology;
  let group = destination;
  let promotion;
  if (sourceId !== undefined && sourceId !== destination?.id) {
    const source = topology.get(sourceId);
    const next = new Map(topology);
    if (source && source.memberCount > 1) {
      next.set(sourceId, { ...source, memberCount: source.memberCount - 1 });
    } else {
      if (source && group?.parentGroupId === sourceId && !topology.has(group.id)) {
        return {
          ok: false,
          message: `This move would empty parent group "${sourceId}".`,
        } as const;
      }
      const parentGroupId = source?.parentGroupId ?? null;
      promotion = { emptiedGroupId: sourceId, promotedParentGroupId: parentGroupId };
      next.delete(sourceId);
      for (const [id, entry] of next) {
        if (entry.parentGroupId === sourceId) next.set(id, { ...entry, parentGroupId });
      }
      if (group?.parentGroupId === sourceId && topology.get(group.id)?.parentGroupId === sourceId) {
        group = withCanonicalParentGroupId(group, parentGroupId);
      }
    }
    remaining = next;
  }
  if (group?.parentGroupId != null) {
    const validation = validateThreadGroupParent({
      groupId: group.id,
      parentGroupId: group.parentGroupId,
      groups: remaining,
    });
    if (!validation.ok) {
      return {
        ok: false,
        message: threadGroupParentErrorMessage(validation.reason, group.id, group.parentGroupId),
      } as const;
    }
  }
  return { ok: true, group, promotion, remaining } as const;
}

const NAME_MAX_LENGTH = 80;

/** A thread title as a group name: one line, within the length limit, never empty. */
const groupName = (title: string) => {
  const kept: string[] = [];
  let length = 0;
  let next = "";
  // Cut between grapheme clusters so a flag, joined emoji, or accented letter stays whole.
  for (const { segment } of graphemeSegmenter().segment(
    title.replace(/[\p{Cc}\s]+/gu, " ").trim(),
  )) {
    if (length + segment.length > NAME_MAX_LENGTH) {
      next = segment;
      break;
    }
    kept.push(segment);
    length += segment.length;
  }
  // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
  while (kept.length > 0 && /^\p{M}/u.test(next)) next = kept.pop() ?? "";
  return kept.join("").trim() || "Thread group";
};

/** False for a thread that thread lists show under another thread or run, so it shares no group. */
export const canShareGroup = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "workflowRun">,
) =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/**
 * A new group for an ungrouped thread and the thread it just launched or forked, named after it.
 * Undefined unless the thread can share a group. The id is new each time, so a thread the user
 * took out of a group never rejoins the threads it left there.
 */
export const newGroupFor = (
  thread: Pick<OrchestrationV2ThreadShell, "title" | "lineage" | "delegatedFrom" | "workflowRun">,
): ThreadGroup | undefined =>
  canShareGroup(thread)
    ? { id: NodeCrypto.randomUUID(), name: groupName(thread.title) }
    : undefined;
