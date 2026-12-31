import { MessageId, type ScopedThreadRef } from "@deva/contracts";
import { partitionThreadCommsTurnItems } from "@deva/client-runtime/thread-comms";
import { type ComponentProps, useLayoutEffect } from "react";
import { useIncrementalTimelineEntries } from "../../hooks/useIncrementalTimelineEntries";
import type { TimelineEntriesInput, TimelineEntry } from "../../session-logic";
import { useThreadHistory, useTimelineVisibleTurnItems } from "../../state/entities";
import {
  peekRememberedThreadTimeline,
  rememberReadyThreadTimeline,
  resolveThreadSwitchTimeline,
  timelineHasEphemeralPreviewUrls,
} from "../ChatView.logic";
import { MessagesTimeline } from "./MessagesTimeline";
import { ThreadCommsActivityLine } from "./ThreadCommsPopover";

/**
 * The timeline with the streamed text. ChatView reads the thread through its quiet
 * atoms, which hold through text deltas; this reads the live turn items, so a
 * reasoning delta re-renders the timeline without re-rendering ChatView. Streamed
 * assistant text reaches only its own row, through useAssistantMessageText.
 */
export function ThreadTimeline({
  threadDetailRef,
  entriesInput,
  draftEntries,
  activeThreadKey,
  syncing,
  detailLoading,
  onOpenComms,
  footer,
  ...timelineProps
}: Omit<ComponentProps<typeof MessagesTimeline>, "timelineEntries"> & {
  /** Null until the thread's detail may load; see resolveThreadDetailRef. */
  threadDetailRef: ScopedThreadRef | null;
  entriesInput: Omit<TimelineEntriesInput, "visibleTurnItems">;
  /** A local draft's optimistic rows; null for a server thread. */
  draftEntries: ReadonlyArray<TimelineEntry> | null;
  activeThreadKey: string | null;
  syncing: boolean;
  detailLoading: boolean;
  onOpenComms?: (() => void) | undefined;
}) {
  const visibleTurnItems = useTimelineVisibleTurnItems(threadDetailRef);
  const { hasMoreHistory } = useThreadHistory(threadDetailRef);
  const { conversationItems, afterConversation } = partitionThreadCommsTurnItems(visibleTurnItems, {
    hasMoreHistory,
    workflowOpeningMessageId: timelineProps.workflowOpening
      ? MessageId.make(timelineProps.workflowOpening.messageId)
      : null,
    currentThreadId: threadDetailRef?.threadId ?? null,
  });
  const remembered = peekRememberedThreadTimeline<ReadonlyArray<TimelineEntry>>(activeThreadKey);
  const serverEntries = useIncrementalTimelineEntries(
    activeThreadKey,
    {
      ...entriesInput,
      visibleTurnItems: conversationItems,
    },
    remembered,
  );
  const entries = draftEntries ?? serverEntries;
  const displayedEntries = resolveThreadSwitchTimeline({
    loading: entries.length === 0 && syncing,
    activeThreadKey,
    nextEntries: entries,
    rememberedForActive: remembered,
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- stores the committed ready timeline in the module-level cache used during thread switches
  useLayoutEffect(() => {
    if (detailLoading || entries.length === 0 || timelineHasEphemeralPreviewUrls(entries)) {
      return;
    }
    rememberReadyThreadTimeline({ threadKey: activeThreadKey, entries });
  }, [activeThreadKey, detailLoading, entries]);
  const commsActivityLine =
    threadDetailRef !== null && afterConversation !== null && onOpenComms !== undefined ? (
      <ThreadCommsActivityLine
        threadDetailRef={threadDetailRef}
        afterConversation={afterConversation}
        onOpenComms={onOpenComms}
      />
    ) : null;
  const combinedFooter =
    commsActivityLine === null ? (
      footer
    ) : (
      <>
        {commsActivityLine}
        {footer}
      </>
    );
  return (
    <MessagesTimeline
      {...timelineProps}
      footer={combinedFooter}
      syncing={syncing}
      timelineEntries={displayedEntries}
    />
  );
}
