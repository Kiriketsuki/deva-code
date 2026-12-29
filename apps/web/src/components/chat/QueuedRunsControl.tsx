import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isQueuedEvent,
  queuedEventText,
  queuedEventThreadId,
} from "@deva/client-runtime/queued-event-text";
import {
  createMergeActionTapGuard,
  MERGE_ACTION_SETTLE_MS,
  nowForMergeGuard,
} from "@deva/client-runtime/state/merge-approval-card";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  deriveThreadQueueWorkflowState,
  queuedRunMoves,
} from "@deva/client-runtime/state/thread-workflows";
import {
  assistantCitationsToPlainText,
  collectAssistantCitations,
} from "@deva/shared/assistantCitations";
import { isSlashCommand } from "@deva/shared/composerTrigger";
import {
  isAttachmentOnlyBootstrapPrompt,
  replaceComposerContextReferences,
} from "@deva/shared/composerContextReferences";
import { composerFileLinksToPlainText } from "@deva/shared/composerInlineTokens";
import {
  parseGoalCommand,
  type ChatAttachment as ContractChatAttachment,
  type EnvironmentId,
  type KeybindingShortcut,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import { resolveUserMessagePresentation } from "@deva/client-runtime/user-message";
import { Link } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  Clock3Icon,
  MessagesSquareIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import * as DateTime from "effect/DateTime";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { readableErrorReason } from "@deva/client-runtime/errors";
import {
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { threadEnvironment } from "../../state/threads";
import {
  useQuietThreadProjection,
  useQuietThreadShellSelector,
  useServerConfigs,
} from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { isImageAttachment, type ChatImageAttachment, type ChatMessage } from "../../types";
import { cn } from "~/lib/utils";
import { markdownProseDirection } from "~/textDirection";
import { trimMessageText } from "@deva/shared/model";
import { formatShortcutKeyParts, formatShortcutLabel } from "../../keybindings";
import { Button, InlineButton } from "../ui/button";
import { Kbd, KbdGroup } from "../ui/kbd";
import { toastManager } from "../ui/toast";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimestampFormat } from "@deva/contracts/settings";
import { AssistantCitationChip } from "./AssistantCitationChip";
import { DirectDeliverySwitch } from "./DirectDeliverySwitch";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { FoldedMessageHeader, useScheduledTaskTitle } from "./TimelineUserMessageRow";
import { useSendAllQueued } from "./useSendAllQueued";

export interface EditQueuedRunRequest {
  readonly runId: RunId;
  readonly messageId: MessageId;
  readonly text: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
}

// A longer queue shows its first messages and a button that shows more, one step at a time.
const QUEUE_VISIBLE_ROWS = 3;
const QUEUE_COLLAPSED_ROWS = QUEUE_VISIBLE_ROWS - 1;
const QUEUE_STEP_ROWS = 50;
const nextRowLimit = (limit: number) =>
  limit < QUEUE_STEP_ROWS ? QUEUE_STEP_ROWS : limit + QUEUE_STEP_ROWS;

// A renamed thread cannot make the row of its event much higher, so the buttons below stay in place.
const EVENT_TITLE_LIMIT = 80;
const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();

export interface QueuedRunsControlHandle {
  steerNext: (repeat: boolean) => boolean;
  editLatest: (repeat: boolean) => boolean;
}

type ThreadQueueProjection = Parameters<typeof deriveThreadQueueWorkflowState>[0];

const isEvent = (message: QueuedRunMessage | undefined) =>
  message !== undefined && isQueuedEvent(message);

export function QueuedRunsControl({
  ref,
  ...props
}: {
  readonly ref?: Ref<QueuedRunsControlHandle>;
  readonly canOperateThread: boolean;
  readonly steerShortcut?: KeybindingShortcut | null;
  readonly editShortcutLabel?: string | null;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly optimisticMessages: ReadonlyArray<
    Pick<ChatMessage, "id" | "inputIntent" | "text" | "attachments">
  >;
  readonly editingRunId: RunId | null;
  /** Set while something else holds the composer, such as an open question. */
  readonly workspaceMissing?: boolean;
  readonly editBlockedReason: string | null;
  readonly onEditQueuedRun: (request: EditQueuedRunRequest) => void;
  readonly onCancelEdit: () => void;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const steerShortcutLabel = props.steerShortcut ? formatShortcutLabel(props.steerShortcut) : null;
  const steerShortcutKeyParts = props.steerShortcut
    ? formatShortcutKeyParts(props.steerShortcut)
    : null;
  const threadRef = scopeThreadRef(props.environmentId, props.threadId);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const { sending, sendAll } = useSendAllQueued(threadRef);
  const supportsDelivery =
    useServerConfigs().get(props.environmentId)?.environment.capabilities.queueDelivery === true;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun);
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue);
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun);
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun);
  const [rowLimit, setRowLimit] = useState(QUEUE_COLLAPSED_ROWS);
  const queueListId = useId();
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const steerInFlightRef = useRef(false);
  const [rowGuard] = useState(() =>
    createMergeActionTapGuard(nowForMergeGuard() - MERGE_ACTION_SETTLE_MS),
  );
  const pressedKeysRef = useRef<string | null | undefined>(undefined);
  // Run-only acknowledgements can resurrect pending rows after cancellation or startup.
  const acknowledgedMessageIds = new Set((projection?.messages ?? []).map((message) => message.id));
  const workflow = projection ? deriveThreadQueueWorkflowState(projection, messages) : null;
  const queued = workflow?.queuedRuns ?? [];
  const activeRun = workflow?.activeRun ?? null;
  const canSendRun = (startsOwnTurn: boolean, stopBlocksPromotion = false) =>
    !props.workspaceMissing &&
    (workflow?.canSendNow === true ||
      (workflow?.canPromoteToSteer === true &&
        !stopBlocksPromotion &&
        (!startsOwnTurn || workflow.promoteSkipsCompaction === true)));
  const optimisticQueued = props.optimisticMessages.filter(
    (message) => message.inputIntent === "queued_turn" && !acknowledgedMessageIds.has(message.id),
  );
  const items = [
    ...queued.map(({ run, text, attachments, message }, serverIndex) => ({
      key: run.id,
      message,
      runId: run.id,
      messageId: run.userMessageId,
      startsOwnTurn: queued[serverIndex]!.startsOwnTurn,
      stopBlocksPromotion: queued[serverIndex]!.stopBlocksPromotion,
      serverIndex,
      text,
      editable: !isEvent(message),
      attachments,
      pendingImages: [] as ReadonlyArray<ChatImageAttachment>,
      pending: false,
    })),
    ...optimisticQueued.map((message) => ({
      key: message.id,
      message: undefined,
      runId: null,
      messageId: null,
      startsOwnTurn: false,
      stopBlocksPromotion: false,
      serverIndex: null,
      text: message.text,
      editable: true,
      attachments: [] as ReadonlyArray<ContractChatAttachment>,
      pendingImages: (message.attachments ?? []).filter(isImageAttachment),
      pending: true,
    })),
  ];
  const busy = busyRunId !== null || sending !== null;
  const offersSendAll =
    supportsDelivery &&
    props.canOperateThread &&
    !props.workspaceMissing &&
    (activeRun !== null || workflow?.canSendNow === true) &&
    (queued.length > 1 || sending !== null);
  const stillSending =
    sending === null ? 0 : queued.filter(({ run }) => sending.has(run.id)).length;
  const latestEditable = queued.findLast(({ message }) => !isEvent(message));

  const collapsible = items.length > QUEUE_VISIBLE_ROWS;
  const shownRows = collapsible ? Math.min(rowLimit, items.length) : items.length;
  const visibleItems = items.flatMap((item, index) =>
    // The edited message stays in sight, also where the list stops before it.
    index < shownRows || (item.runId !== null && item.runId === props.editingRunId)
      ? [{ ...item, index }]
      : [],
  );
  const hiddenRows = items.length - visibleItems.length;
  const collapsed = hiddenRows > 0 && rowLimit === QUEUE_COLLAPSED_ROWS;
  // Rows move when the list gets other messages, and when an edit makes a message longer or shorter.
  const visibleRows = visibleItems
    .map(({ key, text, attachments }) => `${key} ${attachments.length} ${text}`)
    .join("\n");
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Starts the imperative press-guard timer when rows move under the pointer.
  useLayoutEffect(() => {
    rowGuard.syncKeys(visibleRows);
  }, [rowGuard, visibleRows]);
  // A press counts only for the messages that it started on.
  const guardPress = (keys: string) => ({
    onPointerDownCapture: () => {
      pressedKeysRef.current = rowGuard.isBlocked() ? null : keys;
    },
    onClickCapture: (event: MouseEvent) => {
      // A key or a screen reader clicks without a press, on the control that it named.
      if (event.detail === 0) return;
      const pressed = pressedKeysRef.current;
      pressedKeysRef.current = undefined;
      if (pressed === undefined || pressed === keys) return;
      event.preventDefault();
      event.stopPropagation();
    },
  });

  const sendQueuedMessage = async (queuedRunId: RunId) => {
    const startsOwnTurn = queued.some(
      (entry) => entry.run.id === queuedRunId && entry.startsOwnTurn,
    );
    if (!canSendRun(startsOwnTurn) || steerInFlightRef.current) return;
    steerInFlightRef.current = true;
    setBusyRunId(queuedRunId);
    const result = workflow?.canSendNow
      ? await resume({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, runId: queuedRunId },
        })
      : activeRun !== null
        ? await promote({
            environmentId: props.environmentId,
            input: { threadId: props.threadId, queuedRunId, targetRunId: activeRun.id },
          })
        : null;
    steerInFlightRef.current = false;
    setBusyRunId(null);
    if (result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: messages(msg("Could not send queued message")),
        description:
          readableErrorReason(error, props.threadId, messages) ??
          messages(msg("An error occurred.")),
      });
    }
  };

  useImperativeHandle(ref, () => ({
    steerNext(repeat) {
      const next = queued[0];
      if (!next) return optimisticQueued.length > 0;
      // Keep the chord whenever a queued head exists, even if blocked or being edited,
      // so it cannot fall through to submit the composer draft or insert a line break.
      if (
        next.run.id === props.editingRunId ||
        !canSendRun(next.startsOwnTurn, next.stopBlocksPromotion)
      ) {
        return true;
      }
      if (!repeat && !busy) void sendQueuedMessage(next.run.id);
      return true;
    },
    // Leave the key to caret navigation while editing.
    editLatest(repeat) {
      const latest = latestEditable;
      if (!latest || props.editingRunId !== null || props.editBlockedReason !== null || busy) {
        return false;
      }
      if (!repeat) {
        setRowLimit((limit) => Math.max(limit, QUEUE_STEP_ROWS));
        props.onEditQueuedRun({
          runId: latest.run.id,
          messageId: latest.run.userMessageId,
          text: latest.text,
          attachments: latest.attachments,
        });
      }
      return true;
    },
  }));

  if (items.length === 0) return null;

  const remove = async (runId: RunId) => {
    setBusyRunId(runId);
    await cancel({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId },
    });
    setBusyRunId(null);
  };

  const move = async (runId: RunId, beforeRunId: RunId | null, expand: boolean) => {
    if (expand) setRowLimit(nextRowLimit);
    setBusyRunId(runId);
    const result = await reorder({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, runId, beforeRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title:
          readableErrorReason(squashAtomCommandFailure(result), props.threadId, messages) ??
          messages(msg("An error occurred.")),
      });
    }
  };

  return (
    <section
      aria-label={gt`${plural(
        { count: items.length },
        {
          one: part`${{ count: items.length }} queued message`,
          other: part`${{ count: items.length }} queued messages`,
        },
      )}`}
      data-thread-queue="true"
      // Anchors the sr-only live region; unanchored, it escapes the timeline scroller and makes the chat column scroll.
      className="relative mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-2 pb-4"
    >
      <span className="sr-only" aria-live="polite">
        {gt`${plural(
          { count: items.length },
          {
            one: part`${{ count: items.length }} queued`,
            other: part`${{ count: items.length }} queued`,
          },
        )}`}
      </span>
      <ol className="flex flex-col items-end gap-3" id={queueListId} {...guardPress(visibleRows)}>
        {visibleItems.map((item) => {
          const previewText = isAttachmentOnlyBootstrapPrompt(item.text)
            ? ""
            : trimMessageText(
                composerFileLinksToPlainText(
                  replaceComposerContextReferences(
                    item.message ? resolveUserMessagePresentation(item.message).text : item.text,
                    (reference) => reference.label,
                  ),
                ),
              );
          const lastShownRow = shownRows < items.length && item.index === shownRows - 1;
          const isEditing = item.runId !== null && item.runId === props.editingRunId;
          // The server decides on the agent's text, and a goal command can stop the turn.
          const sentText = { text: item.message?.text ?? item.text, attachments: item.attachments };
          const movesCommandFirst = isSlashCommand(sentText) && parseGoalCommand(sentText) === null;
          return (
            <li
              key={item.key}
              aria-label={gt`Queued message ${{ position: item.index + 1 }} of ${{ total: items.length }}, not sent`}
              aria-posinset={item.index + 1}
              aria-setsize={items.length}
              aria-current={isEditing ? "true" : undefined}
              className="group/queued flex w-full flex-col items-end gap-1"
            >
              <QueuedMessage
                environmentId={props.environmentId}
                message={item.message}
                previewText={previewText}
                attachments={item.attachments}
                pendingImages={item.pendingImages}
                isEditing={isEditing}
                timestampFormat={props.timestampFormat}
                onOpenThread={props.onOpenThread}
                onImageExpand={props.onImageExpand}
              >
                {props.canOperateThread &&
                item.serverIndex !== null &&
                queued.length > 1 &&
                !isEditing ? (
                  <span className="flex opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100">
                    {queuedRunMoves(queued, item.serverIndex, messages).map(
                      ({ id, title, beforeRunId }) => (
                        <SharedTooltipTrigger
                          key={id}
                          render={
                            <Button
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={title}
                              disabled={busy || beforeRunId === undefined}
                              onClick={() => {
                                if (item.runId === null || beforeRunId === undefined) return;
                                void move(
                                  item.runId,
                                  beforeRunId,
                                  id === "moveDown" && lastShownRow,
                                );
                              }}
                            />
                          }
                          label={title}
                        >
                          {id === "moveUp" ? <ChevronUpIcon /> : <ChevronDownIcon />}
                        </SharedTooltipTrigger>
                      ),
                    )}
                  </span>
                ) : null}
                {canSendRun(item.startsOwnTurn, item.stopBlocksPromotion) && !isEditing ? (
                  <>
                    <SharedTooltipTrigger
                      render={<span className="flex shrink-0" />}
                      label={
                        item.serverIndex === 0 && steerShortcutLabel
                          ? workflow?.canSendNow
                            ? gt`Start a turn with this message (${{ shortcut: steerShortcutLabel }})`
                            : workflow?.promoteSkipsCompaction
                              ? gt`Skip compaction and send this message (${{ shortcut: steerShortcutLabel }})`
                              : movesCommandFirst
                                ? gt`Move this command to the front of the queue (${{ shortcut: steerShortcutLabel }})`
                                : gt`Send into the current turn (${{ shortcut: steerShortcutLabel }})`
                          : workflow?.canSendNow
                            ? gt`Start a turn with this message`
                            : workflow?.promoteSkipsCompaction
                              ? gt`Skip compaction and send this message`
                              : movesCommandFirst
                                ? gt`Move this command to the front of the queue`
                                : gt`Send into the current turn`
                      }
                    >
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        disabled={item.runId === null || busy}
                        onClick={() => {
                          if (item.runId !== null) {
                            void sendQueuedMessage(item.runId);
                          }
                        }}
                      >
                        <ArrowUpIcon />
                        <T>Send now</T>
                        {item.serverIndex === 0 && steerShortcutKeyParts ? (
                          <span aria-hidden className="inline-flex pointer-coarse:hidden">
                            <KbdGroup>
                              {steerShortcutKeyParts.map((part, index) => (
                                <Kbd
                                  key={index === steerShortcutKeyParts.length - 1 ? "key" : part}
                                >
                                  {part === "Enter" ? "\u21b5" : part}
                                </Kbd>
                              ))}
                            </KbdGroup>
                          </span>
                        ) : null}
                      </Button>
                    </SharedTooltipTrigger>
                  </>
                ) : null}
                {item.pending ? (
                  <span className="flex items-center gap-1 px-1">
                    <Clock3Icon aria-hidden className="size-3" />
                    <T>Saving</T>
                  </span>
                ) : null}
                {isEditing ? (
                  <>
                    <span className="px-1 text-foreground">
                      <T>Editing in the composer</T>
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      aria-label={gt`Cancel editing queued message`}
                      onClick={props.onCancelEdit}
                    >
                      <T>Cancel</T>
                    </Button>
                  </>
                ) : (
                  <>
                    {item.editable ? (
                      <SharedTooltipTrigger
                        // The span keeps the tooltip, and its reason, on a disabled button.
                        render={<span className="flex shrink-0" />}
                        label={
                          props.editBlockedReason ??
                          (item.runId === latestEditable?.run.id && props.editShortcutLabel
                            ? gt`Edit in the composer (${{ shortcut: props.editShortcutLabel }})`
                            : gt`Edit in the composer`)
                        }
                      >
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt`Edit queued message`}
                          disabled={item.runId === null || busy || props.editBlockedReason !== null}
                          onClick={() => {
                            if (item.runId !== null && item.messageId !== null) {
                              props.onEditQueuedRun({
                                runId: item.runId,
                                messageId: item.messageId,
                                text: item.text,
                                attachments: item.attachments,
                              });
                            }
                          }}
                        >
                          <PencilIcon />
                        </Button>
                      </SharedTooltipTrigger>
                    ) : null}
                    <SharedTooltipTrigger
                      render={
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt`Remove queued message`}
                          disabled={item.runId === null || busy}
                          onClick={() => {
                            if (item.runId !== null) void remove(item.runId);
                          }}
                        />
                      }
                      label={
                        <>
                          <T>Remove from queue</T>
                        </>
                      }
                    >
                      <XIcon />
                    </SharedTooltipTrigger>
                  </>
                )}
              </QueuedMessage>
            </li>
          );
        })}
      </ol>
      {collapsible || (supportsDelivery && queued.length > 0) ? (
        <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 self-end pe-1 text-xs pointer-coarse:[&_[data-slot=inline-button]]:relative pointer-coarse:[&_[data-slot=inline-button]]:after:absolute pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-x-1.5 pointer-coarse:[&_[data-slot=inline-button]]:after:-inset-y-3.5">
          {hiddenRows > 0 && !collapsed ? (
            <InlineButton
              tone="muted"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setRowLimit(QUEUE_COLLAPSED_ROWS)}
            >
              {gt`Show fewer`}
            </InlineButton>
          ) : null}
          {collapsible ? (
            <InlineButton
              tone="muted"
              aria-expanded={!collapsed}
              aria-controls={queueListId}
              // Keep the composer focused; keyboard activation still works.
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => setRowLimit(hiddenRows > 0 ? nextRowLimit : QUEUE_COLLAPSED_ROWS)}
            >
              {hiddenRows === 0
                ? gt`Show fewer`
                : !collapsed
                  ? gt`Show ${{ count: Math.min(QUEUE_STEP_ROWS, hiddenRows) }} more`
                  : items.length > QUEUE_STEP_ROWS
                    ? gt`Show ${{ shown: QUEUE_STEP_ROWS }} of ${{ count: items.length }} queued`
                    : gt`${plural(
                        { count: items.length },
                        {
                          one: part`Show all ${{ count: items.length }} queued`,
                          other: part`Show all ${{ count: items.length }} queued`,
                        },
                      )}`}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  "size-3.5 transition-transform duration-150 motion-reduce:transition-none",
                  hiddenRows === 0 && "rotate-180",
                )}
              />
            </InlineButton>
          ) : null}
          {offersSendAll ? (
            <SharedTooltipTrigger
              render={
                <span
                  className="flex shrink-0"
                  {...guardPress(items.map(({ key }) => key).join("\n"))}
                />
              }
              label={
                props.editingRunId === null
                  ? gt`Send all waiting messages in their order`
                  : gt`Save or cancel the edit first`
              }
            >
              <InlineButton
                tone="muted"
                disabled={busy || props.editingRunId !== null}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => void sendAll(queued.map(({ run }) => run.id))}
              >
                <ArrowUpIcon aria-hidden className="size-3.5" />
                {sending === null
                  ? gt`Send all`
                  : gt`Sent ${{ done: sending.size - stillSending }} of ${{ total: sending.size }}`}
              </InlineButton>
            </SharedTooltipTrigger>
          ) : null}
          {supportsDelivery && queued.length > 0 ? (
            <DirectDeliverySwitch
              threadRef={threadRef}
              checked={projection?.thread.directDelivery !== false}
              takesNextTurnOnly={workflow?.takesNextTurnOnly === true}
              disabled={!props.canOperateThread}
            />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

type QueuedRunMessage = NonNullable<ThreadQueueProjection["messages"][number]>;

function QueuedMessageText({ text }: { readonly text: string }) {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { citation, start, end } of collectAssistantCitations(text)) {
    parts.push(
      text.slice(cursor, start),
      <AssistantCitationChip key={start} citation={citation} />,
    );
    cursor = end;
  }
  parts.push(text.slice(cursor));
  const prose = parts.filter((part) => typeof part === "string").join(" ");
  return (
    <p className="whitespace-pre-wrap wrap-anywhere" dir={markdownProseDirection(prose)}>
      {parts}
    </p>
  );
}

/** A queued turn wears its sent form's attribution; only the dashed edge and controls differ. */
function QueuedMessage(props: {
  readonly environmentId: EnvironmentId;
  readonly message: QueuedRunMessage | undefined;
  readonly previewText: string;
  readonly attachments: ReadonlyArray<ContractChatAttachment>;
  readonly pendingImages: ReadonlyArray<ChatImageAttachment>;
  readonly isEditing: boolean;
  readonly timestampFormat: TimestampFormat;
  readonly onOpenThread: (threadId: ThreadId, environmentId?: EnvironmentId) => void;
  readonly children: ReactNode;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const images = props.attachments.filter(isImageAttachment);
  const imageUrls = useAssetUrls(
    props.environmentId,
    images.map(({ id }) => ({ _tag: "attachment" as const, attachmentId: id })),
  );
  const thumbnails = [
    ...props.pendingImages,
    ...images.map<ChatImageAttachment>((image, index) => {
      const previewUrl = imageUrls[index];
      return { ...image, type: "image", ...(previewUrl ? { previewUrl } : {}) };
    }),
  ];
  const presentation = props.message ? resolveUserMessagePresentation(props.message) : null;
  const attribution = presentation?.attribution ?? null;
  const scheduledTaskId = presentation?.scheduledTaskId;
  const senderThreadId = props.message?.senderThreadId;
  // A linked environment's agent sent it from a thread there.
  const senderRef =
    props.message?.linkedSender ??
    (senderThreadId === undefined ? null : scopeThreadRef(props.environmentId, senderThreadId));
  const [expanded, setExpanded] = useState(false);
  const taskTitle = useScheduledTaskTitle(props.environmentId, scheduledTaskId);
  const eventThreadId = props.message ? queuedEventThreadId(props.message) : null;
  const namedThreadTitle = useQuietThreadShellSelector(
    eventThreadId !== null
      ? scopeThreadRef(props.environmentId, eventThreadId)
      : attribution === "agent"
        ? senderRef
        : null,
    selectShellTitle,
  );
  const eventText = props.message
    ? queuedEventText(props.message, namedThreadTitle, messages, EVENT_TITLE_LIMIT)
    : null;
  const bodyText = eventText ?? props.previewText;
  const linkedSenderEnvironment = useEnvironment(
    props.message?.linkedSender?.environmentId ?? null,
  );
  const senderTitle = namedThreadTitle || props.message?.linkedSender?.title.trim();
  const summaryText =
    attribution === "automation" || attribution === "agent"
      ? assistantCitationsToPlainText(props.previewText).trim()
      : "";
  const fold =
    eventText !== null
      ? null
      : attribution === "automation"
        ? {
            icon: CalendarClockIcon,
            label: gt`Automation`,
            fitLabel: true,
            summary: taskTitle ?? summaryText.split(/\r?\n/, 1)[0] ?? "",
          }
        : attribution === "agent"
          ? {
              icon: MessagesSquareIcon,
              label:
                senderTitle ||
                gt({ context: "fallback name of the agent that sent a message" })`Agent`,
              fitLabel: !senderTitle,
              summary: summaryText.split(/\r?\n/).find((line) => line.trim()) ?? "",
            }
          : null;
  const bodyVisible = fold === null || expanded;

  return (
    <>
      {attribution === "t3code" ? (
        <p className="me-1 text-2xs text-muted-foreground/70">
          <T>Sent by Deva Code</T>
        </p>
      ) : null}
      {/* Dashed and unfilled: a turn that has not been sent yet. */}
      <div
        className={cn(
          "flex min-w-0 max-w-[80%] flex-col rounded-2xl border border-dashed text-sm",
          props.isEditing
            ? "border-primary/60 text-foreground"
            : "border-muted-foreground/40 text-muted-foreground",
          fold === null && "px-3 py-2",
          fold !== null && expanded && "w-full",
        )}
      >
        {fold ? (
          <FoldedMessageHeader
            icon={fold.icon}
            label={fold.label}
            fitLabel={fold.fitLabel}
            summary={fold.summary}
            expanded={expanded}
            onToggle={() => setExpanded((value) => !value)}
          />
        ) : null}
        {bodyVisible ? (
          <div
            className={cn(
              "flex flex-col gap-2",
              fold !== null && "max-h-96 overflow-auto px-3 pb-2",
            )}
          >
            {thumbnails.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1">
                {thumbnails.map((thumbnail) => (
                  <button
                    key={thumbnail.id}
                    type="button"
                    aria-label={gt`Preview ${{ name: thumbnail.name }}`}
                    disabled={!thumbnail.previewUrl}
                    className="size-8 overflow-hidden rounded-md border border-border/70 bg-background enabled:cursor-zoom-in"
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={() => {
                      const preview = buildExpandedImagePreview(thumbnails, thumbnail.id);
                      if (preview) props.onImageExpand(preview);
                    }}
                  >
                    {thumbnail.previewUrl ? (
                      <img
                        src={thumbnail.previewUrl}
                        alt={thumbnail.name}
                        className="size-full object-cover"
                      />
                    ) : (
                      <span aria-label={thumbnail.name} className="block size-full bg-muted/60" />
                    )}
                  </button>
                ))}
              </span>
            ) : null}
            {/* In full, like a sent turn: a queued message is read before it is sent. */}
            {bodyText ? <QueuedMessageText text={bodyText} /> : null}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-0.5 pe-1 text-xs text-muted-foreground">
        {props.message ? (
          <span className="me-1 flex items-center gap-2 px-1 opacity-0 transition-opacity duration-200 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/queued:opacity-100">
            {attribution === "agent" &&
            senderRef &&
            // Only an environment this client is connected to can open the sender's thread there.
            (props.message?.linkedSender === undefined || linkedSenderEnvironment !== null) ? (
              <InlineButton
                tone="muted"
                onClick={() => props.onOpenThread(senderRef.threadId, senderRef.environmentId)}
              >
                <T>Open thread</T>
              </InlineButton>
            ) : null}
            {scheduledTaskId ? (
              <InlineButton
                tone="muted"
                render={
                  <Link
                    to="/settings/scheduled-tasks"
                    search={{ environmentId: props.environmentId, taskId: scheduledTaskId }}
                  />
                }
              >
                <T>Open automation</T>
              </InlineButton>
            ) : null}
            <TimelineRowTimestamp
              createdAt={DateTime.formatIso(props.message.createdAt)}
              timestampFormat={props.timestampFormat}
              alwaysVisible
            />
          </span>
        ) : null}
        {props.children}
      </div>
    </>
  );
}
