import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@deva/client-runtime/errors";
import { messageAllowsMerge } from "@deva/client-runtime/state/thread-governance";
import { useAtomValue } from "@effect/atom-react";
import {
  makeQueuedRunsAtom,
  queuedRunEditBlockedReason,
} from "@deva/client-runtime/queued-run-edit";
import { queuedEventText, queuedEventThreadId } from "@deva/client-runtime/queued-event-text";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@deva/client-runtime/state/runtime";
import {
  queuedRunMoves,
  type QueuedThreadRun,
  type ThreadQueueWorkflowState,
} from "@deva/client-runtime/state/thread-workflows";
import {
  resolveUserMessagePresentation,
  withoutVoiceReferences,
} from "@deva/client-runtime/user-message";
import {
  AuthOrchestrationOperateScope,
  type ChatAttachment,
  type EnvironmentId,
  type RunId,
  type ThreadId,
} from "@deva/contracts";
import { LegendList, type OnViewableItemsChangedInfo } from "@legendapp/list/react-native";
import { Atom } from "effect/reactivity";
import { Image } from "expo-image";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Pressable,
  View,
  useWindowDimensions,
  type Insets,
  type LayoutChangeEvent,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import ReanimatedSwipeable, {
  type SwipeableMethods,
} from "react-native-gesture-handler/ReanimatedSwipeable";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useAssetUrl } from "../../state/assets";
import { armAgentAwarenessLiveActivityForLocalWork } from "../agent-awareness/remoteRegistration";
import { DirectDeliveryCard, SendAllButton, useQueueDelivery } from "./ThreadQueueHeader";
import { useMissingWorkspace } from "./useThreadWorkspace";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { assetImageSource } from "../../lib/assetImageSource";
import { appAtomRegistry } from "../../state/atom-registry";
import { beginQueuedRunEdit, useQueuedRunEdit } from "../../state/queued-run-edit";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL,
  buildCancelQueuedRunCommand,
  createQueueTouchGuard,
  resolveThreadQueueRowControls,
  visibleRowsMoved,
  type QueueTouchGuard,
} from "./threadQueueControlPresentation";

const REMOVE_ACTION_WIDTH = 76;
const THUMBNAIL_LIMIT = 3;
const QUEUE_ROW_ESTIMATED_HEIGHT = 68;
// Large text needs many lines, and the end of the sentence tells what happened. So the title has a
// limit, and the lines have none.
const EVENT_TITLE_LIMIT = 40;
const VIEWABILITY_CONFIG = { viewAreaCoveragePercentThreshold: 0 };
const EMPTY_QUEUED_COUNT_ATOM = Atom.make(0).pipe(
  Atom.withLabel("mobile-thread-queue-count:empty"),
);

type QueueTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type QueueAction = "steer" | "edit" | "moveUp" | "moveDown" | "remove";

const queuedRunId = (entry: QueuedThreadRun) => entry.run.id;

function useThreadQueueWorkflow(target: QueueTarget) {
  return useAtomValue(environmentThreadDetails.queueWorkflowAtom(target));
}

export function useThreadQueuedCount(target: QueueTarget | null) {
  return useAtomValue(
    target === null ? EMPTY_QUEUED_COUNT_ATOM : environmentThreadDetails.queuedCountAtom(target),
  );
}

type QueuedRunMessage = NonNullable<
  NonNullable<ReturnType<typeof useThreadQueueWorkflow>>["queuedRuns"][number]["message"]
>;

