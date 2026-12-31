import { scopeThreadRef, scopedThreadKey } from "@deva/client-runtime/environment";
import {
  commsReplyText,
  markThreadCommsSeen,
  threadCommsReadState,
  formatCommsBadgeCount,
  partitionThreadCommsTurnItems,
  parseCommsBodySections,
  readableCommsTitle,
  type ThreadCommsChildResultSection,
  type ThreadCommsEntry,
  type ThreadCommsTrailingSummary,
  type ThreadCommsWorkStep,
  type ThreadCommsPartitionResult,
} from "@deva/client-runtime/thread-comms";
import { MessageId, type ScopedThreadRef, type ThreadId, type TurnItemId } from "@deva/contracts";
import { formatDuration } from "@deva/shared/orchestrationTimingCopy";
import { parseThreadLinkHref, type ThreadLink } from "@deva/shared/threadLinks";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { part, plural, Plural, T, useGT, useMessages, Var } from "gt-react-native";
import { type ComponentRef, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, View, type ColorValue } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Sheet } from "../../components/ui/Sheet";
import { SheetScrollView } from "../../components/ui/SheetScrollView";
import { cn } from "../../lib/cn";
import { useOpenPullRequest } from "../../native/useOpenPullRequest";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  resolveThreadLink,
  useLiveThreadLinkLabels,
  useQuietThreadShellSelector,
} from "../../state/entities";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { environmentSession } from "../../state/session";
import { environmentThreadDetails } from "../../state/threads";
import { useThreadHistory, useTimelineVisibleTurnItems } from "../../state/use-thread-detail";
import { AgentLinkContext, AgentText, type OpenAgentLink } from "./AgentText";
import { useMessageTimeFormatter } from "./useMessageTimeFormatter";
import { useWorkflowOpening } from "./thread-workflow-opening";
import { useOpenLinkedThread, useOpenLinkedThreadRead } from "./useOpenLinkedThread";
import { useOpenThreadLink } from "./useOpenThreadLink";
import { ThreadStatusLine, type ThreadStatusLineModel } from "./thread-context-divider";

type Filter = "all" | ThreadCommsEntry["kind"];
const selectTitle = (shell: { title: string } | null) => readableCommsTitle(shell?.title);

export function useWorkflowOpeningMessageId(detailRef: ScopedThreadRef | null) {
  const opening = useWorkflowOpening(detailRef);
  return opening ? MessageId.make(opening.messageId) : null;
}

export function buildCommsActivityStatusLine(
  detailRef: ScopedThreadRef,
  afterConversation: ThreadCommsTrailingSummary | null,
  formatTime: (iso: string) => string,
  gt: ReturnType<typeof useGT>,
  onOpenComms: () => void,
): ThreadStatusLineModel | null {
  if (afterConversation === null) return null;
  const handleOpenComms = () => {
    markThreadCommsSeen(scopedThreadKey(detailRef), afterConversation.latestMessageId);
    onOpenComms();
  };
  const time = formatTime(afterConversation.latestAt);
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
    afterConversation.latestStatus === "failed"
      ? "exclamationmark.circle"
      : afterConversation.supersedesConversationError &&
          afterConversation.latestStatus === "completed"
        ? "checkmark.circle"
        : "bubble.left.and.bubble.right";
  const openLabel = gt`Open Comms`;
  return {
    key: "comms-activity",
    icon,
    label,
    onOpen: handleOpenComms,
    action: {
      label: openLabel,
      accessibilityLabel: openLabel,
      disabled: false,
      onPress: handleOpenComms,
    },
  };
}

