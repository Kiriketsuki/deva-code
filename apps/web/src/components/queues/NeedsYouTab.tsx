import type { ScopedThreadRef } from "@deva/contracts";
import { T } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";

import type { ScopedCoordinatorNeedsYouItem } from "./coordinatorQueues.logic";
import { DecisionCard } from "./DecisionCard";

export function NeedsYouTab(props: {
  readonly items: ReadonlyArray<ScopedCoordinatorNeedsYouItem>;
  readonly showResolved: boolean;
  readonly showThreadLink?: boolean;
  readonly onOpenThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}) {
  const visibleItems = props.showResolved
    ? props.items
    : props.items.filter((entry) => entry.item.status === "open");

  if (visibleItems.length === 0) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CheckCircle2Icon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            <T>All clear</T>
          </EmptyTitle>
          <EmptyDescription>
            {props.showResolved ? (
              <T>No decision requests have been recorded yet.</T>
            ) : (
              <T>No decisions are waiting for your input right now.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {visibleItems.map((entry) => (
        <DecisionCard
          key={`${entry.environmentId}:${entry.item.id}`}
          environmentId={entry.environmentId}
          item={entry.item}
          showThreadLink={props.showThreadLink === true}
          onOpenThread={props.onOpenThread}
        />
      ))}
    </div>
  );
}
