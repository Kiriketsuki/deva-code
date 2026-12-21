import { CoordinatorNeedsYouId } from "@deva/contracts";
import { expect, it } from "vite-plus/test";
import { completedDrafts, selectOption } from "./ThreadQuestionsDock.logic";

it("sends only complete items and preserves the reviewed revision and answer order", () => {
  const answer = { questionId: "target", optionIds: ["web"] };
  const draft = {
    id: CoordinatorNeedsYouId.make("ready"),
    expectedRevision: 3,
    answers: [answer, { questionId: "note", optionIds: [], customText: "Test touch" }],
  };
  expect(
    completedDrafts([
      {
        ...draft,
        id: CoordinatorNeedsYouId.make("partial"),
        answers: [answer, { questionId: "note", optionIds: [], customText: "  " }],
      },
      draft,
      {
        ...draft,
        id: CoordinatorNeedsYouId.make("empty"),
        answers: [{ questionId: "target", optionIds: [] }],
      },
    ]),
  ).toEqual([draft]);
});

it("replaces a radio selection and toggles checkboxes without losing custom text", () => {
  const answer = { questionId: "target", optionIds: ["web"], customText: "Tablet" };
  expect(selectOption(answer, "desktop", false)).toEqual({ ...answer, optionIds: ["desktop"] });
  const both = selectOption(answer, "desktop", true);
  expect(both.optionIds).toEqual(["web", "desktop"]);
  expect(selectOption(both, "desktop", true)).toEqual(answer);
});