/** Who sent a queued message, as its sent form shows it in the thread. */
function QueuedRunSender(props: {
  readonly environmentId: EnvironmentId;
  readonly message: QueuedRunMessage;
}) {
  const gt = useGT();
  const { attribution, scheduledTaskId } = resolveUserMessagePresentation(props.message);
  const senderThreadId = attribution === "agent" ? props.message.senderThreadId : undefined;
  // A linked environment's agent sent it from a thread there.
  const linkedSender = attribution === "agent" ? props.message.linkedSender : undefined;
  const senderShell = useQuietThreadShell(
    linkedSender ?? (senderThreadId ? scopeThreadRef(props.environmentId, senderThreadId) : null),
  );
  const tasks = useEnvironmentQuery(
    scheduledTaskId
      ? serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} })
      : null,
  );
  // The server writes some messages without an attribution, so only this field names the person.
  const fromPerson = attribution === null && props.message.createdBy === "user";
  const sender =
    attribution === "automation"
      ? (tasks.data?.tasks.find((task) => task.id === scheduledTaskId)?.title ?? gt`Automation`)
      : attribution === "agent"
        ? senderShell?.title.trim() || linkedSender?.title.trim() || gt`Agent`
        : fromPerson
          ? gt({ context: "sender of a queued message" })`You`
          : "Deva Code";
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "font-t3-medium text-2xs",
        fromPerson ? "text-primary-text" : "text-foreground-muted",
      )}
    >
      {sender}
    </Text>
  );
}

