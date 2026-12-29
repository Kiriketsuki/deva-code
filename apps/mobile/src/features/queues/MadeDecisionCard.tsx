import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  NEEDS_YOU_CATEGORY_LABELS,
  type ScopedCoordinatorDecisionItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { PillAction } from "../../components/ui/PillAction";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { useStableCallback } from "../../lib/useStableCallback";
import { useAtomCommand } from "../../state/use-atom-command";
import { AgentText } from "../threads/AgentText";
import { DecisionPictures } from "./QuestionHistory";
import { QueueBadge, QueueCard, QueueSteerStatus, type OpenQueueThread } from "./QueueCard";
import { useQueueCommand } from "./useQueueCommand";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

export interface OverrideDraft {
  /** Edits keep it. A completed override may only touch the draft that it sent. */
  readonly id: number;
  readonly choice: string;
  readonly note: string;
  /** The version the user read. The server rejects the override when another one is live. */
  readonly version: number;
  /** The server can publish the new decision before the command returns. */
  readonly applying?: boolean;
}

let lastDraftId = 0;
const nextDraftId = () => ++lastDraftId;

export function MadeDecisionCard(props: {
  readonly offline: boolean;
  readonly entry: ScopedCoordinatorDecisionItem;
  readonly showResolved: boolean;
  readonly onOpenThread: OpenQueueThread | null;
  /** The screen owns the draft, so the text survives when the card leaves the list. */
  readonly draft: OverrideDraft | null;
  readonly onDraftChange: (draft: OverrideDraft | null) => void;
  readonly onDraftSettled: (sent: OverrideDraft, saved: boolean) => void;
  readonly onUndelivered: () => void;
}) {
  const { environmentId, item } = props.entry;
  const { draft, onDraftChange } = props;
  const gt = useGT();
  const m = useMessages();
  const canOverride = useAtomValue(queues.overrideDecision.permissionAtom(environmentId));
  const overrideDecision = useAtomCommand(queues.overrideDecision, { reportFailure: false });
  const { pending, sign, run, allowRetry, retry } = useQueueCommand({
    environmentId,
    threadId: item.threadId,
    target: { targetKind: "decision", id: item.id },
    name: agentPlainText(item.title),
    onUndelivered: props.onUndelivered,
  });
  const choice = draft?.choice.trim() ?? "";
  const locked = pending || draft?.applying === true;
  const editable = canOverride && !locked;
  const changed = draft !== null && draft.version !== item.version && !locked;

  const apply = useStableCallback(async (read: OverrideDraft) => {
    if (props.offline || !editable || draft !== read) return;
    const note = read.note.trim();
    // The guard can refuse a second tap. That tap must not touch the draft of the first one.
    let started = false;
    let saved = false;
    await run(
      () => {
        started = true;
        onDraftChange({ ...read, applying: true });
        return overrideDecision({
          environmentId,
          input: {
            id: item.id,
            expectedVersion: read.version,
            overrideChoice: read.choice.trim(),
            ...(note ? { overrideNote: note } : {}),
            steerThread: true,
          },
        });
      },
      {
        done: gt`Decision overridden and steered`,
        failed: gt`Unable to override decision`,
        delivery: ({ decision }) => decision.steerStatus,
        conflict: {
          message: gt`Decision changed`,
          description: gt`This decision was modified elsewhere. Review the latest version and retry.`,
        },
      },
    )
      .then((result) => {
        saved = result;
      })
      .finally(() => {
        if (started) props.onDraftSettled(read, saved);
      });
  });
  const requestApply = (read: OverrideDraft) => {
    if (item.reversible) {
      void apply(read);
      return;
    }
    void Dialog.confirm({
      title: gt`Override irreversible decision?`,
      message: gt`This decision is marked as irreversible. Overriding it to ${{ choice }} will steer the thread to handle the change.`,
      confirmText: gt`Confirm override`,
      destructive: true,
      onConfirm: () => void apply(read),
    });
  };

  return (
    <QueueCard
      offline={props.offline}
      thread={scopeThreadRef(environmentId, item.threadId)}
      onOpenThread={props.onOpenThread}
      title={item.title}
      badges={
        <>
          <QueueBadge
            label={
              item.actor === "agent"
                ? gt({ context: "who made a decision" })`Agent`
                : gt({ context: "who made a decision" })`User`
            }
          />
          <QueueBadge label={m(NEEDS_YOU_CATEGORY_LABELS[item.category])} />
          <QueueBadge
            label={item.reversible ? gt`Reversible` : gt`Irreversible`}
            tone={item.reversible ? "muted" : "warning"}
          />
          {item.status === "overridden" ? <QueueBadge label={gt`Overridden`} /> : null}
        </>
      }
    >
      <Text textRole="footnote" className="font-t3-medium">
        {gt`Chosen: ${{ chosen: item.chosenOption }}`}
      </Text>
      {item.rationale.trim() ? (
        <AgentText
          look="summary"
          value={item.rationale}
          thread={{
            ...scopeThreadRef(environmentId, item.threadId),
            projectId: item.projectId,
          }}
        />
      ) : null}
      {item.alternatives.length > 0 ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Alternatives: ${{ alternatives: item.alternatives.join(", ") }}`}
        </Text>
      ) : null}
      {item.visualArtifact ? (
        <VisualArtifactPreview
          environmentId={environmentId}
          threadId={item.threadId}
          artifact={item.visualArtifact}
        />
      ) : null}
      {item.sourceNeedsYouId ? (
        <DecisionPictures
          environmentId={environmentId}
          decision={item}
          showResolved={props.showResolved}
        />
      ) : null}
      {item.overrideChoice !== null ? (
        <View className="rounded-xl bg-subtle px-3 py-2">
          <Text textRole="footnote" className="font-t3-medium">
            {gt`Overridden to: ${{ choice: item.overrideChoice }}`}
          </Text>
          {item.overrideNote ? (
            <Text textRole="footnote" className="text-foreground-secondary">
              {item.overrideNote}
            </Text>
          ) : null}
        </View>
      ) : null}
      {draft === null ? (
        <View className="flex-row">
          <PillAction
            label={gt`Override & steer`}
            disabled={props.offline || !editable}
            onPress={() =>
              onDraftChange({
                id: nextDraftId(),
                choice: item.alternatives[0] ?? "",
                note: "",
                version: item.version,
              })
            }
          />
        </View>
      ) : (
        <View className="gap-2">
          <View className="flex-row flex-wrap gap-2">
            {item.alternatives.map((alternative) => (
              <PillAction
                key={alternative}
                label={alternative}
                primary={draft.choice === alternative}
                disabled={!editable}
                onPress={() => onDraftChange({ ...draft, choice: alternative })}
              />
            ))}
          </View>
          <AppTextInput
            accessibilityLabel={gt`New decision choice`}
            placeholder={gt`New decision choice`}
            editable={editable}
            value={draft.choice}
            onChangeText={(text) => onDraftChange({ ...draft, choice: text })}
          />
          <AppTextInput
            accessibilityLabel={gt`Optional override note`}
            placeholder={gt`Optional override note`}
            editable={editable}
            multiline
            value={draft.note}
            onChangeText={(text) => onDraftChange({ ...draft, note: text })}
          />
          {changed ? (
            <View className="gap-2 rounded-xl bg-warning px-3 py-2">
              <Text
                accessibilityLiveRegion="polite"
                textRole="footnote"
                className="text-warning-foreground"
              >
                {gt`This decision changed while you edited. It is now: ${{ choice: item.overrideChoice ?? item.chosenOption }}`}
              </Text>
              <View className="flex-row">
                <PillAction
                  label={gt`Continue on the new decision`}
                  onPress={() => onDraftChange({ ...draft, version: item.version })}
                />
              </View>
            </View>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <PillAction label={gt`Cancel`} disabled={locked} onPress={() => onDraftChange(null)} />
            <PillAction
              primary
              label={gt`Apply override & steer`}
              disabled={props.offline || !editable || changed || choice.length === 0}
              onPress={() => requestApply(draft)}
            />
          </View>
        </View>
      )}
      <QueueSteerStatus
        status={item.steerStatus}
        error={item.steerError}
        allowRetry={allowRetry}
        pending={pending || props.offline}
        sign={sign}
        onRetry={() => void retry()}
      />
    </QueueCard>
  );
}
