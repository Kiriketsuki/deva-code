import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const commands = vi.hoisted(() => ({ send: vi.fn(), retry: vi.fn(), dismiss: vi.fn() }));
const visualMounts = vi.hoisted(() => vi.fn());
const inputFocus = vi.fn();
type Children = { children: ReactNode };
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views and the device connection. The registry and command runner are real. */
vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({
    children,
    disabled,
    onPress,
  }: Children & { disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={disabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: ({
    value,
    onChangeText,
    onFocus,
  }: {
    value: string;
    onChangeText: (text: string) => void;
    onFocus: () => void;
  }) => (
    <input value={value} onFocus={onFocus} onInput={(e) => onChangeText(e.currentTarget.value)} />
  ),
}));
vi.mock("../queues/VisualArtifactPreview", async () => {
  const { useState } = await import("react");
  return {
    VisualArtifactPreview: (props: { artifact: { attachmentId: string } }) => {
      useState(() => visualMounts());
      return <figure>{props.artifact.attachmentId}</figure>;
    },
  };
});
vi.mock("../../state/coordinatorQueues", () => ({
  coordinatorQueuesEnvironment: {
    globalSnapshotAtom: () => snapshot,
    answerNeedsYouBatch: { run: commands.send, permissionAtom: () => permission },
    retrySteer: { run: commands.retry, permissionAtom: () => permission },
    dismissNeedsYou: { run: commands.dismiss, permissionAtom: () => permission },
  },
}));

/* oxlint-enable deva/no-mock-soup-in-tests */
import { ThreadQuestionsCard } from "./ThreadQuestionsCard";

const permission = Atom.make(true);
const threadId = ThreadId.make("thread");
const environmentId = EnvironmentId.make("env");
const legacy = {
  id: CoordinatorNeedsYouId.make("legacy"),
  threadId,
  status: "open",
  title: "Colour?",
  options: [{ id: "red", label: "Red", recommended: true }],
  allowCustomAnswer: false,
};
const multi = {
  ...legacy,
  id: CoordinatorNeedsYouId.make("multi"),
  revision: 1,
  questions: [
    {
      id: "clients",
      prompt: "Where?",
      multiSelect: true,
      options: [
        { id: "web", label: "Web" },
        { id: "mobile", label: "Mobile" },
      ],
    },
  ],
};
const snapshot = Atom.make(
  AsyncResult.success<{ needsYou: (typeof legacy | typeof multi)[] }>({
    needsYou: [legacy, multi],
  }),
);

function setup(requestId?: CoordinatorNeedsYouId) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find((el) => el.textContent?.startsWith(label));
  const publish = (needsYou: (typeof legacy | typeof multi)[]) =>
    registry.set(snapshot, AsyncResult.success({ needsYou }));
  for (const command of Object.values(commands)) command.mockReset();
  return {
    registry,
    container,
    button,
    publish,
    render: (visible = true) =>
      act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>
            {visible ? (
              <ThreadQuestionsCard
                environmentId={environmentId}
                threadId={threadId}
                {...(requestId ? { requestId } : {})}
                working
                maxHeight={290}
                onInputFocusChange={inputFocus}
              />
            ) : null}
          </RegistryContext.Provider>,
        ),
      ),
    press: (label: string) => act(async () => button(label)!.click()),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

it("limits digest answers to the selected request", async () => {
  using screen = setup(multi.id);
  commands.send.mockReturnValue(Effect.succeed({ items: [], decisions: [] }));
  await screen.render();
  expect(screen.button("Red")).toBeUndefined();
  await screen.press("Web");
  await screen.press("Send answers");
  expect(commands.send.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: {
      threadId,
      items: [
        {
          id: multi.id,
          expectedRevision: 1,
          answers: [{ questionId: "clients", optionIds: ["web"] }],
        },
      ],
    },
  });
});

