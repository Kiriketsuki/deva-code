import { CoordinatorNeedsYouId } from "@deva/contracts";
import { expect, it } from "vite-plus/test";
import {
  completedItems,
  customAnswer,
  editAnswer,
  reconcileDrafts,
  toggleOption,
} from "./threadQuestions";

const question = {
  id: "clients",
  prompt: "Where?",
  options: [
    { id: "phone", label: "Phone", recommended: true },
    { id: "tablet", label: "Tablet" },
  ],
};
const batch = {
  id: CoordinatorNeedsYouId.make("ny:1"),
  revision: 1,
  questions: [
    { ...question, multiSelect: true },
    { id: "date", prompt: "When?", options: [] },
  ],
};
const single = { id: CoordinatorNeedsYouId.make("ny:2"), revision: 1, questions: [question] };

it("sends only complete items even when question IDs repeat across items", () => {
  const drafts = reconcileDrafts([batch, single], new Map());
  expect(completedItems(drafts)).toEqual([]);
  const other = customAnswer(question, drafts.get(single.id)!.answers[0]!, "Desktop");
  const choice = toggleOption(question, other, "tablet");
  const partial = editAnswer(editAnswer(drafts, single.id, choice), batch.id, {
    questionId: "date",
    optionIds: [],
    customText: "  ",
  });
  expect(completedItems(partial)).toEqual([
    {
      id: single.id,
      expectedRevision: 1,
      answers: [{ questionId: "clients", optionIds: ["tablet"], customText: "Desktop" }],
    },
  ]);
  expect(customAnswer(question, choice, "Console").optionIds).toEqual(["tablet"]);
});

it("prunes closed items and invalid selections permanently while retaining compatible text across revisions", () => {
  const drafts = reconcileDrafts([batch, single], new Map());
  const multi = batch.questions[0]!;
  const start = customAnswer(multi, drafts.get(batch.id)!.answers[0]!, "Desktop");
  const phone = toggleOption(multi, start, "phone");
  const both = toggleOption(multi, phone, "tablet");
  expect(toggleOption(multi, both, "tablet")).toEqual(phone);
  const edited = editAnswer(editAnswer(drafts, batch.id, both), batch.id, {
    questionId: "date",
    optionIds: [],
    customText: "Friday",
  });
  const changed = reconcileDrafts(
    [
      {
        ...batch,
        revision: 2,
        questions: [{ ...multi, options: question.options.slice(0, 1) }, batch.questions[1]!],
      },
    ],
    edited,
  );
  expect(changed.has(single.id)).toBe(false);
  expect(changed.get(batch.id)?.updated).toBe(true);
  const restored = reconcileDrafts([{ ...batch, revision: 3 }], changed);
  expect(completedItems(restored)).toEqual([
    {
      id: batch.id,
      expectedRevision: 3,
      answers: [phone, { questionId: "date", optionIds: [], customText: "Friday" }],
    },
  ]);
});
