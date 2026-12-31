import { scopeThreadRef, scopedThreadKey } from "@deva/client-runtime/environment";
import {
  commsReplyText,
  markThreadCommsSeen,
  threadCommsReadState,
  formatCommsBadgeCount,
  partitionThreadCommsTurnItems,
  parseCommsBodySections,
  readableCommsTitle,
  type ThreadCommsEntry,
  type ThreadCommsTrailingSummary,
  type ThreadCommsWorkStep,
} from "@deva/client-runtime/thread-comms";
import type { MessageId, ScopedThreadRef, ThreadId } from "@deva/contracts";
import { formatDuration } from "@deva/shared/orchestrationTimingCopy";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, Plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ActivityIcon,
  ArrowLeftRightIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleAlertIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { openLinkedThreadRead } from "../../lib/sideChatPane";
import {
  useAssistantMessageText,
  useQuietThreadShellSelector,
  useThreadHistory,
  useTimelineVisibleTurnItems,
} from "../../state/entities";
import { formatDayAwareTimestamp, formatRelativeTimeLabel } from "../../timestampFormat";
import { CardText } from "../queues/CardText";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { MarkdownThreadLink } from "./MarkdownThreadLink";
import { ThreadStatusLine } from "./ThreadStatusLine";

interface ThreadProps {
  threadDetailRef: ScopedThreadRef;
  onOpenThread: (id: ThreadId) => void;
}
type Filter = "all" | ThreadCommsEntry["kind"];
const selectTitle = (shell: { title: string } | null) => readableCommsTitle(shell?.title);

function scrollToLatest(list: HTMLDivElement | null) {
  if (list) list.scrollTop = list.scrollHeight;
}

