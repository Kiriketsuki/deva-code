import { openHierarchyDialog } from "../HierarchyBroadcastDialog";
import { GroupPriority } from "../PriorityQuota";
import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import { NO_GROUP_QUEUE_COUNTS_ATOM } from "@deva/client-runtime/state/group-queues";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  buildThreadGroupTree,
  type ThreadCoordinationState,
  type ThreadGroupTree,
} from "@deva/client-runtime/state/thread-topology";
import { threadGroupPullRequestCount } from "@deva/client-runtime/state/thread-groups";
import {
  canSnooze,
  hasQueuedTurnStart,
  QUEUED_TURN_START_GRACE_MS,
} from "@deva/client-runtime/state/thread-settled";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@deva/client-runtime/state/thread-status";
import type { TimestampFormat } from "@deva/contracts/settings";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { Fragment, use, useLayoutEffect, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { observeResize } from "~/lib/observeResize";
import { useUiStateStore } from "../../uiStateStore";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "../Sidebar.snooze";
import { requestCustomSnooze } from "../customSnoozeDialogStore";
import {
  THREAD_GROUP_MAX_DEPTH,
  type ProjectIconColor,
  type ScopedProjectRef,
  type ThreadGroup,
} from "@deva/contracts";
import { T, part, plural, useGT, useMessages } from "gt-react";
import {
  AlarmClockOffIcon,
  CheckIcon,
  ClockIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  EllipsisIcon,
  FolderPlusIcon,
  LocateFixedIcon,
  NetworkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SquarePenIcon,
  Undo2Icon,
  UngroupIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { textDirection } from "~/textDirection";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { projectIconTintClassName } from "../../projectIconColors";
import { sidebarRootRailLineClassName, type SidebarRootRail } from "./sidebarRootRail";
import {
  animateSidebarLayoutChanges,
  resolveThreadLastVisitedAt,
  type SidebarSection,
  type ThreadGroupDestination,
} from "../Sidebar.logic";
import {
  SIDEBAR_GROUP_DRAG_OFFSET,
  SIDEBAR_SORTABLE_DRAG_DISABLED,
  SIDEBAR_SORTABLE_DRAG_ENABLED,
  SnoozeWakeLabel,
  TopStatusIcon,
  resolveThreadStatusPresentation,
} from "./SidebarThreadRow";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { CoordinationTooltipContent } from "../topology/coordinationPresentation";
import { summarizeGroupCoordination } from "./sidebarGroupCoordination";
import type { CoordinatorQueuesTab } from "../queues/coordinatorQueues.logic";
import { SidebarGroupQueueCounts, useGroupQueueCountLabels } from "./SidebarGroupQueueCounts";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MenuSub,
  MenuSubTrigger,
  MenuSubPopup,
  MenuItemDetail,
} from "../ui/menu";

type Thread = EnvironmentThreadShell;
export interface Outline {
  readonly id: string;
  readonly group: ThreadGroup;
  /** All members across this group and its descendant sub-groups in this section. */
  readonly members: readonly Thread[];
  readonly directMembers: readonly Thread[];
  readonly totalMemberCount: number;
  /** 0-based visual nesting depth in this section (root = 0). */
  readonly depth: number;
  readonly parentGroupId: string | null;
  readonly ancestorGroupIds: readonly string[];
  readonly hasChildGroups: boolean;
  readonly descendantGroupIds: readonly string[];
  /** The Settled page lists only some of the group's loaded settled threads. */
  readonly partial: boolean;
  readonly section: SidebarSection;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly sharedWakeAt: string | null;
}

// Lower is more urgent. A status left out, like offline, leaves the heading its count.
const HEADING_STATUS_RANK: Partial<Record<ThreadListStatus, number>> = {
  input: 0,
  approval: 1,
  limited: 2,
  failed: 3,
  preparing: 4,
  working: 4,
  waiting: 5,
};
const UNREAD_DONE_RANK = 6;

/** The status of the member whose row status is most urgent, or null when none has one. */
function resolveHeadingStatus(
  members: readonly Thread[],
  localLastVisitedAtById: Readonly<Record<string, string>>,
) {
  let best: { status: ThreadListStatus; unread: boolean; goal: boolean; rank: number } | null =
    null;
  for (const thread of members) {
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
    );
    const row = { ...thread, lastVisitedAt };
    const status = resolveThreadListRowStatus(row);
    const unread = status === "ready" && hasUnseenCompletion(row);
    const rank =
      status === "ready" ? (unread ? UNREAD_DONE_RANK : undefined) : HEADING_STATUS_RANK[status];
    if (rank !== undefined && (best === null || rank < best.rank)) {
      best = { status, unread, goal: thread.goal?.status === "active", rank };
    }
  }
  return best;
}

