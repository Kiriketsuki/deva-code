import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  formatCompactDescendantCount,
  type ThreadCoordinationState,
  type ThreadCoordinationChildSummary,
} from "@deva/client-runtime/state/thread-topology";
import type { ScopedThreadRef } from "@deva/contracts";
import { useGT, useMessages, part, plural } from "gt-react";
import { BotIcon, ClockIcon, GitForkIcon, CircleAlertIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { Popover, PopoverTrigger, PopoverPopup, PopoverTitle } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  CHILD_REASON_LABELS,
  childStatusToneClassName,
  CoordinationTooltipContent,
  DescendantParent,
} from "./coordinationPresentation";

interface ActivityProps {
  readonly coordination: ThreadCoordinationState;
  readonly onSelectThread: (ref: ScopedThreadRef) => void;
}

function DescendantSection({
  title,
  descendants,
  onSelectThread,
}: {
  readonly title: string;
  readonly descendants: readonly ThreadCoordinationChildSummary[];
  readonly onSelectThread: ActivityProps["onSelectThread"];
}) {
  const messages = useMessages();
  if (!descendants.length) return null;
  return (
    <section className="mt-3">
      <h4 className="mb-1 text-2xs font-medium text-muted-foreground">{title}</h4>
      {descendants.map((child) => (
        <button
          key={child.threadKey}
          type="button"
          onClick={() => onSelectThread(scopeThreadRef(child.environmentId, child.threadId))}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-md px-1 py-1.5 text-left text-xs hover:bg-accent focus-visible:bg-accent"
        >
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full bg-current",
              childStatusToneClassName(child.status),
            )}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span className="truncate" dir={textDirection(child.title)}>
                {child.title}
              </span>
              {child.isDelegated ? (
                <BotIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              ) : null}
            </span>
            <DescendantParent child={child} showDepth />
          </span>
          <span className={cn("shrink-0 text-2xs", childStatusToneClassName(child.status))}>
            {messages(CHILD_REASON_LABELS[child.reason])}
          </span>
        </button>
      ))}
    </section>
  );
}

function DescendantList({ coordination, onSelectThread }: ActivityProps) {
  const gt = useGT();
  const direct = coordination.activeChildren.filter((child) => child.depth === 1);
  const nested = coordination.activeChildren.filter((child) => child.depth > 1);
  return (
    <>
      <DescendantSection
        title={gt`Direct children · ${{ count: direct.length }}`}
        descendants={direct}
        onSelectThread={onSelectThread}
      />
      <DescendantSection
        title={gt`Grandchildren & deeper · ${{ count: nested.length }}`}
        descendants={nested}
        onSelectThread={onSelectThread}
      />
      {coordination.totalActiveChildCount > coordination.activeChildren.length ? (
        <p className="mt-2 text-2xs text-muted-foreground">{gt`Some active subagents have not loaded yet.`}</p>
      ) : null}
    </>
  );
}

export function DescendantActivityPopover({
  coordination,
  onSelectThread,
  side,
  align,
  variant,
}: ActivityProps & {
  readonly side: "right" | "bottom";
  readonly align: "start" | "end";
  readonly variant: "sidebar" | "header";
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const {
    status,
    directActiveCount: direct,
    nestedActiveCount: nested,
    totalActiveChildCount: total,
  } = coordination;
  const attention = status === "child_needs_attention";
  const working = status === "working";
  const count = Math.max(1, coordination.attentionChildCount);
  const alertLabel = gt`${plural({ count }, { "=1": "Child needs you", other: part`${{ count }} children need you` })}`;
  const waitingOnThread = status === "waiting_on_children" && total === 0;
  const headline = waitingOnThread
    ? gt`Waiting on another thread`
    : attention
      ? gt`Child needs attention`
      : working
        ? gt`Working here`
        : gt`Waiting on descendants`;
  const summary = waitingOnThread
    ? gt`This thread is waiting on another thread to finish.`
    : nested > 0
      ? gt`${{ total }} active · ${{ direct }} direct · ${{ nested }} nested`
      : gt`${{ total }} active`;
  const heading = waitingOnThread
    ? headline
    : attention
      ? nested > 0
        ? gt`Child needs attention · ${{ direct }} direct · ${{ nested }} nested`
        : gt`Child needs attention · ${{ total }} active`
      : working
        ? nested > 0
          ? gt`Working here · ${{ direct }} direct · ${{ nested }} nested`
          : gt`Working here · ${{ total }} active`
        : nested > 0
          ? gt`Waiting on descendants · ${{ direct }} direct · ${{ nested }} nested`
          : gt`Waiting on descendants · ${{ total }} active`;
  const compact = working
    ? formatCompactDescendantCount(direct, nested)
    : formatCompactDescendantCount(
        coordination.directRunningCount,
        coordination.nestedRunningCount,
      );
  const Icon = attention ? CircleAlertIcon : working ? GitForkIcon : ClockIcon;
  const sidebar = variant === "sidebar";
  const expandedLabel = working
    ? nested > 0
      ? gt`Working · ${{ direct }} direct · ${{ nested }} nested`
      : gt`Working · ${{ total }} active`
    : nested > 0
      ? gt`Waiting · ${{ direct }} direct · ${{ nested }} nested`
      : gt`Waiting · ${{ total }} active`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={attention ? alertLabel : heading}
                data-testid={sidebar ? "sidebar-coordination-pill" : "header-coordination-pill"}
                data-coordination-status={status}
                data-direct-count={direct}
                data-nested-count={nested}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onDoubleClick={(event) => event.stopPropagation()}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center rounded font-medium tabular-nums hover:brightness-90 [-webkit-app-region:no-drag]",
                  sidebar
                    ? "gap-0.5 px-1 py-px text-3xs leading-tight"
                    : "gap-1 px-1.5 py-0.5 text-2xs",
                  attention
                    ? "bg-warning/15 text-warning-foreground"
                    : "bg-info/12 text-info-foreground",
                )}
              />
            }
          />
        }
        label={
          <CoordinationTooltipContent
            heading={heading}
            activeChildren={coordination.activeChildren}
          />
        }
      >
        <Icon aria-hidden className={sidebar ? "size-2.5 shrink-0" : "size-3 shrink-0"} />
        {sidebar ? (
          attention ? (
            count
          ) : total > 0 ? (
            compact
          ) : null
        ) : waitingOnThread ? (
          gt({ context: "thread status" })`Waiting`
        ) : attention ? (
          alertLabel
        ) : (
          <>
            <span className="hidden lg:inline">{expandedLabel}</span>
            <span className="lg:hidden">
              {working ? gt`Working · ${{ compact }}` : gt`Waiting · ${{ compact }}`}
            </span>
          </>
        )}
      </SharedTooltipTrigger>
      <PopoverPopup
        width="sm"
        padding="compact"
        side={side}
        align={align}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <PopoverTitle>{headline}</PopoverTitle>
        <p className="mt-1 text-xs text-muted-foreground tabular-nums">{summary}</p>
        <DescendantList
          coordination={coordination}
          onSelectThread={(ref) => {
            setOpen(false);
            onSelectThread(ref);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
