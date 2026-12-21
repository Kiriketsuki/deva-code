import { detectComposerTrigger, replaceTextRange } from "@deva/shared/composerTrigger";
import { mSource } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { toastManager } from "../ui/toast";
import {
  classifyDraftPaste,
  hasDuplicateSecretNames,
  keysForPaste,
  plainPasteEdit,
  secretInsertionOffset,
} from "./composerSecrets";
import { notifyIfDraftWorkPending, pendingDraftWork } from "./pendingDraftWork";
import { appendPendingKeys } from "./pendingKeys";

const positive = { _tag: "Success", value: { status: "classified", secret: true } } as const;
function setup(text = "custom!123") {
  const answer = Promise.withResolvers<typeof positive>();
  let prompt = "use " + text + " here";
  let revision = 1;
  const accept = vi.fn();
  const input = {
    draftKey: "draft",
    text,
    classify: () => answer.promise,
    readPrompt: () => prompt,
    readRevision: () => revision,
    isActive: () => true,
    accept,
  };
  return {
    input,
    answer,
    edit(next: string) {
      prompt = next;
      revision++;
    },
  };
}

it("holds send during classification and ignores a late answer after an edit or undo", async () => {
  for (const undo of [false, true]) {
    const { input, edit, answer } = setup();
    const before = input.readPrompt();
    const work = classifyDraftPaste(input);
    expect(pendingDraftWork.has(input.draftKey)).toBe(true);
    edit(before + " now");
    if (undo) edit(before);
    answer.resolve(positive);
    await work;
    expect(input.accept).not.toHaveBeenCalled();
    expect(input.readPrompt()).toBe(undo ? before : before + " now");
    expect(pendingDraftWork.has(input.draftKey)).toBe(false);
  }
});

it("reports a secret check until the last overlapping classification finishes", async () => {
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("check");
  const first = setup();
  const second = setup();
  const firstWork = classifyDraftPaste(first.input);
  const secondWork = classifyDraftPaste(second.input);
  first.answer.resolve(positive);
  await firstWork;
  expect(notifyIfDraftWorkPending(second.input.draftKey, mSource)).toBe(true);
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Checking the pasted text for secrets." }),
  );
  second.answer.resolve(positive);
  await secondWork;
  expect(notifyIfDraftWorkPending(second.input.draftKey, mSource)).toBe(false);
});

it("releases send after rejection, unavailable or timeout without accepting a late result", async () => {
  const { input, answer } = setup();
  await classifyDraftPaste({ ...input, classify: () => Promise.reject(new Error("offline")) });
  expect(pendingDraftWork.has(input.draftKey)).toBe(false);
  await classifyDraftPaste({
    ...input,
    classify: async () => ({ _tag: "Success", value: { status: "unavailable" } }),
  });
  expect(pendingDraftWork.has(input.draftKey)).toBe(false);
  vi.useFakeTimers();
  try {
    const work = classifyDraftPaste(input);
    await vi.runAllTimersAsync();
    await work;
    expect(pendingDraftWork.has(input.draftKey)).toBe(false);
    answer.resolve(positive);
    expect(input.accept).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("Send anyway restores the entire classified paste at the original offset exactly once", async () => {
  const { input, answer } = setup("SERVICE=custom!123\nPORT=3000");
  const work = classifyDraftPaste({
    ...input,
    accept(paste) {
      expect(pendingDraftWork.has(input.draftKey)).toBe(true);
      const prompt = "use " + paste.text + " here";
      const keys = appendPendingKeys([], keysForPaste(prompt, 4, input.text, paste));
      const edit = plainPasteEdit(prompt, keys)!;
      const restored = prompt.slice(0, edit.start) + edit.text + prompt.slice(edit.end);
      input.accept(restored);
    },
  });
  answer.resolve(positive);
  await work;
  expect(input.accept).toHaveBeenCalledExactlyOnceWith(input.readPrompt());
});

it("places a /secret reference at the command cursor only in the unchanged prompt", () => {
  const typed = "use /secret here";
  const trigger = detectComposerTrigger(typed, "use /secret".length)!;
  expect(trigger.kind).toBe("slash-command");
  const { text: prompt } = replaceTextRange(typed, trigger.rangeStart, trigger.rangeEnd, "");
  const target = { prompt, at: trigger.rangeStart };
  const offset = secretInsertionOffset(prompt, target)!;
  expect(replaceTextRange(prompt, offset, offset, "TOKEN").text).toBe("use TOKEN here");
  expect(secretInsertionOffset("edited", target)).toBeNull();
});

it("blocks explicit adds until conflicts with saved and pending keys are resolved", () => {
  const key = { id: 1, name: "TOKEN", value: "custom!123", text: "custom!123" };
  expect(hasDuplicateSecretNames(["TOKEN"], [key])).toBe(true);
  expect(hasDuplicateSecretNames([], [key, { ...key, id: 2 }])).toBe(true);
  expect(hasDuplicateSecretNames(["TOKEN"], [{ ...key, name: "OTHER" }])).toBe(false);
});
