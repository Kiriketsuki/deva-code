import { T } from "gt-react";

import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { usePortalContainer } from "~/components/ui/portal-container";

import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import type { CoordinatorQueuesTab } from "./coordinatorQueues.logic";

export function GlobalCoordinatorQueuesSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab?: CoordinatorQueuesTab | undefined;
}) {
  // Ensures portal container context is resolved when rendered in a thread pop-out or main window.
  usePortalContainer();

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" className="sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>
            <T>Coordinator queues</T>
          </SheetTitle>
          <SheetDescription>
            <T>
              Review decisions needing your input, active waits, and recent choices across threads.
            </T>
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col">
          <CoordinatorQueuesPanel
            key={props.initialTab ?? "needs-you"}
            initialTab={props.initialTab}
            onNavigateAway={() => props.onOpenChange(false)}
          />
        </div>
      </SheetPopup>
    </Sheet>
  );
}