/** The group of a heading's row id. Undefined for a thread row. */
export const outlineGroupId = (rowId: string) => /^group:[a-z]+:(.+)$/.exec(rowId)?.[1];
/** The section a heading's row id lists in. */
export const outlineSection = (rowId: string) => /^group:([a-z]+):/.exec(rowId)?.[1];

// Snoozed and Settled hold threads set aside, so their groups start collapsed.
const startsCollapsed = (section: SidebarSection) => section === "snoozed" || section === "settled";

// A saved key is a group toggled away from how its section starts. Pinned and Active cannot
// list the same group together, so sharing the bare group id preserves the state across
// pin/unpin and keeps existing saved entries working. Parked shelves keep section-scoped keys
// so toggling there never collapses or expands the same group above the viewport.
function collapseKey(section: SidebarSection, groupId: string) {
  return startsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

// One outline for each group in each section. `toggled` holds collapse keys.
function sidebarOutlines(
  sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>,
  toggled: ReadonlySet<string>,
  activeKey: string | null,
  settledThreads: readonly Thread[],
  loadedThreads: readonly Thread[],
) {
  const byThreadKey = new Map<string, Outline>();
  const byOutlineId = new Map<string, Outline>();
  const byGroupId = new Map<string, Outline>();
  const sectionTrees = new Map<SidebarSection, ThreadGroupTree<Thread>>();
  const settledTree = buildThreadGroupTree(settledThreads);
  // A group's icon lives on its members; the first that has one shows in every section.
  const groupIcons = new Map<string, NonNullable<ThreadGroup["icon"]>>();
  for (const thread of loadedThreads) {
    if (thread.group?.icon && !groupIcons.has(thread.group.id))
      groupIcons.set(thread.group.id, thread.group.icon);
  }
  for (const [section, threads] of sections) {
    const tree = buildThreadGroupTree(threads, { groupIcons });
    sectionTrees.set(section, tree);
    for (const [groupId, node] of tree.nodesById) {
      const members = node.allMembers;
      const allKeys = members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id)));
      const directKeys = node.directMembers.map((t) =>
        scopedThreadKey(scopeThreadRef(t.environmentId, t.id)),
      );
      const id = `group:${section}:${groupId}`;
      const icon = groupIcons.get(groupId);
      const group = icon && !node.group.icon ? { ...node.group, icon } : node.group;
      const outline: Outline = {
        id,
        group,
        section,
        members,
        directMembers: node.directMembers,
        totalMemberCount: node.totalMemberCount,
        depth: node.depth,
        parentGroupId: node.parentId,
        ancestorGroupIds: node.ancestorIds,
        hasChildGroups: node.childGroupIds.length > 0,
        descendantGroupIds: node.descendantGroupIds,
        partial:
          section === "settled" &&
          (settledTree.nodesById.get(groupId)?.totalMemberCount ?? 0) > node.totalMemberCount,
        active: activeKey !== null && allKeys.includes(activeKey),
        collapsed: toggled.has(collapseKey(section, groupId)) !== startsCollapsed(section),
        sharedWakeAt:
          section === "snoozed" &&
          members.length > 0 &&
          members.every((t) => t.snoozedUntil === members[0]!.snoozedUntil)
            ? (members[0]!.snoozedUntil ?? null)
            : null,
      };
      byOutlineId.set(id, outline);
      byGroupId.set(groupId, outline);
      for (const key of directKeys) byThreadKey.set(key, outline);
    }
  }
  return { byThreadKey, byOutlineId, byGroupId, sectionTrees };
}

const COLLAPSED_GROUPS_KEY = "deva:sidebar:collapsed-groups";
const CollapsedGroupIds = Schema.Array(Schema.String);
const MAX_COLLAPSED_GROUPS = 200;
const NO_COLLAPSED_GROUPS: ReadonlyArray<string> = [];

/**
 * The sidebar's group outlines and the collapse state they depend on. This is a hook so that
 * its maps are frozen for the sidebar: a map built in the sidebar's render and read on both
 * sides of a hook call stops the compiler from caching the drag callbacks.
 */
