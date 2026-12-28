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
  follow: vi.fn(),
  announce: vi.fn(),
  openTarget: vi.fn(),
  fontScale: 1,
  scroll: {} as {
    ref?: { current: unknown };
    onLayout?: (event: object) => void;
    onContentSizeChange?: (width: number, height: number) => void;
    onScroll?: (event: object) => void;
    scrollEventThrottle?: number;
  },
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
  View: ({ children, accessibilityLabel }: Children & { accessibilityLabel?: string }) => (
    <div aria-label={accessibilityLabel}>{children}</div>
  ),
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
  ) => (
    <button
      type="button"
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      onMouseDown={props.onPressIn}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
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
  for (const mock of [mocks.answer, mocks.follow, mocks.announce, mocks.openTarget]) {
    mock.mockReset();
  }
  mocks.follow.mockReturnValue(Effect.never);
  mocks.fontScale = options.fontScale ?? 1;
  const registry = AtomRegistry.make();
  registry.set(connectedSince, 0);
  const work = constitutionProposalWorkAtom(scopedThreadKey(ENV, HELPER));
  if (options.words) {
    registry.update(work, (current) => ({ ...current, words: options.words!, editing: true }));
  }
  const snapshotOf = (item: CoordinatorNeedsYouItem) =>
    ({
      sequence: 1,
      waits: [],
      decisions: [],
      needsYou: [item],
    }) as unknown as CoordinatorQueueSnapshot;
  const snapshots = Atom.make<AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>>(
    AsyncResult.success(snapshotOf(first)),
  ).pipe(Atom.keepAlive);
  const permission = Atom.make(options.canAnswer ?? true);
  const queues = {
    threadSnapshotAtom: () => snapshots,
    answerNeedsYouBatch: { run: mocks.answer, permissionAtom: () => permission },
    followThreadQueue: { run: mocks.follow },
  } as unknown as ConstitutionProposalCardProps["queues"];
  const container = document.createElement("div");
  // Only an element of the document can take the focus.
  document.body.append(container);
  const root = createRoot(container);
  const render = () =>
    act(async () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <ConstitutionProposalCard environmentId={ENV} item={first} queues={queues} {...props} />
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
    publish: (item: CoordinatorNeedsYouItem) =>
      act(async () => registry.set(snapshots, AsyncResult.success(snapshotOf(item)))),
    connect: (since: number | null) => act(async () => registry.set(connectedSince, since)),
    tap: (label: string) =>
      act(async () => {
        const target = button(label);
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        target.click();
      }),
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
    expect(card.text()).toContain("\u2212Merge now.");
    expect(card.text()).toContain("+Merge when it is clean.");
    expect(card.labels()).toEqual([
      "Not changed: Ask first.",
      "Removed: Merge now.",
      "Added: Merge when it is clean.",
    ]);
    expect(card.text()).not.toContain("Update the app");
  });

  it("gives the role prompt and the rules a heading each", async () => {
    const texts = {
      promptSnapshot: { before: "You lead.", after: "You lead and ask." },
      threadDoc: { before: "", after: "Short messages." },
    };
    using card = await setup(proposalItem({}, texts));
    const text = card.text();
    expect(text).toContain("New role prompt and rules for Owner: Shop");
    expect(text.indexOf("Role prompt")).toBeLessThan(text.indexOf("You lead and ask."));
    expect(text.indexOf("Rules for this thread")).toBeLessThan(text.indexOf("Short messages."));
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
    expect(card.labels()).toHaveLength(30);

    await card.publish(proposalItem({ revision: 3 as never }));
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
    expect(card.text()).toContain("You asked for a changeKeep the merge rule.");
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
    const scrollTo = vi.fn();
    mocks.scroll.ref!.current = { scrollTo };
    const measure = (view: number, content: number) =>
      act(async () => {
        mocks.scroll.onLayout!({ nativeEvent: { layout: { height: view } } });
        mocks.scroll.onContentSizeChange!(300, content);
      });
    const scroll = (y: number) =>
      act(async () =>
        mocks.scroll.onScroll!({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 900 },
            layoutMeasurement: { height: 250 },
          },
        }),
      );
    expect(mocks.scroll.scrollEventThrottle).toBeLessThan(17);
    await measure(250, 900);
    await scroll(300);
    expect(card.button(APPLY).disabled).toBe(true);
    expect(card.text()).toContain("Read to the last line. Then you can apply it.");
    await scroll(650);
    await scroll(0);
    expect(card.button(APPLY).disabled).toBe(false);

    await card.publish(proposalItem({ revision: 2 as never }));
    expect(card.button(APPLY).disabled).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ y: 0, animated: false });
    await measure(250, 200);
    expect(card.button(APPLY).disabled).toBe(false);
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
