import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { useSecretPasteReview } from "./useSecretPasteReview";
import { useSubmitAfterNativeImages } from "./useSubmitAfterNativeImages";

const positive = { _tag: "Success", value: { status: "classified", secret: true } } as const;
const pasted = "use custom!123 here";

function setup() {
  let draft = "use  here";
  const fill = vi.fn(() => false);
  const confirm = vi.fn<Parameters<typeof useSecretPasteReview>[0]["confirm"]>();
  const secure = vi.fn(async () => {});
  const answer = Promise.withResolvers<typeof positive>();
  const classify = vi.fn(() => answer.promise);
  const root = createRoot(document.createElement("div"));
  const submit = vi.fn();
  let queue: ReturnType<typeof useSubmitAfterNativeImages>;
  let offer: ReturnType<typeof useSecretPasteReview>;
  function Probe() {
    const current = useSubmitAfterNativeImages({
      draftKey: "draft",
      readResetGeneration: () => 0,
      blocked: false,
      onPasteImages: async () => true,
      onSubmit: submit,
    });
    const handler = useSecretPasteReview({
      draftKey: "draft",
      classify,
      fill,
      confirm,
      secure,
      currentText: () => draft,
      remove: ({ start, end }) => {
        draft = draft.slice(0, start) + draft.slice(end);
      },
      canStore: true,
      canFill: true,
      canClassify: true,
      holdSend: current.beginSecretCheck,
    });
    useLayoutEffect(() => {
      offer = handler;
      queue = current;
    });
    return null;
  }
  act(() => root.render(<Probe />));
  const change = (text: string) => {
    const previous = draft;
    draft = text;
    act(() => offer(previous, text));
  };
  change(pasted);
  return {
    change,
    get draft() {
      return draft;
    },
    fill,
    confirm,
    secure,
    classify,
    answer,
    submit,
    get queue() {
      return queue!;
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

it("holds send without blocking typing and ignores a late result after a draft change", async () => {
  using state = setup();
  expect(state.queue.pendingSecretChecks).toBe(1);
  expect(state.queue.deferSend()).toBe(true);
  state.change(pasted + "!");
  await act(async () => state.answer.resolve(positive));
  expect(state.draft).toBe(pasted + "!");
  expect(state.fill).not.toHaveBeenCalled();
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.queue.isPending()).toBe(false);
  expect(state.queue.pendingSecretChecks).toBe(0);
  expect(state.submit).not.toHaveBeenCalled();
});

it("fills an open secret card after a native echo of the same text", async () => {
  using state = setup();
  state.fill.mockReturnValue(true);
  state.change(pasted);
  await act(async () => state.answer.resolve(positive));
  expect(state.classify).toHaveBeenCalledOnce();
  expect(state.fill).toHaveBeenCalledExactlyOnceWith("custom!123");
  expect(state.draft).toBe("use  here");
  expect(state.confirm).not.toHaveBeenCalled();
  expect(state.queue.isPending()).toBe(false);
});

it("Send anyway leaves the classified text at the original insertion point", async () => {
  using state = setup();
  await act(async () => state.answer.resolve(positive));
  const [dialog] = state.confirm.mock.calls[0]!;
  expect(dialog.cancelText).toBe("Send anyway");
  dialog.onCancel?.();
  expect(state.secure).not.toHaveBeenCalled();
  expect(state.draft).toBe(pasted);
  expect(state.queue.isPending()).toBe(false);
});

it("releases send without changing the draft when classification fails", async () => {
  using state = setup();
  await act(async () => state.answer.reject(new Error("offline")));
  expect(state.queue.pendingSecretChecks).toBe(0);
  expect(state.queue.deferSend()).toBe(false);
  expect(state.draft).toBe(pasted);
  expect(state.confirm).not.toHaveBeenCalled();
});
