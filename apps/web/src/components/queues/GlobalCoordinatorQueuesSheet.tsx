import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { use } from "react";

import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "~/components/ui/sheet";
import { usePortalContainer } from "~/components/ui/portal-container";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";

import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import type { CoordinatorQueuesTab } from "./coordinatorQueues.logic";

function GroupQueuesDescription(props: { readonly groupId: string }) {
  const gt = useGT();
  const { groups } = use(CoordinatorQueuesRuntimeContext);
  const name = useAtomValue(groups.groupNameAtom(props.groupId));
  // The group left the list. Its scope stays, so the sheet never shows the items of other threads.
  if (name === null) return <T>This group is not in your thread list now.</T>;
  return gt`Decisions needing your input, active waits, and recent choices in ${{ name }} and its sub-groups.`;
}

export function GlobalCoordinatorQueuesSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab?: CoordinatorQueuesTab | undefined;
  /** Shows only the items of this group and its sub-groups. */
  readonly groupId?: string | undefined;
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
            {props.groupId !== undefined ? (
              <GroupQueuesDescription groupId={props.groupId} />
            ) : (
              <T>
                Review decisions needing your input, active waits, and recent choices across
                threads.
              </T>
            )}
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col">
          <CoordinatorQueuesPanel
            key={`${props.groupId ?? ""}:${props.initialTab ?? "needs-you"}`}
            initialTab={props.initialTab}
            groupId={props.groupId}
            onNavigateAway={() => props.onOpenChange(false)}
          />
        </div>
      </SheetPopup>
    </Sheet>
  );
}
