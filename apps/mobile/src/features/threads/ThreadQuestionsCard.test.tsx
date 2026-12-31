import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  ThreadId,
} from "@deva/contracts";
import { EnvironmentRpcUnavailableError } from "@deva/client-runtime/rpc";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const commands = vi.hoisted(() => ({
  send: vi.fn(),
  retry: vi.fn(),
  dismiss: vi.fn(),
  follow: vi.fn(),
}));
const speech = vi.hoisted(() => vi.fn());
const visualMounts = vi.hoisted(() => vi.fn());
const inputFocus = vi.fn();
type Children = { children: ReactNode };
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views and the device connection. The registry and command runner are real. */
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () => null,
  useProject: () => null,
}));
vi.mock("../../native/useOpenPullRequest", () => ({ useNavigateToPullRequest: () => vi.fn() }));
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: speech },
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({
    children,
    disabled,
    onPress,
    accessibilityLabel,
    accessibilityState,
  }: Children & {
    disabled?: boolean;
    onPress: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { busy?: boolean };
  }) => (
    <button
      type="button"
      disabled={disabled}
      aria-label={accessibilityLabel}
      aria-busy={accessibilityState?.busy}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("../../native/SelectableMarkdownText", () => import("./agentText.test-support"));
vi.mock(
  "../files/FileMarkdownPreview",
  async () => (await import("./agentText.test-support")).settings,
);
vi.mock(
  "../settings/appearance/AppearancePreferencesProvider",
  async () => (await import("./agentText.test-support")).settings,
);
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
vi.mock("../queues/QuestionPicture", () => ({}));
vi.mock("../queues/visualLoading", () => ({}));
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
  queueConnectedAtom: () => connected,
  coordinatorQueuesEnvironment: {
    currentSessionAtom: () => session,
    followThreadQueue: { run: commands.follow },
    globalSnapshotAtom: () => snapshot,
    answerNeedsYouBatch: { run: commands.send, permissionAtom: () => permission },
    retrySteer: { run: commands.retry, permissionAtom: () => permission },
    dismissNeedsYou: { run: commands.dismiss, permissionAtom: () => permission },
  },
}));

/* oxlint-enable deva/no-mock-soup-in-tests */
import { ThreadQuestionsCard } from "./ThreadQuestionsCard";