export function ThreadCommsActivityLine({
  threadDetailRef,
  afterConversation,
  onOpenComms,
}: {
  readonly threadDetailRef: ScopedThreadRef;
  readonly afterConversation: ThreadCommsTrailingSummary;
  readonly onOpenComms: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const time = formatRelativeTimeLabel(afterConversation.latestAt, nowMs, messages);
  const succeededCount = afterConversation.succeededCount || afterConversation.count;
  const label =
    afterConversation.latestStatus === "running"
      ? gt`${plural(
          { count: afterConversation.count },
          {
            one: part`Working in Comms · ${{ count: afterConversation.count }} newer update`,
            other: part`Working in Comms · ${{ count: afterConversation.count }} newer updates`,
          },
        )}`
      : afterConversation.latestStatus === "failed"
        ? gt`Latest Comms turn failed · ${{ time }}`
        : afterConversation.supersedesConversationError
          ? gt`${plural(
              { count: succeededCount },
              {
                one: part`Active since then · ${{ count: succeededCount }} Comms turn succeeded · ${{ time }}`,
                other: part`Active since then · ${{ count: succeededCount }} Comms turns succeeded · ${{ time }}`,
              },
            )}`
          : gt`${plural(
              { count: afterConversation.count },
              {
                one: part`${{ count: afterConversation.count }} newer Comms turn · ${{ time }}`,
                other: part`${{ count: afterConversation.count }} newer Comms turns · ${{ time }}`,
              },
            )}`;
  const icon =
    afterConversation.latestStatus === "failed" ? (
      <CircleAlertIcon />
    ) : afterConversation.supersedesConversationError &&
      afterConversation.latestStatus === "completed" ? (
      <CheckCircle2Icon />
    ) : (
      <MessagesSquareIcon />
    );
  return (
    <ThreadStatusLine
      icon={icon}
      label={label}
      clockMinute={nowMinute}
      actionLabel={gt`Open Comms`}
      onAction={() => {
        markThreadCommsSeen(scopedThreadKey(threadDetailRef), afterConversation.latestMessageId);
        onOpenComms();
      }}
    />
  );
}

export function ThreadCommsPopover({
  threadDetailRef,
  workflowOpeningMessageId,
  onOpenThread,
  open: controlledOpen,
  onOpenChange,
}: ThreadProps & {
  workflowOpeningMessageId: MessageId | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const items = useTimelineVisibleTurnItems(threadDetailRef);
  const { hasMoreHistory } = useThreadHistory(threadDetailRef);
  const { counts, commsEntries, hasLatestError } = partitionThreadCommsTurnItems(items, {
    hasMoreHistory,
    currentThreadId: threadDetailRef.threadId,
    workflowOpeningMessageId,
  });
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next);
    else setUncontrolledOpen(next);
  };
  const [filter, setFilter] = useState<Filter>("all");
  const listRef = useRef<HTMLDivElement | null>(null);
  const latest = commsEntries.at(-1)?.messageId ?? null;
  const readState = threadCommsReadState(
    scopedThreadKey(threadDetailRef),
    items.length > 0,
    latest,
  );
  const seen = useSyncExternalStore(readState.subscribe, readState.getSnapshot);
  const unreadCount =
    seen === undefined
      ? 0
      : counts.total - 1 - commsEntries.findLastIndex((entry) => entry.messageId === seen);
  if (!counts.total) return null;
  function showUpdates() {
    readState.markSeen();
    setFilter("all");
    queueMicrotask(() => scrollToLatest(listRef.current));
  }
  return (
    <div className="shrink-0 [-webkit-app-region:no-drag]">
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) showUpdates();
          else setFilter("all");
          setOpen(next);
        }}
      >
        <PopoverTrigger
          render={
            <Button variant={unreadCount > 0 || open ? "outline" : "ghost-muted"} size="xs-pill" />
          }
        >
          <MessagesSquareIcon aria-hidden />
          <span className="@max-md/chat-header:sr-only">
            <T>Comms</T>
          </span>
          <span className="tabular-nums">{formatCommsBadgeCount(counts.total)}</span>
          {hasLatestError ? (
            <>
              <span className="size-1.5 rounded-full bg-destructive" />
              <span className="sr-only">
                <T>
                  <Var>{counts.errors}</Var>{" "}
                  <Plural n={counts.errors} one="error">
                    errors
                  </Plural>
                </T>
              </span>
            </>
          ) : unreadCount > 0 || counts.running > 0 ? (
            <span className="size-1.5 rounded-full bg-info" />
          ) : null}
        </PopoverTrigger>
        <PopoverPopup width="lg" align="end" padding="none" touchBackdrop>
          <div className="flex max-h-[min(70dvh,var(--available-height))] flex-col text-xs">
            <div className="space-y-2 border-b px-3 py-2.5">
              <div className="flex items-center justify-between">
                <PopoverTitle>
                  <T>Comms</T>
                </PopoverTitle>
                <div className="flex gap-1">
                  {(["all", "peer", "system"] as const).map((kind) => (
                    <Button
                      key={kind}
                      size="xs-pill"
                      aria-pressed={filter === kind}
                      variant={filter === kind ? "outline" : "ghost-muted"}
                      onClick={() => setFilter(kind)}
                    >
                      {kind === "all" ? <T>All</T> : kind === "peer" ? <T>Peers</T> : <T>System</T>}
                    </Button>
                  ))}
                </div>
              </div>
              <div className="text-muted-foreground">
                <T>
                  <Var>{counts.peer}</Var>{" "}
                  <Plural n={counts.peer} one="peer">
                    peers
                  </Plural>{" "}
                  · <Var>{counts.system}</Var>{" "}
                  <Plural n={counts.system} one="system event">
                    system events
                  </Plural>{" "}
                  · <Var>{counts.internalReplies}</Var>{" "}
                  <Plural n={counts.internalReplies} one="internal reply">
                    internal replies
                  </Plural>
                </T>
              </div>
              {unreadCount > 0 ? (
                <Button variant="outline" size="xs-pill" onClick={showUpdates}>
                  <T>
                    <Var>{unreadCount}</Var> new · Show updates
                  </T>
                </Button>
              ) : null}
            </div>
            <div
              ref={(list) => {
                listRef.current = list;
                scrollToLatest(list);
              }}
              className="min-h-0 divide-y overflow-y-auto overscroll-contain"
            >
              {filter !== "all" && !counts[filter] ? (
                <p className="p-4 text-center text-muted-foreground">
                  <T>No messages in this filter.</T>
                </p>
              ) : null}
              {open &&
                commsEntries.map((entry) =>
                  filter === "all" || filter === entry.kind ? (
                    <CommsRow
                      key={entry.messageId}
                      entry={entry}
                      threadDetailRef={threadDetailRef}
                      onOpenThread={onOpenThread}
                      close={() => {
                        setFilter("all");
                        setOpen(false);
                      }}
                    />
                  ) : null,
                )}
            </div>
            <p className="border-t px-3 py-2 text-muted-foreground">
              <T>Only human messages and replies to you appear in the main chat.</T>
            </p>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

