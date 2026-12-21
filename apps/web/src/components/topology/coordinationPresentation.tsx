import type {
  ThreadCoordinationChildReason,
  ThreadCoordinationChildSummary,
} from "@deva/client-runtime/state/thread-topology";
import { msg, part, plural, T, useGT, useMessages, Var, type Msg } from "gt-react";

import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";

const COORDINATION_TOOLTIP_MAX_CHILDREN = 6;

export const CHILD_REASON_LABELS: Record<ThreadCoordinationChildReason, string | Msg> = {
  approval: msg({ context: "thread coordination child status" })`Approval`,
  input: msg({ context: "thread coordination child status" })`Input`,
  action: msg({ context: "thread coordination child status" })`Needs you`,
  failed: msg({ context: "thread coordination child status" })`Failed`,
  limited: msg({ context: "thread coordination child status" })`Limited`,
  working: msg({ context: "thread coordination child status" })`Working`,
  waiting: msg({ context: "thread coordination child status" })`Waiting`,
};

export function childStatusToneClassName(status: ThreadCoordinationChildSummary["status"]): string {
  switch (status) {
    case "needs_attention":
      return "text-warning-foreground";
    case "working":
      return "text-info-foreground";
    case "waiting":
      return "text-muted-foreground";
  }
}

export function DescendantParent({
  child,
  showDepth = false,
}: {
  readonly child: ThreadCoordinationChildSummary;
  readonly showDepth?: boolean;
}) {
  if (child.parentTitle === null) return null;
  return (
    <span className="block truncate text-2xs text-muted-foreground">
      {showDepth && child.depth > 2 ? (
        <T>
          via{" "}
          <Var>
            <bdi dir={textDirection(child.parentTitle)}>{child.parentTitle}</bdi>
          </Var>{" "}
          · Depth <Var>{child.depth}</Var>
        </T>
      ) : (
        <T>
          via{" "}
          <Var>
            <bdi dir={textDirection(child.parentTitle)}>{child.parentTitle}</bdi>
          </Var>
        </T>
      )}
    </span>
  );
}

export function CoordinationTooltipContent({
  heading,
  activeChildren,
}: {
  readonly heading: string;
  readonly activeChildren?: readonly ThreadCoordinationChildSummary[] | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const list = activeChildren ?? [];
  const visible = list.slice(0, COORDINATION_TOOLTIP_MAX_CHILDREN);
  const overflowCount = Math.max(0, list.length - visible.length);

  if (visible.length === 0) {
    return <span>{heading}</span>;
  }

  return (
    <div className="flex max-w-64 flex-col gap-1 text-xs">
      <div className="font-medium text-foreground">{heading}</div>
      <ul className="flex flex-col gap-0.5">
        {visible.map((child) => (
          <li key={child.threadKey} className="flex min-w-0 items-center justify-between gap-2">
            <span className="min-w-0 truncate text-foreground/85">
              <bdi dir={textDirection(child.title)}>{child.title}</bdi>
              <DescendantParent child={child} />
            </span>
            <span
              className={cn(
                "shrink-0 text-2xs font-medium",
                childStatusToneClassName(child.status),
              )}
            >
              {messages(CHILD_REASON_LABELS[child.reason])}
            </span>
          </li>
        ))}
      </ul>
      {overflowCount > 0 ? (
        <div className="text-2xs text-muted-foreground tabular-nums">
          {gt`${plural(
            { count: overflowCount },
            {
              one: part`+${{ count: overflowCount }} more child`,
              other: part`+${{ count: overflowCount }} more children`,
            },
          )}`}
        </div>
      ) : null}
    </div>
  );
}
