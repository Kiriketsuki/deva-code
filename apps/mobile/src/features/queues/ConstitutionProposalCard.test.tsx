import {
  constitutionProposalWorkAtom,
  hasConstitutionProposal,
} from "@deva/client-runtime/state/constitution-proposal";
import {
  MERGE_ACTION_SETTLE_MS,
  setMergeGuardClockForTesting,
} from "@deva/client-runtime/state/merge-approval-card";
import { inFlightAtom } from "@deva/client-runtime/state/queue-items-in-flight";
import {
  CoordinatorQueueConflictError,
  CoordinatorQueueValidationError,
  EnvironmentId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { scopedThreadKey } from "../../lib/scopedEntities";

const mocks = vi.hoisted(() => ({
  answer: vi.fn(),
  retry: vi.fn(),
  follow: vi.fn(),
  announce: vi.fn(),
  openTarget: vi.fn(),
  fontScale: 1,
  scroll: {} as {
    ref?: { current: unknown };
    onLayout?: (event: object) => void;
    onContentSizeChange?: (width: number, height: number) => void;
    onScroll?: (event: object) => void;
    onScrollBeginDrag?: (event: object) => void;
    onScrollEndDrag?: (event: object) => void;
    scrollEventThrottle?: number;
  },
  marker: undefined as undefined | ((event: object) => void),
  /** The handlers of each button in the last render. */
  buttons: new Map<string, { onPressIn?: () => void; onPress: () => void }>(),
}));

type Children = { children?: ReactNode };
const connectedSince = Atom.make<number | null>(0).pipe(Atom.keepAlive);

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for React Native views and native accessibility announcements. The registry and the card state are real. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  AccessibilityInfo: {
    announceForAccessibilityWithOptions: (text: string) => mocks.announce(text),
  },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: mocks.fontScale }),
  View: (
    props: Children & {
      accessibilityLabel?: string;
      className?: string;
      onLayout?: (event: object) => void;
    },
  ) => {
    if (props.className === "absolute bottom-0") mocks.marker = props.onLayout;
    return <div aria-label={props.accessibilityLabel}>{props.children}</div>;
  },
  ScrollView: (props: Children & typeof mocks.scroll) => {
    mocks.scroll = props;
    return <section>{props.children}</section>;
  },
  Pressable: (
    props: Children & {
      disabled?: boolean;
      accessibilityLabel?: string;
      onPress: () => void;
      onPressIn?: () => void;
    },
  ) => {
    if (props.accessibilityLabel) mocks.buttons.set(props.accessibilityLabel, props);
    return (
      <button
        type="button"
        disabled={props.disabled}
        aria-label={props.accessibilityLabel}
        onMouseDown={props.onPressIn}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    );
  },
}));
vi.mock("../../state/coordinatorQueues", () => ({
  coordinatorQueuesEnvironment: {},
  queueConnectedAtom: () => Atom.make(true),
  queueConnectedSinceAtom: () => connectedSince,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <i data-spinner />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    onChangeText: (text: string) => void;
    onFocus: () => void;
  }) => (
    <textarea
      value={props.value}
      onFocus={props.onFocus}
      onInput={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import {
  ConstitutionProposalCard,
  type ConstitutionProposalCardProps,
} from "./ConstitutionProposalCard";

const ENV = EnvironmentId.make("env-1");
const HELPER = ThreadId.make("helper");
const NEWER = "Show the newer proposal";
const RETRY = "Send again";
const APPLY = "Apply the new text to Owner: Shop";
const numbered = (count: number) => Array.from({ length: count }, (_, i) => `Rule ${i + 1}`);

type Texts = { before: string; after: string };
function proposalItem(
  overrides: Partial<CoordinatorNeedsYouItem> = {},
  texts: { promptSnapshot?: Texts; threadDoc?: Texts } = {
    threadDoc: { before: "Ask first.\nMerge now.", after: "Ask first.\nMerge when it is clean." },
  },
) {
  const item = {
    id: "card-1",
    threadId: HELPER,
    projectId: null,
    title: "New rules for Owner: Shop",
    summary: "Update the app if you do not see the change.",
    category: "other",
    priority: "normal",
    options: [],
    revision: 1,
    allowCustomAnswer: true,
    defaultTaken: null,
    visualArtifact: null,
    constitutionProposal: {
      targetThreadId: "target",
      targetTitle: "Owner: Shop",
      baseRevision: 3,
      ...texts,
    },
    status: "open",
    chosenOptionId: null,
    humanNote: null,
    steerStatus: "none",
    steerDelivery: null,
    steerRunId: null,
    steerError: null,
    createdAt: "2026-12-29T00:00:00.000Z",
    updatedAt: "2026-12-29T00:00:00.000Z",
    resolvedAt: null,
    ...overrides,
  } as unknown as CoordinatorNeedsYouItem;
  if (!hasConstitutionProposal(item)) throw new Error("The sample has no proposal.");
  return item;
}
const closedAs = (chosenOptionId: string, humanNote: string | null = null) =>
  proposalItem({
    status: chosenOptionId === "apply" || chosenOptionId === "change" ? "resolved" : "dismissed",
    chosenOptionId,
    humanNote,
  });
const LOST = Effect.fail(
  new RpcClientError.RpcClientError({
    reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: "lost" }),
  }),
);

async function setup(
  first = proposalItem(),
  props: Partial<ConstitutionProposalCardProps> = {},
  options: { canAnswer?: boolean; words?: string; fontScale?: number } = {},
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let now = 1_000;
  const restoreClock = setMergeGuardClockForTesting(() => now);
  for (const mock of [mocks.answer, mocks.retry, mocks.follow, mocks.announce, mocks.openTarget]) {
    mock.mockReset();
  }
  mocks.follow.mockReturnValue(Effect.never);
  mocks.fontScale = options.fontScale ?? 1;
  const registry = AtomRegistry.make();
  registry.set(connectedSince, 0);
  const work = constitutionProposalWorkAtom(scopedThreadKey(ENV, HELPER));
  if (options.words) {
    registry.update(work, (current) => ({
      ...current,
      words: options.words!,
      wordsCard: first.id,
      editing: true,
    }));
  }
  const snapshotOf = (...items: CoordinatorNeedsYouItem[]) =>
    ({
      sequence: 1,
      waits: [],
      decisions: [],
      needsYou: items,
    }) as unknown as CoordinatorQueueSnapshot;
  const snapshots = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
    AsyncResult.success(snapshotOf(first)),
  ).pipe(Atom.keepAlive);
  const permission = Atom.make(options.canAnswer ?? true);
  const queues = {
    threadSnapshotAtom: () => snapshots,
    answerNeedsYouBatch: { run: mocks.answer, permissionAtom: () => permission },
    retrySteer: { run: mocks.retry, permissionAtom: () => permission },
    followThreadQueue: { run: mocks.follow },
  } as unknown as ConstitutionProposalCardProps["queues"];
  const container = document.createElement("div");
  // Only an element of the document can take the focus.
  document.body.append(container);
  const root = createRoot(container);
  const render = (item = first) =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <ConstitutionProposalCard environmentId={ENV} item={item} queues={queues} {...props} />
        </RegistryContext.Provider>,
      ),
    );
  await render();
  now += MERGE_ACTION_SETTLE_MS;
  const button = (label: string) => {
    const found = [...container.querySelectorAll("button")].find(
      (entry) => entry.getAttribute("aria-label") === label,
    );
    if (!found) throw new Error(`No button "${label}" in: ${container.textContent}`);
    return found;
  };
  return {
    registry,
    container,
    button,
    text: () => container.textContent ?? "",
    labels: () =>
      [...container.querySelectorAll("div[aria-label]")].map((row) =>
        row.getAttribute("aria-label"),
      ),
    wait: (ms: number) => (now += ms),
    settled: () => (now += MERGE_ACTION_SETTLE_MS),
    publish: (...items: CoordinatorNeedsYouItem[]) =>
      act(async () => registry.set(snapshots, AsyncResult.success(snapshotOf(...items)))),
    /** The thread view and the alert sheet show one card at a time. */
    show: render,
    connect: (since: number | null) => act(async () => registry.set(connectedSince, since)),
    tap: (label: string) =>
      act(async () => {
        const target = button(label);
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        target.click();
      }),
    /** The finger goes down on a button. */
    press: (label: string) => act(async () => mocks.buttons.get(label)!.onPressIn?.()),
    /** The finger goes up. React Native does not look at `disabled` here, as a browser does. */
    release: (label: string) => act(async () => mocks.buttons.get(label)!.onPress()),
    /** The heights that the phone reports for the lines on the screen now. */
    measure: (view: number, lines: number) =>
      act(async () => {
        mocks.scroll.onLayout!({ nativeEvent: { layout: { height: view } } });
        mocks.marker!({ nativeEvent: { layout: { y: lines, height: 0 } } });
      }),
    scroll: (
      y: number,
      content: number,
      event: "onScroll" | "onScrollBeginDrag" | "onScrollEndDrag" = "onScroll",
    ) =>
      act(async () =>
        mocks.scroll[event]!({
          nativeEvent: { contentOffset: { y }, contentSize: { height: content } },
        }),
      ),
    type: (value: string) =>
      act(async () => {
        const input = container.querySelector("textarea")!;
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }),
    work: () => registry.get(work),
    sent: () => mocks.answer.mock.calls.map(([, call]) => call),
    snapshotOf,
    [Symbol.dispose]() {
      act(() => root.unmount());
      container.remove();
      registry.dispose();
      restoreClock();
      vi.unstubAllGlobals();
    },
  };
}
const saves = (item: CoordinatorNeedsYouItem) => Effect.succeed({ items: [item], decisions: [] });

