import type { ThreadGroup } from "@deva/contracts";
import { T, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownLeftIcon,
  ListIcon,
  LocateFixedIcon,
} from "lucide-react";
import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import { textDirection } from "~/textDirection";
import { ThreadGroupIcon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { resolveGroupIndexWindow, SIDEBAR_GROUP_INDEX_SIZE } from "./sidebarGroupFocus";
import {
  sidebarRootRailColorClassName,
  sidebarRootRailOf,
  type SidebarRootRail,
} from "./sidebarRootRail";
import type { SidebarGroupFocusMode } from "./useSidebarGroupFocus";

/** Lines the bar up with the sidebar groups above and below it. */
const INSET_STYLE = { paddingInline: "var(--sidebar-content-inset)" } as const;

export interface SidebarFocusRootGroup {
  readonly id: string;
  readonly group: ThreadGroup;
  readonly threadCount: number;
}

interface SidebarGroupFocusBarProps {
  readonly mode: SidebarGroupFocusMode;
  readonly rootGroups: readonly SidebarFocusRootGroup[];
  readonly focusedRootGroupId: string | null;
  readonly onModeChange: (mode: SidebarGroupFocusMode) => void;
  readonly onFocusGroup: (rootGroupId: string) => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
}

/** A long name truncates and shows in full in a tooltip, as a group heading does. */
function GroupName(props: { readonly group: ThreadGroup; readonly className?: string }) {
  const [cutOff, setCutOff] = useState(false);
  return (
    <SharedTooltipTrigger
      render={
        <span
          ref={(name) => {
            if (name === null) return;
            return observeResize(name, () => setCutOff(name.scrollWidth > name.clientWidth));
          }}
          className={cn("min-w-0 flex-1 truncate", props.className)}
          dir={textDirection(props.group.name)}
        />
      }
      label={props.group.name}
      align="start"
      disabled={!cutOff}
    >
      {props.group.name}
    </SharedTooltipTrigger>
  );
}

function GroupGlyph(props: { readonly group: ThreadGroup; readonly rail: SidebarRootRail }) {
  return (
    <ThreadGroupIcon
      icon={props.group.icon}
      className={cn(
        "size-4 shrink-0",
        !props.group.icon && sidebarRootRailColorClassName(props.rail),
      )}
    />
  );
}

/**
 * Rails + Focus header: the All and Focus switch, the Groups menu that reaches every top-level
 * group, and in Focus a short index of groups with the focused one checked.
 */
export function SidebarGroupFocusBar(props: SidebarGroupFocusBarProps) {
  const gt = useGT();
  const { rootGroups, focusedRootGroupId } = props;
  const byId = new Map(rootGroups.map((root) => [root.id, root]));
  const indexIds = resolveGroupIndexWindow(
    rootGroups.map((root) => root.id),
    focusedRootGroupId,
    SIDEBAR_GROUP_INDEX_SIZE,
  );
  const needsMenu = rootGroups.length > SIDEBAR_GROUP_INDEX_SIZE;
  return (
    <div
      data-testid="sidebar-group-focus"
      className="flex flex-col gap-1 pb-1"
      style={INSET_STYLE}
      onKeyDown={props.onKeyDown}
    >
      <div className="flex min-h-7 items-center gap-2 ps-1.5">
        {needsMenu ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  className="-ms-1.5"
                  aria-label={gt`Groups: choose a group to focus`}
                />
              }
            >
              <T>Groups</T>
              <ChevronDownIcon aria-hidden className="text-icon-muted" />
            </MenuTrigger>
            <MenuPopup align="start" className="max-h-80 max-w-72">
              <MenuRadioGroup
                value={focusedRootGroupId ?? ""}
                onValueChange={(value) => {
                  if (typeof value === "string" && byId.has(value)) props.onFocusGroup(value);
                }}
              >
                {rootGroups.map((root) => (
                  <MenuRadioItem key={root.id} value={root.id}>
                    <span className="flex min-w-0 items-center gap-2">
                      <GroupGlyph group={root.group} rail={sidebarRootRailOf(root.group)} />
                      <GroupName group={root.group} />
                      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                        {root.threadCount}
                      </span>
                      {root.id === focusedRootGroupId ? (
                        <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                      ) : null}
                    </span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuPopup>
          </Menu>
        ) : (
          <span className="text-xs font-semibold text-sidebar-foreground">
            <T>Groups</T>
          </span>
        )}
        <ToggleGroup
          aria-label={gt`Group view`}
          className="ms-auto shrink-0"
          value={[props.mode]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "all" || value === "focus") props.onModeChange(value);
          }}
        >
          <Toggle value="all">
            <ListIcon aria-hidden className="size-3" />
            <T context="all thread groups">All</T>
          </Toggle>
          <Toggle value="focus">
            <LocateFixedIcon aria-hidden className="size-3" />
            <T context="one thread group">Focus</T>
          </Toggle>
        </ToggleGroup>
      </div>
      {props.mode === "focus" ? (
        <ul aria-label={gt`Top-level groups`} className="flex flex-col gap-px">
          {indexIds.map((id) => {
            const root = byId.get(id);
            if (!root) return null;
            const checked = id === focusedRootGroupId;
            const rail = sidebarRootRailOf(root.group);
            return (
              <li key={id} className="relative list-none">
                {checked ? (
                  // The rail leaves the checked group at the tree's top-level column and runs
                  // down to the tree below, where the group's rows continue it.
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute start-3 top-1/2 -bottom-1 w-2 rounded-ss border-s-2 border-t-2 border-current",
                      sidebarRootRailColorClassName(rail),
                    )}
                  />
                ) : null}
                <button
                  type="button"
                  data-testid="sidebar-group-index-item"
                  aria-current={checked ? "true" : undefined}
                  onClick={() => props.onFocusGroup(id)}
                  className={cn(
                    "ms-5 flex h-8 w-[calc(100%-1.25rem)] min-w-0 cursor-pointer items-center gap-2 rounded-md border px-2 text-start text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                    checked
                      ? "border-sidebar-border bg-sidebar-row-hover text-sidebar-foreground"
                      : "border-transparent text-sidebar-foreground/75 hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  )}
                >
                  <GroupGlyph group={root.group} rail={rail} />
                  <GroupName group={root.group} />
                  <span className="shrink-0 text-xs font-normal text-secondary-label tabular-nums">
                    {root.threadCount}
                  </span>
                  {checked ? (
                    <>
                      <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                      <span className="sr-only">{gt`Focused`}</span>
                    </>
                  ) : (
                    <ChevronRightIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-icon-muted rtl:-scale-x-100"
                    />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** Shown in Focus when the tree hides the open thread. It returns to the thread's group. */
export function SidebarReturnToThread(props: {
  readonly group: ThreadGroup | null;
  readonly threadTitle: string;
  readonly onReturn: () => void;
}) {
  const gt = useGT();
  const destination = props.group?.name ?? gt`All groups`;
  return (
    <div className="shrink-0 border-t border-sidebar-border py-1.5" style={INSET_STYLE}>
      <button
        type="button"
        data-testid="sidebar-return-to-thread"
        onClick={props.onReturn}
        className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-start outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <CornerDownLeftIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-xs font-medium text-success-foreground">
            {gt`Return to ${{ group: destination }}`}
          </span>
          <span
            className="truncate text-xs text-sidebar-foreground"
            dir={textDirection(props.threadTitle)}
          >
            {props.threadTitle}
          </span>
        </span>
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 text-icon-muted rtl:-scale-x-100"
        />
      </button>
    </div>
  );
}