export function ThreadQueueSheet({ route }: StaticScreenProps<QueueTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const workflow = useThreadQueueWorkflow(target);
  const threadShell = useQuietThreadShell(target);
  const workspaceMissing = useMissingWorkspace(threadShell) !== null;
  const threadKey = scopedThreadKey(target.environmentId, target.threadId);
  const editing = useQueuedRunEdit(threadKey);
  const pendingRequests = useAtomValue(environmentThreadDetails.pendingRequestsAtom(target));
  const editBlockedReason = queuedRunEditBlockedReason(
    {
      openQuestionCount: pendingRequests?.userInputs.length ?? 0,
    },
    m,
  );
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun, "promote queued message");
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, "remove queued message");
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun, "reorder queued message");
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue, "resume queue");
  const resumeHeldQueue = useAtomCommand(threadEnvironment.resumeThreadQueue, {
    label: "resume queue",
    reportFailure: false,
  });
  const [resuming, setResuming] = useState(false);
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const [previewFile, setPreviewFile] = useState<FilePreviewSource | null>(null);
  const busyRef = useRef(false);
  const movedRunId = useRef<RunId | null>(null);
  const visibleRunIds = useRef<ReadonlyArray<RunId>>([]);
  const [touch] = useState(createQueueTouchGuard);
  const queuedRuns = workflow?.queuedRuns ?? [];
  const { fontScale } = useWindowDimensions();
  const canOperate = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const movesFor = (index: number) => (canOperate ? queuedRunMoves(queuedRuns, index, m) : []);

  const hadQueuedRuns = useRef(queuedRuns.length > 0);
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- pops the navigator once the server-side queue empties after it had runs
  useEffect(() => {
    if (queuedRuns.length > 0) {
      hadQueuedRuns.current = true;
      return;
    }
    if (hadQueuedRuns.current) navigation.goBack();
  }, [navigation, queuedRuns.length]);

  const delivery = useQueueDelivery({
    target,
    runIds: queuedRuns.map(queuedRunId),
    editing: editing !== null,
    canOperate,
    workspaceMissing,
  });
  const { sending } = delivery;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- Starts the imperative tap-guard timer when rows move under the finger.
  useLayoutEffect(() => {
    if (visibleRowsMoved(visibleRunIds.current, queuedRuns.map(queuedRunId))) touch.rowsMoved();
  }, [touch, queuedRuns]);
  const headerHeight = useRef<number | null>(null);
  const onHeaderLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    const { height } = nativeEvent.layout;
    if (headerHeight.current !== null && headerHeight.current !== height) touch.rowsMoved();
    headerHeight.current = height;
  };

  const act = async (runId: RunId, action: QueueAction) => {
    if (busyRef.current || sending) return;
    const index = queuedRuns.findIndex(({ run }) => run.id === runId);
    if (index < 0) return;
    if (action === "edit") {
      if (editBlockedReason !== null) return;
      const entry = queuedRuns[index]!;
      void Haptics.selectionAsync();
      beginQueuedRunEdit(
        threadKey,
        {
          runId,
          messageId: entry.messageId,
          originalText: entry.text,
          modelSelection: entry.message?.followsThreadSelection
            ? (appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(target))?.projection
                .thread.modelSelection ?? entry.run.modelSelection)
            : entry.run.modelSelection,
          followsThreadSelection: entry.message?.followsThreadSelection === true,
          existingAttachments: entry.attachments,
          ...(entry.context ? { context: entry.context } : {}),
          allowsMerge: messageAllowsMerge(entry.message),
        },
        makeQueuedRunsAtom({
          threadId: target.threadId,
          snapshot: threadEnvironment.snapshotAtom(target.environmentId),
          detailStatus: environmentThreadDetails.statusAtom(target),
          runs: Atom.make(
            (get) => get(environmentThreadDetails.quietThreadAtom(target))?.projection.runs ?? null,
          ),
        }),
      );
      navigation.goBack();
      return;
    }
    const beforeRunId = movesFor(index).find(({ id }) => id === action)?.beforeRunId;
    if (action !== "steer" && action !== "remove" && beforeRunId === undefined) return;
    if (action === "steer" && workspaceMissing) return;
    busyRef.current = true;
    setBusyRunId(runId);
    movedRunId.current = beforeRunId === undefined ? null : runId;
    void Haptics.selectionAsync();
    const result =
      beforeRunId !== undefined
        ? await reorder({
            ...target,
            input: { threadId: target.threadId, runId, beforeRunId },
          })
        : action === "remove"
          ? await cancel(buildCancelQueuedRunCommand({ ...target, runId }))
          : workflow?.canSendNow
            ? await resume({ ...target, input: { threadId: target.threadId, runId } })
            : workflow?.activeRun && workflow.canPromoteToSteer
              ? await promote({
                  ...target,
                  input: {
                    threadId: target.threadId,
                    queuedRunId: runId,
                    targetRunId: workflow.activeRun.id,
                  },
                })
              : null;
    busyRef.current = false;
    setBusyRunId(null);
    if (action !== "remove" && result?._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        beforeRunId !== undefined
          ? m(msg("Could not save the queued message"))
          : m(msg("Could not send queued message")),
        errorDisplayMessage(error, m) ?? m(msg("Try again.")),
      );
    }
  };

  const queue: QueueRowContext = {
    environmentId: target.environmentId,
    workflow,
    workspaceMissing,
    canOperate,
    // While the server sends, a move or a removal would make the progress wrong.
    busy: busyRunId !== null || sending,
    resuming,
    editBlockedReason,
    editingRunId: editing?.runId ?? null,
    touch,
    onAction: (runId, action) => void act(runId, action),
    onPreview: setPreviewFile,
  };

  // Large text leaves no room for the title and the button in one line.
  const sendAllInList = fontScale >= 1.5;
  const sendAllButton =
    delivery.available && queuedRuns.length > 0 ? (
      <SendAllButton
        sending={sending}
        disabled={!delivery.canSendAll || resuming || busyRunId !== null}
        fullWidth={sendAllInList}
        onPress={() => {
          void Haptics.selectionAsync();
          void delivery.sendAll();
        }}
      />
    ) : null;

  const header = (
    // Each change of its height moves the rows below it.
    <View onLayout={onHeaderLayout}>
      {sendAllInList && sendAllButton ? <View className="px-5 pt-2">{sendAllButton}</View> : null}
      {delivery.available ? (
        <DirectDeliveryCard
          target={target}
          workflow={workflow}
          disabled={delivery.offReason !== null || workflow === null}
          statusLine={delivery.statusLine}
        />
      ) : null}
      {workflow?.isHeld && queuedRuns.length > 0 ? (
        <View className="gap-2 px-5 py-3">
          <Text className="text-sm text-foreground-muted">
            <T>Queue paused</T>
          </Text>
          <Button
            label={gt`Resume queue`}
            disabled={workspaceMissing || resuming || busyRunId !== null || sending}
            onPress={async () => {
              if (workspaceMissing || busyRef.current) return;
              busyRef.current = true;
              setResuming(true);
              const result = await resumeHeldQueue({
                ...target,
                input: { threadId: target.threadId },
              });
              busyRef.current = false;
              setResuming(false);
              // A usage limit holds the queue until the composer's Resume thread continues the run.
              if (result._tag === "Failure") {
                if (!isAtomCommandInterrupted(result)) {
                  const error = squashAtomCommandFailure(result);
                  Dialog.alert(
                    gt`Could not resume queue`,
                    errorDisplayMessage(error, m) ?? gt`Try again.`,
                  );
                }
                return;
              }
              armAgentAwarenessLiveActivityForLocalWork({
                environmentId: target.environmentId,
                threadTitle: threadShell?.title ?? "",
                projectTitle:
                  appAtomRegistry.get(environmentServerConfigsAtom).get(target.environmentId)
                    // oxlint-disable-next-line deva/no-untranslated-copy -- product name
                    ?.environment.label ?? "Deva Code",
              });
            }}
          />
        </View>
      ) : null}
      {editBlockedReason !== null && queuedRuns.length > 0 ? (
        <Text className="px-5 py-3 text-sm text-foreground-muted">{editBlockedReason}</Text>
      ) : null}
    </View>
  );

  const content = (
    <LegendList
      renderScrollComponent={NativeScrollView}
      nestedScrollEnabled
      className="flex-1"
      data={queuedRuns}
      extraData={queue}
      keyExtractor={queuedRunId}
      estimatedItemSize={QUEUE_ROW_ESTIMATED_HEIGHT}
      // A reused row would keep the finger and the open swipe of the message that left.
      recycleItems={false}
      maintainVisibleContentPosition={{
        data: true,
        size: true,
        // The list stays where it is when the person moves a row. It does not follow that row.
        shouldRestorePosition: (entry) => entry.run.id !== movedRunId.current,
      }}
      viewabilityConfig={VIEWABILITY_CONFIG}
      onViewableItemsChanged={({ viewableItems }: OnViewableItemsChangedInfo<QueuedThreadRun>) => {
        const ids = viewableItems.map(({ item }) => item.run.id);
        // The list reports the new rows before the layout effect compares them with the old ones.
        queueMicrotask(() => {
          visibleRunIds.current = ids;
        });
      }}
      // UIKit must inset content beneath the floating translucent iOS header.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <Text className="px-5 pt-6 text-center text-sm text-foreground-muted">
          <T>No messages waiting in this queue.</T>
        </Text>
      }
      renderItem={({ item, index }) => <QueueRow entry={item} index={index} queue={queue} />}
    />
  );

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <View collapsable={false} className="flex-1 bg-sheet">
        <SheetHeader
          title={
            queuedRuns.length === 0
              ? gt({ context: "title of the queued messages sheet" })`Queued`
              : gt`Queued (${{ count: String(queuedRuns.length) }})`
          }
          onClose={() => navigation.goBack()}
          trailing={
            sendAllInList || !sendAllButton ? undefined : (
              <View className="pr-3">{sendAllButton}</View>
            )
          }
        />
        <ScreenContent>{content}</ScreenContent>
      </View>
      <FilePreviewModal source={previewFile} onRequestClose={() => setPreviewFile(null)} />
    </GestureHandlerRootView>
  );
}

