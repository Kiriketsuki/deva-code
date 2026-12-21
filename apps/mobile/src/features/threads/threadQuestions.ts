import {
  reconcileQuestionDraft,
  type QuestionDraft,
} from "@deva/client-runtime/state/coordinator-queues";
import type { CoordinatorNeedsYouAnswer, CoordinatorNeedsYouQuestion } from "@deva/contracts";

type Item = Parameters<typeof reconcileQuestionDraft>[0];
type Draft = QuestionDraft & { readonly updated?: boolean };
export type QuestionDrafts = ReadonlyMap<Item["id"], Draft>;

export function reconcileDrafts(items: readonly Item[], previous: QuestionDrafts): QuestionDrafts {
  if (
    items.length === previous.size &&
    items.every((item) => previous.get(item.id)?.expectedRevision === item.revision)
  ) {
    return previous;
  }
  const next = new Map<Item["id"], Draft>();
  for (const item of items) {
    const prior = previous.get(item.id);
    next.set(
      item.id,
      prior?.expectedRevision === item.revision
        ? prior
        : {
            ...reconcileQuestionDraft(item, prior),
            updated: prior !== undefined,
          },
    );
  }
  return next;
}

export function editAnswer(
  drafts: QuestionDrafts,
  id: Item["id"],
  answer: CoordinatorNeedsYouAnswer,
) {
  const draft = drafts.get(id);
  if (!draft) return drafts;
  return new Map(drafts).set(id, {
    ...draft,
    answers: draft.answers.map((a) => (a.questionId === answer.questionId ? answer : a)),
  });
}

export function toggleOption(
  question: CoordinatorNeedsYouQuestion,
  answer: CoordinatorNeedsYouAnswer,
  id: string,
): CoordinatorNeedsYouAnswer {
  if (!question.multiSelect) {
    return { questionId: question.id, optionIds: [id] };
  }
  const ids = answer.optionIds;
  return {
    ...answer,
    optionIds: ids.includes(id) ? ids.filter((key) => key !== id) : [...ids, id],
  };
}

export function customAnswer(
  question: CoordinatorNeedsYouQuestion,
  answer: CoordinatorNeedsYouAnswer,
  text: string,
): CoordinatorNeedsYouAnswer {
  return {
    questionId: question.id,
    optionIds: question.multiSelect ? answer.optionIds : [],
    customText: text,
  };
}

// The server resolves entire items. A partial item must stay open with all its drafts.
export function completedItems(drafts: QuestionDrafts): QuestionDraft[] {
  const complete: QuestionDraft[] = [];
  for (const { id, expectedRevision, answers } of drafts.values()) {
    if (answers.length && answers.every((a) => a.optionIds.length || a.customText?.trim())) {
      complete.push({ id, expectedRevision, answers });
    }
  }
  return complete;
}
