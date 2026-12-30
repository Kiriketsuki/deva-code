import { CardLinks } from "./CardLinks";
import {
  needsYouQuestions,
  type CoordinatorNeedsYouItem,
  type EnvironmentId,
  type ThreadId,
  type CoordinatorDecisionId,
  type CoordinatorNeedsYouId,
} from "@deva/contracts";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { coordinatorQueuesEnvironment as queues } from "../../state/coordinatorQueues";
import { AgentText } from "../threads/AgentText";
import { hasPictures, QuestionOptions } from "../threads/QuestionOptions";

export function QuestionHistory({
  item,
  environmentId,
  showAnswers = false,
}: {
  readonly item: CoordinatorNeedsYouItem;
  readonly showAnswers?: boolean;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const thread = { environmentId, threadId: item.threadId, projectId: item.projectId };
  const questions = needsYouQuestions(item);
  if (!showAnswers && !item.links?.length && !questions.some(hasPictures)) return null;
  const chosen =
    item.chosenOptionId === null
      ? null
      : (item.options.find((option) => option.id === item.chosenOptionId)?.label ??
        item.chosenOptionId);
  return (
    <View className="gap-1">
      {item.links?.length ? <CardLinks links={item.links} thread={thread} /> : null}
      {questions.map((question) => {
        const answer = item.answers?.find((entry) => entry.questionId === question.id);
        const pictures = hasPictures(question);
        if (!pictures && (!showAnswers || !item.questions || !answer)) return null;
        return (
          <View key={question.id} className={pictures ? "gap-2" : undefined}>
            {item.questions ? (
              <AgentText look="closedPrompt" value={question.prompt} thread={thread} />
            ) : null}
            {pictures ? (
              <QuestionOptions
                question={question}
                thread={thread}
                selectedIds={
                  answer?.optionIds ??
                  (!item.questions && item.chosenOptionId ? [item.chosenOptionId] : [])
                }
              />
            ) : (
              answer?.optionIds.map((id) => (
                <Text key={id} textRole="footnote" className="text-foreground-secondary">
                  {question.options.find((option) => option.id === id)?.label ?? id}
                </Text>
              ))
            )}
            {answer?.customText ? (
              <Text textRole="footnote" className="text-foreground-secondary">
                {answer.customText}
              </Text>
            ) : null}
          </View>
        );
      })}
      {showAnswers && chosen !== null ? (
        <Text textRole="footnote" className="font-t3-medium">{gt`Chosen: ${{ chosen }}`}</Text>
      ) : null}
      {showAnswers && item.humanNote ? (
        <Text textRole="footnote" className="text-foreground-secondary">
          {item.humanNote}
        </Text>
      ) : null}
    </View>
  );
}

export function DecisionPictures({
  environmentId,
  decision,
  showResolved = false,
}: {
  readonly showResolved?: boolean;
  readonly environmentId: EnvironmentId;
  readonly decision: {
    readonly id: CoordinatorDecisionId;
    readonly threadId: ThreadId;
    readonly sourceNeedsYouId?: CoordinatorNeedsYouId | null;
  };
}) {
  // Digest decisions only carry the decision id. The shared history snapshot also holds their source cards.
  const item = useAtomValue(
    queues.globalSnapshotAtom(
      environmentId,
      showResolved ? { includeResolved: true } : { includeDecisionImages: true },
    ),
    (result) => {
      if (result._tag !== "Success") return undefined;
      const source =
        decision.sourceNeedsYouId ??
        result.value.decisions.find(
          (entry) => entry.id === decision.id && entry.threadId === decision.threadId,
        )?.sourceNeedsYouId;
      return result.value.needsYou.find(
        (entry) =>
          entry.id === source &&
          entry.threadId === decision.threadId &&
          entry.status === "resolved",
      );
    },
  );
  return item ? <QuestionHistory item={item} environmentId={environmentId} /> : null;
}
