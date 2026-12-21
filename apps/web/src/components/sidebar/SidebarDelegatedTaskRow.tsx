import { scopeThreadRef, scopedThreadKey } from "@deva/client-runtime/environment";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  resolveDelegatedTaskSummary,
  type DelegatedTaskItem,
} from "@deva/client-runtime/state/thread-topology";
import type { ScopedThreadRef } from "@deva/contracts";
import { BotIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import {
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { part, plural, useGT } from "gt-react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { cn } from "~/lib/utils";
import { sidebarRootRailLineClassName, type SidebarRootRail } from "./sidebarRootRail";
import {
  resolveThreadStatusPresentation,
  SIDEBAR_GROUP_DRAG_OFFSET,
  TopStatusIcon,
} from "./SidebarThreadRow";

/** Matches the outline rows' rail spacing, so a task rail meets the group rail it sits under. */
const GROUP_RAIL_BASE_PX = 12;
const GROUP_RAIL_STEP_PX = 14;
const TASK_INDENT_PX = 16;

interface SidebarDelegatedTaskRowProps {
  readonly item: DelegatedTaskItem<EnvironmentThreadShell>;
  /** 1 for a direct task of a listed row, 2 for a task of a task, and so on. */
  readonly depth: number;
  /** Nesting depth of the parent row's thread group, or null when the parent is in no group. */
  readonly groupDepth: number | null;
  /** The parent row ends its group's rail, so the rail stops above this row. */
  readonly lastInGroup: boolean;
  /** The parent row's top-level group rail, drawn at the top-level column. */
  readonly rootRail?: SidebarRootRail | undefined;
  /** The last sibling ends the task rail. */
  readonly lastTask: boolean;
  readonly isActive: boolean;
  readonly expanded: boolean;
  /** This task's own tasks. Stable by reference while their content holds still. */
  readonly childTasks: readonly DelegatedTaskItem<EnvironmentThreadShell>[] | undefined;
  /** True while the parent group heading is lifted and dragged, so this row rides along. */
  readonly followsGroupDrag?: boolean | undefined;
  /** The row this task nests under, for arrow-key navigation. */
  readonly navigationParent: string;
  readonly onOpen: (threadRef: ScopedThreadRef) => void;
  readonly onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ReturnType<typeof contextMenuSourceOf>,
  ) => void;
  readonly onToggle: (threadKey: string, expanded: boolean) => void;
}

function groupRailOffsets(groupDepth: number | null, lastInGroup: boolean): readonly number[] {
  if (groupDepth === null) return [];
  const offsets: number[] = [];
  for (let level = 0; level < groupDepth; level += 1) {
    offsets.push(GROUP_RAIL_BASE_PX + level * GROUP_RAIL_STEP_PX);
  }
  if (!lastInGroup) offsets.push(GROUP_RAIL_BASE_PX + groupDepth * GROUP_RAIL_STEP_PX);
  return offsets;
}

/**
 * A nested row for an app-owned `delegate_task` child. It is not a sortable item: the sidebar's
 * drag indices only count the listed rows, and a task keeps its place under its parent.
 */
export const SidebarDelegatedTaskRow = memo(function SidebarDelegatedTaskRow(
  props: SidebarDelegatedTaskRowProps,
) {
  const gt = useGT();
  const { item, onContextMenu, onOpen, onToggle } = props;
  const { thread } = item;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const status = resolveThreadStatusPresentation(gt, {
    status: item.status,
    goal: false,
    woke: false,
    unread: item.bucket === "done",
  });
  const childSummary =
    props.childTasks === undefined ? null : resolveDelegatedTaskSummary(props.childTasks);
  const childLabel =
    childSummary === null
      ? null
      : gt`${plural(
          { count: childSummary.totalCount },
          {
            one: part`${{ count: childSummary.totalCount }} task`,
            other: part`${{ count: childSummary.totalCount }} tasks`,
          },
        )}`;
  const childTone =
    childSummary === null
      ? "done"
      : childSummary.attentionCount > 0
        ? "attention"
        : childSummary.runningCount > 0
          ? "running"
          : "done";
  const baseIndent =
    props.groupDepth === null || props.groupDepth === 0
      ? 0
      : 20 + props.groupDepth * GROUP_RAIL_STEP_PX;
  const indent = baseIndent + props.depth * TASK_INDENT_PX;
  const railX = indent - TASK_INDENT_PX + GROUP_RAIL_BASE_PX;
  const accessibleLabel = status
    ? gt`${{ title: thread.title }}, task, ${{ status: status.label }}`
    : gt`${{ title: thread.title }}, task`;

  const handleKeyDown = (event: ReactKeyboardEvent) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onOpen(threadRef);
  };
  const handleContextMenu = (event: ReactMouseEvent) => {
    event.preventDefault();
    onContextMenu(threadRef, { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };

  return (
    <li
      data-delegated-task={threadKey}
      className={cn("relative list-none py-px", props.followsGroupDrag && "z-20 bg-sidebar")}
      style={{
        paddingInlineStart: indent,
        transform: props.followsGroupDrag
          ? `translate3d(0, var(${SIDEBAR_GROUP_DRAG_OFFSET}, 0px), 0)`
          : undefined,
        transition: props.followsGroupDrag ? "none" : undefined,
      }}
    >
      {groupRailOffsets(props.groupDepth, props.lastInGroup).map((offset) => (
        <span
          key={offset}
          aria-hidden
          className={
            offset === GROUP_RAIL_BASE_PX && props.rootRail
              ? sidebarRootRailLineClassName(props.rootRail)
              : "pointer-events-none absolute -top-px bottom-0 w-px bg-sidebar-foreground opacity-20"
          }
          style={{ insetInlineStart: offset }}
        />
      ))}
      <span
        aria-hidden
        className="pointer-events-none absolute -top-px bottom-0 w-2 text-sidebar-foreground opacity-20"
        style={{ insetInlineStart: railX }}
      >
        {props.lastTask ? null : <span className="absolute inset-y-0 start-0 w-px bg-current" />}
        <span className="absolute start-0 top-0 h-[calc(--spacing(3.5)+1px)] w-full rounded-es border-s border-b border-current" />
      </span>
      <div
        role="button"
        tabIndex={0}
        data-sidebar-row={threadKey}
        data-sidebar-parent={props.navigationParent}
        data-testid="sidebar-delegated-task-row"
        data-task-status={item.bucket}
        aria-label={accessibleLabel}
        aria-current={props.isActive ? "page" : undefined}
        className={cn(
          "group/sidebar-row relative flex h-7 w-full cursor-pointer items-center gap-1.5 overflow-hidden rounded-md px-2 text-left text-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "bg-transparent text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
        onClick={() => onOpen(threadRef)}
        onKeyDown={handleKeyDown}
        onContextMenu={handleContextMenu}
      >
        <BotIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        <span dir="auto" className="min-w-0 flex-1 truncate font-medium">
          {thread.title}
        </span>
        {childLabel !== null && props.childTasks !== undefined ? (
          <button
            type="button"
            aria-expanded={props.expanded}
            aria-label={childLabel}
            data-testid="sidebar-delegated-tasks-toggle"
            data-task-tone={childTone}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onToggle(threadKey, !props.expanded);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            className={cn(
              "inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-px text-3xs leading-tight font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              childTone === "attention" && "bg-warning/15 text-warning-foreground",
              childTone === "running" && "bg-info/12 text-info-foreground",
              childTone === "done" && "bg-muted/60 text-secondary-label",
            )}
          >
            {props.expanded ? (
              <ChevronDownIcon aria-hidden className="size-2.5 shrink-0" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-2.5 shrink-0" />
            )}
            <span aria-hidden>{childLabel}</span>
          </button>
        ) : null}
        {status ? (
          // Static on purpose: a looping animation per task row would keep the GPU busy.
          <span
            data-testid="sidebar-delegated-task-status"
            className={cn("inline-flex shrink-0 items-center gap-1 font-medium", status.className)}
          >
            <TopStatusIcon icon={status.icon} />
            {status.label}
          </span>
        ) : null}
      </div>
    </li>
  );
});
