import type {
  QuestionDraft,
  openThreadQuestions,
} from "@deva/client-runtime/state/coordinator-queues";
import type { CoordinatorNeedsYouAnswer } from "@deva/contracts";

export type OpenQuestionItem = ReturnType<typeof openThreadQuestions>[number];

export function selectOption(answer: CoordinatorNeedsYouAnswer, id: string, multi: boolean) {
  const selected = answer.optionIds;
  return {
    ...answer,
    optionIds: !multi
      ? [id]
      : selected.includes(id)
        ? selected.filter((value) => value !== id)
        : [...selected, id],
  };
}

export function completedDrafts(drafts: readonly QuestionDraft[]) {
  return drafts.filter(
    (draft) =>
      draft.answers.length > 0 &&
      draft.answers.every((answer) => answer.optionIds.length > 0 || !!answer.customText?.trim()),
  );
}

export function questionCount(items: readonly OpenQuestionItem[]) {
  return items.reduce((total, item) => total + item.questions.length, 0);
}