export function useSidebarOutlines(input: {
  readonly sections: ReadonlyArray<readonly [SidebarSection, readonly Thread[]]>;
  readonly routeKey: string | null;
  /** Every thread key the sections list, in order. */
  readonly threadKeys: readonly string[];
  /** Every loaded settled thread, to tell a group the Settled page shows in part. */
  readonly settledThreads: readonly Thread[];
  /** Every loaded thread, so a heading finds its group's icon in a closed section. */
  readonly loadedThreads: readonly Thread[];
}) {
  const { routeKey, threadKeys } = input;
  const [stored, setStored] = useLocalStorage(
    COLLAPSED_GROUPS_KEY,
    NO_COLLAPSED_GROUPS,
    CollapsedGroupIds,
  );
  const toggleGroup = (section: SidebarSection, groupId: string) => {
    const key = collapseKey(section, groupId);
    // The list can hide a group's threads, so ids it does not show stay saved. The cap bounds storage.
    setStored((ids) =>
      ids.includes(key)
        ? ids.filter((id) => id !== key)
        : [...ids, key].slice(-MAX_COLLAPSED_GROUPS),
    );
  };
  const toggledSet = new Set(stored);
  const isGroupCollapsed = (section: SidebarSection, groupId: string) =>
    toggledSet.has(collapseKey(section, groupId)) !== startsCollapsed(section);
  const { byThreadKey, byOutlineId, byGroupId, sectionTrees } = sidebarOutlines(
    input.sections,
    toggledSet,
    routeKey,
    input.settledThreads,
    input.loadedThreads,
  );
  const isHiddenByCollapse = (outline: Outline | undefined): boolean => {
    if (!outline) return false;
    if (outline.collapsed) return true;
    return outline.ancestorGroupIds.some((ancestorId) =>
      isGroupCollapsed(outline.section, ancestorId),
    );
  };
  return {
    /** By thread key (direct group outline). */
    outlines: byThreadKey,
    /** By heading row id. */
    groupOutlines: byOutlineId,
    /** By group id. A group with rows in two sections has two outlines; either names it. */
    groupOutlinesByGroup: byGroupId,
    /** Per-section nested group trees. */
    sectionTrees,
    isGroupCollapsed,
    toggleGroup,
    // A collapsed group still shows the open thread's row, so settling it finds the thread after it.
    orderedThreadKeys: threadKeys.filter(
      (key) => key === routeKey || !isHiddenByCollapse(byThreadKey.get(key)),
    ),
  };
}

