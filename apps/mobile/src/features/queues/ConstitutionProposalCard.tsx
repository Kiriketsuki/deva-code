import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  answerConstitutionProposal,
  compareConstitutionProposal,
  constitutionDeliveryAtom,
  constitutionProposalDraft,
  constitutionProposalHeading,
  constitutionProposalResult,
  constitutionProposalVersion,
  constitutionProposalWorkAtom,
  currentConstitutionProposal,
  latestConstitutionProposal,
  PROPOSAL_FOLDED_LINES,
  PROPOSAL_LINE_STEP,
  retryConstitutionDelivery,
  type ConstitutionChange,
  type ConstitutionChangeLine,
  type ConstitutionProposalChoice,
  type ConstitutionProposalItem,
} from "@deva/client-runtime/state/constitution-proposal";
import { isQueueResultStale } from "@deva/client-runtime/state/coordinator-queues";
import {
  createMergeActionTapGuard,
  type MergeActionTapGuard,
} from "@deva/client-runtime/state/merge-approval-card";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import type { EnvironmentId } from "@deva/contracts";
import { RegistryContext, useAtom, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ScrollView,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
} from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import {
  coordinatorQueuesEnvironment,
  queueConnectedSinceAtom,
} from "../../state/coordinatorQueues";
import { useAtomCommand } from "../../state/use-atom-command";
import { useQueueItemsLocked, useSpokenOnce } from "./useQueueItemCommand";

const END_TOLERANCE = 8;
/** Above this text size the buttons need the height of the change, so all of it scrolls. */
const PINNED_MAX_FONT_SCALE = 1.3;

/** Ties one press of one button to the proposal on which it began. */
function usePressOn(version: string) {
  const pressed = useRef<string | null>(null);
  return {
    start: () => {
      pressed.current = version;
    },
    cancel: () => {
      pressed.current = null;
    },
    /** A screen reader presses without a start, and at once, so null counts as this version. */
    endsOnSame: () => {
      const from = pressed.current;
      pressed.current = null;
      return from === null || from === version;
    },
  };
}

function ChangeLine({ line }: { readonly line: ConstitutionChangeLine }) {
  const gt = useGT();
  if (line.kind === "gap") {
    return (
      <Text textRole="footnote" className="px-3 py-1 text-foreground-muted">
        {gt`${{ count: line.count }} lines without a change`}
      </Text>
    );
  }
  const text = line.text || gt`Empty line`;
  const added = line.kind === "added";
  const label = added
    ? gt`Added: ${{ text }}`
    : line.kind === "removed"
      ? gt`Removed: ${{ text }}`
      : gt`Not changed: ${{ text }}`;
  return (
    <View
      accessible
      accessibilityLabel={label}
      className={cn(
        "flex-row gap-1.5 px-3 py-1",
        added && "bg-emerald-500/15",
        line.kind === "removed" && "bg-rose-500/15",
      )}
    >
      <Text
        textRole="footnote"
        className={cn(
          "min-w-3 font-t3-semibold",
          added ? "text-adaptive-emerald-600-400" : "text-adaptive-rose-600-400",
        )}
      >
        {added ? "+" : line.kind === "removed" ? "\u2212" : ""}
      </Text>
      <Text
        textRole="footnote"
        className={cn("min-w-0 flex-1", line.kind === "same" && "text-foreground-secondary")}
      >
        {line.text || " "}
      </Text>
    </View>
  );
}

function ChangeBlock(props: {
  readonly heading: string | null;
  readonly change: ConstitutionChange;
  readonly shown: number;
}) {
  const gt = useGT();
  if (props.shown <= 0) return null;
  return (
    <View className="gap-1.5">
      {props.heading ? (
        <Text accessibilityRole="header" textRole="footnote" className="font-t3-semibold">
          {props.heading}
        </Text>
      ) : null}
      {props.change.whole ? (
        <Text textRole="footnote" className="text-warning-foreground">
          {gt`The two texts are too long to compare. The card shows the whole old text, then the whole new text. They can be nearly the same.`}
        </Text>
      ) : null}
      <View className="overflow-hidden rounded-xl border border-border">
        {props.change.lines.slice(0, props.shown).map((line, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- equal lines repeat, and a change never moves one
          <ChangeLine key={index} line={line} />
        ))}
      </View>
    </View>
  );
}

