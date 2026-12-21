import type { ProjectIconColor, ThreadGroup } from "@deva/contracts";

import { cn } from "~/lib/utils";
import { groupIconColor, projectIconColorClassName } from "../../projectIconColors";

/**
 * The rail that links a top-level group to its last row. A group with no icon colour gets a
 * strong neutral rail. The rail is wider than the thin lines of nested levels, so it still reads
 * without colour.
 */
export type SidebarRootRail = ProjectIconColor | "plain";

export function sidebarRootRailOf(group: Pick<ThreadGroup, "icon"> | undefined): SidebarRootRail {
  return groupIconColor(group?.icon) ?? "plain";
}

/** Text colour for the rail. Draw with `bg-current` or `border-current`. */
export function sidebarRootRailColorClassName(rail: SidebarRootRail): string {
  return rail === "plain" ? "text-sidebar-foreground/60" : projectIconColorClassName(rail);
}

/** A vertical rail segment at the top-level column. */
export function sidebarRootRailLineClassName(rail: SidebarRootRail): string {
  return cn(
    "pointer-events-none absolute -top-px bottom-0 w-0.5 bg-current",
    sidebarRootRailColorClassName(rail),
  );
}
