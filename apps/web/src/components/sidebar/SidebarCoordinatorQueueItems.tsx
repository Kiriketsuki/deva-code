import { part, plural, useGT } from "gt-react";
import { ClockIcon, InboxIcon } from "lucide-react";

import {
  coordinatorQueueBadges,
  type CoordinatorQueuesTab,
} from "../queues/coordinatorQueues.logic";
import { SidebarUtilityItem } from "./SidebarUtilityItem";

// Needs You keeps the red badge. Waits get a quiet control of their own, so a passive wait
// never shows as a red number (issue 152).
export function SidebarCoordinatorQueueItems({
  openNeedsYou,
  openWaits,
  onOpen,
}: {
  openNeedsYou: number;
  openWaits: number;
  onOpen: (tab: CoordinatorQueuesTab) => void;
}) {
  const gt = useGT();
  const badges = coordinatorQueueBadges({ openNeedsYou, openWaits });
  return (
    <>
      <SidebarUtilityItem
        icon={
          <>
            <InboxIcon />
            {badges.needsYou !== null ? (
              <span
                aria-hidden
                data-slot="coordinator-queues-badge"
                className="absolute -right-0.5 -top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-3xs font-semibold leading-4 text-white tabular-nums ring-2 ring-sidebar"
              >
                {badges.needsYou}
              </span>
            ) : null}
          </>
        }
        label={
          openNeedsYou > 0
            ? gt`Coordinator queues, ${plural(
                { count: openNeedsYou },
                {
                  one: part`${{ count: openNeedsYou }} item needs you`,
                  other: part`${{ count: openNeedsYou }} items need you`,
                },
              )}`
            : gt`Coordinator queues`
        }
        onClick={() => onOpen("needs-you")}
      />
      <SidebarUtilityItem
        icon={
          <>
            <ClockIcon />
            {badges.waits !== null ? (
              <span
                aria-hidden
                data-slot="coordinator-waits-badge"
                className="absolute -right-0.5 -top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-secondary px-1 text-3xs font-medium leading-4 text-secondary-foreground tabular-nums ring-2 ring-sidebar"
              >
                {badges.waits}
              </span>
            ) : null}
          </>
        }
        label={
          openWaits > 0
            ? gt`Waiting For, ${plural(
                { count: openWaits },
                {
                  one: part`${{ count: openWaits }} wait`,
                  other: part`${{ count: openWaits }} waits`,
                },
              )}`
            : gt({ context: "sidebar button that opens the list of open waits" })`Waiting For`
        }
        onClick={() => onOpen("waiting-for")}
      />
    </>
  );
}