function ClosedProposal(props: {
  readonly item: ConstitutionProposalItem;
  readonly unsent: string;
  readonly retry: () => void;
  readonly disabled: boolean;
  readonly retrying: boolean;
  readonly error: string | undefined;
  readonly onOpenTarget?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const { chosenOptionId, humanNote, constitutionProposal } = props.item;
  const title = constitutionProposal.targetTitle;
  const copy = constitutionProposalResult(props.item);
  const result = m(copy.result);
  const failed = chosenOptionId === "change" && props.item.steerStatus === "failed";
  const reason = failed && props.retrying ? gt`Sending your words to the helper.` : m(copy.reason);
  useSpokenOnce(`${props.item.id}:closed`, [result, reason].join(". "));
  return (
    <>
      <View
        className={cn(
          "gap-0.5 rounded-xl px-3 py-2",
          chosenOptionId === "apply"
            ? "bg-update"
            : chosenOptionId === "outdated"
              ? "bg-warning"
              : "bg-subtle-strong",
        )}
      >
        <Text
          textRole="footnote"
          className={cn(
            "font-t3-semibold",
            chosenOptionId === "apply" && "text-update-foreground",
            chosenOptionId === "outdated" && "text-warning-foreground",
          )}
        >
          {result}
        </Text>
        <Text textRole="footnote">{reason}</Text>
        {humanNote ? (
          <Text selectable textRole="footnote" className="text-foreground-secondary">
            {humanNote}
          </Text>
        ) : null}
      </View>
      {failed ? (
        <>
          {!props.retrying && (props.error || props.item.steerError) ? (
            <Text accessibilityRole="alert" textRole="footnote" className="text-danger-foreground">
              {props.error || props.item.steerError}
            </Text>
          ) : null}
          <Button
            size="large"
            tone="primary"
            label={gt`Send again`}
            disabled={props.disabled}
            loading={props.retrying}
            onPress={props.retry}
          />
        </>
      ) : null}
      {props.unsent ? (
        <View className="gap-0.5">
          <Text
            textRole="footnote"
            className="font-t3-semibold"
          >{gt`The helper did not get your words:`}</Text>
          <Text selectable textRole="footnote">
            {props.unsent}
          </Text>
        </View>
      ) : null}
      {props.onOpenTarget && !copy.continues ? (
        <Button
          size="large"
          tone="text"
          label={gt`Open ${{ title }}`}
          onPress={props.onOpenTarget}
        />
      ) : null}
    </>
  );
}

export interface ConstitutionProposalCardProps {
  readonly environmentId: EnvironmentId;
  readonly item: ConstitutionProposalItem;
  readonly threadHeader?: ReactNode;
  readonly layoutGuard?: MergeActionTapGuard | undefined;
  /** Set above the composer. Omit it inside a scrolling list. */
  readonly maxHeight?: number;
  readonly onInputFocusChange?: (focused: boolean) => void;
  readonly onOpenTarget?: () => void;
  readonly queues?: typeof coordinatorQueuesEnvironment;
}

/** The proposed Constitution of a helper thread. The same card shows it on every surface. */
export function ConstitutionProposalCard(props: ConstitutionProposalCardProps) {
  // Another card starts with a folded change and its own tap guard.
  return <ProposalCard key={props.item.id} {...props} />;
}

function ProposalCard({
  environmentId,
  item: listed,
  threadHeader,
  layoutGuard,
  maxHeight,
  onInputFocusChange,
  onOpenTarget,
  queues = coordinatorQueuesEnvironment,
}: ConstitutionProposalCardProps) {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const { fontScale } = useWindowDimensions();
  const { threadId } = listed;
  const result = useAtomValue(
    queues.threadSnapshotAtom(environmentId, threadId, { includeResolved: true }),
  );
  const connectedSince = useAtomValue(queueConnectedSinceAtom(environmentId));
  const canAnswer = useAtomValue(queues.answerNeedsYouBatch.permissionAtom(environmentId));
  const canRetry = useAtomValue(queues.retrySteer.permissionAtom(environmentId));
  const retry = useAtomCommand(queues.retrySteer, { reportFailure: false });
  const send = useAtomCommand(queues.answerNeedsYouBatch, { reportFailure: false });
  const follow = useAtomCommand(queues.followThreadQueue, { reportFailure: false });
  const [work, setWork] = useAtom(
    constitutionProposalWorkAtom(scopedThreadKey(environmentId, threadId)),
  );
  const key = queueItemKey(environmentId, { targetKind: "needs_you", id: listed.id });
  const locked = useQueueItemsLocked([key]);
  const delivery = useAtomValue(constitutionDeliveryAtom(key));
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const items = snapshot?.needsYou ?? [];
  const live = items.find((entry) => entry.id === listed.id);
  const item = latestConstitutionProposal(listed, live, work.closed, delivery.item);
  const open = item.status === "open";
  const offline = isQueueResultStale(result, connectedSince);
  const { draft, canSend } = constitutionProposalDraft(item, work, items);
  // An older list card cannot be last until the snapshot includes the card of the draft.
  const ownsDraft = work.wordsCard === item.id;
  const isLast =
    !open &&
    items.some((entry) => entry.id === work.wordsCard) &&
    currentConstitutionProposal(items, threadId)?.id === item.id;

  const [asked, setAsked] = useState(() => ({ item, ...compareConstitutionProposal(item) }));
  const { version, prompt: promptChange, doc: docChange } = asked;
  const newer = open && version !== constitutionProposalVersion(item);
  const proposal = asked.item.constitutionProposal;
  const promptLines = promptChange?.lines.length ?? 0;
  const total = promptLines + (docChange?.lines.length ?? 0);

  const [opened, setOpened] = useState({ version, lines: PROPOSAL_FOLDED_LINES });
  const shown = Math.min(total, opened.version === version ? opened.lines : PROPOSAL_FOLDED_LINES);
  const left = total - shown;

  const [guard] = useState(() => createMergeActionTapGuard());
  const layoutRef = useRef<{ readonly height: number; readonly y: number } | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  /**
   * Where the scroll view is, and the last lines that it measured. `fresh`: the person began this
   * version at its start, or scrolled it with a new touch. Only then its end counts as read.
   */
  const placeRef = useRef({
    y: 0,
    view: 0,
    dragging: false,
    fresh: true,
    lines: { key: "", version: "", height: 0 },
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- starts the imperative timer of the tap guard and shows the start of a newer proposal
  useLayoutEffect(() => {
    guard.syncKeys(version);
    placeRef.current = { ...placeRef.current, view: 0, fresh: placeRef.current.y <= END_TOLERANCE };
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [guard, version]);
  // The buttons stay under the scrolling change, so the end of the change can be out of sight.
  const pinned =
    maxHeight !== undefined && !newer && !work.editing && fontScale <= PINNED_MAX_FONT_SCALE;
  const linesKey = `${version}:${shown}`;
  const [fit, setFit] = useState<string | null>(null);
  const [endSeen, setEndSeen] = useState<string | null>(null);
  /** Also runs for a new height: a short last step of lines can end where the person is already. */
  const moveTo = (change: Partial<typeof placeRef.current>) => {
    const place = { ...placeRef.current, ...change };
    placeRef.current = place;
    const { y, view, fresh, lines } = place;
    if (change.view !== undefined || change.lines !== undefined) {
      setFit(view > 0 && lines.height <= view ? lines.key : null);
    }
    const end = view > 0 && y + view >= lines.height - END_TOLERANCE;
    // At the start, `fit` decides, because it follows each later height.
    if (pinned && fresh && y > END_TOLERANCE && lines.key === linesKey && end) setEndSeen(linesKey);
  };
  const scrolled = (
    { nativeEvent: { contentOffset, contentSize } }: NativeSyntheticEvent<NativeScrollEvent>,
    touch?: "begin" | "end",
  ) => {
    const { y } = contentOffset;
    const { dragging, fresh, lines } = placeRef.current;
    const current =
      lines.key === linesKey && Math.abs(contentSize.height - lines.height) <= END_TOLERANCE;
    moveTo({
      y,
      dragging: touch ? touch === "begin" : dragging,
      fresh:
        (touch === "begin" && current) ||
        (y <= END_TOLERANCE && !dragging) ||
        // Before the first height of a version, an event still belongs to the older one.
        (fresh && lines.version === version),
    });
  };
  const unread = left > 0 || (pinned && fit !== linesKey && endSeen !== linesKey);
  const focused = useRef(false);

  const { command } = work;
  const running = command?.phase === "running" && locked;
  const status = !open
    ? null
    : command?.phase === "checking"
      ? gt`Connection lost. This card checks the result with the server.`
      : offline
        ? gt`Not connected`
        : command?.phase === "unconfirmed"
          ? gt`The server did not save your last tap yet. You can tap again.`
          : null;
  const refusal = open && work.refusal?.card === version ? work.refusal.text : null;
  const newerText = gt`The helper sent a newer proposal.`;
  useSpokenOnce(newer ? version : null, newerText);
  useSpokenOnce(status === null ? null : `${version}:${command?.phase ?? "offline"}`, status);
  useSpokenOnce(refusal === null ? null : version, refusal);

  const unavailable = offline || locked || snapshot === null;
  const off = !canAnswer || unavailable || newer || !open;
  const retryDelivery = () => {
    if (!canRetry || unavailable) return;
    void retryConstitutionDelivery(registry, {
      environmentId,
      item,
      retry: (input) => retry({ environmentId, input }),
      follow: (until) => follow({ environmentId, threadId, until }),
      formatError: (error) => errorDisplayMessage(error, m) ?? gt`Please try again.`,
    });
  };
  const decide = (choice: ConstitutionProposalChoice) => {
    // A press that began earlier gets here also when its button is off now.
    if (off || (choice === "change" && !canSend)) return;
    if (choice === "apply") {
      // A layout event can precede the render that disables the button.
      const { view, lines } = placeRef.current;
      const fitsNow = view > 0 && lines.key === linesKey && lines.height <= view;
      if (unread || (pinned && endSeen !== linesKey && !fitsNow)) return;
    }
    void answerConstitutionProposal(registry, {
      environmentId,
      item: asked.item,
      choice,
      send: (input) => send({ environmentId, input }),
      follow: (until) => follow({ environmentId, threadId, until }),
      formatError: (error) => errorDisplayMessage(error, m) ?? gt`Could not save your decision.`,
    });
  };
  const applyPress = usePressOn(version);
  const discardPress = usePressOn(version);
  const sendPress = usePressOn(version);
  const guarded = (choice: ConstitutionProposalChoice, press: ReturnType<typeof usePressOn>) => ({
    onPressIn: () => {
      press.start();
      guard.beginPress(undefined, layoutGuard?.isBlocked());
    },
    onPressCancel: () => {
      press.cancel();
      guard.cancelPress();
    },
    onPress: () => {
      const settled = guard.allowPressAction(undefined, layoutGuard?.isBlocked());
      if (press.endsOnSame() && settled) decide(choice);
    },
  });
  const revealEditor = () => {
    if (!focused.current) return;
    // The card scrolls here, not the person.
    placeRef.current = { ...placeRef.current, fresh: false };
    scrollRef.current?.scrollToEnd({ animated: false });
  };
  const setFocused = (next: boolean) => {
    focused.current = next;
    onInputFocusChange?.(next);
    revealEditor();
  };

  const title = proposal.targetTitle;
  const both = promptChange !== null && docChange !== null;
  const heading = m(constitutionProposalHeading(open ? asked.item : item));
  const step = Math.min(left, PROPOSAL_LINE_STEP);
  const body = (
    <>
      {promptChange ? (
        <ChangeBlock
          heading={both ? gt`Role prompt` : null}
          change={promptChange}
          shown={Math.min(shown, promptLines)}
        />
      ) : null}
      {docChange ? (
        <ChangeBlock
          heading={both ? gt`Rules for this thread` : null}
          change={docChange}
          shown={shown - promptLines}
        />
      ) : null}
      {left > 0 ? (
        <Button
          size="large"
          tone="secondary"
          fullWidth
          label={
            left > step
              ? gt`Show ${{ step }} more of ${{ left }} lines`
              : gt`Show the other ${plural({ left }, { one: part`${{ left }} line`, other: part`${{ left }} lines` })}`
          }
          onPress={() => setOpened({ version, lines: shown + step })}
        />
      ) : null}
    </>
  );
  const editor = (
    <View className="gap-2">
      <AppTextInput
        accessibilityLabel={gt`What must the helper change?`}
        placeholder={gt`What must the helper change?`}
        multiline
        textAlignVertical="top"
        className="min-h-20"
        editable={!locked}
        value={draft}
        onChangeText={(words) => setWork((latest) => ({ ...latest, words, wordsCard: item.id }))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Button
          size="large"
          tone="primary"
          label={gt`Send to the helper`}
          loading={running && command.choice === "change"}
          disabled={off || !canSend}
          {...guarded("change", sendPress)}
        />
        <Button
          size="large"
          tone="text"
          label={gt`Cancel`}
          disabled={locked}
          onPress={() => {
            setFocused(false);
            setWork((latest) => ({ ...latest, editing: false }));
          }}
        />
      </View>
    </View>
  );
  const actions = (
    <View className="gap-2">
      {refusal ? (
        <Text accessibilityRole="alert" textRole="footnote" className="text-danger-foreground">
          {refusal}
        </Text>
      ) : null}
      {status ? (
        <Text textRole="footnote" className="font-t3-medium">
          {status}
        </Text>
      ) : null}
      {!canAnswer ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`This connection is read-only. You cannot decide this proposal here.`}
        </Text>
      ) : null}
      {work.editing ? (
        editor
      ) : (
        <>
          {unread && !newer ? (
            <Text textRole="footnote" className="text-foreground-secondary">
              {gt`Read to the last line. Then you can apply it.`}
            </Text>
          ) : null}
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Button
              size="large"
              tone="primary"
              label={gt`Apply`}
              accessibilityLabel={gt`Apply the new text to ${{ title }}`}
              loading={running && command.choice === "apply"}
              disabled={off || unread}
              {...guarded("apply", applyPress)}
            />
            <Button
              size="large"
              tone="text"
              label={gt`Change it`}
              disabled={newer || !canAnswer || locked}
              onPress={() => {
                if (!newer && canAnswer && !locked)
                  setWork((latest) => ({ ...latest, editing: true }));
              }}
            />
            <Button
              size="large"
              tone="danger"
              label={gt`Discard`}
              loading={running && command.choice === "discard"}
              disabled={off}
              {...guarded("discard", discardPress)}
            />
          </View>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Nothing changes until you tap Apply. Then the helper thread closes by itself.`}
          </Text>
        </>
      )}
    </View>
  );
  const closed = (
    <ClosedProposal
      item={item}
      unsent={ownsDraft || isLast ? draft.trim() : ""}
      retry={retryDelivery}
      disabled={!canRetry || unavailable}
      retrying={locked && command?.choice !== "change"}
      error={delivery.error}
      onOpenTarget={onOpenTarget}
    />
  );
  return (
    <View
      className={cn(
        "gap-2 rounded-[20px] border border-border bg-card px-3 py-3",
        maxHeight === undefined ? "mb-3" : "mx-3 mb-1",
      )}
      style={maxHeight !== undefined ? { maxHeight } : undefined}
      onLayout={({ nativeEvent: { layout } }) => {
        const before = layoutRef.current;
        layoutRef.current = { height: layout.height, y: layout.y };
        // The buttons moved under the finger.
        if (
          before &&
          (Math.abs(before.height - layout.height) > 1 || Math.abs(before.y - layout.y) > 1)
        ) {
          guard.bump();
          layoutGuard?.bump();
        }
      }}
    >
      {threadHeader ?? null}
      <Text accessibilityRole="header" className="font-t3-semibold">
        {heading}
      </Text>
      {newer ? (
        <View className="gap-1 rounded-xl border border-warning-border bg-warning px-3 py-2">
          <Text textRole="footnote" className="font-t3-medium text-warning-foreground">
            {newerText}
          </Text>
          <Button
            size="large"
            tone="secondary"
            label={gt`Show the newer proposal`}
            onPress={() => {
              setFocused(false);
              setAsked({ item, ...compareConstitutionProposal(item) });
            }}
          />
        </View>
      ) : null}
      {!open ? (
        maxHeight === undefined ? (
          closed
        ) : (
          <ScrollView className="min-h-0 shrink" contentContainerClassName="gap-2">
            {closed}
          </ScrollView>
        )
      ) : maxHeight === undefined ? (
        <>
          {body}
          {actions}
        </>
      ) : (
        <>
          <ScrollView
            key={version}
            ref={scrollRef}
            className="min-h-0 shrink"
            contentContainerClassName="gap-2"
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            // From 17 ms on, Android drops events, and the end of the scroll can be one of them.
            scrollEventThrottle={16}
            onLayout={({ nativeEvent: { layout } }) => {
              moveTo({ view: layout.height });
              // The keyboard takes room after the focus.
              revealEditor();
            }}
            onContentSizeChange={revealEditor}
            onScroll={(event) => scrolled(event)}
            onScrollBeginDrag={(event) => scrolled(event, "begin")}
            onScrollEndDrag={(event) => scrolled(event, "end")}
          >
            <View className="gap-2">
              {body}
              {/* New lines get a new marker, so their height arrives also when it is the same. */}
              <View
                key={linesKey}
                className="absolute bottom-0"
                onLayout={({ nativeEvent: { layout } }) => {
                  const height = layout.y + layout.height;
                  moveTo({ lines: { key: linesKey, version, height } });
                }}
              />
            </View>
            {pinned ? null : actions}
          </ScrollView>
          {pinned ? actions : null}
        </>
      )}
    </View>
  );
}