function CommsRow({
  entry,
  threadDetailRef,
  onOpenThread,
  close,
}: ThreadProps & { entry: ThreadCommsEntry; close: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const m = useMessages();
  const gt = useGT();
  const navigate = useNavigate();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { linkedSender, senderThreadId, mentionedThreadIds } = entry;
  const shellTitle = useQuietThreadShellSelector(
    linkedSender ??
      (senderThreadId ? scopeThreadRef(threadDetailRef.environmentId, senderThreadId) : null),
    selectTitle,
  );
  const peer = entry.kind === "peer";
  const title =
    shellTitle ??
    readableCommsTitle(linkedSender?.title) ??
    entry.senderTitle ??
    (peer || senderThreadId ? gt`Child thread` : "Deva Code");
  const summary = entry.summaryNeedsTitle ? `${title} ${entry.summary}` : entry.summary;
  const Icon = peer ? ArrowLeftRightIcon : ActivityIcon;
  const hasReply = entry.internalReplyStreaming || entry.internalReplyText !== null;
  const showSenderButton = Boolean(linkedSender || (senderThreadId && !entry.senderLinkedInText));
  function openSender() {
    close();
    if (linkedSender) {
      openLinkedThreadRead({
        panelRef: threadDetailRef,
        target: {
          ...linkedSender,
          viaEnvironmentId: threadDetailRef.environmentId,
          label: title,
          title,
        },
        intent: "primary",
        navigate,
      });
    } else if (senderThreadId) onOpenThread(senderThreadId);
  }
  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full items-start gap-2 px-3 py-3 text-left hover:bg-muted/50"
      >
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex items-baseline gap-2">
            <span className="truncate font-medium">{title}</span>
            <span className="ml-auto shrink-0 text-muted-foreground">
              {formatDayAwareTimestamp(entry.createdAt, timestampFormat, undefined, undefined, m)}
            </span>
          </span>
          <span className="block truncate">{summary}</span>
          <span className="flex gap-2 text-muted-foreground">
            {peer ? <T>Peer</T> : <T>System</T>}
            {entry.errorText ? (
              <T>Error</T>
            ) : entry.isRunning ? (
              <T>Running</T>
            ) : hasReply ? (
              <T>Internal reply</T>
            ) : null}
          </span>
        </span>
        <ChevronDownIcon aria-hidden className={expanded ? "size-3.5 rotate-180" : "size-3.5"} />
      </button>
      {expanded ? (
        <div className="space-y-2 px-3 pb-3 pl-9">
          {entry.hasChildResults ? (
            <div className="space-y-3">
              {parseCommsBodySections(entry.text, entry.isBatchEvent).map((section) =>
                section.kind === "child_result" ? (
                  <div key={section.key} className="space-y-1.5">
                    <p className="whitespace-pre-wrap wrap-anywhere">
                      <span
                        onClick={(event) => {
                          if (
                            event.button === 0 &&
                            !event.metaKey &&
                            !event.ctrlKey &&
                            !event.shiftKey &&
                            !event.altKey &&
                            event.target instanceof Element &&
                            event.target.closest("a, button") !== null
                          ) {
                            close();
                          }
                        }}
                      >
                        <MarkdownThreadLink
                          environmentId={threadDetailRef.environmentId}
                          threadRef={threadDetailRef}
                          link={section.link}
                          label={section.title}
                        />
                      </span>{" "}
                      {section.status}
                    </p>
                    {section.reasons ? (
                      <p className="whitespace-pre-wrap text-muted-foreground wrap-anywhere">
                        {section.reasons}
                      </p>
                    ) : null}
                    {section.answer ? (
                      <CardText
                        value={section.answer}
                        className="whitespace-pre-wrap wrap-anywhere"
                        panelThreadRef={threadDetailRef}
                        threadLinks
                        onOpenThreadLink={close}
                      />
                    ) : null}
                  </div>
                ) : (
                  <p key={section.key} className="whitespace-pre-wrap wrap-anywhere">
                    {section.text}
                  </p>
                ),
              )}
            </div>
          ) : (
            <p className="whitespace-pre-wrap wrap-anywhere">{entry.text}</p>
          )}
          {showSenderButton || mentionedThreadIds.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {showSenderButton ? (
                <Button size="xs-pill" variant="outline" onClick={openSender}>
                  <T>Open thread</T>
                </Button>
              ) : null}
              {mentionedThreadIds.map((id, index) => (
                <MentionLink
                  key={id}
                  threadRef={scopeThreadRef(threadDetailRef.environmentId, id)}
                  index={index + (showSenderButton ? 2 : 1)}
                  onClick={() => {
                    close();
                    onOpenThread(id);
                  }}
                />
              ))}
            </div>
          ) : null}
          {entry.workCount > 0 ? (
            <details onToggle={(event) => setWorkOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer font-medium">
                <T>
                  <Var>{entry.workCount}</Var>{" "}
                  <Plural n={entry.workCount} one="work item">
                    work items
                  </Plural>
                </T>
                {entry.durationMs !== null ? <> · {formatDuration(entry.durationMs, m)}</> : null}
              </summary>
              {workOpen ? (
                <ul className="mt-1 space-y-2 border-l pl-2">
                  {entry.workSteps.map((step) => (
                    <li key={step.id}>
                      <WorkStep step={step} />
                      {step.childThreadId ? (
                        <Button
                          size="xs-pill"
                          variant="outline"
                          onClick={() => {
                            close();
                            if (step.remoteChild) {
                              openLinkedThreadRead({
                                panelRef: threadDetailRef,
                                target: {
                                  ...step.remoteChild,
                                  viaEnvironmentId: threadDetailRef.environmentId,
                                  title: step.remoteChild.title ?? step.label,
                                },
                                intent: "primary",
                                navigate,
                              });
                            } else if (step.childThreadId) onOpenThread(step.childThreadId);
                          }}
                        >
                          <T>Open thread</T>
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </details>
          ) : null}
          {entry.errorText ? (
            <p className="text-destructive wrap-anywhere">{entry.errorText}</p>
          ) : null}
          {hasReply ? (
            <InternalReply entry={entry} threadRef={threadDetailRef} />
          ) : !entry.isRunning && !entry.isSteer && !entry.errorText ? (
            <p className="text-muted-foreground">
              <T>Silent turn (no reply)</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function WorkStep({ step }: { step: ThreadCommsWorkStep }) {
  const label = (
    <span className="wrap-anywhere">
      <span className={step.status === "failed" ? "text-destructive" : "text-muted-foreground"}>
        {step.status === "failed" ? (
          <T>Failed</T>
        ) : step.status === "running" ? (
          <T>Running</T>
        ) : (
          <T>Completed</T>
        )}
      </span>
      {" · "}
      {step.label}
    </span>
  );
  return step.detail ? (
    <details>
      <summary className="cursor-pointer">{label}</summary>
      <pre className="mt-1 max-h-64 overflow-auto rounded bg-muted p-2 font-mono whitespace-pre-wrap wrap-anywhere">
        {step.detail}
      </pre>
    </details>
  ) : (
    label
  );
}

function MentionLink({
  threadRef,
  index,
  onClick,
}: {
  threadRef: ScopedThreadRef;
  index: number;
  onClick: () => void;
}) {
  const title = useQuietThreadShellSelector(threadRef, selectTitle);
  return (
    <Button size="xs-pill" variant="outline" onClick={onClick}>
      <T>
        Open thread <Var>{title ?? index}</Var>
      </T>
    </Button>
  );
}

function InternalReply({
  entry,
  threadRef,
}: {
  entry: ThreadCommsEntry;
  threadRef: ScopedThreadRef;
}) {
  const live = useAssistantMessageText(
    entry.internalReplyStreaming ? threadRef : null,
    entry.internalReplyItemId ?? undefined,
  );
  return (
    <details>
      <summary className="cursor-pointer font-medium">
        <T>Internal reply</T>
      </summary>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere">{commsReplyText(entry, live)}</p>
    </details>
  );
}
