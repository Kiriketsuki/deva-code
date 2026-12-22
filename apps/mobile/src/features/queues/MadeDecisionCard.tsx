import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  NEEDS_YOU_CATEGORY_LABELS,
  type ScopedCoordinatorDecisionItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { PillAction } from "../../components/ui/PillAction";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { useAtomCommand } from "../../state/use-atom-command";
import { QueueBadge, QueueCard, QueueSteerStatus, type OpenQueueThread } from "./QueueCard";
import { useQueueCommand, useQueueSteerRetry } from "./useQueueCommand";

interface OverrideDraft {
  readonly choice: string;
  readonly note: string;
}

export function MadeDecisionCard(props: {
  readonly entry: ScopedCoordinatorDecisionItem;
  readonly onOpenThread: OpenQueueThread | null;
}) {
  const { environmentId, item } = props.entry;
  const gt = useGT();
  const m = useMessages();
  const canOverride = useAtomValue(queues.overrideDecision.permissionAtom(environmentId));
  const overrideDecision = useAtomCommand(queues.overrideDecision, { reportFailure: false });
  const { pending, run } = useQueueCommand();
  const { canRetry, retry } = useQueueSteerRetry(environmentId);
  const [draft, setDraft] = useState<OverrideDraft | null>(null);
  const choice = draft?.choice.trim() ?? "";
  const editable = canOverride && !pending;

  const apply = async () => {
    const note = draft?.note.trim();
    const result = await run(
      () =>
        overrideDecision({
          environmentId,
          input: {
            id: item.id,
            expectedVersion: item.version,
            overrideChoice: choice,
            ...(note ? { overrideNote: note } : {}),
            steerThread: true,
          },
        }),
      {
        done: gt`Decision overridden and steered`,
        failed: gt`Unable to override decision`,
        conflict: {
          message: gt`Decision changed`,
          description: gt`This decision was modified elsewhere. Review the latest version and retry.`,
        },
      },
    );
    if (result !== null) setDraft(null);
  };
  const requestApply = () => {
    if (item.reversible) {
      void apply();
      return;
    }
    void Dialog.confirm({
      title: gt`Override irreversible decision?`,
      message: gt`This decision is marked as irreversible. Overriding it to ${{ choice }} will steer the thread to handle the change.`,
      confirmText: gt`Confirm override`,
      destructive: true,
      onConfirm: () => void apply(),
    });
  };

  return (
    <QueueCard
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
        <Text textRole="footnote" className="text-foreground-secondary">
          {item.rationale}
        </Text>
      ) : null}
      {item.alternatives.length > 0 ? (
        <Text textRole="footnote" className="text-foreground-muted">
          {gt`Alternatives: ${{ alternatives: item.alternatives.join(", ") }}`}
        </Text>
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
            disabled={!editable}
            onPress={() => setDraft({ choice: item.alternatives[0] ?? "", note: "" })}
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
                onPress={() => setDraft({ ...draft, choice: alternative })}
              />
            ))}
          </View>
          <AppTextInput
            accessibilityLabel={gt`New decision choice`}
            placeholder={gt`New decision choice`}
            editable={editable}
            value={draft.choice}
            onChangeText={(text) => setDraft({ ...draft, choice: text })}
          />
          <AppTextInput
            accessibilityLabel={gt`Optional override note`}
            placeholder={gt`Optional override note`}
            editable={editable}
            multiline
            value={draft.note}
            onChangeText={(text) => setDraft({ ...draft, note: text })}
          />
          <View className="flex-row flex-wrap gap-2">
            <PillAction label={gt`Cancel`} disabled={pending} onPress={() => setDraft(null)} />
            <PillAction
              primary
              label={gt`Apply override & steer`}
              disabled={!editable || choice.length === 0}
              onPress={requestApply}
            />
          </View>
        </View>
      )}
      <QueueSteerStatus
        status={item.steerStatus}
        error={item.steerError}
        canRetry={canRetry}
        onRetry={() => void retry({ targetKind: "decision", id: item.id })}
      />
    </QueueCard>
  );
}