export function ThreadCommsActivityStatusLine({
  detailRef,
  iconColor,
  onOpenComms,
}: {
  readonly detailRef: ScopedThreadRef;
  readonly iconColor: ColorValue;
  readonly onOpenComms: () => void;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const items = useTimelineVisibleTurnItems(detailRef);
  const { hasMoreHistory } = useThreadHistory(detailRef);
  const workflowOpeningMessageId = useWorkflowOpeningMessageId(detailRef);
  const { afterConversation } = partitionThreadCommsTurnItems(items, {
    hasMoreHistory,
    currentThreadId: detailRef.threadId,
    workflowOpeningMessageId,
  });
  const line = buildCommsActivityStatusLine(
    detailRef,
    afterConversation,
    formatTime,
    gt,
    onOpenComms,
  );
  if (line === null) return null;
  return (
    <View className="px-4">
      <ThreadStatusLine line={line} iconColor={iconColor} />
    </View>
  );
}

export function ThreadCommsPill({
  detailRef,
  open: controlledOpen,
  onOpenChange,
}: {
  readonly detailRef: ScopedThreadRef;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const gt = useGT();
  const formatTime = useMessageTimeFormatter();
  const items = useTimelineVisibleTurnItems(detailRef);
  const { hasMoreHistory } = useThreadHistory(detailRef);
  const workflowOpeningMessageId = useWorkflowOpeningMessageId(detailRef);
  const { counts, commsEntries, hasLatestError, afterConversation } = partitionThreadCommsTurnItems(
    items,
    {
      hasMoreHistory,
      currentThreadId: detailRef.threadId,
      workflowOpeningMessageId,
    },
  );
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (next) readState.markSeen();
    if (onOpenChange) onOpenChange(next);
    else setUncontrolledOpen(next);
  };
  const latest = commsEntries.at(-1)?.messageId ?? null;
  const readState = threadCommsReadState(scopedThreadKey(detailRef), items.length > 0, latest);
  const seen = useSyncExternalStore(readState.subscribe, readState.getSnapshot);
  if (!counts.total) return null;
  const recencyText =
    afterConversation !== null && !hasLatestError
      ? afterConversation.latestStatus === "running"
        ? gt`Active`
        : formatTime(afterConversation.latestAt)
      : null;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={
          hasLatestError
            ? gt`Comms, total ${{ total: counts.total }}, errors ${{ errors: counts.errors }}`
            : undefined
        }
        hitSlop={6}
        className="mx-4 my-1 flex-row items-center gap-1.5 self-start rounded-full bg-subtle px-3 py-2 active:opacity-70"
        onPress={() => setOpen(true)}
      >
        <SymbolView
          name="bubble.left.and.bubble.right"
          size={14}
          tintColorClassName="accent-foreground"
        />
        <Text className="text-xs font-medium text-foreground">
          <T>Comms</T>
        </Text>
        <Text className="text-xs tabular-nums text-foreground-muted">
          {formatCommsBadgeCount(counts.total)}
        </Text>
        {recencyText ? (
          <Text className="text-xs text-foreground-muted">· {recencyText}</Text>
        ) : null}
        {hasLatestError ? (
          <View className="size-1.5 rounded-full bg-danger" />
        ) : (seen !== undefined && latest !== seen) || counts.running > 0 ? (
          <View className="size-1.5 rounded-full bg-primary" />
        ) : null}
      </Pressable>
      {open ? (
        <ThreadCommsSheet
          detailRef={detailRef}
          counts={counts}
          entries={commsEntries}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function ThreadCommsSheet({
  detailRef,
  counts,
  entries,
  close,
}: {
  detailRef: ScopedThreadRef;
  counts: ThreadCommsPartitionResult["counts"];
  entries: readonly ThreadCommsEntry[];
  close: () => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState<Filter>("all");
  const scrollRef = useRef<ComponentRef<typeof SheetScrollView> | null>(null);
  const scrolledToLatestRef = useRef(false);
  const formatTime = useMessageTimeFormatter();
  const openThread = useOpenLinkedThread();
  const openLinked = useOpenLinkedThreadRead();
  const openThreadLink = useOpenThreadLink(detailRef.environmentId);
  const openPullRequest = useOpenPullRequest();
  function openLocal(threadId: ThreadId) {
    close();
    openThread(scopeThreadRef(detailRef.environmentId, threadId));
  }
  function openChildLink(link: ThreadLink) {
    const target =
      resolveThreadLink((atom) => appAtomRegistry.get(atom), link, detailRef.environmentId) ??
      scopeThreadRef(link.environmentId ?? detailRef.environmentId, link.threadId);
    close();
    openThreadLink(target);
  }
  const openAgentLink: OpenAgentLink = (url) => {
    const connection = appAtomRegistry.get(
      environmentSession.preparedConnectionValueAtom(detailRef.environmentId),
    );
    const link = parseThreadLinkHref(
      url,
      Option.isSome(connection) ? [connection.value.httpBaseUrl] : [],
    );
    if (link) {
      openChildLink(link);
      return;
    }
    void openPullRequest(url);
  };
  return (
    <Sheet title={gt`Comms`} onClose={close}>
      <AgentLinkContext value={openAgentLink}>
        <SheetScrollView
          ref={scrollRef}
          className="flex-1"
          contentContainerClassName="px-4 pt-3"
          onContentSizeChange={() => {
            if (scrolledToLatestRef.current) return;
            scrolledToLatestRef.current = true;
            if (typeof scrollRef.current?.scrollToEnd === "function") {
              scrollRef.current.scrollToEnd({ animated: false });
            }
          }}
        >
          <View className="flex-row rounded-xl bg-subtle p-1">
            {(["all", "peer", "system"] as const).map((kind) => (
              <Pressable
                key={kind}
                accessibilityRole="tab"
                accessibilityState={{ selected: kind === filter }}
                className={cn("flex-1 items-center rounded-lg py-2", filter === kind && "bg-card")}
                onPress={() => setFilter(kind)}
              >
                <Text className="text-sm font-medium text-foreground">
                  {kind === "all" ? <T>All</T> : kind === "peer" ? <T>Peers</T> : <T>System</T>}
                </Text>
              </Pressable>
            ))}
          </View>
          <Text className="py-3 text-xs text-foreground-muted">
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
          </Text>
          {filter !== "all" && !counts[filter] ? (
            <Text className="py-4 text-center text-sm text-foreground-muted">
              <T>No messages in this filter.</T>
            </Text>
          ) : null}
          {entries.map((entry) =>
            filter === "all" || filter === entry.kind ? (
              <CommsRow
                key={entry.messageId}
                entry={entry}
                detailRef={detailRef}
                time={formatTime(entry.createdAt)}
                openLocal={openLocal}
                openChildLink={openChildLink}
                openChild={(step) => {
                  if (step.remoteChild) {
                    close();
                    openLinked(
                      step.remoteChild,
                      { viaEnvironmentId: detailRef.environmentId, label: step.remoteChild.label },
                      step.remoteChild.title ?? step.label,
                      { source: detailRef },
                    );
                  } else if (step.childThreadId) openLocal(step.childThreadId);
                }}
                openSender={(title) => {
                  if (entry.linkedSender) {
                    close();
                    openLinked(
                      entry.linkedSender,
                      { viaEnvironmentId: detailRef.environmentId, label: title },
                      title,
                      { source: detailRef },
                    );
                  } else if (entry.senderThreadId) openLocal(entry.senderThreadId);
                }}
              />
            ) : null,
          )}
          <Text className="py-3 text-xs text-foreground-muted">
            <T>Only human messages and replies to you appear in the main chat.</T>
          </Text>
        </SheetScrollView>
      </AgentLinkContext>
    </Sheet>
  );
}

function CommsRow({
  entry,
  detailRef,
  time,
  openLocal,
  openChildLink,
  openSender,
  openChild,
}: {
  entry: ThreadCommsEntry;
  detailRef: ScopedThreadRef;
  time: string;
  openLocal: (id: ThreadId) => void;
  openChildLink: (link: ThreadLink) => void;
  openSender: (title: string) => void;
  openChild: (step: ThreadCommsWorkStep) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const { senderThreadId, linkedSender } = entry;
  const shellTitle = useQuietThreadShellSelector(
    linkedSender ??
      (senderThreadId ? scopeThreadRef(detailRef.environmentId, senderThreadId) : null),
    selectTitle,
  );
  const peer = entry.kind === "peer";
  const title =
    shellTitle ??
    readableCommsTitle(linkedSender?.title) ??
    entry.senderTitle ??
    (peer || senderThreadId ? gt`Child thread` : "Deva Code");
  const summary = entry.summaryNeedsTitle ? `${title} ${entry.summary}` : entry.summary;
  const hasReply = entry.internalReplyStreaming || entry.internalReplyText !== null;
  const showSenderButton = Boolean(linkedSender || (senderThreadId && !entry.senderLinkedInText));
  return (
    <View className="border-t border-border">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="flex-row items-start gap-2 py-3 active:opacity-70"
      >
        <SymbolView
          name={peer ? "bubble.left.and.bubble.right" : "waveform"}
          size={15}
          tintColorClassName="accent-foreground-muted"
        />
        <View className="flex-1 gap-1">
          <View className="flex-row items-center gap-2">
            <Text numberOfLines={1} className="flex-1 text-sm font-semibold text-foreground">
              {title}
            </Text>
            <Text className="text-xs text-foreground-muted">{time}</Text>
          </View>
          <Text numberOfLines={1} className="text-sm text-foreground">
            {summary}
          </Text>
          <View className="flex-row gap-2">
            <Text className="text-xs text-foreground-muted">
              {peer ? <T>Peer</T> : <T>System</T>}
            </Text>
            {entry.isRunning || hasReply || entry.errorText ? (
              <Text className="text-xs text-foreground-muted">
                {entry.errorText ? (
                  <T>Error</T>
                ) : entry.isRunning ? (
                  <T>Running</T>
                ) : (
                  <T>Internal reply</T>
                )}
              </Text>
            ) : null}
          </View>
        </View>
        <SymbolView
          name={expanded ? "chevron.up" : "chevron.down"}
          size={12}
          tintColorClassName="accent-foreground-muted"
        />
      </Pressable>
      {expanded ? (
        <View className="gap-2 pb-3 pl-6">
          {entry.hasChildResults ? (
            <CommsBody entry={entry} detailRef={detailRef} openChildLink={openChildLink} />
          ) : (
            <Text selectable className="text-sm text-foreground">
              {entry.text}
            </Text>
          )}
          {showSenderButton ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => openSender(title)}
              className="py-2"
            >
              <Text className="text-sm font-semibold text-foreground">
                <T>Open thread</T>
              </Text>
            </Pressable>
          ) : null}
          {entry.mentionedThreadIds.map((id, index) => (
            <MentionLink
              key={id}
              threadRef={scopeThreadRef(detailRef.environmentId, id)}
              index={index + (showSenderButton ? 2 : 1)}
              openLocal={openLocal}
            />
          ))}
          {entry.workCount > 0 ? (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: workOpen }}
                onPress={() => setWorkOpen(!workOpen)}
                className="flex-row items-center gap-2 py-2"
              >
                <SymbolView
                  name={workOpen ? "chevron.up" : "chevron.down"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text className="text-sm font-semibold text-foreground">
                  <T>
                    <Var>{entry.workCount}</Var>{" "}
                    <Plural n={entry.workCount} one="work item">
                      work items
                    </Plural>
                  </T>
                  {entry.durationMs !== null ? <> · {formatDuration(entry.durationMs, m)}</> : null}
                </Text>
              </Pressable>
              {workOpen
                ? entry.workSteps.map((step) => (
                    <WorkStep key={step.id} step={step} openChild={openChild} />
                  ))
                : null}
            </View>
          ) : null}
          {entry.errorText ? (
            <Text selectable className="text-sm text-danger-foreground">
              {entry.errorText}
            </Text>
          ) : null}
          {hasReply ? (
            <View>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: replyOpen }}
                onPress={() => setReplyOpen(!replyOpen)}
                className="flex-row items-center gap-2 py-2"
              >
                <SymbolView
                  name={replyOpen ? "chevron.up" : "chevron.down"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
                <Text className="text-sm font-semibold text-foreground">
                  <T>Internal reply</T>
                </Text>
              </Pressable>
              {replyOpen ? (
                <Text selectable className="text-sm text-foreground">
                  {entry.internalReplyStreaming && entry.internalReplyItemId ? (
                    <LiveReply
                      detailRef={detailRef}
                      itemId={entry.internalReplyItemId}
                      entry={entry}
                    />
                  ) : (
                    entry.internalReplyText
                  )}
                </Text>
              ) : null}
            </View>
          ) : !entry.isRunning && !entry.isSteer && !entry.errorText ? (
            <Text className="text-xs text-foreground-muted">
              <T>Silent turn (no reply)</T>
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function WorkStep({
  step,
  openChild,
}: {
  step: ThreadCommsWorkStep;
  openChild: (step: ThreadCommsWorkStep) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const label = (
    <Text className="flex-1 text-sm text-foreground">
      <Text
        className={step.status === "failed" ? "text-danger-foreground" : "text-foreground-muted"}
      >
        {step.status === "failed" ? (
          <T>Failed</T>
        ) : step.status === "running" ? (
          <T>Running</T>
        ) : (
          <T>Completed</T>
        )}
      </Text>
      {" · "}
      {step.label}
    </Text>
  );
  return (
    <View className="border-l border-border pl-3">
      {step.detail ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => setExpanded(!expanded)}
          className="flex-row items-center gap-2 py-2"
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={11}
            tintColorClassName="accent-foreground-muted"
          />
          {label}
        </Pressable>
      ) : (
        <View className="flex-row py-2">{label}</View>
      )}
      {expanded && step.detail ? (
        <Text selectable className="rounded-lg bg-subtle p-2 font-mono text-xs text-foreground">
          {step.detail}
        </Text>
      ) : null}
      {step.childThreadId ? (
        <Pressable accessibilityRole="button" onPress={() => openChild(step)} className="py-2">
          <Text className="text-sm font-semibold text-foreground">
            <T>Open thread</T>
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function MentionLink({
  threadRef,
  index,
  openLocal,
}: {
  threadRef: ScopedThreadRef;
  index: number;
  openLocal: (id: ThreadId) => void;
}) {
  const title = useQuietThreadShellSelector(threadRef, selectTitle);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => openLocal(threadRef.threadId)}
      className="py-2"
    >
      <Text className="text-sm font-semibold text-foreground">
        <T>
          Open thread <Var>{title ?? index}</Var>
        </T>
      </Text>
    </Pressable>
  );
}

function CommsBody({
  entry,
  detailRef,
  openChildLink,
}: {
  entry: ThreadCommsEntry;
  detailRef: ScopedThreadRef;
  openChildLink: (link: ThreadLink) => void;
}) {
  const linkedEnvironments = useLinkedEnvironments(detailRef.environmentId);
  const sections = parseCommsBodySections(entry.text, entry.isBatchEvent);
  return (
    <View className="gap-3">
      {sections.map((section) =>
        section.kind === "child_result" ? (
          <CommsChildResultView
            key={section.key}
            section={section}
            detailRef={detailRef}
            linkedEnvironments={linkedEnvironments}
            openChildLink={openChildLink}
          />
        ) : (
          <Text key={section.key} selectable className="text-sm text-foreground">
            {section.text}
          </Text>
        ),
      )}
    </View>
  );
}

function CommsChildResultView({
  section,
  detailRef,
  linkedEnvironments,
  openChildLink,
}: {
  section: ThreadCommsChildResultSection;
  detailRef: ScopedThreadRef;
  linkedEnvironments: ReadonlyMap<ScopedThreadRef["environmentId"], string>;
  openChildLink: (link: ThreadLink) => void;
}) {
  const gt = useGT();
  const targetRef = scopeThreadRef(
    section.link.environmentId ?? detailRef.environmentId,
    section.link.threadId,
  );
  const liveTitle = useQuietThreadShellSelector(targetRef, selectTitle);
  const label = liveTitle ?? section.title ?? gt`Child thread`;
  const liveAnswer = useLiveThreadLinkLabels(
    section.answer ?? "",
    detailRef.environmentId,
    linkedEnvironments,
  );
  return (
    <View className="gap-1.5">
      <View className="flex-row flex-wrap items-baseline gap-x-1">
        <Pressable
          accessibilityRole="link"
          onPress={() => openChildLink(section.link)}
          className="active:opacity-70"
        >
          <Text className="text-sm font-semibold text-primary underline">{label}</Text>
        </Pressable>
        <Text selectable className="text-sm text-foreground">
          {section.status}
        </Text>
      </View>
      {section.reasons ? (
        <Text selectable className="text-xs text-foreground-muted">
          {section.reasons}
        </Text>
      ) : null}
      {section.answer ? (
        <AgentText look="body" threadLinks value={liveAnswer} thread={detailRef} />
      ) : null}
    </View>
  );
}

function LiveReply({
  detailRef,
  itemId,
  entry,
}: {
  detailRef: ScopedThreadRef;
  itemId: TurnItemId;
  entry: ThreadCommsEntry;
}) {
  const live = useAtomValue(environmentThreadDetails.assistantMessageTextAtom(detailRef, itemId));
  return commsReplyText(entry, live);
}