type TouchProps = { readonly onPressIn: () => void; readonly onPressOut: () => void };

interface QueueRowContext {
  readonly environmentId: EnvironmentId;
  readonly workflow: ThreadQueueWorkflowState | null;
  readonly workspaceMissing: boolean;
  readonly canOperate: boolean;
  readonly busy: boolean;
  readonly resuming: boolean;
  readonly editBlockedReason: string | null;
  readonly editingRunId: RunId | null;
  readonly touch: QueueTouchGuard;
  readonly onAction: (runId: RunId, action: QueueAction) => void;
  readonly onPreview: (source: FilePreviewSource) => void;
}

function QueueRow(props: {
  readonly entry: QueuedThreadRun;
  readonly index: number;
  readonly queue: QueueRowContext;
}) {
  const { entry, index, queue } = props;
  const { run, text, attachments, context, message } = entry;
  const { workflow, touch } = queue;
  const theme = useUniwindTheme();
  const gt = useGT();
  const m = useMessages();
  const eventThreadId = message ? queuedEventThreadId(message) : null;
  const eventThread = useQuietThreadShell(
    eventThreadId === null ? null : scopeThreadRef(queue.environmentId, eventThreadId),
  );
  // The moves cover the whole queue, not only the rows on the screen.
  const moves = queue.canOperate ? queuedRunMoves(workflow?.queuedRuns ?? [], index, m) : [];
  const controls = resolveThreadQueueRowControls({
    busy: queue.busy,
    canPromoteToSteer:
      !queue.workspaceMissing &&
      (workflow?.canPromoteToSteer ?? false) &&
      !entry.stopBlocksPromotion &&
      (!entry.startsOwnTurn || workflow?.promoteSkipsCompaction === true),
    canSendNow: !queue.workspaceMissing && workflow?.canSendNow === true,
    editBlocked: queue.editBlockedReason !== null,
    isEditing: queue.editingRunId === run.id,
    text: withoutVoiceReferences(
      message ? resolveUserMessagePresentation(message).text : text,
      context,
      attachments,
    ),
  });
  const eventText = message ? queuedEventText(message, eventThread?.title, m) : null;
  const title =
    eventText ||
    controls.displayText ||
    (attachments.length > 0 ? gt`Attachments` : gt`Queued message`);
  const canSendRow = workflow?.canPromoteToSteer === true || workflow?.canSendNow === true;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- React Native reports no end of a touch on a button that leaves the screen.
  useEffect(
    () => (canSendRow ? () => touch.onEnd(run.id) : undefined),
    [touch, run.id, canSendRow],
  );
  const act = (action: QueueAction) => queue.onAction(run.id, action);
  const touchProps = {
    onPressIn: () => touch.onStart(run.id),
    onPressOut: () => touch.onEnd(run.id),
  };
  const afterTouch = (action: () => void) => () => {
    if (!touch.isBlocked(run.id)) action();
  };
  return (
    <View className="flex-row items-center bg-sheet">
      <QueueRowSwipeable
        enabled={controls.canDismiss}
        // `--color-sheet` lets the red swipe action shine through the row.
        background={theme["--color-sheet-solid"]}
        isMoving={touch.isMoving}
        onRemove={() => act("remove")}
      >
        <View className="mx-5 flex-row items-center border-b border-border">
          <Menu
            accessibilityLabel={gt`Actions for queued message ${{ number: index + 1 }}`}
            shouldOpenOnLongPress
            style={{ flex: 1 }}
            actions={[
              ...(canSendRow
                ? [
                    {
                      id: "steer",
                      title: gt`Send now`,
                      attributes: { disabled: !controls.canSend },
                      image: "arrow.up",
                    },
                  ]
                : []),
              ...moves.map(({ id, title, beforeRunId }) => ({
                id,
                title,
                image: id === "moveUp" ? "chevron.up" : "chevron.down",
                attributes: {
                  disabled: queue.resuming || queue.busy || beforeRunId === undefined,
                },
              })),
              {
                id: "edit",
                title: gt({ context: "verb, menu action" })`Edit`,
                attributes: { disabled: !controls.canEdit },
                image: "pencil",
              },
              {
                id: "remove",
                title: gt({ context: "verb, menu action" })`Remove`,
                attributes: { disabled: !controls.canDismiss, destructive: true },
              },
            ]}
            canOpen={() => !touch.isBlocked(run.id)}
            onPressAction={({ nativeEvent }) => {
              // An open menu moves with its row, so its entries can move under the finger too.
              if (!touch.isMoving()) act(nativeEvent.event as QueueAction);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              accessibilityHint={
                controls.canEdit
                  ? gt`Opens this message in the composer for editing`
                  : (queue.editBlockedReason ?? undefined)
              }
              disabled={!controls.canEdit}
              {...touchProps}
              onPress={afterTouch(() => act("edit"))}
              className="min-h-14 flex-row items-center gap-2.5 py-2.5 active:opacity-70"
            >
              <QueueAttachmentThumbnails
                environmentId={queue.environmentId}
                attachments={attachments}
                touchProps={touchProps}
                onPressPreview={(source) => afterTouch(() => queue.onPreview(source))()}
              />
              <View className="min-w-0 flex-1 gap-0.5">
                {message ? (
                  <QueuedRunSender environmentId={queue.environmentId} message={message} />
                ) : null}
                <Text
                  className={
                    controls.isEditing ? "text-sm text-foreground-muted" : "text-sm text-foreground"
                  }
                  numberOfLines={eventText === null ? 1 : undefined}
                >
                  {(message &&
                    queuedEventText(message, eventThread?.title, m, EVENT_TITLE_LIMIT)) ??
                    title}
                </Text>
              </View>
              {controls.isEditing ? (
                <Text className="shrink-0 text-2xs uppercase tracking-wide text-primary">
                  {gt({
                    context: "status badge on the queued message being edited",
                  })`Editing`}
                </Text>
              ) : null}
            </Pressable>
          </Menu>
          {canSendRow ? (
            // Outside the edit row and full row height, so a near miss never opens the editor.
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Send now, queued message ${{ number: index + 1 }}`}
              disabled={!controls.canSend}
              {...touchProps}
              onPress={afterTouch(() => act("steer"))}
              className="shrink-0 justify-center self-stretch pl-4 active:opacity-70 disabled:opacity-40"
            >
              <View className="min-h-9 flex-row items-center gap-1.5 rounded-full bg-secondary px-4">
                <SymbolView name="arrow.up" size={13} tintColorClassName="accent-primary-text" />
                <Text className="font-t3-medium text-sm text-primary-text">
                  <T>Send now</T>
                </Text>
              </View>
            </Pressable>
          ) : null}
        </View>
      </QueueRowSwipeable>
    </View>
  );
}

function QueueRowSwipeable(props: {
  readonly enabled: boolean;
  readonly background: string;
  readonly isMoving: () => boolean;
  readonly onRemove: () => void;
  readonly children: React.ReactNode;
}) {
  const swipeableRef = useRef<SwipeableMethods | null>(null);
  const touchBlocked = useRef(false);
  const onTouch = () => {
    touchBlocked.current = props.isMoving();
  };
  const gt = useGT();
  const m = useMessages();
  return (
    <ReanimatedSwipeable
      ref={swipeableRef}
      enabled={props.enabled}
      friction={2}
      rightThreshold={40}
      overshootRight={false}
      // Require a clearly sideways swipe to avoid competing with sheet scroll.
      failOffsetY={[-12, 12]}
      containerStyle={{ backgroundColor: props.background, flex: 1 }}
      childrenContainerStyle={{ backgroundColor: props.background }}
      onSwipeableOpenStartDrag={onTouch}
      onSwipeableOpen={(direction) => {
        // oxlint-disable-next-line typescript/no-unsafe-enum-comparison -- SwipeDirection.RIGHT is the string "right" at runtime, and comparing the literal avoids a runtime import of the enum from the library's internal props module
        if (direction !== "right") return;
        swipeableRef.current?.close();
        if (!touchBlocked.current) props.onRemove();
      }}
      renderRightActions={() => (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={m(REMOVE_QUEUED_MESSAGE_ACCESSIBILITY_LABEL)}
          disabled={!props.enabled}
          onPress={() => {
            swipeableRef.current?.close();
            if (!props.isMoving()) props.onRemove();
          }}
          className="items-center justify-center bg-danger active:opacity-70 disabled:opacity-40"
          style={{ width: REMOVE_ACTION_WIDTH }}
        >
          <SymbolView name="trash" size={16} tintColorClassName="accent-danger-foreground" />
          <Text className="pt-1 text-2xs font-t3-medium text-danger-foreground">
            {gt({ context: "verb, menu action" })`Remove`}
          </Text>
        </Pressable>
      )}
    >
      {props.children}
    </ReanimatedSwipeable>
  );
}

function QueueAttachmentThumbnails(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly touchProps: TouchProps;
  readonly onPressPreview: (source: FilePreviewSource) => void;
}) {
  const images = props.attachments.filter((attachment) => attachment.mimeType.startsWith("image/"));
  const gallery = images.map((attachment) => queueImagePreview(props.environmentId, attachment));
  const shown = images.slice(0, THUMBNAIL_LIMIT);
  const overflow = props.attachments.length - shown.length;
  if (props.attachments.length === 0) return null;
  return (
    <View className="shrink-0 flex-row items-center gap-1">
      {shown.map((attachment, index) => (
        <QueueAttachmentThumbnail
          key={attachment.id}
          environmentId={props.environmentId}
          attachment={attachment}
          // 48 dp high. Between two pictures the targets meet and do not overlap.
          hitSlop={{
            top: 12,
            bottom: 12,
            left: index === 0 ? 12 : 2,
            right: index === shown.length - 1 && overflow === 0 ? 12 : 2,
          }}
          touchProps={props.touchProps}
          onPress={() =>
            props.onPressPreview({
              ...queueImagePreview(props.environmentId, attachment),
              gallery,
            })
          }
        />
      ))}
      {overflow > 0 ? (
        <View className="h-6 min-w-6 items-center justify-center rounded bg-subtle px-1">
          <Text className="text-2xs tabular-nums text-foreground-muted">
            {shown.length === 0 ? `${overflow}` : `+${overflow}`}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function queueAttachmentResource(attachment: ChatAttachment) {
  return {
    _tag: "attachment",
    attachmentId: attachment.id,
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    disposition: "inline",
  } as const;
}

function queueImagePreview(environmentId: EnvironmentId, attachment: ChatAttachment) {
  const resource = queueAttachmentResource(attachment);
  return {
    kind: "image",
    environmentId,
    resource,
    name: attachment.name,
    mimeType: attachment.mimeType,
    actionsSource: {
      name: attachment.name,
      mimeType: attachment.mimeType,
      environmentId,
      resource,
    },
  } as const;
}

function QueueAttachmentThumbnail(props: {
  readonly environmentId: EnvironmentId;
  readonly attachment: ChatAttachment;
  readonly hitSlop: Insets;
  readonly touchProps: TouchProps;
  readonly onPress: () => void;
}) {
  const resource = queueAttachmentResource(props.attachment);
  const url = useAssetUrl(props.environmentId, resource);
  const gt = useGT();
  return (
    // Its own press target, so tapping an image previews it instead of editing the message.
    <Pressable
      accessibilityRole="imagebutton"
      accessibilityLabel={gt`Open ${{ name: props.attachment.name }}`}
      hitSlop={props.hitSlop}
      {...props.touchProps}
      onPress={props.onPress}
      className="active:opacity-70"
    >
      {url === null ? (
        <View className="h-6 w-6 rounded bg-subtle" />
      ) : (
        <Image
          source={assetImageSource(props.environmentId, resource, url)}
          cachePolicy="memory-disk"
          contentFit="cover"
          style={{ width: 24, height: 24, borderRadius: 4 }}
          accessibilityIgnoresInvertColors
        />
      )}
    </Pressable>
  );
}