const permission = Atom.make(true);
const connected = Atom.make(true).pipe(Atom.keepAlive);
const session = Atom.make<Pick<WeakSet<object>, "has"> | null>({ has: () => true }).pipe(
  Atom.keepAlive,
);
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
    [...container.querySelectorAll("button")].find((el) =>
      (el.getAttribute("aria-label") ?? el.textContent)?.startsWith(label),
    );
  const publish = (needsYou: (typeof legacy | typeof multi)[]) =>
    registry.set(snapshot, AsyncResult.success({ needsYou }));
  for (const command of Object.values(commands)) command.mockReset();
  speech.mockReset();
  return {
    registry,
    container,
    button,
    publish,
    render: (visible = true, compact = false) =>
      act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>
            {visible ? (
              <ThreadQuestionsCard
                environmentId={environmentId}
                threadId={threadId}
                {...(requestId ? { requestId } : {})}
                working
                compact={compact}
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
    links: [{ kind: "file", target: "src/app.ts" }],
    questions: [...multi.questions, { id: "when", prompt: "When?", options: [] }],
    visualArtifact: { kind: "image", attachmentId: "picture", mimeType: "image/png" },
  };
  screen.publish([pictured, legacy]);
  await screen.render();
  const order = () => screen.container.textContent!.replace(/.*picture/, "picture");
  expect(order()).toMatch(/^pictureWhere\?/);
  await screen.press("Next");
  expect(order()).toMatch(/^pictureWhen\?/);
  expect(screen.container.textContent).toContain("src/app.ts");
  expect(visualMounts).toHaveBeenCalledTimes(1);
  await screen.press("Next");
  expect(screen.container.textContent).toContain("Colour?");
  expect(screen.container.textContent).not.toContain("src/app.ts");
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

it("formats a question and its descriptions, and names an option without the signs", async () => {
  using screen = setup(multi.id);
  const options = [
    { id: "web", label: "Web", description: "Runs `vp test` **at once**" },
    { id: "mobile", label: "Mobile", description: "Runs later" },
  ];
  screen.publish([
    { ...multi, questions: [{ ...multi.questions[0]!, prompt: "**Where?**", options }] },
  ]);
  await screen.render();
  expect([...screen.container.querySelectorAll("pre")].map((view) => view.textContent)).toEqual([
    "**Where?**",
    "Runs `vp test` **at once**",
  ]);
  expect(screen.button("Web")!.getAttribute("aria-label")).toBe("Web, Runs vp test at once");
  expect(screen.button("Mobile")!.hasAttribute("aria-label")).toBe(false);
});

it("chooses an option with a tap on the words of a link, and opens nothing", async () => {
  using screen = setup(multi.id);
  const description = "See [the plan](https://example.com/plan) first";
  const options = [{ id: "web", label: "Web", description }];
  screen.publish([{ ...multi, questions: [{ ...multi.questions[0]!, options }] }]);
  await screen.render();
  const words = screen.container.querySelector("pre")!;
  expect(words.querySelector("button")).toBeNull();
  expect(screen.button("Web")!.getAttribute("aria-label")).toBe("Web, See the plan first");
  expect(screen.button("Send answers")!.disabled).toBe(true);
  await act(async () => words.click());
  expect(screen.button("Send answers")!.disabled).toBe(false);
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
  screen.publish([
    merge as typeof legacy,
    { ...legacy, id: CoordinatorNeedsYouId.make("bot-decision:offer"), title: "Private request" },
    legacy,
  ]);
  await screen.render();
  expect(screen.container.textContent).not.toContain("Merge #9");
  expect(screen.container.textContent).not.toContain("Private request");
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

describe("the sign of a running command", () => {
  const SLOW = "Your answer is not lost. This card still waits";
  const UNCONFIRMED = "Not saved yet";
  const answers = (...optionIds: string[]) => [{ questionId: legacy.id, optionIds }];
  const colour = {
    ...legacy,
    options: [...legacy.options, { id: "blue", label: "Blue", recommended: false }],
  };
  const saved = (option = "red") => ({
    ...colour,
    status: "resolved",
    answers: answers(option),
    steerStatus: "sent",
    steerDelivery: "steered",
  });
  const refused = Effect.fail(
    new CoordinatorQueueConflictError({
      entity: "needs_you",
      id: legacy.id,
      reason: "Already resolved",
    }),
  );
  afterEach(() => vi.useRealTimers());

  /** A server whose replies and whose queue reads the test sends. */
  function live(requestId?: CoordinatorNeedsYouId) {
    vi.useFakeTimers();
    const screen = setup(requestId);
    screen.publish([colour]);
    screen.registry.set(connected, true);
    type Reply = Effect.Effect<
      unknown,
      CoordinatorQueueConflictError | EnvironmentRpcUnavailableError
    >;
    const replies: ((reply: Reply) => void)[] = [];
    const held = () =>
      Effect.callback((resume: (reply: Reply) => void) => void replies.push(resume));
    for (const command of [commands.send, commands.dismiss, commands.retry]) {
      command.mockImplementation(held);
    }
    const readers = new Set<(needsYou: object[]) => void>();
    commands.follow.mockImplementation(
      (_registry, input: { until: (snapshot: object) => boolean }) =>
        Effect.callback((resume) => {
          const read = (needsYou: object[]) => {
            if (input.until({ needsYou, decisions: [], waits: [] })) resume(Effect.void);
          };
          readers.add(read);
          return Effect.sync(() => readers.delete(read));
        }),
    );
    const settle = () => vi.advanceTimersByTimeAsync(0);
    return Object.assign(screen, {
      text: () => screen.container.textContent ?? "",
      busy: () =>
        [...screen.container.querySelectorAll('[aria-busy="true"]')].map((el) =>
          el.getAttribute("aria-label"),
        ),
      spoken: () => speech.mock.calls.map(([text]) => text as string),
      reply: (reply: Reply) =>
        act(async () => {
          replies.shift()!(reply);
          await settle();
        }),
      read: (...needsYou: object[]) =>
        act(async () => {
          for (const read of readers) read(needsYou);
          await settle();
        }),
      wait: (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms)),
      connect: (value: boolean) => act(async () => screen.registry.set(connected, value)),
    });
  }
  const tapSend = async (screen: ReturnType<typeof live>) => {
    await screen.render();
    await screen.press("Red");
    await screen.press("Send answers");
  };

  it("shows a fast answer without the line, and speaks each step one time", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    expect(screen.busy()).toEqual(["Sending"]);
    expect(screen.button("Dismiss")?.disabled).toBe(true);
    expect(screen.button("Red")?.disabled).toBe(true);
    await screen.wait(400);
    expect(screen.text()).not.toContain(SLOW);
    await act(async () => screen.publish([]));
    await screen.reply(Effect.succeed({ items: [saved()], decisions: [] }));
    expect(screen.text()).toBe("Answers sent. Agent kept working.");
    await screen.wait(20_000);
    expect(screen.text()).toBe("");
    expect(screen.spoken()).toEqual(["Sending", "Answers sent. Agent kept working."]);
  });

  it.each([6_000, 44_000])("explains the wait of an answer that takes %i ms", async (ms) => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.wait(4_999);
    expect(screen.text()).not.toContain(SLOW);
    await screen.wait(1);
    expect(screen.text()).toContain(SLOW);
    await screen.wait(ms - 5_000);
    expect(screen.busy()).toEqual(["Sending"]);
    await screen.reply(Effect.succeed({ items: [saved()], decisions: [] }));
    expect(screen.text()).not.toContain(SLOW);
    expect(screen.busy()).toEqual([]);
    expect(screen.spoken().filter((text) => text.startsWith(SLOW))).toHaveLength(1);
  });

  it("keeps the sign and its clock while no card is mounted", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.wait(3_000);
    await screen.render(false);
    await screen.wait(1_000);
    expect(vi.getTimerCount()).toBe(0);
    await screen.render();
    expect(screen.busy()).toEqual(["Sending"]);
    expect(screen.text()).not.toContain(SLOW);
    await screen.wait(1_000);
    expect(screen.text()).toContain(SLOW);
    await screen.press("Questions");
    expect(screen.text()).toContain("Sending");
    expect(screen.text()).toContain(SLOW);
    await screen.render(false);
    await screen.wait(60_000);
    await screen.render();
    expect(screen.text()).toContain(SLOW);
    expect(screen.spoken()).toHaveLength(2);
  });

  it("keeps a result that came while no card was mounted", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.render(false);
    await screen.reply(refused);
    await screen.render();
    expect(screen.text()).toContain("Already resolved");
    expect(screen.button("Send answers")?.disabled).toBe(false);
  });

  it("says nothing about a save while the server closed the item and did not reply", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await act(async () => screen.publish([]));
    expect(screen.text()).toBe("Sending");
    await screen.wait(5_000);
    expect(screen.text()).toContain(SLOW);
    expect(screen.text()).not.toMatch(/saved/i);
  });

  it("gives the buttons and the picks back after a refusal", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(refused);
    expect(screen.text()).toContain("Already resolved");
    expect(screen.busy()).toEqual([]);
    expect(screen.button("Send answers")?.disabled).toBe(false);
    expect(commands.follow).not.toHaveBeenCalled();
  });

  it("shows the answer of another device after the card lost its question", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await act(async () => screen.publish([]));
    await screen.reply(refused);
    expect(screen.text()).toContain("Already resolved");
    await screen.wait(10_000);
    expect(screen.text()).toBe("");
  });

  it("shows Dismissing on Dismiss only", async () => {
    using screen = live(legacy.id);
    await screen.render();
    await screen.press("Red");
    await screen.press("Dismiss");
    expect(screen.busy()).toEqual(["Dismissing"]);
    expect(screen.button("Send answers")?.disabled).toBe(true);
    await screen.reply(Effect.succeed({ item: colour }));
    expect(screen.spoken()).toEqual(["Dismissing", "Question dismissed."]);
  });

  it("shows Retrying on a failed delivery", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await act(async () => screen.publish([]));
    await screen.reply(
      Effect.succeed({ items: [{ ...saved(), steerStatus: "failed" }], decisions: [] }),
    );
    await screen.press("Retry");
    expect(screen.busy()).toEqual(["Retrying"]);
    await screen.wait(5_000);
    expect(screen.text()).toContain("The saved text is not lost");
    await screen.reply(Effect.succeed({ targetKind: "needs_you", item: saved() }));
    expect(screen.text()).toBe("Answers sent. Agent kept working.");
  });

  it.each(["sent", "failed"] as const)(
    "reports a lost Retry that becomes %s after the sign expires",
    async (status) => {
      using screen = live(legacy.id);
      await tapSend(screen);
      await act(async () => screen.publish([]));
      const failed = { ...saved(), steerStatus: "failed", steerDelivery: null };
      await screen.reply(Effect.succeed({ items: [failed], decisions: [] }));
      await screen.press("Retry");
      await screen.reply(Effect.interrupt);
      const pending = { ...failed, steerStatus: "pending" };
      await screen.read(pending);
      expect(screen.text()).toContain("The server has your retry.");
      await screen.wait(121_000);
      await screen.read(pending);
      expect(screen.text()).not.toContain("The server has your retry.");
      const before = screen.spoken().length;
      await screen.read(status === "sent" ? saved() : failed);
      const message =
        status === "sent" ? "Answers sent. Agent kept working." : "Answers saved. Delivery failed.";
      expect(screen.text()).toContain(message);
      expect(screen.spoken().slice(before)).toEqual([message]);
      expect(screen.button("Retry")?.disabled).toBe(status === "sent" ? undefined : false);
      expect(commands.retry).toHaveBeenCalledOnce();
    },
  );

  it("reads the save from the server after a lost reply", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.connect(false);
    await screen.reply(Effect.interrupt);
    expect(screen.text()).toContain("Connection lost. Your answer is not lost");
    expect(screen.button("Send answers")?.disabled).toBe(true);
    await screen.connect(true);
    expect(screen.text()).toContain("Checking with the server.");
    await act(async () => screen.publish([]));
    await screen.read(saved());
    expect(screen.text()).toBe("Answers sent. Agent kept working.");
    expect(commands.send).toHaveBeenCalledOnce();
  });

  it("takes an open question as no proof, and turns to saved when the first answer arrives", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await screen.read(colour);
    expect(screen.text()).toContain(UNCONFIRMED);
    expect(screen.button("Send answers")?.disabled).toBe(false);
    await screen.render(true, true);
    expect(screen.button("Questions")).toBeUndefined();
    expect(screen.text()).toContain(UNCONFIRMED);
    expect(screen.button("Send answers")?.disabled).toBe(false);
    expect(screen.button("Dismiss")?.disabled).toBe(false);
    await screen.render();
    expect(screen.button("Questions")).toBeDefined();
    await screen.wait(40_000);
    await screen.read(colour);
    await act(async () => screen.publish([]));
    await screen.read(saved());
    expect(screen.text()).toBe("Answers sent. Agent kept working.");
    expect(commands.send).toHaveBeenCalledOnce();
    expect(screen.spoken().filter((text) => text.startsWith(UNCONFIRMED))).toHaveLength(1);
  });

  it("ends a second tap as saved when the first answer won", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await screen.read(colour);
    await screen.press("Send answers");
    expect(screen.busy()).toEqual(["Sending"]);
    // The check of the first tap is over. Only the second one may report.
    await screen.read(saved());
    expect(screen.busy()).toEqual(["Sending"]);
    await act(async () => screen.publish([]));
    await screen.reply(refused);
    await screen.read(saved());
    expect(screen.text()).toBe("Answers sent. Agent kept working.");
    expect(commands.send).toHaveBeenCalledTimes(2);
  });

  it("says that the first choice won when the second tap had another one", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await screen.read(colour);
    await screen.press("Blue");
    await screen.press("Send answers");
    await screen.reply(refused);
    await screen.read(saved("red"));
    expect(screen.text()).toContain("Your earlier answer is saved: Red.");
    expect(screen.text()).not.toContain("Not saved yet");
  });

  it("says not saved when another answer closed the question", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await act(async () => screen.publish([]));
    await screen.read(saved("blue"));
    expect(screen.text()).toBe("Not saved. This question was already closed in another way.");
  });

  it("says that the earlier answer won when the second tap was a dismissal", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await screen.read(colour);
    await screen.press("Dismiss");
    await act(async () => screen.publish([]));
    await screen.reply(refused);
    await screen.read(saved("red"));
    expect(screen.text()).toContain("Your earlier answer is saved: Red.");
    expect(screen.text()).toContain("Answers sent. Agent kept working.");
  });

  it("keeps Retry for a delivery that fails after the reconnect", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await act(async () => screen.publish([]));
    await screen.read({ ...saved(), steerStatus: "pending", steerDelivery: null });
    expect(screen.text()).toBe("Answers saved. Delivery pending.");
    await screen.wait(121_000);
    await screen.read({ ...saved(), steerStatus: "failed", steerDelivery: null });
    expect(screen.text()).toContain("Answers saved. Delivery failed.");
    await screen.wait(60_000);
    expect(screen.button("Retry")?.disabled).toBe(false);
  });

  it.each(["first", "last"])(
    "goes on with the check of a batch after its %s question is dismissed",
    async (which) => {
      using screen = live();
      screen.publish([colour, multi]);
      await screen.render();
      await screen.press("Red");
      await screen.press("Next");
      await screen.press("Web");
      await screen.press("Send answers");
      await screen.reply(Effect.interrupt);
      await screen.read(colour, multi);
      if (which === "first") await screen.press("Back");
      await screen.press("Dismiss");
      const [gone, open] = which === "first" ? [colour, multi] : [multi, colour];
      await act(async () => screen.publish([open]));
      await screen.reply(Effect.succeed({ item: gone }));
      expect(screen.text()).toContain(UNCONFIRMED);
      const answered = {
        ...open,
        status: "resolved",
        steerStatus: "sent",
        steerDelivery: "steered",
        answers:
          which === "first" ? [{ questionId: "clients", optionIds: ["web"] }] : answers("red"),
      };
      await act(async () => screen.publish([]));
      await screen.read({ ...gone, status: "dismissed" }, answered);
      expect(screen.text()).toBe("Answers sent. Agent kept working.");
    },
  );

  it("says not saved for the open question of a batch whose other question closed", async () => {
    using screen = live();
    screen.publish([colour, multi]);
    await screen.render();
    await screen.press("Red");
    await screen.press("Next");
    await screen.press("Web");
    await screen.press("Send answers");
    await screen.reply(Effect.interrupt);
    await screen.read(colour, multi);
    await screen.press("Dismiss");
    await act(async () => screen.publish([colour]));
    await screen.reply(Effect.succeed({ item: multi }));
    await screen.read(colour, { ...multi, status: "dismissed" });
    expect(screen.text()).toContain("Colour?: not saved, still open.");
    expect(screen.text()).not.toContain(UNCONFIRMED);
    expect(screen.button("Send answers")?.disabled).toBe(false);
  });

  it("gives each item of a batch its own result after the reconnect", async () => {
    using screen = live();
    screen.publish([colour, multi]);
    await screen.render();
    await screen.press("Red");
    await screen.press("Next");
    await screen.press("Web");
    await screen.press("Send answers");
    await screen.reply(Effect.interrupt);
    await act(async () => screen.publish([multi]));
    await screen.read({ ...saved("blue"), title: "Colour?" }, { ...multi, title: "Clients" });
    expect(screen.text()).toContain("Colour?: not saved, closed in another way.");
    expect(screen.text()).toContain("Clients: not saved, still open.");
    expect(screen.button("Send answers")?.disabled).toBe(false);
  });

  it("checks again when the second tap has no connection", async () => {
    using screen = live(legacy.id);
    await tapSend(screen);
    await screen.reply(Effect.interrupt);
    await screen.read(colour);
    await screen.press("Send answers");
    await screen.reply(
      Effect.fail(new EnvironmentRpcUnavailableError({ environmentId, message: "Not connected" })),
    );
    await screen.read(colour);
    expect(screen.text()).toContain(UNCONFIRMED);
    expect(screen.text()).toContain("Not connected");
    expect(screen.button("Send answers")?.disabled).toBe(false);
  });

  it("shows one batch on each page and opens at its button after a new mount", async () => {
    using screen = live();
    screen.publish([colour, multi]);
    await screen.render();
    await screen.press("Red");
    await screen.press("Next");
    await screen.press("Web");
    await screen.press("Send answers");
    expect(commands.send.mock.calls[0]?.[1].input.items).toHaveLength(2);
    expect(screen.busy()).toEqual(["Sending"]);
    await screen.press("Back");
    expect(screen.text()).toContain("Sending");
    expect(screen.button("Dismiss")?.disabled).toBe(true);
    await screen.render(false);
    await screen.render();
    expect(screen.busy()).toEqual(["Sending"]);
    await screen.reply(refused);
    expect(screen.button("Send answers")?.disabled).toBe(false);
  });
});

it("retires the connection error on fresh data and keeps the answer", async () => {
  using screen = setup(legacy.id);
  commands.send.mockReturnValue(
    Effect.fail(
      new EnvironmentRpcUnavailableError({ environmentId, message: "Office is not connected." }),
    ),
  );
  await screen.render();
  await screen.press("Red");
  await screen.press("Send answers");
  expect(screen.container.textContent).toContain("Office is not connected.");
  const old = screen.registry.get(snapshot);
  await act(async () => screen.registry.set(session, null));
  expect(screen.button("Dismiss")?.disabled).toBe(true);
  expect(screen.button("Send answers")?.disabled).toBe(true);
  expect(screen.button("Red")?.disabled).toBe(false);
  const fresh = { ...old.value };
  await act(async () => screen.registry.set(session, new WeakSet([fresh])));
  expect(screen.button("Send answers")?.disabled).toBe(true);
  await act(async () =>
    screen.registry.set(snapshot, AsyncResult.success(fresh, { timestamp: old.timestamp - 1000 })),
  );
  expect(screen.container.textContent).not.toContain("not connected");
  expect(screen.button("Send answers")?.disabled).toBe(false);
  expect(commands.send).toHaveBeenCalledOnce();
});
