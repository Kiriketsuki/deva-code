import type { EnvironmentProject, EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { effectiveSnoozed } from "@deva/client-runtime/state/thread-settled";
import {
  resolveThreadListRowStatus,
  type ThreadListStatus,
} from "@deva/client-runtime/state/thread-status";
import {
  coordinationOwnStatusThread,
  isAppOwnedDelegatedThread,
  isProviderNativeSubagentLike,
  type ThreadCoordinationState,
  type TopologyGraphNode,
} from "@deva/client-runtime/state/thread-topology";
import type { ThreadHierarchyRole } from "@deva/contracts";
import { visibleThreadPullRequests } from "@deva/shared/threadPullRequests";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react";
import { FolderCodeIcon, PinIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { ProjectFavicon } from "../ProjectFavicon";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CoordinationTooltipContent } from "./coordinationPresentation";

const HIERARCHY_ROLE_LABELS: Record<ThreadHierarchyRole, string | Msg> = {
  answerer: msg("Answerer"),
  owner: msg({ context: "thread hierarchy role badge" })`Owner`,
  orch: msg({ context: "thread hierarchy role badge" })`Orch`,
  build: msg({ context: "thread hierarchy role badge" })`Build`,
  fix: msg({ context: "thread hierarchy role badge" })`Fix`,
  test: msg({ context: "thread hierarchy role badge" })`Test`,
  review: msg({ context: "thread hierarchy role badge" })`Review`,
  diagnose: msg({ context: "thread hierarchy role badge" })`Diagnose`,
  plan: msg({ context: "thread hierarchy role badge" })`Plan`,
  research: msg({ context: "thread hierarchy role badge" })`Research`,
  ops: msg({ context: "thread hierarchy role badge" })`Ops`,
  scratch: msg({ context: "thread hierarchy role badge" })`Scratch`,
  worker: msg({ context: "thread hierarchy role badge" })`Worker`,
  custom: msg({ context: "thread hierarchy role badge" })`Custom`,
};

interface StaticStatusChip {
  readonly kind: string;
  readonly label: string;
  readonly dotClassName: string;
  readonly chipClassName: string;
  readonly tooltipHeading?: string | undefined;
  readonly showChildrenTooltip?: boolean | undefined;
}

function resolveGraphNodeStatus(
  thread: EnvironmentThreadShell,
  now: string,
  gt: ReturnType<typeof useGT>,
  coordination: ThreadCoordinationState | undefined,
): StaticStatusChip {
  const status: ThreadListStatus = resolveThreadListRowStatus(
    coordinationOwnStatusThread(thread, coordination),
  );
  switch (status) {
    case "input":
    case "action":
      return {
        kind: "input",
        label:
          status === "action"
            ? gt({
                context:
                  "thread status: the agent waits until the user does something outside the thread",
              })`Needs you`
            : gt({ context: "thread status: needs user input" })`Input`,
        dotClassName: "bg-indigo-500",
        chipClassName: "bg-indigo-500/12 text-indigo-600 dark:text-indigo-300",
      };
    case "approval":
      return {
        kind: "approval",
        label: gt({ context: "thread status: needs approval" })`Approval`,
        dotClassName: "bg-warning",
        chipClassName: "bg-warning/12 text-warning-foreground",
      };
    case "failed":
    case "limited":
      return {
        kind: "failed",
        label:
          status === "limited"
            ? gt({ context: "thread status: usage limited" })`Limited`
            : gt({ context: "thread status" })`Failed`,
        dotClassName: "bg-error",
        chipClassName: "bg-error/12 text-error-foreground",
      };
    case "connecting":
    case "reconnecting":
    case "offline":
      return {
        kind: status,
        label:
          status === "connecting"
            ? gt`Connecting`
            : status === "reconnecting"
              ? gt`Reconnecting`
              : gt`Offline`,
        dotClassName: "bg-muted-foreground/70",
        chipClassName: "bg-muted text-muted-foreground",
      };
    case "working":
    case "preparing":
    case "waiting":
    case "ready":
      break;
  }

  if (coordination?.status === "child_needs_attention") {
    const attentionCount = Math.max(1, coordination.attentionChildCount);
    return {
      kind: "child_needs_attention",
      label:
        attentionCount > 1
          ? gt`Child needs you · ${{ count: attentionCount }}`
          : gt`Child needs you`,
      dotClassName: "bg-warning",
      chipClassName: "bg-warning/15 text-warning-foreground",
      tooltipHeading: gt`${plural(
        { count: attentionCount },
        {
          "=1": "Child needs you",
          other: part`${{ count: attentionCount }} children need you`,
        },
      )}`,
      showChildrenTooltip: true,
    };
  }

  if (status === "working" || status === "preparing") {
    const activeChildCount = coordination?.totalActiveChildCount ?? 0;
    return {
      kind: "working",
      label: status === "preparing" ? gt`Setting up` : gt({ context: "thread status" })`Working`,
      dotClassName: "bg-info",
      chipClassName: "bg-info/10 text-info-foreground",
      ...(activeChildCount > 0
        ? {
            tooltipHeading: gt`${plural(
              { count: activeChildCount },
              {
                one: part`Working alongside ${{ count: activeChildCount }} active child`,
                other: part`Working alongside ${{ count: activeChildCount }} active children`,
              },
            )}`,
            showChildrenTooltip: true,
          }
        : {}),
    };
  }

  if (coordination?.status === "waiting_on_children") {
    const runningCount = coordination.runningChildCount;
    return {
      kind: "waiting_on_children",
      label:
        runningCount > 0
          ? gt`${plural(
              { count: runningCount },
              {
                one: part`Waiting · ${{ count: runningCount }} child`,
                other: part`Waiting · ${{ count: runningCount }} children`,
              },
            )}`
          : gt`Waiting on children`,
      dotClassName: "bg-info",
      chipClassName: "bg-info/12 text-info-foreground",
      tooltipHeading:
        runningCount > 0
          ? gt`${plural(
              { count: runningCount },
              {
                one: part`Waiting on ${{ count: runningCount }} active child`,
                other: part`Waiting on ${{ count: runningCount }} active children`,
              },
            )}`
          : gt`Waiting on child threads`,
      showChildrenTooltip: true,
    };
  }

  const snoozed = effectiveSnoozed(thread, { now });
  const settled = thread.settledOverride === "settled";
  if (coordination?.status === "waiting_on_pr" && !snoozed && !settled) {
    return {
      kind: "waiting_on_pr",
      label: gt`Waiting on PR`,
      dotClassName: "bg-muted-foreground",
      chipClassName: "bg-muted text-secondary-label",
      tooltipHeading: gt`${plural(
        { count: coordination.watchedPullRequestCount },
        {
          "=1": "Waiting on watched PR checks",
          other: part`Waiting on ${{ count: coordination.watchedPullRequestCount }} watched PRs`,
        },
      )}`,
      showChildrenTooltip: false,
    };
  }

  if (status === "waiting") {
    return {
      kind: "waiting",
      label: gt({ context: "thread status" })`Waiting`,
      dotClassName: "bg-muted-foreground",
      chipClassName: "bg-muted text-muted-foreground",
    };
  }

  if (snoozed) {
    return {
      kind: "snoozed",
      label: gt({ context: "thread status" })`Snoozed`,
      dotClassName: "bg-info/80",
      chipClassName: "bg-info/10 text-info-foreground",
    };
  }
  if (settled) {
    return {
      kind: "settled",
      label: gt({ context: "thread status" })`Settled`,
      dotClassName: "bg-muted-foreground/60",
      chipClassName: "bg-muted/80 text-muted-foreground",
    };
  }
  return {
    kind: "ready",
    label: gt({ context: "thread status" })`Ready`,
    dotClassName: "bg-success",
    chipClassName: "bg-success/10 text-success-foreground",
  };
}

export interface ThreadGraphNodeProps {
  readonly node: TopologyGraphNode<EnvironmentThreadShell>;
  readonly coordination?: ThreadCoordinationState | undefined;
  readonly project: EnvironmentProject | null;
  readonly environmentLabel: string | null;
  readonly showEnvironmentBadge: boolean;
  readonly isFocused: boolean;
  readonly isInActiveLineage: boolean;
  readonly isDimmed: boolean;
  readonly now: string;
  readonly onSelect: (node: TopologyGraphNode<EnvironmentThreadShell>) => void;
  readonly onHoverChange: (threadKey: string | null) => void;
  readonly onContextMenu: (
    node: TopologyGraphNode<EnvironmentThreadShell>,
    position: { x: number; y: number },
  ) => void;
}

export function ThreadGraphNode({
  node,
  coordination,
  project,
  environmentLabel,
  showEnvironmentBadge,
  isFocused,
  isInActiveLineage,
  isDimmed,
  now,
  onSelect,
  onHoverChange,
  onContextMenu,
}: ThreadGraphNodeProps) {
  const gt = useGT();
  const messages = useMessages();
  const { thread } = node;
  const title = thread.title || gt`Untitled thread`;
  const status = resolveGraphNodeStatus(thread, now, gt, coordination);
  const pullRequestCount = visibleThreadPullRequests(thread.pullRequests).length;
  const roleLabel =
    node.hierarchyRole !== null ? messages(HIERARCHY_ROLE_LABELS[node.hierarchyRole]) : null;
  // The classifier, not edgeKind, decides: edgeKind "subagent" covers tasks and lookups.
  const originKind = isAppOwnedDelegatedThread(thread)
    ? "task"
    : isProviderNativeSubagentLike(thread)
      ? "lookup"
      : null;
  const statusChipClassName = cn(
    "inline-flex max-w-[132px] min-w-0 items-center gap-1 rounded px-1.5 py-0.5 text-2xs leading-none font-medium tabular-nums",
    status.chipClassName,
  );
  const statusChipInner = (
    <>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", status.dotClassName)} />
      <span className="min-w-0 truncate">{status.label}</span>
    </>
  );

  const handleContextMenu = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    const point =
      event.clientX === 0 && event.clientY === 0
        ? { x: bounds.left, y: bounds.bottom }
        : { x: event.clientX, y: event.clientY };
    onContextMenu(node, point);
  };

  return (
    <button
      type="button"
      data-topology-node={node.threadKey}
      data-thread-id={thread.id}
      data-node-status={status.kind}
      data-coordination-status={coordination?.status ?? "idle"}
      data-focused={isFocused ? "true" : "false"}
      data-lineage-highlighted={isInActiveLineage ? "true" : "false"}
      aria-label={gt`${{ title }} (${{ status: status.label }})`}
      onClick={() => onSelect(node)}
      onMouseEnter={() => onHoverChange(node.threadKey)}
      onMouseLeave={() => onHoverChange(null)}
      onFocus={() => onHoverChange(node.threadKey)}
      onBlur={() => onHoverChange(null)}
      onContextMenu={handleContextMenu}
      style={{
        width: node.width,
        height: node.height,
        transform: `translate3d(${node.x}px, ${node.y}px, 0)`,
      }}
      className={cn(
        "absolute top-0 left-0 flex cursor-pointer flex-col justify-between gap-1.5 overflow-hidden rounded-lg border px-2.5 py-2 text-left outline-none transition-[border-color,opacity,box-shadow] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        isFocused
          ? "z-20 border-primary bg-card shadow-md ring-2 ring-inset ring-primary/35"
          : isInActiveLineage
            ? "z-10 border-primary/70 bg-card shadow-sm"
            : "border-border/80 bg-card/95 shadow-xs hover:border-foreground/30",
        isDimmed && "opacity-40",
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {project ? (
          <ProjectFavicon project={project} defer className="size-3.5 shrink-0" />
        ) : (
          <FolderCodeIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
        )}
        <span
          className="min-w-0 flex-1 truncate text-xs font-medium text-card-foreground"
          dir={textDirection(title)}
        >
          {title}
        </span>
        {(thread.group != null && thread.groupPinnedAt != null) || thread.pinnedAt != null ? (
          <SharedTooltipTrigger
            render={
              <span
                data-testid="topology-node-pinned"
                className="inline-flex shrink-0 items-center text-muted-foreground"
              />
            }
            label={
              thread.group != null && thread.groupPinnedAt != null
                ? gt`Pinned to top of ${{ name: thread.group.name }}`
                : gt`Pinned`
            }
          >
            <PinIcon aria-hidden className="size-3" />
            <span className="sr-only">
              {thread.group != null && thread.groupPinnedAt != null
                ? gt`Pinned to top of ${{ name: thread.group.name }}`
                : gt`Pinned`}
            </span>
          </SharedTooltipTrigger>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
        {status.tooltipHeading ? (
          <SharedTooltipTrigger
            render={<span data-testid="topology-node-status" className={statusChipClassName} />}
            side="top"
            label={
              status.showChildrenTooltip ? (
                <CoordinationTooltipContent
                  heading={status.tooltipHeading}
                  activeChildren={coordination?.activeChildren}
                />
              ) : (
                status.tooltipHeading
              )
            }
          >
            {statusChipInner}
          </SharedTooltipTrigger>
        ) : (
          <span data-testid="topology-node-status" className={statusChipClassName}>
            {statusChipInner}
          </span>
        )}
        {roleLabel !== null ? (
          <span
            data-testid="topology-node-role"
            className="inline-flex shrink-0 items-center rounded border border-border/60 bg-muted/50 px-1 py-0.5 text-3xs leading-none font-medium text-secondary-label"
          >
            {roleLabel}
          </span>
        ) : null}
        {originKind !== null ? (
          <span
            data-testid="topology-node-origin"
            data-origin-kind={originKind}
            className={cn(
              "inline-flex shrink-0 items-center rounded border px-1 py-0.5 text-3xs leading-none font-medium",
              originKind === "task"
                ? "border-border/60 bg-muted/50 text-secondary-label"
                : "border-border/40 text-muted-foreground",
            )}
          >
            {originKind === "task" ? gt`Task` : gt`Lookup`}
          </span>
        ) : null}
        <span className="min-w-0 flex-1" />
        {showEnvironmentBadge && environmentLabel !== null ? (
          <span
            data-testid="topology-node-env"
            className="max-w-20 shrink-0 truncate rounded bg-muted px-1 py-0.5 text-3xs leading-none text-muted-foreground"
          >
            {environmentLabel}
          </span>
        ) : null}
        {pullRequestCount > 0 ? (
          <span
            data-testid="topology-node-prs"
            className="inline-flex shrink-0 items-center gap-0.5 text-2xs leading-none font-medium text-secondary-label tabular-nums"
          >
            <PullRequestGlyph.pullRequest aria-hidden className="size-3" />
            <span aria-hidden>{pullRequestCount}</span>
            <span className="sr-only">{gt`Pull requests: ${{ count: pullRequestCount }}`}</span>
          </span>
        ) : null}
      </div>
    </button>
  );
}