describe("ConstitutionProposalCard", () => {
  it("shows each changed line with a sign and with words for the screen reader", async () => {
    using card = await setup();
    expect(card.text()).toContain("New rules for Owner: Shop");
    expect(card.text()).toContain("Instructions (THREAD.md)");
    expect(card.text()).toContain("\u2212Merge now.");
    expect(card.text()).toContain("+Merge when it is clean.");
    expect(card.labels()).toEqual([
      "Not changed: Ask first.",
      "Removed: Merge now.",
      "Added: Merge when it is clean.",
    ]);
    expect(card.text()).not.toContain("Update the app");
  });

  it("labels Instructions before the Role prompt", async () => {
    const texts = {
      promptSnapshot: { before: "You lead.", after: "You lead and ask." },
      threadDoc: { before: "", after: "Short messages." },
    };
    using card = await setup(proposalItem({}, texts));
    const text = card.text();
    expect(text).toContain("New role prompt and rules for Owner: Shop");
    expect(text.indexOf("Role prompt")).toBeLessThan(text.indexOf("You lead and ask."));
    expect(text).toContain("Instructions (THREAD.md)");
    expect(text).toContain("Role prompt");
    expect(text.indexOf("Short messages.")).toBeLessThan(text.indexOf("Role prompt"));
    expect(text.indexOf("Instructions (THREAD.md)")).toBeLessThan(text.indexOf("Short messages."));
  });

  it("counts the instruction lines before it reveals the role prompt", async () => {
    using card = await setup(
      proposalItem(
        {},
        {
          threadDoc: { before: "", after: numbered(31).join("\n") },
          promptSnapshot: { before: "", after: "Review every change." },
        },
      ),
    );
    expect(card.labels()).toHaveLength(30);
    expect(card.text()).not.toContain("Review every change.");
    expect(card.button(APPLY).disabled).toBe(true);
    await card.tap("Show the other 2 lines");
    expect(card.labels()).toHaveLength(32);
    expect(card.text()).toContain("Review every change.");
  });

  it("shows markup, links and hidden characters as plain text", async () => {
    const after = "<b>x</b> [link](https://example.com) ![i](https://example.com/i.png) \u202Eabc";
    using card = await setup(proposalItem({}, { threadDoc: { before: "", after } }));
    expect(card.text()).toContain(after.replace("\u202E", "[U+202E]"));
    expect(card.container.querySelector("a, img, b")).toBeNull();
  });

  it("applies the version that the person sees, one time", async () => {
    using card = await setup();
    mocks.answer.mockReturnValue(saves(closedAs("apply")));
    await card.tap(APPLY);
    expect(card.sent()).toEqual([
      {
        environmentId: ENV,
        input: {
          threadId: HELPER,
          items: [{ id: "card-1", expectedRevision: 1, chosenOptionId: "apply" }],
        },
      },
    ]);
    expect(card.text()).toContain("AppliedOwner: Shop has the new text.");
    expect(card.container.querySelector(`[aria-label="${APPLY}"]`)).toBeNull();
  });

  it("keeps Apply off until all lines of a long change are open, and says why", async () => {
    const texts = { threadDoc: { before: "", after: numbered(518).join("\n") } };
    using card = await setup(proposalItem({}, texts));
    expect(card.labels()).toHaveLength(30);
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.text()).toContain("Read to the last line. Then you can apply it.");
    await card.tap("Show 200 more of 488 lines");
    expect(card.labels()).toHaveLength(230);
    await card.tap("Show 200 more of 288 lines");
    expect(card.button(APPLY).disabled).toBe(true);
    await card.tap("Show the other 88 lines");
    expect(card.labels()).toHaveLength(518);
    expect(card.button(APPLY).disabled).toBe(false);
    expect(card.text()).not.toContain("Read to the last line");
  });

  it("says when the two texts are too long to compare", async () => {
    const texts = {
      threadDoc: { before: "a\n".repeat(3_000), after: numbered(1_600).join("\n") },
    };
    using card = await setup(proposalItem({}, texts));
    expect(card.text()).toContain("They can be nearly the same.");
  });

  it("folds a newer proposal again, says it, and ignores a tap in that moment", async () => {
    const long = (count: number) => ({
      threadDoc: { before: "", after: numbered(count).join("\n") },
    });
    using card = await setup(proposalItem({}, long(38)));
    await card.tap("Show the other 8 lines");
    expect(card.button(APPLY).disabled).toBe(false);
    await card.publish(proposalItem({ revision: 2 as never }, long(50)));
    expect(card.text()).toContain("The helper sent a newer proposal.");
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.labels()).toHaveLength(38);
    await card.tap(NEWER);
    expect(card.labels()).toHaveLength(30);

    await card.publish(proposalItem({ revision: 3 as never }));
    await card.tap(NEWER);
    mocks.answer.mockReturnValue(saves(closedAs("apply")));
    card.wait(MERGE_ACTION_SETTLE_MS - 1);
    await card.tap(APPLY);
    expect(card.sent()).toEqual([]);
    card.wait(MERGE_ACTION_SETTLE_MS * 3);
    await card.tap(APPLY);
    expect(card.sent()[0].input.items[0].expectedRevision).toBe(3);
  });

  it("shows the reason of a refusal without its technical frame", async () => {
    using card = await setup();
    const reason = "The helper sent a newer proposal. Read it first.";
    mocks.answer.mockReturnValue(
      Effect.fail(new CoordinatorQueueConflictError({ entity: "needs_you", id: "card-1", reason })),
    );
    await card.tap(APPLY);
    expect(card.text()).toContain(reason);
    expect(card.text()).not.toContain("conflict");
    expect(card.button(APPLY).disabled).toBe(false);
  });

  it("does not say Applied after a lost reply until the server does", async () => {
    using card = await setup();
    mocks.answer.mockReturnValue(LOST);
    const read = Promise.withResolvers<void>();
    let until: ((snapshot: CoordinatorQueueSnapshot) => boolean) | undefined;
    mocks.follow.mockImplementation((_registry: unknown, input: { until: typeof until }) => {
      until = input.until;
      return Effect.promise(() => read.promise);
    });
    await card.tap(APPLY);
    expect(card.text()).toContain("This card checks the result with the server.");
    expect(card.text()).not.toContain("Applied");
    expect(card.button(APPLY).disabled).toBe(true);
    await act(async () => {
      until!(card.snapshotOf(closedAs("apply")));
      read.resolve();
    });
    expect(card.text()).toContain("Applied");
    expect(card.sent()).toHaveLength(1);
  });

  it("gives the buttons back when the server still has the open card", async () => {
    using card = await setup();
    mocks.answer.mockReturnValue(LOST);
    mocks.follow.mockImplementation(
      (_registry: unknown, { until }: { until: (snapshot: CoordinatorQueueSnapshot) => boolean }) =>
        Effect.sync(() => void until(card.snapshotOf(proposalItem()))),
    );
    await card.tap(APPLY);
    expect(card.text()).toContain("The server did not save your last tap yet.");
    expect(card.button(APPLY).disabled).toBe(false);
  });

  it("sends the words of a change, and keeps them after an error", async () => {
    using card = await setup();
    await card.tap("Change it");
    expect(card.button("Send to the helper").disabled).toBe(true);
    await card.type("  Keep the merge rule. ");
    mocks.answer.mockReturnValue(
      Effect.fail(
        new CoordinatorQueueValidationError({ field: "humanNote", reason: "The server is busy." }),
      ),
    );
    await card.tap("Send to the helper");
    expect(card.text()).toContain("The server is busy.");
    expect(card.container.querySelector("textarea")!.value).toBe("  Keep the merge rule. ");

    mocks.answer.mockReturnValue(saves(closedAs("change", "Keep the merge rule.")));
    await card.tap("Send to the helper");
    expect(card.sent()[1].input.items[0]).toEqual({
      id: "card-1",
      expectedRevision: 1,
      chosenOptionId: "change",
      humanNote: "Keep the merge rule.",
    });
    expect(card.text()).toContain(
      "You asked for a changeNothing was saved. The helper makes a new proposal.Keep the merge rule.",
    );
    expect(card.text()).not.toContain("The helper did not get your words");
    // The next proposal starts with an empty field.
    expect(card.work()).toMatchObject({ words: "", editing: false });
  });

  it("keeps the words when another device closes the card", async () => {
    using card = await setup(proposalItem(), {}, { words: "Shorter, please." });
    await card.publish(closedAs("outdated"));
    expect(card.text()).toContain("Not applied");
    expect(card.text()).toContain("The helper did not get your words:Shorter, please.");
  });

  it("shows unsent words on the last closed card, where only that card is on the screen", async () => {
    const next = (overrides: Partial<CoordinatorNeedsYouItem> = {}) =>
      proposalItem({
        id: "card-2" as never,
        createdAt: "2026-12-29T01:00:00.000Z" as never,
        ...overrides,
      });
    using card = await setup();
    await card.tap("Change it");
    await card.type("Shorter, please.");
    await card.publish(closedAs("outdated"), next());
    await card.show(next());
    expect(card.container.querySelector("textarea")!.value).toBe("Shorter, please.");
    await card.tap("Cancel");
    expect(card.text()).not.toContain("Shorter, please.");

    // Another device discards the second card. No text field can show the words now.
    const discarded = next({ status: "dismissed", chosenOptionId: "discard" as never });
    await card.publish(closedAs("outdated"), discarded);
    expect(card.text()).toContain("Discarded");
    expect(card.text()).toContain("The helper did not get your words:Shorter, please.");
  });

  it("keeps the first lines and blocks every decision until the person asks for the latest revision", async () => {
    using card = await setup();
    const replacement = (revision: number) =>
      proposalItem(
        { revision: revision as never },
        { threadDoc: { before: "", after: `New ${revision}` } },
      );
    // The list leads the snapshot.
    await card.show(replacement(2));
    expect(card.text()).toContain("Merge when it is clean.");
    expect(card.text()).not.toContain("New 2");
    for (const label of [APPLY, "Change it", "Discard"]) {
      expect(card.button(label).disabled).toBe(true);
      await card.release(label);
    }
    expect(card.sent()).toEqual([]);
    expect(card.container.querySelector("textarea")).toBeNull();
    await card.publish(replacement(3));
    await card.tap(NEWER);
    expect(card.text()).toContain("New 3");
    expect(card.text()).not.toContain("Merge when it is clean.");
    await card.publish(replacement(4));
    await card.publish(closedAs("discard"));
    expect(card.text()).toContain("Discarded");
    expect(card.text()).not.toContain(NEWER);
  });

  it("keeps a draft while the new revision waits, without sending it", async () => {
    using card = await setup(proposalItem(), {}, { words: "Keep this." });
    await card.publish(proposalItem({ revision: 2 as never }));
    expect(card.button("Send to the helper").disabled).toBe(true);
    await card.release("Send to the helper");
    expect(card.sent()).toEqual([]);
    await card.tap(NEWER);
    expect(card.container.querySelector("textarea")!.value).toBe("Keep this.");
    expect(card.button("Send to the helper").disabled).toBe(false);
  });

  it("checks the current height when Apply ends, even before a render", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    await card.measure(250, 240);
    expect(card.button(APPLY).disabled).toBe(false);
    await card.press(APPLY);
    await act(async () => {
      mocks.scroll.onLayout!({ nativeEvent: { layout: { height: 160 } } });
      mocks.buttons.get(APPLY)!.onPress();
    });
    expect(card.sent()).toEqual([]);
    expect(card.button(APPLY).disabled).toBe(true);
  });

  it("waits for the new viewport even if the lines report their height first", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    await card.measure(250, 200);
    await card.publish(proposalItem({ revision: 2 as never }));
    await card.tap(NEWER);
    await act(async () => mocks.marker!({ nativeEvent: { layout: { y: 200, height: 0 } } }));
    expect(card.button(APPLY).disabled).toBe(true);
    await card.measure(160, 200);
    expect(card.button(APPLY).disabled).toBe(true);
    await card.measure(250, 200);
    expect(card.button(APPLY).disabled).toBe(false);
  });

  it("never puts a new draft on the preceding card while the snapshot lags", async () => {
    const old = closedAs("outdated");
    using card = await setup(old);
    const next = proposalItem({ id: "card-2" as never });
    await card.show(next);
    await card.tap("Change it");
    await card.type("Keep this.");
    await card.show(old);
    expect(card.text()).not.toContain("Keep this.");
    await card.show(next);
    expect(card.container.querySelector("textarea")!.value).toBe("Keep this.");
  });

  it("does not send the same words from the next list card while their receipt is missing", async () => {
    using card = await setup(proposalItem(), {}, { words: "Keep this." });
    const reply = Promise.withResolvers<unknown>();
    mocks.answer.mockReturnValue(Effect.promise(() => reply.promise));
    await card.tap("Send to the helper");
    const next = proposalItem({ id: "card-2" as never });
    await card.show(next);
    expect(card.button("Send to the helper").disabled).toBe(true);
    await card.release("Send to the helper");
    expect(card.sent()).toHaveLength(1);
    const saved = closedAs("change", "Keep this.");
    await card.publish(saved, next);
    expect(card.container.querySelector("textarea")!.value).toBe("");
    await card.type("Keep this.");
    await act(async () => reply.resolve({ items: [saved] }));
    expect(card.container.querySelector("textarea")!.value).toBe("Keep this.");
    expect(card.button("Send to the helper").disabled).toBe(false);
  });

  it("does not offer saved words again after a lost reply, but keeps an identical new draft", async () => {
    using card = await setup(proposalItem(), {}, { words: "Keep this." });
    const saved = { ...closedAs("change", "Keep this."), steerStatus: "sent" as const };
    const next = proposalItem({
      id: "card-2" as never,
      createdAt: "2026-12-29T01:00:00.000Z" as never,
    });
    const discarded = { ...next, status: "dismissed" as const, chosenOptionId: "discard" };
    await card.publish(saved, discarded);
    await card.show(discarded);
    expect(card.text()).not.toContain("The helper did not get your words");
    await card.publish(saved, next);
    await card.show(next);
    expect(card.button("Send to the helper").disabled).toBe(true);
    await card.type("Keep this.");
    await card.publish(saved, discarded);
    expect(card.text()).toContain("The helper did not get your words:Keep this.");
  });

  const failed = {
    ...closedAs("change", "Shorter."),
    steerStatus: "failed" as const,
    steerError: "Helper stopped.",
  };
  it("retries only the recorded delivery once and keeps a separate draft", async () => {
    using card = await setup(failed, {}, { words: "Another draft." });
    expect(card.text()).toContain("The helper did not get your words.");
    expect(card.text()).toContain("Shorter.");
    expect(card.text()).toContain("Helper stopped.");
    expect(card.text()).not.toContain("makes a new proposal");
    const reply = Promise.withResolvers<unknown>();
    mocks.retry.mockReturnValue(Effect.promise(() => reply.promise));
    await card.tap(RETRY);
    await card.release(RETRY);
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(mocks.retry.mock.calls[0]![1]).toEqual({
      environmentId: ENV,
      input: { targetKind: "needs_you", id: failed.id },
    });
    await act(async () =>
      reply.resolve({
        targetKind: "needs_you",
        item: { ...failed, steerStatus: "sent", steerError: null },
      }),
    );
    expect(card.sent()).toEqual([]);
    expect(card.text()).toContain("The helper makes a new proposal.");
    expect(card.text()).not.toContain(RETRY);
    expect(card.work().words).toBe("Another draft.");
  });

  it("keeps the saved words after another failed delivery and a refused retry", async () => {
    using card = await setup(failed);
    mocks.retry.mockReturnValueOnce(
      Effect.succeed({
        targetKind: "needs_you",
        item: { ...failed, updatedAt: "2026-12-29T01:00:00.000Z", steerError: "Helper busy." },
      }),
    );
    await card.tap(RETRY);
    expect(card.text()).toContain("Helper busy.");
    expect(card.text()).toContain("Shorter.");
    expect(card.button(RETRY).disabled).toBe(false);
    mocks.retry.mockReturnValueOnce(
      Effect.fail(new CoordinatorQueueValidationError({ field: "id", reason: "Try later." })),
    );
    await card.tap(RETRY);
    expect(card.text()).toContain("Try later.");
    expect(card.text()).toContain("Shorter.");
    expect(card.button(RETRY).disabled).toBe(false);
    expect(card.sent()).toEqual([]);
    await card.publish({ ...failed, steerStatus: "sent", steerError: null });
    expect(card.text()).not.toContain("Try later.");
    expect(card.text()).not.toContain(RETRY);
  });

  it("checks a lost retry without repeating it", async () => {
    using card = await setup(failed);
    mocks.retry.mockReturnValue(LOST);
    mocks.follow.mockImplementation(
      (_registry: unknown, { until }: { until: (snapshot: CoordinatorQueueSnapshot) => boolean }) =>
        Effect.sync(
          () => void until(card.snapshotOf({ ...failed, steerStatus: "sent", steerError: null })),
        ),
    );
    await card.tap(RETRY);
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(card.text()).not.toContain(RETRY);
    expect(card.text()).toContain("Shorter.");
  });

  it("shows a failed reply ahead of the pending snapshot and gates retry by connection and permission", async () => {
    using card = await setup(proposalItem(), {}, { words: "Shorter." });
    mocks.answer.mockReturnValue(saves(failed));
    await card.tap("Send to the helper");
    await card.publish({ ...failed, steerStatus: "pending", steerError: null });
    expect(card.button(RETRY).disabled).toBe(false);
    await card.connect(null);
    expect(card.button(RETRY).disabled).toBe(true);
    await card.release(RETRY);
    expect(mocks.retry).not.toHaveBeenCalled();
  });

  it("disables delivery on a read-only connection", async () => {
    using card = await setup(failed, {}, { canAnswer: false });
    expect(card.button(RETRY).disabled).toBe(true);
    expect(card.text()).toContain("Shorter.");
  });

  it("does not promise a new proposal before delivery", async () => {
    using card = await setup({ ...failed, steerStatus: "pending", steerError: null });
    expect(card.text()).toContain("Sending your words to the helper.");
    expect(card.text()).not.toContain("makes a new proposal");
    expect(card.text()).not.toContain(RETRY);
  });

  it("discards at once", async () => {
    using card = await setup();
    mocks.answer.mockReturnValue(saves(closedAs("discard")));
    await card.tap("Discard");
    expect(card.sent()[0].input.items[0].chosenOptionId).toBe("discard");
    expect(card.text()).toContain("DiscardedNothing was saved.");
  });

  it.each([
    ["apply", "Applied"],
    ["discard", "Discarded"],
    ["ended", "Ended"],
  ])("shows the result %s on a closed card, and the way to the thread", async (choice, result) => {
    using card = await setup(closedAs(choice), { onOpenTarget: mocks.openTarget });
    expect(card.text()).toContain(result);
    expect([...card.container.querySelectorAll("button")]).toHaveLength(1);
    await card.tap("Open Owner: Shop");
    expect(mocks.openTarget).toHaveBeenCalledOnce();
  });

  it.each([
    ["change", "You asked for a change"],
    ["outdated", "Not applied"],
  ])("keeps the person in the helper thread after %s", async (choice, result) => {
    using card = await setup(closedAs(choice), { onOpenTarget: mocks.openTarget });
    expect(card.text()).toContain(result);
    expect(card.container.querySelector("button")).toBeNull();
  });

  it("turns the buttons off without a connection and with old data", async () => {
    using card = await setup();
    await card.connect(null);
    expect(card.text()).toContain("Not connected");
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.button("Discard").disabled).toBe(true);
    await card.connect(Number.MAX_SAFE_INTEGER);
    expect(card.button(APPLY).disabled).toBe(true);
    await card.connect(0);
    expect(card.button(APPLY).disabled).toBe(false);
  });

  it("lets the person write without a connection, and sends only after it is back", async () => {
    using card = await setup();
    await card.connect(null);
    await card.tap("Change it");
    await card.type("Keep the first rule.");
    expect(card.button("Send to the helper").disabled).toBe(true);
    await card.tap("Send to the helper");
    expect(card.sent()).toEqual([]);
    await card.connect(0);
    expect(card.container.querySelector("textarea")!.value).toBe("Keep the first rule.");
    expect(card.button("Send to the helper").disabled).toBe(false);
  });

  it("is read-only without the right to answer", async () => {
    using card = await setup(proposalItem(), {}, { canAnswer: false });
    expect(card.text()).toContain("This connection is read-only.");
    expect([...card.container.querySelectorAll("button")].every((entry) => entry.disabled)).toBe(
      true,
    );
  });

  it("locks the card while another surface sends", async () => {
    using card = await setup();
    await act(async () =>
      card.registry.set(inFlightAtom, new Set([JSON.stringify([ENV, "needs_you", "card-1"])])),
    );
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.button("Discard").disabled).toBe(true);
  });

  it("keeps Apply off above the composer until the last line was on the screen", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    expect(mocks.scroll.scrollEventThrottle).toBeLessThan(17);
    await card.measure(250, 900);
    await card.scroll(300, 900);
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.text()).toContain("Read to the last line. Then you can apply it.");
    await card.scroll(650, 900);
    await card.scroll(0, 900);
    expect(card.button(APPLY).disabled).toBe(false);
  });

  describe("when a newer proposal arrives", () => {
    const second = (extra = "") =>
      proposalItem(
        { revision: 2 as never },
        { threadDoc: { before: "Ask first.", after: `Never ask.${extra}` } },
      );
    async function readFirst() {
      const card = await setup(proposalItem(), { maxHeight: 400 });
      const scrollTo = vi.fn();
      mocks.scroll.ref!.current = { scrollTo };
      await card.measure(250, 900);
      await card.scroll(650, 900);
      expect(card.button(APPLY).disabled).toBe(false);
      return Object.assign(card, { scrollTo });
    }

    it("starts at its first line, with Apply off", async () => {
      using card = await readFirst();
      card.scrollTo.mockClear();
      await card.publish(second());
      await card.tap(NEWER);
      expect(card.scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 0, animated: false });
      expect(card.button(APPLY).disabled).toBe(true);
    });

    it("ignores a late scroll event and an old height of the first proposal", async () => {
      using card = await readFirst();
      const oldMarker = mocks.marker!;
      await card.publish(second());
      await card.tap(NEWER);
      await card.scroll(650, 900);
      await act(async () => oldMarker({ nativeEvent: { layout: { y: 200, height: 0 } } }));
      expect(card.button(APPLY).disabled).toBe(true);

      // The new lines have the same height, and the last scroll event is still on its way.
      await card.measure(250, 900);
      await card.scroll(650, 900);
      expect(card.button(APPLY).disabled).toBe(true);
      await card.scroll(0, 900);
      await card.scroll(650, 900);
      expect(card.button(APPLY).disabled).toBe(false);
    });

    it("ignores an event with the height of fewer lines", async () => {
      const long = { threadDoc: { before: "", after: numbered(40).join("\n") } };
      using card = await setup(proposalItem({}, long), { maxHeight: 400 });
      await card.measure(250, 900);
      await card.tap("Show the other 10 lines");
      await card.scroll(650, 900);
      await card.measure(250, 1_200);
      expect(card.button(APPLY).disabled).toBe(true);
      await card.scroll(650, 900);
      expect(card.button(APPLY).disabled).toBe(true);
      await card.scroll(950, 1_200);
      expect(card.button(APPLY).disabled).toBe(false);
    });

    it("counts no late event of the first proposal before the new height is there", async () => {
      using card = await setup(proposalItem(), { maxHeight: 400 });
      await card.measure(250, 900);
      await card.publish(second());
      await card.tap(NEWER);
      await card.scroll(650, 900);
      await card.measure(250, 900);
      expect(card.button(APPLY).disabled).toBe(true);
    });

    it("needs a new touch when it arrives under a scrolling finger", async () => {
      using card = await readFirst();
      await card.scroll(640, 900, "onScrollBeginDrag");
      await card.publish(second());
      await card.tap(NEWER);
      await card.measure(250, 900);
      // The card goes to its start, and the finger pulls it back to the end.
      await card.scroll(0, 900);
      await card.scroll(650, 900);
      await card.scroll(650, 900, "onScrollEndDrag");
      expect(card.button(APPLY).disabled).toBe(true);

      await card.scroll(650, 900, "onScrollBeginDrag");
      await card.scroll(650, 900, "onScrollEndDrag");
      expect(card.button(APPLY).disabled).toBe(false);
    });

    it("ends a press also when a second finger touches another button", async () => {
      using card = await readFirst();
      await card.press(APPLY);
      await card.publish(second());
      await card.tap(NEWER);
      await card.measure(250, 200);
      card.wait(MERGE_ACTION_SETTLE_MS * 4);
      await card.press("Discard");
      await card.release(APPLY);
      expect(card.sent()).toEqual([]);
    });

    it("keeps no old press of one button for another one", async () => {
      using card = await readFirst();
      // The finger slides off the button, so no release comes.
      await card.press(APPLY);
      await card.publish(second());
      await card.tap(NEWER);
      card.wait(MERGE_ACTION_SETTLE_MS * 4);
      mocks.answer.mockReturnValue(saves(closedAs("discard")));
      await card.release("Discard");
      expect(card.sent()).toHaveLength(1);
    });

    it("needs no scroll when all lines fit", async () => {
      using card = await readFirst();
      await card.publish(second());
      await card.tap(NEWER);
      await card.measure(250, 200);
      expect(card.button(APPLY).disabled).toBe(false);
    });

    it.each([
      ["Apply", APPLY],
      ["Discard", "Discard"],
    ])("sends nothing for a finger that is down on %s", async (_name, label) => {
      using card = await readFirst();
      mocks.answer.mockReturnValue(saves(closedAs("apply")));
      await card.press(label);
      await card.publish(second());
      await card.tap(NEWER);
      // Everything else allows the tap: the lines fit, and the pause after a change is over.
      await card.measure(250, 200);
      card.wait(MERGE_ACTION_SETTLE_MS * 4);
      await card.release(label);
      expect(card.sent()).toEqual([]);

      await card.press(label);
      await card.release(label);
      expect(card.sent()[0].input.items[0].expectedRevision).toBe(2);
    });

    it("does not send words that were for the first proposal", async () => {
      using card = await setup(proposalItem(), {}, { words: "Shorter, please." });
      await card.press("Send to the helper");
      await card.publish(second());
      await card.tap(NEWER);
      card.wait(MERGE_ACTION_SETTLE_MS * 4);
      await card.release("Send to the helper");
      expect(card.sent()).toEqual([]);
      expect(card.container.querySelector("textarea")!.value).toBe("Shorter, please.");
    });
  });

  it("turns Apply on when a short last step already ends on the screen", async () => {
    const texts = { threadDoc: { before: "", after: numbered(31).join("\n") } };
    using card = await setup(proposalItem({}, texts), { maxHeight: 400 });
    await card.measure(250, 900);
    await card.scroll(650, 900);
    await card.tap("Show the other 1 line");
    expect(card.button(APPLY).disabled).toBe(true);
    // One line is lower than the button that it replaces. No scroll event comes.
    await card.measure(250, 880);
    expect(card.button(APPLY).disabled).toBe(false);
  });

  it("does not count the scroll of the card to its text field", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    mocks.scroll.ref!.current = { scrollToEnd: vi.fn(), scrollTo: vi.fn() };
    await card.measure(250, 900);
    await card.tap("Change it");
    await act(async () => card.container.querySelector("textarea")!.focus());
    await card.scroll(850, 1_100);
    await card.tap("Cancel");
    await card.scroll(650, 900);
    await card.measure(250, 900);
    expect(card.button(APPLY).disabled).toBe(true);
  });

  it("keeps the comparison of one version when a later one takes too much time", async () => {
    using card = await setup();
    const before = card.labels();
    let minutes = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (minutes += 1) * 60_000);
    try {
      await card.publish(proposalItem());
      expect(card.labels()).toEqual(before);
      expect(card.text()).not.toContain("too long to compare");
      await card.publish(proposalItem({ revision: 2 as never }));
      await card.tap(NEWER);
      expect(card.text()).toContain("too long to compare");
    } finally {
      clock.mockRestore();
    }
  });

  it("never applies lines that are out of sight, also when the press skips the button state", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    await card.measure(250, 900);
    // A screen reader sends no start of the press.
    await card.release(APPLY);
    expect(card.sent()).toEqual([]);
    await card.scroll(650, 900);
    mocks.answer.mockReturnValue(saves(closedAs("apply")));
    await card.release(APPLY);
    expect(card.sent()).toHaveLength(1);
  });

  it("shows the text field and Send when the keyboard takes room", async () => {
    using card = await setup(proposalItem(), { maxHeight: 400 });
    const scrollToEnd = vi.fn();
    await card.tap("Change it");
    mocks.scroll.ref!.current = { scrollToEnd };
    await act(async () => mocks.scroll.onLayout!({ nativeEvent: { layout: { height: 200 } } }));
    expect(scrollToEnd).not.toHaveBeenCalled();
    await act(async () => card.container.querySelector("textarea")!.focus());
    await act(async () => mocks.scroll.onLayout!({ nativeEvent: { layout: { height: 120 } } }));
    expect(scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it.each([
    [1, false],
    [2, true],
  ])("at text size %s, scrolls the buttons with the lines: %s", async (fontScale, scrolls) => {
    using card = await setup(proposalItem(), { maxHeight: 400 }, { fontScale });
    expect(card.container.querySelector("section")!.contains(card.button(APPLY))).toBe(scrolls);
  });
});
