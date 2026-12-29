import { QUEUE_ACTION_BUSY_LABELS } from "@deva/client-runtime/state/queue-item-command";
import { hasAgentMarkdown } from "@deva/shared/agentMarkdown";
import type {
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouItem,
  CoordinatorSteerDelivery,
  CoordinatorSteerStatus,
  ScopedThreadRef,
} from "@deva/contracts";
import { useGT, useMessages } from "gt-react-native";
import { Fragment, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { Pressable, ScrollView, type ScrollViewInstance, View } from "react-native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { PillAction } from "../../components/ui/PillAction";
import { cn } from "../../lib/cn";
import { QueueCommandSign } from "../queues/QueueCommandSign";
import { useSpokenOnce } from "../queues/useQueueItemCommand";
import { VisualArtifactPreview } from "../queues/VisualArtifactPreview";
import { AgentText, agentTextLabel, type AgentTextSource } from "./AgentText";
import { customAnswer, toggleOption } from "./threadQuestions";
import { useThreadQuestions } from "./useThreadQuestions";

export function answerDeliveryLabel(
  gt: ReturnType<typeof useGT>,
  status: CoordinatorSteerStatus,
  delivery: CoordinatorSteerDelivery | null,
) {
  if (status === "failed") return gt`Answers saved. Delivery failed.`;
  if (status === "pending") return gt`Answers saved. Delivery pending.`;
  if (status !== "sent") return gt`Answers saved without delivery.`;
  if (delivery === "steered") return gt`Answers sent. Agent kept working.`;
  if (delivery === "queued") return gt`Answers queued.`;
  if (delivery === "started" || delivery === "restarted") return gt`Answers sent. Agent resumed.`;
  return gt`Answers sent.`;
}

function OtherAnswer(props: {
  editable: boolean;
  value: string;
  onChange: (text: string) => void;
  onFocusChange: (focused: boolean) => void;
}) {
  const gt = useGT();
  const focused = useRef(false);
  const setFocused = (next: boolean) => {
    focused.current = next;
    props.onFocusChange(next);
  };
  const release = useEffectEvent(() => {
    if (focused.current) setFocused(false);
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- An unmounted native input does not report blur to the keyboard owner.
  useEffect(() => () => release(), []);
  return (
    <AppTextInput
      accessibilityLabel={gt`Other`}
      placeholder={gt`Other`}
      value={props.value}
      editable={props.editable}
      className="min-h-[44px] rounded-xl px-3 py-2"
      onChangeText={props.onChange}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    />
  );
}

function QuestionBody({
  children,
  visual,
  pageKey,
  scrolls,
  maxHeight,
  onInputFocusChange,
  editable,
  value,
  onChange,
}: {
  children: ReactNode;
  /** Stays mounted while the user steps through the questions of one card. */
  visual: ReactNode;
  pageKey: string;
  /** A nested scroll view would hide the input from the list that keeps it above the keyboard. */
  scrolls: boolean;
  maxHeight: number | undefined;
  onInputFocusChange: (focused: boolean) => void;
  editable: boolean;
  value: string | undefined;
  onChange: (text: string) => void;
}) {
  const scroll = useRef<ScrollViewInstance>(null);
  const focused = useRef(false);
  const revealInput = () => {
    if (focused.current) scroll.current?.scrollToEnd({ animated: false });
  };
  const showStart = useEffectEvent((_page: string) => {
    if (!visual) scroll.current?.scrollTo({ y: 0, animated: false });
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- moves the native scroll view to the start of the next question
  useEffect(() => showStart(pageKey), [pageKey]);
  const content = (
    <>
      {visual}
      <Fragment key={pageKey}>
        {children}
        {value !== undefined ? (
          <OtherAnswer
            value={value}
            editable={editable}
            onChange={onChange}
            onFocusChange={(next) => {
              focused.current = next;
              onInputFocusChange(next);
              revealInput();
            }}
          />
        ) : null}
      </Fragment>
    </>
  );
  if (!scrolls) return <View className="gap-2 py-2">{content}</View>;
  return (
    <ScrollView
      ref={scroll}
      className="min-h-0 shrink"
      style={{ maxHeight }}
      contentContainerClassName="gap-2 py-2"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      onLayout={revealInput}
      // A visual can arrive above the field while the user types in it.
      onContentSizeChange={revealInput}
    >
      {content}
    </ScrollView>
  );
}

export function SheetSummary({
  summary,
  thread,
  surface,
}: {
  summary: string;
  thread: AgentTextSource;
  surface: "--color-card-alt" | "--color-grouped-card";
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const renderToggle = (open: boolean, onPress: () => void) => (
    <View className="flex-row">
      <PillAction label={open ? gt`Show less` : gt`Show more`} expanded={open} onPress={onPress} />
    </View>
  );
  if (hasAgentMarkdown(summary)) {
    return (
      <AgentText
        look="summary"
        value={summary}
        thread={thread}
        fold={{ lines: 3, surface, renderToggle }}
      />
    );
  }
  // A native line count arrives after layout. Avoid moving the options after the first paint.
  const long = summary.length > 90 || summary.split("\n", 4).length > 3;
  return (
    <>
      <Text
        textRole="footnote"
        className="text-foreground-secondary"
        numberOfLines={long && !expanded ? 3 : undefined}
      >
        {summary}
      </Text>
      {long ? renderToggle(expanded, () => setExpanded(!expanded)) : null}
    </>
  );
}

export function ThreadQuestionsCard(
  props: ScopedThreadRef & {
    sheetSummary?: string;
    requestId?: CoordinatorNeedsYouId;
    /** The one item to show, from a list that already holds it. Replaces `requestId`. */
    item?: CoordinatorNeedsYouItem;
    offline?: boolean;
    /** Takes the delivery receipt, for a list that drops the card once its item is answered. */
    onAnswered?: (item: CoordinatorNeedsYouItem) => void;
    /** Takes a result that no receipt says, for the same reason. */
    onClosed?: (message: string, tone?: "danger") => void;
    working?: boolean;
    compact?: boolean;
    /** Omit it inside a scrolling list. There the list scrolls the whole card. */
    maxHeight?: number;
    onInputFocusChange: (focused: boolean) => void;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const [collapsed, setCollapsed] = useState(false);
  const {
    page,
    index,
    count,
    go,
    change,
    submit,
    notice,
    sign,
    signOnPage,
    receipt,
    editable,
    offline,
    canSend,
    canDismiss,
    canRetry,
  } = useThreadQuestions(props);
  const summary = page ? page.item.summary : props.sheetSummary;
  const thread = {
    environmentId: props.environmentId,
    threadId: page?.item.threadId ?? props.threadId,
    ...(page && { projectId: page.item.projectId }),
  };
  const sheetSummary =
    props.sheetSummary !== undefined && summary ? (
      <SheetSummary summary={summary} thread={thread} surface="--color-card-alt" />
    ) : null;
  const receiptText = receipt
    ? answerDeliveryLabel(gt, receipt.steerStatus, receipt.steerDelivery)
    : null;
  useSpokenOnce(receipt?.at ?? null, receiptText);
  if (!page && !receipt && !notice && !sign) return sheetSummary;
  const progress = gt`${{ current: index + 1 }} of ${{ count }}`;
  const feedback = (
    <>
      {receipt ? (
        <View className="min-h-[44px] flex-row items-center gap-2">
          <Text textRole="footnote" className="flex-1">
            {receiptText}
            {offline && !page && receipt.steerStatus === "failed"
              ? " · " + gt`Not connected`
              : null}
          </Text>
          {receipt.steerStatus === "failed" ? (
            <PillAction
              label={gt`Retry`}
              busyLabel={m(QUEUE_ACTION_BUSY_LABELS.retry)}
              busy={sign?.action === "retry" && sign.busy}
              disabled={!canRetry}
              onPress={() => void submit("retry")}
            />
          ) : null}
        </View>
      ) : null}
      {notice ? (
        <Text
          accessibilityRole="alert"
          textRole="footnote"
          className={cn("pt-1 pb-3", notice.tone === "danger" && "text-danger-foreground")}
        >
          {notice.text}
        </Text>
      ) : null}
    </>
  );
  const pageOpen = page !== undefined && !collapsed;
  const lastPage = index + 1 >= count;
  // The tapped button shows the command itself, when it is on screen.
  const buttonShowsSign =
    sign?.action === "retry"
      ? receipt?.steerStatus === "failed"
      : pageOpen && (sign?.action === "send" ? lastPage : signOnPage);
  // With the controls back, cap the questions alone so the warning and buttons fit together.
  const pinSign = pageOpen && sign && !sign.locked;
  // Above a short keyboard viewport the warning needs the header's space and a single action row.
  const compact = pinSign && props.compact;
  const maxFontSizeMultiplier = compact ? 1.2 : undefined;
  const commandSign = sign ? (
    <QueueCommandSign
      sign={sign}
      showBusy={!buttonShowsSign}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
    />
  ) : null;
  // A delivery receipt and an earlier answer can share the card. Allow one more action row.
  const maxHeight =
    props.maxHeight !== undefined && !page && receipt && notice
      ? props.maxHeight + 44
      : props.maxHeight;
  const result = (
    <>
      {feedback}
      {commandSign}
    </>
  );
  return (
    <View
      className="mx-3 mb-1 overflow-hidden rounded-[20px] border border-border bg-card-alt px-3"
      style={{ maxHeight: (sheetSummary && !pageOpen) || pinSign ? undefined : maxHeight }}
    >
      {!pageOpen ? sheetSummary : null}
      {!pageOpen && (receipt || notice || sign) ? (
        maxHeight !== undefined && !sheetSummary ? (
          <ScrollView
            className="min-h-0 shrink"
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            {result}
          </ScrollView>
        ) : (
          result
        )
      ) : null}
      {page && !compact ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !collapsed }}
          onPress={() => setCollapsed(!collapsed)}
          className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-70"
        >
          <Text textRole="footnote" className="font-t3-semibold">{gt`Questions`}</Text>
          <Text className="rounded-md bg-subtle-strong px-1.5 py-0.5 text-xs tabular-nums">
            {progress}
          </Text>
          <Text numberOfLines={1} className="flex-1 text-right text-xs text-foreground-secondary">
            {offline
              ? gt`Not connected`
              : props.working === undefined
                ? null
                : props.working
                  ? gt`Agent still working`
                  : gt`Agent idle`}
          </Text>
          <SymbolView
            name={collapsed ? "chevron.up" : "chevron.down"}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
      ) : null}
      {page && !collapsed ? (
        <>
          <QuestionBody
            key={page.item.id}
            pageKey={page.key}
            visual={
              page.item.visualArtifact ? (
                <VisualArtifactPreview
                  environmentId={props.environmentId}
                  threadId={page.item.threadId}
                  artifact={page.item.visualArtifact}
                />
              ) : null
            }
            scrolls={props.maxHeight !== undefined}
            maxHeight={
              compact ? 76 : pinSign && maxHeight !== undefined ? maxHeight / 2 : undefined
            }
            onInputFocusChange={props.onInputFocusChange}
            editable={editable}
            value={
              page.question.allowCustomAnswer === false ? undefined : (page.answer.customText ?? "")
            }
            onChange={(text) => change(customAnswer(page.question, page.answer, text))}
          >
            {feedback}
            <View className="flex-row flex-wrap items-center gap-1.5">
              <AgentText look="prompt" value={page.question.prompt} thread={thread} />
              {page.question.multiSelect ? (
                <Text
                  textRole="footnote"
                  className="text-foreground-secondary"
                >{gt`Choose any`}</Text>
              ) : null}
              {page.updated ? (
                <Text textRole="footnote" className="text-primary-text">{gt`Updated`}</Text>
              ) : null}
            </View>
            {props.sheetSummary !== undefined ? (
              summary !== page.question.prompt ? (
                sheetSummary
              ) : null
            ) : page.item.summary && page.item.summary !== page.question.prompt ? (
              <AgentText look="summary" value={page.item.summary} thread={thread} />
            ) : null}
            <View className="flex-row flex-wrap gap-1.5">
              {page.question.options.map((option) => {
                const selected = page.answer.optionIds.includes(option.id);
                return (
                  <Pressable
                    key={option.id}
                    accessibilityRole={page.question.multiSelect ? "checkbox" : "radio"}
                    accessibilityState={{ checked: selected, disabled: !editable }}
                    accessibilityLabel={agentTextLabel([
                      option.label,
                      option.recommended ? gt`Recommended` : null,
                      option.description,
                    ])}
                    disabled={!editable}
                    onPress={() => change(toggleOption(page.question, page.answer, option.id))}
                    className={cn(
                      "min-h-[44px] min-w-[44px] max-w-full flex-row items-center gap-1.5 rounded-xl border px-2 py-1 active:opacity-70",
                      selected ? "border-primary-text bg-primary/15" : "border-border bg-input",
                    )}
                  >
                    <View
                      className={cn(
                        "size-4 items-center justify-center border",
                        page.question.multiSelect ? "rounded" : "rounded-full",
                        selected ? "border-primary bg-primary" : "border-foreground-muted",
                      )}
                    >
                      {selected ? (
                        <SymbolView
                          name="checkmark"
                          size={12}
                          tintColorClassName="accent-primary-foreground"
                        />
                      ) : null}
                    </View>
                    <View className="shrink">
                      <Text
                        textRole="footnote"
                        className={
                          option.tone === "danger" ? "text-danger-foreground" : "font-t3-medium"
                        }
                      >
                        {option.label}
                      </Text>
                      {option.recommended ? (
                        <Text className="text-xs text-primary-text">{gt`Recommended`}</Text>
                      ) : null}
                      {option.description ? (
                        <AgentText look="description" value={option.description} thread={thread} />
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </QuestionBody>
          {commandSign}
          <View className="flex-row flex-wrap items-center justify-between gap-1.5 pb-2">
            <PillAction
              label={gt`Dismiss`}
              maxFontSizeMultiplier={maxFontSizeMultiplier}
              busyLabel={m(QUEUE_ACTION_BUSY_LABELS.dismiss)}
              busy={signOnPage && sign?.action === "dismiss" && sign.busy}
              disabled={!canDismiss}
              onPress={() => void submit("dismiss")}
            />
            {index > 0 ? <PillAction label={gt`Back`} onPress={() => go(index - 1)} /> : null}
            {index + 1 < count ? (
              <PillAction primary label={gt`Next`} onPress={() => go(index + 1)} />
            ) : (
              <PillAction
                primary
                label={gt`Send answers`}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
                busyLabel={m(QUEUE_ACTION_BUSY_LABELS.send)}
                busy={sign?.action === "send" && sign.busy}
                disabled={!canSend}
                onPress={() => void submit("send")}
              />
            )}
          </View>
        </>
      ) : null}
    </View>
  );
}
