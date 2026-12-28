import { errorDisplayMessage } from "@deva/client-runtime/errors";
import {
  answerConstitutionProposal,
  constitutionChange,
  constitutionProposalVersion,
  constitutionProposalWorkAtom,
  hasConstitutionProposal,
  unsentConstitutionWords,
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
import { ScrollView, useWindowDimensions, View, type ScrollViewInstance } from "react-native";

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

const FOLDED_LINES = 30;
/** Bounds the lines that one tap mounts. */
const LINE_STEP = 200;
const END_TOLERANCE = 8;
/** Above this text size the buttons need the height of the change, so all of it scrolls. */
const PINNED_MAX_FONT_SCALE = 1.3;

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
  readonly onOpenTarget?: (() => void) | undefined;
}) {
  const gt = useGT();
  const { chosenOptionId, humanNote, constitutionProposal } = props.item;
  const title = constitutionProposal.targetTitle;
  const [result, reason] =
    chosenOptionId === "apply"
      ? [gt`Applied`, gt`${{ title }} has the new text.`]
      : chosenOptionId === "change"
        ? [gt`You asked for a change`, humanNote]
        : chosenOptionId === "discard"
          ? [gt`Discarded`, gt`Nothing was saved.`]
          : chosenOptionId === "outdated"
            ? [
                gt`Not applied`,
                gt`The Constitution changed after this proposal, so nothing was saved. The helper makes a new proposal.`,
              ]
            : [
                gt`Ended`,
                gt`Nobody applied this proposal in time, or one of the threads closed. Nothing was saved.`,
              ];
  // The helper still works, so the person stays here for its next proposal.
  const continues = chosenOptionId === "change" || chosenOptionId === "outdated";
  useSpokenOnce(`${props.item.id}:closed`, [result, reason].filter(Boolean).join(". "));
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
        {reason ? <Text textRole="footnote">{reason}</Text> : null}
      </View>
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
      {props.onOpenTarget && !continues ? (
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
  const send = useAtomCommand(queues.answerNeedsYouBatch, { reportFailure: false });
  const follow = useAtomCommand(queues.followThreadQueue, { reportFailure: false });
  const [work, setWork] = useAtom(
    constitutionProposalWorkAtom(scopedThreadKey(environmentId, threadId)),
  );
  const locked = useQueueItemsLocked([
    queueItemKey(environmentId, { targetKind: "needs_you", id: listed.id }),
  ]);

  const snapshot = AsyncResult.getOrElse(result, () => null);
  const live = snapshot?.needsYou.find((entry) => entry.id === listed.id) ?? listed;
  const current = hasConstitutionProposal(live) ? live : listed;
  const item = current.status === "open" && work.closed?.id === current.id ? work.closed : current;
  const version = constitutionProposalVersion(item);
  const open = item.status === "open";
  const offline = isQueueResultStale(result, connectedSince);
  const proposal = item.constitutionProposal;

  const prompt = proposal.promptSnapshot;
  const doc = proposal.threadDoc;
  const promptChange = prompt ? constitutionChange(prompt.before, prompt.after) : null;
  const docChange = doc ? constitutionChange(doc.before, doc.after) : null;
  const promptLines = promptChange?.lines.length ?? 0;
  const total = promptLines + (docChange?.lines.length ?? 0);

  const [firstVersion] = useState(version);
  const [opened, setOpened] = useState({ version, lines: FOLDED_LINES });
  const shown = Math.min(total, opened.version === version ? opened.lines : FOLDED_LINES);
  const left = total - shown;
  const newer = open && version !== firstVersion;

  const [guard] = useState(() => createMergeActionTapGuard());
  const layoutRef = useRef<{ readonly height: number; readonly y: number } | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  // `fresh`: the scroll view was at the start of this version, so its events belong to this version.
  const placeRef = useRef({ y: 0, fresh: true });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- starts the imperative timer of the tap guard and shows the start of a newer proposal
  useLayoutEffect(() => {
    guard.syncKeys(version);
    placeRef.current = { ...placeRef.current, fresh: placeRef.current.y <= END_TOLERANCE };
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  }, [guard, version]);
  // The buttons stay under the scrolling change, so the end of the change can be out of sight.
  const pinned = maxHeight !== undefined && !work.editing && fontScale <= PINNED_MAX_FONT_SCALE;
  const linesKey = `${version}:${shown}`;
  const [viewHeight, setViewHeight] = useState(0);
  const [measured, setMeasured] = useState({ linesKey: "", height: 0 });
  const [endSeen, setEndSeen] = useState<string | null>(null);
  /** The height of the lines on the screen now, or null while only an older height is there. */
  const linesHeight = measured.linesKey === linesKey ? measured.height : null;
  const fits = linesHeight !== null && linesHeight <= viewHeight + END_TOLERANCE;
  const unread = left > 0 || (pinned && !fits && endSeen !== linesKey);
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
  const newerText = gt`The helper sent a newer proposal. Read it again before you apply it.`;
  useSpokenOnce(newer ? version : null, newerText);
  useSpokenOnce(status === null ? null : `${version}:${command?.phase ?? "offline"}`, status);
  useSpokenOnce(refusal === null ? null : version, refusal);

  const off = !canAnswer || offline || locked || snapshot === null;
  const decide = (choice: ConstitutionProposalChoice) => {
    // A press that began earlier gets here also when its button is off now.
    if (off || (choice === "apply" && unread)) return;
    void answerConstitutionProposal(registry, {
      environmentId,
      item,
      choice,
      send: (input) => send({ environmentId, input }),
      follow: (until) => follow({ environmentId, threadId, until }),
      formatError: (error) => errorDisplayMessage(error, m) ?? gt`Could not save your decision.`,
    });
  };
  // A screen reader presses without a start, and at once, so null counts as this version.
  const pressedRef = useRef<string | null>(null);
  const pressStart = () => {
    pressedRef.current = version;
  };
  const pressCancel = () => {
    pressedRef.current = null;
  };
  /** False when the proposal changed under the finger. */
  const pressEnd = () => {
    const pressed = pressedRef.current;
    pressCancel();
    return pressed === null || pressed === version;
  };
  const guarded = (choice: ConstitutionProposalChoice) => ({
    onPressIn: () => {
      pressStart();
      guard.beginPress(undefined, layoutGuard?.isBlocked());
    },
    onPressCancel: () => {
      pressCancel();
      guard.cancelPress();
    },
    onPress: () => {
      const settled = guard.allowPressAction(undefined, layoutGuard?.isBlocked());
      if (pressEnd() && settled) decide(choice);
    },
  });
  const revealEditor = () => {
    if (focused.current) scrollRef.current?.scrollToEnd({ animated: false });
  };
  const setFocused = (next: boolean) => {
    focused.current = next;
    onInputFocusChange?.(next);
    revealEditor();
  };

  const title = proposal.targetTitle;
  const both = promptChange !== null && docChange !== null;
  const heading = both
    ? gt`New role prompt and rules for ${{ title }}`
    : promptChange
      ? gt`New role prompt for ${{ title }}`
      : gt`New rules for ${{ title }}`;
  const step = Math.min(left, LINE_STEP);
  const body = (
    <>
      {newer ? (
        <View className="rounded-xl border border-warning-border bg-warning px-3 py-2">
          <Text textRole="footnote" className="font-t3-medium text-warning-foreground">
            {newerText}
          </Text>
        </View>
      ) : null}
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
        value={work.words}
        onChangeText={(words) => setWork((latest) => ({ ...latest, words }))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
      />
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Button
          size="large"
          tone="primary"
          label={gt`Send to the helper`}
          loading={running && command.choice === "change"}
          disabled={off || !work.words.trim()}
          onPressIn={pressStart}
          onPressCancel={pressCancel}
          onPress={() => {
            if (pressEnd()) decide("change");
          }}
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
          {unread ? (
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
              {...guarded("apply")}
            />
            <Button
              size="large"
              tone="text"
              label={gt`Change it`}
              disabled={!canAnswer || locked}
              onPress={() => setWork((latest) => ({ ...latest, editing: true }))}
            />
            <Button
              size="large"
              tone="danger"
              label={gt`Discard`}
              loading={running && command.choice === "discard"}
              disabled={off}
              {...guarded("discard")}
            />
          </View>
          <Text textRole="footnote" className="text-foreground-muted">
            {gt`Nothing changes until you tap Apply. Then the helper thread closes by itself.`}
          </Text>
        </>
      )}
    </View>
  );
  return (
    <View
      className={cn(
        "gap-2 rounded-[20px] border border-border bg-card px-3 py-3",
        maxHeight === undefined ? "mb-3" : "mx-3 mb-1",
      )}
      style={open && maxHeight !== undefined ? { maxHeight } : undefined}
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
      {!open ? (
        <ClosedProposal
          item={item}
          unsent={unsentConstitutionWords(item, work.words)}
          onOpenTarget={onOpenTarget}
        />
      ) : maxHeight === undefined ? (
        <>
          {body}
          {actions}
        </>
      ) : (
        <>
          <ScrollView
            ref={scrollRef}
            className="min-h-0 shrink"
            contentContainerClassName="gap-2"
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            // From 17 ms on, Android drops events, and the end of the scroll can be one of them.
            scrollEventThrottle={16}
            onLayout={({ nativeEvent: { layout } }) => {
              setViewHeight(layout.height);
              // The keyboard takes room after the focus.
              revealEditor();
            }}
            onContentSizeChange={revealEditor}
            onScroll={({ nativeEvent: { contentOffset, contentSize, layoutMeasurement } }) => {
              const { y } = contentOffset;
              const fresh = placeRef.current.fresh || y <= END_TOLERANCE;
              placeRef.current = { y, fresh };
              // A late event of older lines has their height.
              const current =
                linesHeight !== null && Math.abs(contentSize.height - linesHeight) <= END_TOLERANCE;
              const end = y + layoutMeasurement.height >= contentSize.height - END_TOLERANCE;
              if (fresh && current && end) setEndSeen(linesKey);
            }}
          >
            <View className="gap-2">
              {body}
              {/* New lines get a new marker, so their height arrives also when it is the same. */}
              <View
                key={linesKey}
                className="absolute bottom-0"
                onLayout={({ nativeEvent: { layout } }) =>
                  setMeasured({ linesKey, height: layout.y + layout.height })
                }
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