it("keeps unsent drafts through collapse, navigation and a batch conflict, then retries delivery once for the batch", async () => {
  using screen = setup();
  const failed = { ...legacy, status: "resolved", steerStatus: "failed" };
  commands.send
    .mockReturnValueOnce(
      Effect.fail(
        new CoordinatorQueueConflictError({
          entity: "needs_you",
          id: multi.id,
          reason: "Revision changed",
        }),
      ),
    )
    .mockReturnValueOnce(
      Effect.sync(() => {
        screen.publish([]);
        return { items: [failed, { ...multi, steerStatus: "failed" }], decisions: [] };
      }),
    );
  commands.retry.mockReturnValue(
    Effect.succeed({
      targetKind: "needs_you",
      item: { ...failed, steerStatus: "sent", steerDelivery: "steered" },
    }),
  );
  await screen.render();
  expect(screen.container.textContent).toContain("Recommended");
  await screen.press("Next");
  expect(screen.button("Send answers")?.disabled).toBe(true);
  await screen.press("Back");
  await screen.press("Red");
  await screen.press("Next");
  await screen.press("Web");
  await screen.press("Mobile");
  act(() => {
    const input = screen.container.querySelector("input")!;
    input.value = "Tablet";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await screen.press("Questions");
  expect(screen.container.querySelector("input")).toBeNull();
  await screen.press("Questions");
  expect(screen.container.querySelector("input")?.value).toBe("Tablet");
  await screen.render(false);
  await screen.render();
  await screen.press("Next");
  expect(commands.send).not.toHaveBeenCalled();
  await screen.press("Send answers");
  expect(screen.container.textContent).toContain("Revision changed");
  await act(async () => screen.publish([legacy, { ...multi, revision: 2 }]));
  expect(screen.container.textContent).toContain("Updated");
  await screen.press("Send answers");
  expect(commands.send).toHaveBeenCalledTimes(2);
  expect(commands.send.mock.calls[1]?.[1]).toEqual({
    environmentId,
    input: {
      threadId,
      items: [
        {
          id: legacy.id,
          expectedRevision: 1,
          answers: [{ questionId: legacy.id, optionIds: ["red"] }],
        },
        {
          id: multi.id,
          expectedRevision: 2,
          answers: [{ questionId: "clients", optionIds: ["web", "mobile"], customText: "Tablet" }],
        },
      ],
    },
  });
  expect(screen.button("Questions")).toBeUndefined();
  await screen.press("Retry");
  expect(commands.retry).toHaveBeenCalledExactlyOnceWith(screen.registry, {
    environmentId,
    input: { targetKind: "needs_you", id: legacy.id },
  });
  expect(screen.container.textContent).toContain("Agent kept working");
});

it("keeps one mounted visual above each question of its card, and none on another card", async () => {
  using screen = setup();
  visualMounts.mockReset();
  const pictured = {
    ...multi,
    questions: [...multi.questions, { id: "when", prompt: "When?", options: [] }],
    visualArtifact: { kind: "image", attachmentId: "picture", mimeType: "image/png" },
  };
  screen.publish([pictured, legacy]);
  await screen.render();
  const order = () => screen.container.textContent!.replace(/.*picture/, "picture");
  expect(order()).toMatch(/^pictureWhere\?/);
  await screen.press("Next");
  expect(order()).toMatch(/^pictureWhen\?/);
  expect(visualMounts).toHaveBeenCalledTimes(1);
  await screen.press("Next");
  expect(screen.container.textContent).toContain("Colour?");
  expect(screen.container.querySelector("figure")).toBeNull();
});

it("keeps the focused field while a visual arrives and leaves", async () => {
  using screen = setup(multi.id);
  inputFocus.mockReset();
  document.body.append(screen.container);
  await screen.render();
  const field = screen.container.querySelector("input")!;
  act(() => field.focus());
  expect(inputFocus).toHaveBeenLastCalledWith(true);
  const visualArtifact = { kind: "image", attachmentId: "picture", mimeType: "image/png" };
  await act(async () =>
    screen.publish([{ ...multi, revision: 2, visualArtifact } as typeof multi]),
  );
  expect(screen.container.querySelector("figure")).not.toBeNull();
  await act(async () => screen.publish([{ ...multi, revision: 3 }]));
  expect(screen.container.querySelector("figure")).toBeNull();
  expect(screen.container.querySelector("input")).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(inputFocus).toHaveBeenCalledTimes(1);
  screen.container.remove();
});

it("gates mutations and dismisses only the current item without sending answers", async () => {
  using screen = setup();
  screen.registry.set(permission, false);
  commands.dismiss.mockReturnValue(
    Effect.sync(() => {
      screen.publish([multi]);
      return { item: legacy };
    }),
  );
  await screen.render();
  expect(screen.button("Red")?.disabled).toBe(true);
  expect(screen.button("Dismiss")?.disabled).toBe(true);
  await act(async () => screen.registry.set(permission, true));
  await screen.press("Dismiss");
  expect(commands.dismiss).toHaveBeenCalledExactlyOnceWith(screen.registry, {
    environmentId,
    input: { id: legacy.id },
  });
  expect(screen.container.textContent).toContain("Where?");
  expect(commands.send).not.toHaveBeenCalled();
});

it("excludes complete merge approvals from the question form so Send answers never sends a merge", async () => {
  using screen = setup();
  const merge = {
    ...legacy,
    id: CoordinatorNeedsYouId.make("merge-approval:appr-9"),
    title: "Merge #9 into main, shop-app",
    mergeApproval: {
      approvalId: "appr-9",
      prUrl: "https://github.com/acme/shop-app/pull/9",
      repository: "acme/shop-app",
      prNumber: 9,
      prTitle: "Fix race",
      baseRef: "main",
      headSha: "abcdef1234567",
      reasons: ["Human only."],
      lastError: null,
      lastErrorCode: null,
    },
  };
  commands.send.mockReturnValue(Effect.succeed({ items: [], decisions: [] }));
  screen.publish([merge as typeof legacy, legacy]);
  await screen.render();
  expect(screen.container.textContent).not.toContain("Merge #9");
  await screen.press("Red");
  await screen.press("Send answers");
  expect(commands.send.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: {
      threadId,
      items: [
        {
          id: legacy.id,
          expectedRevision: 1,
          answers: [{ questionId: legacy.id, optionIds: ["red"] }],
        },
      ],
    },
  });
});
