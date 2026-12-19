import { T, useGT, Var } from "gt-react";

import { cn } from "~/lib/utils";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The header's way into the swarm board, with the swarm's live state as a dot. */
export function SwarmHeaderPill(props: {
  readonly workerCount: number;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="xs-pill"
          variant="outline"
          data-slot="swarm-header-pill"
          aria-label={gt`Open swarm board: ${{ working: props.workingCount }} working, ${{ waiting: props.waitingCount }} waiting`}
          onClick={props.onOpen}
        />
      }
      label={
        <T>
          <Var>{props.workingCount}</Var> working, <Var>{props.waitingCount}</Var> waiting
        </T>
      }
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          props.workingCount > 0
            ? "bg-success"
            : props.waitingCount > 0
              ? "bg-warning"
              : "bg-muted-foreground/50",
        )}
      />
      <T>
        Swarm · <Var>{props.workerCount}</Var>
      </T>
    </SharedTooltipTrigger>
  );
}
