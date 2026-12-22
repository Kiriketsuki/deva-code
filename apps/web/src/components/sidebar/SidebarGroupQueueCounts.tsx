import type { GroupQueueCounts } from "@deva/client-runtime/state/group-queues";
import { part, plural, useGT } from "gt-react";
import { ClockIcon, InboxIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  coordinatorQueueBadges,
  type CoordinatorQueuesTab,
} from "../queues/coordinatorQueues.logic";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** What a screen reader hears for each open count of a group. Null for a count of zero. */
export function useGroupQueueCountLabels(counts: GroupQueueCounts) {
  const gt = useGT();
  const { openNeedsYou, openWaits } = counts;
  return {
    needsYou:
      openNeedsYou > 0
        ? gt`Needs You, ${plural(
            { count: openNeedsYou },
            {
              one: part`${{ count: openNeedsYou }} item needs you`,
              other: part`${{ count: openNeedsYou }} items need you`,
            },
          )}`
        : null,
    waits:
      openWaits > 0
        ? gt`Waiting For, ${plural(
            { count: openWaits },
            {
              one: part`${{ count: openWaits }} wait`,
              other: part`${{ count: openWaits }} waits`,
            },
          )}`
        : null,
  };
}

function GroupQueueCount(props: {
  readonly queue: CoordinatorQueuesTab;
  readonly urgent: boolean;
  readonly label: string;
  readonly onOpen: (queue: CoordinatorQueuesTab) => void;
  /** The details of a coordination indicator that this count replaces. */
  readonly details: ReactNode | undefined;
  readonly children: ReactNode;
}) {
  const badge = (
    <Badge
      size="sm"
      variant={props.urgent ? "destructive" : "secondary"}
      className="tabular-nums"
      data-group-queue={props.queue}
      data-urgent={props.urgent}
      aria-label={props.label}
      render={<button type="button" />}
      // A press anywhere else on the heading starts a drag of the group.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => props.onOpen(props.queue)}
    />
  );
  return (
    // The clip keeps the badge's wider touch target off its neighbours, so a tap opens the
    // count it lands on. The target keeps its full height.
    <span className="flex overflow-x-clip">
      <SharedTooltipTrigger
        render={badge}
        side="top"
        label={props.details}
        disabled={props.details === undefined}
      >
        {props.children}
      </SharedTooltipTrigger>
    </span>
  );
}

/**
 * The open counts of a group, beside its toggle and not in it, so that each count is a button of
 * its own. Needs You is red. A wait is passive, so its count is muted (issue 152).
 */
export function SidebarGroupQueueCounts(props: {
  readonly groupName: string;
  readonly counts: GroupQueueCounts;
  readonly onOpen: (queue: CoordinatorQueuesTab) => void;
  /** Coordination details for the count of the same kind, when that count replaces the indicator. */
  readonly details?:
    | { readonly queue: CoordinatorQueuesTab; readonly label: ReactNode }
    | undefined;
}) {
  const labels = useGroupQueueCountLabels(props.counts);
  const badges = coordinatorQueueBadges(props.counts);
  if (badges.needsYou === null && badges.waits === null) return null;
  return (
    <span className="flex shrink-0 items-center gap-1 pe-1 @max-[14.5rem]/group-heading:gap-0.5">
      {badges.needsYou !== null && labels.needsYou !== null ? (
        <GroupQueueCount
          queue="needs-you"
          urgent
          label={`${props.groupName}, ${labels.needsYou}`}
          onOpen={props.onOpen}
          details={props.details?.queue === "needs-you" ? props.details.label : undefined}
        >
          {/* The red fill marks Needs You, so a narrow heading drops the glyph. Waits keep the clock. */}
          <InboxIcon aria-hidden className="@max-[14.5rem]/group-heading:hidden" />
          {badges.needsYou}
        </GroupQueueCount>
      ) : null}
      {badges.waits !== null && labels.waits !== null ? (
        <GroupQueueCount
          queue="waiting-for"
          urgent={false}
          label={`${props.groupName}, ${labels.waits}`}
          onOpen={props.onOpen}
          details={props.details?.queue === "waiting-for" ? props.details.label : undefined}
        >
          <ClockIcon aria-hidden />
          {badges.waits}
        </GroupQueueCount>
      ) : null}
    </span>
  );
}
