import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  NEEDS_YOU_CATEGORY_LABELS,
  NEEDS_YOU_PRIORITY_LABELS,
  type ScopedCoordinatorNeedsYouItem,
} from "@deva/client-runtime/state/coordinator-queue-items";
import { hasConstitutionProposal } from "@deva/client-runtime/state/constitution-proposal";
import {
  hasCompleteMergeApproval,
  type MergeActionTapGuard,
} from "@deva/client-runtime/state/merge-approval-card";
import { needsYouQuestions, type CoordinatorNeedsYouItem } from "@deva/contracts";
import { agentPlainText } from "@deva/shared/agentMarkdown";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { queueItemKey } from "@deva/client-runtime/state/queue-items-in-flight";
import { AgentText, type AgentTextSource } from "../threads/AgentText";
import { answerDeliveryLabel, ThreadQuestionsCard } from "../threads/ThreadQuestionsCard";
import { ConstitutionProposalCard } from "./ConstitutionProposalCard";
import { MergeApprovalNeedsYouCard } from "./MergeApprovalNeedsYouCard";
import {
  QueueBadge,
  QueueCard,
  QueueSteerStatus,
  QueueThreadLink,
  type OpenQueueThread,
} from "./QueueCard";
import { QueueNoticeContext } from "./queueNotice";
import { useDeliveryNotice, useQueueCommand } from "./useQueueCommand";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

function ClosedAnswers({
  item,
  thread,
}: {
  readonly item: CoordinatorNeedsYouItem;
  readonly thread: AgentTextSource;
}) {
  const gt = useGT();
  const chosen =
    item.chosenOptionId === null
      ? null
      : (item.options.find((option) => option.id === item.chosenOptionId)?.label ??
        item.chosenOptionId);
  return (
    <View className="gap-1">
      {item.questions?.map((question) => {
        const answer = item.answers?.find((entry) => entry.questionId === question.id);
        if (!answer) return null;
        return (
          <View key={question.id}>
            <AgentText look="closedPrompt" value={question.prompt} thread={thread} />
            {answer.optionIds.map((id) => (
              <Text key={id} textRole="footnote" className="text-foreground-secondary">
                {question.options.find((option) => option.id === id)?.label ?? id}
              </Text>
            ))}
            {answer.customText ? (
              <Text textRole="footnote" className="text-foreground-secondary">
                {answer.customText}
              </Text>
            ) : null}
          </View>
        );
      })}
      {chosen !== null ? (
        <Text textRole="footnote" className="font-t3-medium">{gt`Chosen: ${{ chosen }}`}</Text>
      ) : null}
      {item.humanNote ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {item.humanNote}
        </Text>
      ) : null}
    </View>
  );
}

type NeedsYouCardProps = {
  readonly offline: boolean;
  readonly entry: ScopedCoordinatorNeedsYouItem;
  readonly onOpenThread: OpenQueueThread | null;
  readonly onOpenPullRequest?: (url: string) => void;
  readonly onOpenMergeRules?: () => void;
  readonly layoutGuard?: MergeActionTapGuard;
  readonly onUndelivered: () => void;
};

export function NeedsYouCard(props: NeedsYouCardProps) {
  const { environmentId, item } = props.entry;
  const threadHeader = props.onOpenThread ? (
    <QueueThreadLink
      thread={scopeThreadRef(environmentId, item.threadId)}
      onOpen={props.onOpenThread}
    />
  ) : null;
  if (hasConstitutionProposal(item)) {
    return (
      <ConstitutionProposalCard
        environmentId={environmentId}
        item={item}
        threadHeader={threadHeader}
        layoutGuard={props.layoutGuard}
      />
    );
  }
  if (hasCompleteMergeApproval(item)) {
    return (
      <MergeApprovalNeedsYouCard
        environmentId={environmentId}
        item={item}
        dismissible={false}
        threadHeader={threadHeader}
        {...(props.onOpenPullRequest ? { onOpenPullRequest: props.onOpenPullRequest } : {})}
        {...(props.onOpenMergeRules ? { onOpenMergeRules: props.onOpenMergeRules } : {})}
      />
    );
  }
  return <StandardNeedsYouCard {...props} />;
}

function StandardNeedsYouCard(props: NeedsYouCardProps) {
  const { environmentId, item } = props.entry;
  const thread = { ...scopeThreadRef(environmentId, item.threadId), projectId: item.projectId };
  const gt = useGT();
  const m = useMessages();
  const notify = use(QueueNoticeContext);
  const identity = {
    environmentId,
    threadId: item.threadId,
    target: { targetKind: "needs_you" as const, id: item.id },
    name: agentPlainText(item.title),
    onUndelivered: props.onUndelivered,
  };
  const announce = useDeliveryNotice(identity);
  const { pending, sign, allowRetry, retry } = useQueueCommand(identity);
  const open = item.status === "open";
  const titleIsPrompt = needsYouQuestions(item)[0]?.prompt === item.title;
  const urgent = item.priority === "urgent" || item.priority === "high";
  return (
    <QueueCard
      {...(!open && { offline: props.offline })}
      thread={thread}
      onOpenThread={props.onOpenThread}
      title={open && titleIsPrompt ? null : item.title}
      badges={
        <>
          <QueueBadge
            label={m(NEEDS_YOU_PRIORITY_LABELS[item.priority])}
            tone={urgent ? "warning" : "muted"}
          />
          <QueueBadge label={m(NEEDS_YOU_CATEGORY_LABELS[item.category])} />
          {item.status === "resolved" ? (
            <QueueBadge label={gt`Resolved`} tone="success" />
          ) : item.status === "dismissed" ? (
            <QueueBadge label={gt`Dismissed`} />
          ) : null}
        </>
      }
    >
      {item.defaultTaken !== null ? (
        <Text textRole="footnote" className="text-warning-foreground">
          {gt`Default already taken: ${{ choice: agentPlainText(item.defaultTaken) }}`}
        </Text>
      ) : null}
      {open ? (
        // The question card has its own side margins, so it cancels this card's padding.
        <View className="-mx-3">
          <ThreadQuestionsCard
            environmentId={environmentId}
            threadId={item.threadId}
            item={item}
            offline={props.offline}
            onInputFocusChange={() => {}}
            onClosed={(message, tone) =>
              notify(queueItemKey(environmentId, identity.target), {
                message,
                description: identity.name,
                ...(tone ? { tone } : {}),
              })
            }
            onAnswered={(answered) =>
              announce(
                answered.steerStatus,
                answerDeliveryLabel(gt, answered.steerStatus, answered.steerDelivery),
              )
            }
          />
        </View>
      ) : (
        <>
          {item.summary.trim() ? (
            <AgentText look="summary" value={item.summary} thread={thread} />
          ) : null}
          {item.visualArtifact ? (
            <VisualArtifactPreview
              environmentId={environmentId}
              threadId={item.threadId}
              artifact={item.visualArtifact}
            />
          ) : null}
          <ClosedAnswers item={item} thread={thread} />
        </>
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
