import { scopedThreadKey } from "@deva/client-runtime/environment";
import type { ScopedThreadRef } from "@deva/contracts";
import { create } from "zustand";

import { useRightPanelStore } from "../../rightPanelStore";
import type { CoordinatorQueuesTab } from "./coordinatorQueues.logic";

// The thread queue panel keeps its section here, not in local state. A control outside the panel
// can then move a panel that is already open to another section.
export const useCoordinatorQueuesSectionStore = create<
  Readonly<Record<string, CoordinatorQueuesTab>>
>(() => ({}));

export function selectCoordinatorQueuesSection(
  sections: Readonly<Record<string, CoordinatorQueuesTab>>,
  threadRef: ScopedThreadRef,
): CoordinatorQueuesTab {
  return sections[scopedThreadKey(threadRef)] ?? "needs-you";
}

export function setCoordinatorQueuesSection(
  threadRef: ScopedThreadRef,
  section: CoordinatorQueuesTab,
): void {
  useCoordinatorQueuesSectionStore.setState({ [scopedThreadKey(threadRef)]: section });
}

export function openThreadCoordinatorQueues(
  threadRef: ScopedThreadRef,
  section: CoordinatorQueuesTab,
): void {
  setCoordinatorQueuesSection(threadRef, section);
  useRightPanelStore.getState().open(threadRef, "coordinator-queues");
}