export function SidebarThreadGroup(props: {
  outline: Outline;
  canEdit: boolean;
  canSettle: boolean;
  canPin: boolean;
  /** Pins the threads under the heading, or in Pinned unpins every pinned thread of the group. */
  onPin: (outlineId: string) => void;
  /** Toggles pinning a nested sub-group to the top of its parent group. */
  onPinInParent?: ((groupId: string) => void) | undefined;
  /** Dragging the heading moves the group. */
  draggable: boolean;
  /** The drag left the list, so the heading stays in place. */
  contextDrag: boolean;
  onToggle: () => void;
  onSettle: () => void;
  timestampFormat: TimestampFormat;
  onSnooze: (choice: Pick<SnoozePreset, "snoozedUntil">) => void;
  onWake: () => void;
  onEdit: (action: "rename" | "dissolve") => void;
  /** Opens the dialog to create a nested sub-group under this group. */
  onNewSubgroup?: (() => void) | undefined;
  /** Opens the topology graph filtered to this group. */
  onViewInGraph?: (() => void) | undefined;
  /** True when a dragged ancestor heading carries this nested heading along with it. */
  followsGroupDrag?: boolean | undefined;
  /** Read when the menu opens: the projects and machines a new thread in the group can start in. */
  newThreadDestinations: () => readonly ThreadGroupDestination[];
  onNewThread: (projectRef: ScopedProjectRef) => void;
  tint: ProjectIconColor | undefined;
  /** The top-level group's rail, drawn at the top-level column of a nested heading. */
  rootRail?: SidebarRootRail | undefined;
  /** All view: isolates this top-level group in Focus. */
  onFocusGroup?: (() => void) | undefined;
  /**
   * `index` draws the heading as the checked entry of the Focus index, above the tree. It keeps
   * the group menu and status. The group stays expanded there, so it has no toggle.
   */
  presentation?: "tree" | "index" | undefined;
  /** Index entry: the thread count of the whole top-level group. */
  indexCount?: number | undefined;
  coordinationByThreadKey?: ReadonlyMap<string, ThreadCoordinationState> | undefined;
  /** Opens the queue sheet of this group and its sub-groups at one tab. */
  onOpenQueues: (tab: CoordinatorQueuesTab) => void;
}) {
  const gt = useGT();
  const {
    group,
    active,
    collapsed,
    members,
    totalMemberCount,
    depth,
    descendantGroupIds,
    id,
    section,
  } = props.outline;
  const visualDepth = Math.min(depth, THREAD_GROUP_MAX_DEPTH - 1);
  const canCreateSubgroup =
    props.onNewSubgroup !== undefined && props.canEdit && depth + 1 < THREAD_GROUP_MAX_DEPTH;
  const hosts = Array.from(new Set(members.map((thread) => thread.environmentId)));
  const settled = section === "settled";
  const snoozed = section === "snoozed";
  // Pinning promotes snoozed and settled threads, so those sections do not offer it.
  const pinnable = !settled && !snoozed;
  const m = useMessages();
  const [presets, setPresets] = useState<readonly SnoozePreset[]>([]);
  const [destinations, setDestinations] = useState<readonly ThreadGroupDestination[]>([]);
  const { environmentId } = members[0]!;
  const [menuOpen, setMenuOpen] = useState(false);
  // Right click opens the menu at the pointer; the ⋯ button opens it under the button.
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  // Read when the menu opens and advanced only at the edges of a member's
  // queued-turn grace, the one clock input to whether the group may snooze. The
  // grace spans both sides of the message time, so a message dated ahead by
  // another device's clock enters it later.
  const [snoozeGateNowMs, setSnoozeGateNowMs] = useState(0);
  const snoozeGateNow = new Date(snoozeGateNowMs).toISOString();
  let snoozeGateEdgeAt: number | null = null;
  if (menuOpen && !snoozed) {
    for (const member of members) {
      const messageAt = Date.parse(member.latestUserMessageAt ?? "");
      if (Number.isNaN(messageAt)) continue;
      if (!hasQueuedTurnStart(member, { now: member.latestUserMessageAt ?? "" })) continue;
      // The grace holds through its last millisecond, so it ends one after.
      for (const edgeAt of [
        messageAt - QUEUED_TURN_START_GRACE_MS,
        messageAt + QUEUED_TURN_START_GRACE_MS + 1,
      ]) {
        if (edgeAt <= snoozeGateNowMs) continue;
        if (snoozeGateEdgeAt === null || edgeAt < snoozeGateEdgeAt) snoozeGateEdgeAt = edgeAt;
      }
    }
  }
  const snoozeGateEdgePassed = useDeadlinePassed(snoozeGateEdgeAt);
  if (snoozeGateEdgePassed && snoozeGateEdgeAt !== null) {
    const edgeAt = snoozeGateEdgeAt;
    // Reading the clock in the updater moves past every edge that passed meanwhile
    // (e.g. across a laptop sleep) in one step.
    setSnoozeGateNowMs(() => Math.max(Date.now(), edgeAt));
  }
  const prepareMenu = () => {
    const now = new Date();
    setSnoozeGateNowMs(now.getTime());
    setDestinations(props.newThreadDestinations());
    if (!snoozed) setPresets(resolveSnoozePresets(now, props.timestampFormat, environmentId, m));
  };
  const sharedWake = props.outline.sharedWakeAt;
  const localLastVisitedAtById = useUiStateStore((state) =>
    collapsed ? state.threadLastVisitedAtById : null,
  );
  const headingStatus = localLastVisitedAtById
    ? resolveHeadingStatus(members, localLastVisitedAtById)
    : null;
  const status = headingStatus
    ? resolveThreadStatusPresentation(gt, { ...headingStatus, woke: false })
    : null;
  const pullRequestCount = threadGroupPullRequestCount(members);
  const pullRequestLabel = `${pullRequestCount}${props.outline.partial ? "+" : ""}`;
  // A collapsed heading that already shows an urgent member status needs no second icon.
  const headingShowsUrgentStatus =
    headingStatus !== null &&
    (headingStatus.status === "approval" ||
      headingStatus.status === "input" ||
      headingStatus.status === "failed" ||
      headingStatus.status === "limited");
  const { groups: groupQueues } = use(CoordinatorQueuesRuntimeContext);
  // A Settled heading lists only settled threads, which never count.
  const queueCounts = useAtomValue(
    settled ? NO_GROUP_QUEUE_COUNTS_ATOM : groupQueues.countsAtom(group.id),
  );
  const queueLabels = useGroupQueueCountLabels(queueCounts);
  // A narrow heading with counts gives the room of its optional parts to the name, as the mobile
  // heading does. A screen reader still hears them.
  const optionalPart =
    queueLabels.needsYou !== null || queueLabels.waits !== null
      ? "@max-[14.5rem]/group-heading:sr-only"
      : undefined;
  const coordination = headingShowsUrgentStatus
    ? null
    : summarizeGroupCoordination(members, props.coordinationByThreadKey);
  const groupCoordinationTooltipHeading =
    coordination?.status === "child_needs_attention"
      ? gt`${plural(
          { count: Math.max(1, coordination.count) },
          {
            "=1": "Child needs you",
            other: part`${{ count: Math.max(1, coordination.count) }} children need you`,
          },
        )}`
      : coordination?.status === "waiting_on_children"
        ? coordination.count > 0
          ? gt`${plural(
              { count: coordination.count },
              {
                one: part`Waiting on ${{ count: coordination.count }} active child`,
                other: part`Waiting on ${{ count: coordination.count }} active children`,
              },
            )}`
          : gt`Waiting on child threads`
        : null;
  // A shown count already says that the group needs the user or waits, so the matching indicator
  // steps back until it clears and its details move onto that count. The details list every
  // active child, so a child that only works stays in reach. Activity of another kind keeps its
  // indicator.
  const coordinationCount =
    coordination?.status === "child_needs_attention" && queueCounts.openNeedsYou > 0
      ? "needs-you"
      : coordination?.status === "waiting_on_children" && queueCounts.openWaits > 0
        ? "waiting-for"
        : null;
  const groupCoordination = coordinationCount === null ? coordination : null;
  const { listeners, node, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: props.draggable ? SIDEBAR_SORTABLE_DRAG_ENABLED : SIDEBAR_SORTABLE_DRAG_DISABLED,
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const [cutOffName, setCutOffName] = useState<string | null>(null);
  const dragging = isDragging && !props.contextDrag;
  const offset = dragging ? (transform?.y ?? 0) : null;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- publishes the lifted heading's offset to its member rows and child sub-groups, so they move in the same frame
  useLayoutEffect(() => {
    const keys = new Set(
      members.map((t) => scopedThreadKey(scopeThreadRef(t.environmentId, t.id))),
    );
    const childGroupSet = new Set(descendantGroupIds);
    for (
      let row = node.current?.nextElementSibling;
      row instanceof HTMLElement &&
      (keys.has(row.dataset.threadItem ?? "") ||
        childGroupSet.has(row.dataset.groupItem ?? "") ||
        row.dataset.delegatedTask !== undefined);
      row = row.nextElementSibling
    ) {
      if (offset === null) row.style.removeProperty(SIDEBAR_GROUP_DRAG_OFFSET);
      else row.style.setProperty(SIDEBAR_GROUP_DRAG_OFFSET, `${offset}px`);
    }
  }, [descendantGroupIds, members, node, offset]);
  const ancestorRailLevels = Array.from({ length: visualDepth }, (_, level) => level);
  const rootRail = props.followsGroupDrag || !dragging ? props.rootRail : undefined;
  const indexEntry = props.presentation === "index";
  return (
    <li
      ref={setNodeRef}
      data-group-item={indexEntry ? undefined : group.id}
      data-group-index-anchor={indexEntry ? group.id : undefined}
      // The gap above is padding: the drag preview sums row heights and ignores margins.
      className={cn(
        "group/thread-group @container/group-heading relative flex h-9 shrink-0 list-none items-center pt-1",
        indexEntry
          ? cn(
              "isolate h-8 rounded-md border border-sidebar-border pt-0 before:absolute before:inset-0 before:-z-10 before:rounded-md",
              props.tint ? projectIconTintClassName(props.tint) : "before:bg-sidebar-row-hover",
            )
          : props.tint &&
              cn(
                "isolate before:absolute before:inset-x-0 before:top-1 before:bottom-0 before:-z-10 before:rounded-t-md",
                collapsed && "before:rounded-b-md",
                projectIconTintClassName(props.tint),
              ),
        dragging && "z-20 rounded-md bg-sidebar shadow-lg",
        props.followsGroupDrag && "z-20 bg-sidebar",
      )}
      style={
        indexEntry
          ? undefined
          : {
              paddingInlineStart: visualDepth > 0 ? visualDepth * 14 : undefined,
              transform: props.followsGroupDrag
                ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
                : props.contextDrag
                  ? undefined
                  : CSS.Translate.toString(transform),
              transition: props.followsGroupDrag ? "none" : transition,
              visibility:
                !dragging && !props.followsGroupDrag && transform?.scaleY === 0
                  ? "hidden"
                  : undefined,
            }
      }
      // React bubbles events from the portaled menu here; only the heading's own DOM counts.
      onPointerDown={(event) => {
        if (event.currentTarget.contains(event.target as Node)) listeners?.onPointerDown?.(event);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!event.currentTarget.contains(event.target as Node)) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        // The keyboard menu key reports no pointer position.
        setMenuPoint(
          event.clientX === 0 && event.clientY === 0
            ? { x: bounds.left, y: bounds.bottom }
            : { x: event.clientX, y: event.clientY },
        );
        prepareMenu();
        setMenuOpen(true);
      }}
    >
      {depth === 0 && rootRail && !collapsed && !indexEntry ? (
        // Starts under the chevron, which sits on the top-level column, so the rail reads as
        // one line from the heading to the group's last row.
        <span
          aria-hidden
          data-testid="sidebar-group-root-rail"
          className={cn(sidebarRootRailLineClassName(rootRail), "top-6.5")}
          style={{ insetInlineStart: 12 }}
        />
      ) : null}
      {ancestorRailLevels.map((level) => (
        <span
          key={level}
          aria-hidden
          className={
            level === 0 && rootRail
              ? sidebarRootRailLineClassName(rootRail)
              : cn(
                  "pointer-events-none absolute -top-px bottom-0 w-px bg-sidebar-foreground",
                  active ? "opacity-40" : "opacity-20",
                )
          }
          style={{ insetInlineStart: 12 + level * 14 }}
        />
      ))}
      <div className="relative flex h-full min-w-0 flex-1 items-center">
        <button
          type="button"
          data-sidebar-row={indexEntry ? undefined : id}
          data-sidebar-parent={
            indexEntry
              ? undefined
              : props.outline.parentGroupId !== null
                ? `group:${section}:${props.outline.parentGroupId}`
                : section === "active" || section === "pinned"
                  ? undefined
                  : `shelf:${section}`
          }
          aria-expanded={indexEntry ? undefined : !collapsed}
          aria-current={indexEntry ? "true" : undefined}
          data-sidebar-tree-anchor={indexEntry ? id : undefined}
          onClick={indexEntry ? undefined : props.onToggle}
          onKeyDown={
            indexEntry
              ? (event) => {
                  // The group's rows stay in the list below, so ArrowRight returns to them.
                  if (event.key !== "ArrowRight" || event.altKey || event.ctrlKey) return;
                  if (event.metaKey || event.shiftKey) return;
                  const child = document.querySelector<HTMLElement>(
                    `[data-sidebar-row][data-sidebar-parent="${globalThis.CSS.escape(id)}"]`,
                  );
                  if (!child) return;
                  event.preventDefault();
                  child.scrollIntoView({ block: "nearest" });
                  child.focus({ preventScroll: true });
                }
              : undefined
          }
          className={cn(
            // The count ends where the rows' status icons end. A touch screen shows the menu button beside it.
            "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md ps-1.5 text-left text-sm font-medium outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            indexEntry ? "pe-1.5" : "pe-2.5 any-pointer-coarse:pe-9",
            active
              ? "text-sidebar-foreground"
              : "text-sidebar-foreground/75 hover:text-sidebar-foreground",
          )}
        >
          {indexEntry ? null : (
            <ChevronDownIcon
              className={cn("size-3 shrink-0 text-icon-muted", collapsed && "-rotate-90")}
            />
          )}
          {group.icon ? <ThreadGroupIcon icon={group.icon} className="size-4 shrink-0" /> : null}
          <SharedTooltipTrigger
            render={
              <span
                ref={(name) => {
                  if (name === null) return;
                  return observeResize(name, () =>
                    setCutOffName(name.scrollWidth > name.clientWidth ? group.name : null),
                  );
                }}
                className="min-w-0 flex-1 truncate"
                dir={textDirection(group.name)}
              />
            }
            label={group.name}
            align="start"
            disabled={cutOffName !== group.name || isDragging || menuOpen}
          >
            {group.name}
          </SharedTooltipTrigger>
          {queueLabels.needsYou !== null || queueLabels.waits !== null ? (
            <span className="sr-only">
              {`, ${[queueLabels.needsYou, queueLabels.waits].filter((label) => label !== null).join(", ")}`}
            </span>
          ) : null}
          {depth > 0 && group.pinned === true ? (
            <SharedTooltipTrigger
              render={
                <span
                  data-testid="sidebar-group-pinned-indicator"
                  className={cn(
                    "inline-flex shrink-0 items-center text-muted-foreground/70",
                    optionalPart,
                  )}
                />
              }
              label={<T>Pinned to top of parent group</T>}
            >
              <PinIcon aria-hidden className="size-3" />
              <span className="sr-only">{gt`Pinned to top of parent group`}</span>
            </SharedTooltipTrigger>
          ) : null}
          {hosts.map((environmentId) => (
            <GroupPriority
              key={environmentId}
              environmentId={environmentId}
              group={group}
              multiple={hosts.length > 1}
            />
          ))}
          {sharedWake ? (
            <span
              className={cn(
                "flex shrink-0 items-center gap-1 text-xs font-normal text-info-foreground",
                optionalPart,
              )}
            >
              <ClockIcon className="size-3" />
              <SnoozeWakeLabel snoozedUntil={sharedWake} />
            </span>
          ) : null}
          {pullRequestCount > 0 ? (
            <span
              className={cn(
                "flex shrink-0 items-center gap-0.5 text-xs font-normal text-secondary-label tabular-nums",
                optionalPart,
              )}
            >
              <PullRequestGlyph.pullRequest aria-hidden className="size-3" />
              <span aria-hidden>{pullRequestLabel}</span>
              <span className="sr-only">{gt`Pull requests: ${{ count: pullRequestLabel }}`}</span>
            </span>
          ) : null}
          {groupCoordination && groupCoordinationTooltipHeading ? (
            <SharedTooltipTrigger
              render={
                <span
                  role="img"
                  aria-label={groupCoordinationTooltipHeading}
                  data-testid="sidebar-group-coordination-indicator"
                  data-coordination-status={groupCoordination.status}
                  className={cn(
                    "inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-px text-3xs leading-tight font-medium tabular-nums",
                    groupCoordination.status === "child_needs_attention"
                      ? "bg-warning/15 text-warning-foreground"
                      : "bg-info/12 text-info-foreground",
                  )}
                />
              }
              side="top"
              label={
                <CoordinationTooltipContent
                  heading={groupCoordinationTooltipHeading}
                  activeChildren={groupCoordination.activeChildren}
                />
              }
            >
              {groupCoordination.status === "child_needs_attention" ? (
                <CircleAlertIcon aria-hidden className="size-2.5 shrink-0" />
              ) : (
                <ClockIcon aria-hidden className="size-2.5 shrink-0" />
              )}
              {groupCoordination.count > 0 ? (
                <span aria-hidden>{groupCoordination.count}</span>
              ) : null}
            </SharedTooltipTrigger>
          ) : null}
          <span
            className={cn(
              "flex min-w-3 justify-center text-xs font-normal text-secondary-label tabular-nums",
              // The index entry keeps its count and check beside its own action slot.
              !indexEntry &&
                "not-any-pointer-coarse:group-has-[[data-sidebar-action-for]:focus-visible]/thread-group:opacity-0 not-any-pointer-coarse:group-any-hover/thread-group:opacity-0",
              !indexEntry && menuOpen && "not-any-pointer-coarse:opacity-0",
              // A touch screen shows the menu button beside the count at all times. A narrow
              // heading with counts gives the room of the plain count to the name.
              !indexEntry &&
                !status &&
                optionalPart &&
                "any-pointer-coarse:@max-[14.5rem]/group-heading:sr-only",
            )}
          >
            {status ? (
              <>
                <TopStatusIcon
                  icon={status.icon}
                  className={status.icon === "waiting" ? "text-info-foreground" : status.className}
                />
                <span className="sr-only">{status.label}</span>
              </>
            ) : indexEntry && props.indexCount !== undefined ? (
              props.indexCount
            ) : (
              <>
                {totalMemberCount}
                {props.outline.partial ? "+" : null}
              </>
            )}
          </span>
          {indexEntry ? (
            <>
              <CheckIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="sr-only">{gt`Focused`}</span>
            </>
          ) : null}
        </button>
        <Menu
          open={menuOpen}
          onOpenChange={(open) => {
            if (open) {
              setMenuPoint(null);
              prepareMenu();
            }
            setMenuOpen(open);
          }}
        >
          {/* Sits over the count, which hides while this shows. The open menu takes the hover. */}
          <span
            className={cn(
              indexEntry
                ? "me-0.5 flex shrink-0 items-center"
                : cn(
                    "absolute inset-y-0 right-0.5 flex items-center opacity-0 group-any-hover/thread-group:opacity-100 has-[:focus-visible]:opacity-100 any-pointer-coarse:opacity-100 sm:right-1",
                    menuOpen && "opacity-100",
                  ),
            )}
          >
            <MenuTrigger
              render={
                <Button
                  data-sidebar-action-for={id}
                  size="icon-xs"
                  variant="ghost-muted"
                  aria-label={gt`Group actions for ${{ name: group.name }}`}
                />
              }
            >
              <EllipsisIcon />
            </MenuTrigger>
          </span>
          <MenuPopup
            align={menuPoint ? "start" : "end"}
            {...(menuPoint
              ? {
                  sideOffset: 0,
                  anchor: {
                    getBoundingClientRect: () =>
                      DOMRect.fromRect({ x: menuPoint.x, y: menuPoint.y, width: 0, height: 0 }),
                  },
                }
              : {})}
          >
            {destinations.length > 1 ? (
              <MenuSub>
                <MenuSubTrigger>
                  <SquarePenIcon />
                  <T>New thread in group</T>
                </MenuSubTrigger>
                <MenuSubPopup>
                  {destinations.map(({ projectRef, projectLabel, environmentLabel }) => (
                    <MenuItem
                      key={`${projectRef.environmentId}:${projectRef.projectId}`}
                      onClick={() => props.onNewThread(projectRef)}
                    >
                      {projectLabel}
                      {environmentLabel ? (
                        <MenuItemDetail>{environmentLabel}</MenuItemDetail>
                      ) : null}
                    </MenuItem>
                  ))}
                </MenuSubPopup>
              </MenuSub>
            ) : (
              <MenuItem
                disabled={destinations.length === 0}
                onClick={() => {
                  const [destination] = destinations;
                  if (destination) props.onNewThread(destination.projectRef);
                }}
              >
                <SquarePenIcon />
                <T>New thread in group</T>
              </MenuItem>
            )}
            {props.onNewSubgroup ? (
              <MenuItem disabled={!canCreateSubgroup} onClick={props.onNewSubgroup}>
                <FolderPlusIcon />
                <T>New sub-group…</T>
              </MenuItem>
            ) : null}
            {Array.from(new Set(members.map((member) => member.environmentId))).map((machine) => {
              const label = destinations.find(
                (d) => d.projectRef.environmentId === machine,
              )?.environmentLabel;
              const target = {
                environmentId: machine,
                root: { kind: "group" as const, groupId: group.id },
                title: group.name,
              };
              return (
                <Fragment key={machine}>
                  <MenuItem
                    disabled={!props.canEdit}
                    onClick={() => openHierarchyDialog({ ...target, mode: "broadcast" })}
                  >
                    <T>Broadcast to active children</T>
                    {label && <MenuItemDetail>{label}</MenuItemDetail>}
                  </MenuItem>
                  <MenuItem onClick={() => openHierarchyDialog({ ...target, mode: "policy" })}>
                    <T>Policy for descendants</T>
                    {label && <MenuItemDetail>{label}</MenuItemDetail>}
                  </MenuItem>
                </Fragment>
              );
            })}
            {props.onViewInGraph ? (
              <MenuItem onClick={props.onViewInGraph}>
                <NetworkIcon />
                <T>View in graph</T>
              </MenuItem>
            ) : null}
            <MenuSeparator />
            {depth > 0 && props.onPinInParent ? (
              <MenuItem disabled={!props.canEdit} onClick={() => props.onPinInParent?.(group.id)}>
                {group.pinned === true ? <PinOffIcon /> : <PinIcon />}
                {group.pinned === true ? (
                  <T>Unpin sub-group from top</T>
                ) : (
                  <T>Pin sub-group to top</T>
                )}
              </MenuItem>
            ) : null}
            {hosts.map((environmentId) => (
              <GroupPriority
                key={environmentId}
                environmentId={environmentId}
                group={group}
                multiple={hosts.length > 1}
                menu
              />
            ))}
            {pinnable ? (
              <MenuItem disabled={!props.canPin} onClick={() => props.onPin(id)}>
                {section === "pinned" ? <PinOffIcon /> : <PinIcon />}
                {section === "pinned" ? <T>Unpin group</T> : <T>Pin group</T>}
              </MenuItem>
            ) : null}
            <MenuItem disabled={!props.canSettle} onClick={props.onSettle}>
              {settled ? <Undo2Icon /> : <CircleCheckIcon />}
              {settled ? <T>Reopen group</T> : <T>Settle group</T>}
            </MenuItem>
            {snoozed ? (
              <MenuItem disabled={!props.canSettle} onClick={props.onWake}>
                <AlarmClockOffIcon />
                <T>Wake group</T>
              </MenuItem>
            ) : (
              <MenuSub>
                <MenuSubTrigger
                  disabled={
                    !props.canSettle || !members.every((t) => canSnooze(t, { now: snoozeGateNow }))
                  }
                >
                  <ClockIcon />
                  <T>Snooze group</T>
                </MenuSubTrigger>
                <MenuSubPopup>
                  {presets.map((preset) => (
                    <MenuItem
                      key={preset.id}
                      onClick={() => {
                        const choice = pickSnoozePreset(
                          presets,
                          preset.id,
                          props.timestampFormat,
                          environmentId,
                          m,
                        );
                        if (choice) props.onSnooze(choice);
                      }}
                    >
                      {preset.label}
                      <MenuItemDetail>{preset.whenLabel}</MenuItemDetail>
                    </MenuItem>
                  ))}
                  {presets.length ? <MenuSeparator /> : null}
                  <MenuItem
                    onClick={async () => {
                      const choice = await requestCustomSnooze();
                      if (choice) props.onSnooze(choice);
                    }}
                  >
                    <T>Custom…</T>
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
            )}
            <MenuSeparator />
            <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("rename")}>
              <PencilIcon />
              <T>Edit group</T>
            </MenuItem>
            <MenuItem disabled={!props.canEdit} onClick={() => props.onEdit("dissolve")}>
              <UngroupIcon />
              <T>Ungroup threads</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      {/* Outside the toggle and the menu's area, so the counts take the pointer while it shows. */}
      <SidebarGroupQueueCounts
        groupName={group.name}
        counts={queueCounts}
        onOpen={props.onOpenQueues}
        details={
          coordination !== null && coordinationCount !== null && groupCoordinationTooltipHeading
            ? {
                queue: coordinationCount,
                label: (
                  <CoordinationTooltipContent
                    heading={groupCoordinationTooltipHeading}
                    activeChildren={coordination.activeChildren}
                  />
                ),
              }
            : undefined
        }
      />
      {props.onFocusGroup ? (
        // The clip keeps the button's wider touch target off the counts beside it.
        <span className="me-0.5 flex shrink-0 overflow-x-clip sm:me-1">
          <SharedTooltipTrigger
            render={
              <Button
                data-testid="sidebar-group-focus-button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt`Focus ${{ name: group.name }}`}
                onClick={props.onFocusGroup}
              />
            }
            label={<T>Focus this group</T>}
          >
            <LocateFixedIcon aria-hidden />
          </SharedTooltipTrigger>
        </span>
      ) : null}
    </li>
  );
}
