import "~/index.css";

import { scopedThreadKey, scopeThreadRef } from "@deva/client-runtime/environment";
import {
  constitutionProposalWorkAtom,
  hasConstitutionProposal,
  type ConstitutionProposalItem,
} from "@deva/client-runtime/state/constitution-proposal";
import {
  MERGE_ACTION_SETTLE_MS,
  setMergeGuardClockForTesting,
} from "@deva/client-runtime/state/merge-approval-card";
import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadConstitutionValidationError,
  ThreadId,
  type AwayDigest,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { awayCardAtom } from "~/state/awayNotifications";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import { environmentThreadShells } from "~/state/threads";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  createFixtureSnapshot,
  createPanelTestHarness,
} from "../../../test/coordinatorQueuesHarness";
import { act, render } from "../../../test/render";
import { AwayDigestDialog, AwayNotificationsHost } from "../queues/AwayNotificationsHost";
import { CoordinatorQueuesPanel } from "../queues/CoordinatorQueuesPanel";
import { ToastProvider } from "../ui/toast";
import { ThreadConstitutionProposal } from "./ThreadConstitutionProposal";
import { TuneWithAgent } from "./TuneWithAgent";

const ENV = EnvironmentId.make("env-tune");
const HELPER = ThreadId.make("helper");
const TARGET = ThreadId.make("target");
const HELPER_REF = scopeThreadRef(ENV, HELPER);
const HEADING = "New Constitution for Owner: Shop";
const numbered = (count: number, name = "Rule") =>
  Array.from({ length: count }, (_, index) => `${name} ${index + 1}`).join("\n");
const SHORT = { before: "Ask first.\nMerge now.", after: "Ask first.\nMerge when it is clean." };
const LONG = { before: "", after: numbered(60) };

function proposal(
  overrides: Partial<CoordinatorNeedsYouItem> = {},
  threadDoc = SHORT,
): ConstitutionProposalItem {
  const item: CoordinatorNeedsYouItem = {
    ...createFixtureSnapshot(HELPER).needsYou[0]!,
    id: CoordinatorNeedsYouId.make("card-1"),
    title: HEADING,
    summary: "Update the app if you do not see the change.",
    options: [],
    revision: PositiveInt.make(1),
    constitutionProposal: {
      targetThreadId: TARGET,
      targetTitle: "Owner: Shop",
      baseRevision: NonNegativeInt.make(3),
      threadDoc,
    },
    ...overrides,
  };
  if (!hasConstitutionProposal(item)) throw new Error("The sample has no proposal.");
  return item;
}
const newer = (revision: number, threadDoc = SHORT) =>
  proposal({ revision: PositiveInt.make(revision) }, threadDoc);
const closedAs = (chosenOptionId: string, humanNote: string | null = null) =>
  proposal({ status: "resolved", chosenOptionId, humanNote });
const snapshotOf = (sequence: number, item: CoordinatorNeedsYouItem): CoordinatorQueueSnapshot => ({
  ...createFixtureSnapshot(HELPER),
  sequence: NonNegativeInt.make(sequence),
  needsYou: [item],
});

const apply = () => page.getByRole("button", { name: "Apply the new text to Owner: Shop" });
const button = (name: string) => page.getByRole("button", { name, exact: true });
const box = () => page.getByRole("group", { name: HEADING });
/** Ends after the card saw the scroll. */
const scrollToEnd = () =>
  act(async () => {
    const element = box().element();
    const scrolled = new Promise((done) =>
      element.addEventListener("scroll", done, { once: true }),
    );
    element.scrollTop = element.scrollHeight;
    await scrolled;
  });
const showNewer = () => page.getByRole("button", { name: "Show the newer proposal" });

async function setup(
  first = proposal(),
  options: { canOperate?: boolean; words?: string; compact?: boolean } = {},
) {
  await page.viewport(1000, 700);
  let now = 10_000;
  const stack = new AsyncDisposableStack();
  stack.defer(setMergeGuardClockForTesting(() => now));
  const harness = stack.use(
    createPanelTestHarness({
      environmentId: ENV,
      threadId: HELPER,
      canOperate: options.canOperate ?? true,
      holdReplies: true,
      snapshot: snapshotOf(1, first),
      resolvedSnapshot: snapshotOf(1, first),
    }),
  );
  const work = constitutionProposalWorkAtom(scopedThreadKey(HELPER_REF));
  if (options.words !== undefined) {
    const words = options.words;
    harness.registry.update(work, (current) => ({
      ...current,
      words,
      wordsCard: first.id,
      editing: true,
    }));
  }
  const onOpenThread = vi.fn();
  stack.use(
    await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <ThreadConstitutionProposal
            threadRef={HELPER_REF}
            compact={options.compact ?? false}
            onOpenThread={onOpenThread}
          />
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    ),
  );
  await expect.element(page.getByRole("heading", { name: HEADING })).toBeVisible();
  let sequence = 1;
  const settle = () => void (now += MERGE_ACTION_SETTLE_MS * 4);
  settle();
  return {
    harness,
    onOpenThread,
    settle,
    sent: () => harness.resolveCalls,
    publish: (item: CoordinatorNeedsYouItem) =>
      act(() => harness.publishResolved(snapshotOf((sequence += 1), item))),
    reply: (item: CoordinatorNeedsYouItem) =>
      act(() => harness.reply(Effect.succeed({ items: [item], decisions: [] }))),
    fail: (error: unknown) => act(() => harness.reply(Effect.fail(error as never))),
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

const decision = (chosenOptionId: string, expectedRevision = 1, humanNote?: string) => ({
  threadId: HELPER,
  items: [{ id: "card-1", expectedRevision, chosenOptionId, ...(humanNote ? { humanNote } : {}) }],
});
const LOST = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: "lost" }),
});

describe("ThreadConstitutionProposal", () => {
  it("shows each line as plain text, with a sign and with words for a screen reader", async () => {
    const after =
      "Ask first.\n<b>x</b> [link](https://example.com) ![i](https://example.com/i) \u202Eabc";
    await using _card = await setup(proposal({}, { before: SHORT.before, after }));
    const lines = [...box().element().querySelectorAll("p")].map((line) => line.textContent);
    expect(lines).toEqual([
      "Not changed:Ask first.",
      "Removed:\u2212Merge now.",
      `Added:+${after.split("\n")[1]!.replace("\u202E", "[U+202E]")}`,
    ]);
    expect(box().element().querySelector("a, img, b")).toBeNull();
    await expect.element(page.getByText(/Update the app/)).not.toBeInTheDocument();
  });

  it("applies the version that the person sees one time, also for a double click", async () => {
    await using card = await setup();
    await userEvent.dblClick(apply());
    expect(card.sent()).toEqual([decision("apply")]);
    await expect.element(page.getByText("Applied")).not.toBeInTheDocument();
    await card.reply(closedAs("apply"));
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent("AppliedOwner: Shop has the new text.");
    await expect.element(apply()).not.toBeInTheDocument();
    await userEvent.click(button("Open Owner: Shop"));
    expect(card.onOpenThread).toHaveBeenCalledExactlyOnceWith(TARGET);
  });

  it("turns Apply on after all lines are open and the last one was on the screen", async () => {
    await using card = await setup(proposal({}, LONG));
    await expect.element(apply()).toBeDisabled();
    await expect.element(page.getByText(/^Read to the last line/)).toBeVisible();
    await scrollToEnd();
    await expect.element(apply()).toBeDisabled();
    await userEvent.click(button("Show the other 30 lines"));
    await expect.element(page.getByText("Rule 60")).toBeInTheDocument();
    await expect.element(apply()).toBeDisabled();
    await userEvent.click(box());
    await userEvent.keyboard("{End}");
    await expect.element(apply()).toBeEnabled();
    await userEvent.click(apply());
    expect(card.sent()).toEqual([decision("apply")]);
  });

  it("turns Apply off again when the last line goes out of sight before the person scrolls", async () => {
    await using card = await setup(proposal({}, { before: "", after: numbered(12) }));
    await expect.element(apply()).toBeEnabled();
    // The window gets lower while the person is in another tab.
    box().element().setAttribute("style", "max-height: 120px");
    await expect.element(apply()).toBeDisabled();
    await scrollToEnd();
    await expect.element(apply()).toBeEnabled();
    await userEvent.click(apply());
    expect(card.sent()).toEqual([decision("apply")]);
  });

  it("offers to send the saved note again only after a failed delivery", async () => {
    const item = closedAs("change", "Keep this.");
    await using card = await setup({ ...item, steerStatus: "pending" });
    await expect.element(page.getByText("Sending your words to the helper.")).toBeVisible();
    await expect.element(button("Send again")).not.toBeInTheDocument();
    await card.publish({ ...item, steerStatus: "failed", steerError: "Helper stopped." });
    await expect.element(page.getByText("The helper did not get your words.")).toBeVisible();
    await expect.element(page.getByText("Keep this.")).toBeVisible();
    await userEvent.dblClick(button("Send again"));
    expect(card.harness.retryCalls).toEqual([{ targetKind: "needs_you", id: item.id }]);
    await act(() =>
      card.harness.reply(
        Effect.succeed({ targetKind: "needs_you", item: { ...item, steerStatus: "sent" } }),
      ),
    );
    await expect.element(button("Send again")).not.toBeInTheDocument();
    await expect.element(page.getByText(/The helper makes a new proposal/)).toBeVisible();
    expect(card.sent()).toEqual([]);
  });

  it("keeps a new draft when the reply for the older proposal comes late", async () => {
    await using card = await setup(proposal(), { words: "Shorter." });
    await userEvent.click(button("Send to the helper"));
    await vi.waitFor(() => expect(card.sent()).toHaveLength(1));
    await card.publish(proposal({ id: CoordinatorNeedsYouId.make("card-2") }));
    const field = page.getByRole("textbox", { name: "What must the helper change?" });
    await expect.element(field).toBeEnabled();
    await userEvent.fill(field, "");
    await userEvent.fill(field, "Shorter.");
    await card.reply(closedAs("change", "Shorter."));
    await expect.element(field).toHaveValue("Shorter.");
  });

  it("keeps the old lines until the person asks for the newer proposal", async () => {
    await using card = await setup(proposal({}, LONG), { compact: true });
    await userEvent.click(button("Show the other 30 lines"));
    await scrollToEnd();
    await expect.element(apply()).toBeEnabled();
    const frame = page.getByRole("article").element();
    await card.publish(newer(2, { before: "", after: numbered(60, "Trap") }));
    await expect.element(page.getByText("The helper sent a newer proposal.")).toBeVisible();
    await expect.element(page.getByText("Rule 60")).toBeVisible();
    await expect.element(page.getByText("Trap 1", { exact: true })).not.toBeInTheDocument();
    for (const name of ["Apply the new text to Owner: Shop", "Change it", "Discard"]) {
      await expect.element(button(name)).toBeDisabled();
    }

    // The second click of a double click hits no decision.
    await userEvent.dblClick(showNewer());
    await expect.element(page.getByText("Trap 1", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Trap 31")).not.toBeInTheDocument();
    await expect.element(showNewer()).not.toBeInTheDocument();
    expect([box().element().scrollTop, frame.scrollTop]).toEqual([0, 0]);
    await expect.element(apply()).toBeDisabled();
    await userEvent.click(button("Show the other 30 lines"));
    await scrollToEnd();
    card.settle();
    await userEvent.click(apply());
    expect(card.sent()).toEqual([decision("apply", 2)]);
  });

  it("starts the newer lines at the first one, and the fit of the old lines does not count", async () => {
    await using card = await setup(proposal(), { compact: true });
    await expect.element(apply()).toBeEnabled();
    await card.publish(newer(2, { before: "", after: numbered(28) }));
    // As in a very low window, where the card itself scrolls.
    const frame = page.getByRole("article").element() as HTMLElement;
    frame.style.maxHeight = "130px";
    frame.scrollTop = frame.scrollHeight;
    expect(frame.scrollTop).toBeGreaterThan(0);
    flushSync(() => (showNewer().element() as HTMLButtonElement).click());
    expect(frame.scrollTop).toBe(0);
    // Before the browser measures the new lines.
    expect(box().element().textContent).toContain("Rule 28");
    expect((apply().element() as HTMLButtonElement).disabled).toBe(true);
    await expect.element(page.getByText("Rule 28")).toBeInTheDocument();
    await expect.element(apply()).toBeDisabled();
  });

  it("keeps the words while a newer proposal waits, and sends them only after it is open", async () => {
    await using card = await setup(proposal(), { words: "Shorter." });
    await card.publish(newer(2));
    await expect.element(button("Send to the helper")).toBeDisabled();
    await expect.element(page.getByRole("textbox")).toHaveValue("Shorter.");
    await userEvent.click(showNewer());
    card.settle();
    await userEvent.click(button("Send to the helper"));
    expect(card.sent()).toEqual([decision("change", 2, "Shorter.")]);
  });

  it("shows the result at once when a waiting proposal ends", async () => {
    await using card = await setup();
    await card.publish(newer(2));
    await expect.element(showNewer()).toBeVisible();
    await card.publish(proposal({ ...closedAs("outdated"), revision: PositiveInt.make(2) }));
    await expect.element(page.getByText("Not applied")).toBeVisible();
    await expect.element(showNewer()).not.toBeInTheDocument();
  });

  it.each(["Apply the new text to Owner: Shop", "Discard", "Send to the helper"])(
    "sends nothing when a newer proposal arrives while Space is down on %s",
    async (name) => {
      await using card = await setup(
        proposal(),
        name === "Send to the helper" ? { words: "Shorter." } : {},
      );
      (button(name).element() as HTMLButtonElement).focus();
      await userEvent.keyboard("{ >}");
      await card.publish(newer(2));
      await expect.element(button(name)).toBeDisabled();
      await userEvent.keyboard("{/ }");
      expect(card.sent()).toEqual([]);
    },
  );

  it("decides nothing with a held Enter on the newer proposal, or in the pause after it", async () => {
    await using card = await setup();
    await card.publish(newer(2));
    (showNewer().element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter>4/}");
    await expect.element(apply()).toBeEnabled();
    await userEvent.click(apply());
    expect(card.sent()).toEqual([]);
    card.settle();
    await userEvent.click(apply());
    expect(card.sent()).toEqual([decision("apply", 2)]);
  });

  it("does not say Applied after a lost reply before the server does", async () => {
    await using card = await setup();
    await userEvent.click(apply());
    await card.fail(LOST);
    // The server still has the open card, so the person can click again.
    await expect.element(page.getByText(/did not save your last click yet/)).toBeVisible();
    await expect.element(page.getByText("Applied")).not.toBeInTheDocument();
    expect(card.sent()).toHaveLength(1);
    await expect.element(apply()).toBeEnabled();
    await card.publish(closedAs("apply"));
    await expect.element(page.getByText("Applied")).toBeVisible();
  });

  it("shows the reason of a refusal, and then that nothing was applied", async () => {
    await using card = await setup();
    await userEvent.click(apply());
    const reason = "The Constitution changed after this proposal. Nothing was saved.";
    await card.fail(
      new CoordinatorQueueConflictError({ entity: "needs_you", id: "card-1", reason }),
    );
    await expect.element(page.getByText(reason)).toBeVisible();
    await card.publish(closedAs("outdated"));
    await expect.element(page.getByText("Not applied")).toBeVisible();
    await expect.element(apply()).not.toBeInTheDocument();
  });

  it("sends the words of a change, and keeps words that the server did not take", async () => {
    await using card = await setup();
    await userEvent.click(button("Change it"));
    const field = page.getByRole("textbox", { name: "What must the helper change?" });
    await expect.element(field).toHaveFocus();
    await expect.element(button("Send to the helper")).toBeDisabled();
    await userEvent.type(field, "Keep the merge rule.");
    await userEvent.click(button("Cancel"));
    card.settle();
    await userEvent.click(button("Change it"));
    await expect.element(field).toHaveValue("Keep the merge rule.");
    card.settle();
    await userEvent.click(button("Send to the helper"));
    expect(card.sent()).toEqual([decision("change", 1, "Keep the merge rule.")]);
    // The other window was first.
    await card.fail(
      new CoordinatorQueueConflictError({ entity: "needs_you", id: "card-1", reason: "Closed." }),
    );
    await card.publish(closedAs("discard"));
    await expect.element(page.getByText("Discarded")).toBeVisible();
    await expect.element(page.getByText("The helper did not get your words:")).toBeVisible();
    await expect.element(page.getByText(/Keep the merge rule\./)).toBeVisible();
    // The thread shows only the last card, so that one keeps the words too.
    await card.publish(
      proposal({
        id: CoordinatorNeedsYouId.make("card-2"),
        status: "dismissed",
        chosenOptionId: "ended",
      }),
    );
    await expect.element(page.getByText("Ended")).toBeVisible();
    await expect.element(page.getByText(/Keep the merge rule\./)).toBeVisible();
  });

  it("turns the decision off without a connection and without the right to answer", async () => {
    {
      await using card = await setup(proposal(), { words: "Shorter." });
      await act(() => card.harness.setConnected(false));
      await expect.element(page.getByText("Not connected")).toBeVisible();
      await expect.element(button("Send to the helper")).toBeDisabled();
      await expect.element(page.getByRole("textbox")).toBeEnabled();
    }
    await using _card = await setup(proposal(), { canOperate: false });
    await expect.element(page.getByText(/^This connection is read-only/)).toBeVisible();
    for (const name of ["Apply the new text to Owner: Shop", "Change it", "Discard"]) {
      await expect.element(button(name)).toBeDisabled();
    }
  });
});

describe("a proposal in the lists", () => {
  const digest = {
    digestId: "digest-tune",
    windowStart: IsoDateTime.make("2026-12-29T00:00:00.000Z"),
    windowEnd: IsoDateTime.make("2026-12-29T08:00:00.000Z"),
    groups: [
      {
        key: "app",
        name: "app",
        needsYou: [proposal()],
        decisions: [],
        readyForReview: [],
        blockedOrFailed: [],
      },
    ],
    truncated: { needsYou: 0, decisions: 0, readyForReview: 0, blockedOrFailed: 0 },
  } as unknown as AwayDigest;

  it.each<[string, (harness: ReturnType<typeof createPanelTestHarness>) => ReactNode]>([
    ["Needs You of the thread", () => <CoordinatorQueuesPanel threadRef={HELPER_REF} />],
    ["the inbox", () => <CoordinatorQueuesPanel />],
    ["the alert", () => <AwayNotificationsHost />],
    [
      "the list after a break",
      ({ away }) => <AwayDigestDialog environmentId={ENV} digest={digest} runtime={away} />,
    ],
  ])("says in %s that it waits, and only opens the helper thread", async (place, ui) => {
    // The panel covers the chat in a small window.
    await page.viewport(420, 700);
    using harness = createPanelTestHarness({
      environmentId: ENV,
      threadId: HELPER,
      listed: true,
      snapshot: snapshotOf(1, proposal()),
      resolvedSnapshot: snapshotOf(1, proposal()),
    });
    if (place === "the alert") {
      harness.registry.set(awayCardAtom, { ...HELPER_REF, needsYouId: proposal().id });
    }
    useRightPanelStore.getState().open(HELPER_REF, "coordinator-queues");
    await using screen = await render(
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          {ui(harness)}
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>,
    );
    await expect.element(page.getByText(HEADING)).toBeVisible();
    for (const name of [/^Apply/, /^Discard/, /^Send/, /^Dismiss/]) {
      await expect.element(page.getByRole("button", { name })).not.toBeInTheDocument();
    }
    await userEvent.click(button(`Open: ${HEADING}`));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/${ENV}/${HELPER}`),
    );
    expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(HELPER_REF)]?.isOpen).toBe(
      false,
    );
    // Nothing lies over the chat any more.
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(harness.resolveCalls).toEqual([]);
  });
});

describe("TuneWithAgent", () => {
  const shell = (id: ThreadId, extra: object = {}) => ({
    environmentId: ENV,
    id,
    archivedAt: null,
    settledOverride: null,
    ...extra,
  });
  const helper = shell(HELPER, { constitutionSummary: { tunesThreadId: TARGET } });

  async function setupButton(
    options: { shells?: object[]; tune?: boolean; allowed?: boolean; threadId?: ThreadId } = {},
  ) {
    const stack = new AsyncDisposableStack();
    const harness = stack.use(createPanelTestHarness({ environmentId: ENV, threadId: TARGET }));
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(
          environmentThreadShells.quietThreadShellsAtom,
          (options.shells ?? [shell(TARGET)]) as never,
          { skipInitialRun: true },
        ),
      ],
    });
    stack.defer(() => registry.dispose());
    const run = vi.fn((..._call: unknown[]): Effect.Effect<unknown, unknown> => Effect.never);
    const permission = Atom.make(options.allowed ?? true);
    const config = Atom.make({
      environment: { capabilities: options.tune === false ? {} : { constitutionTune: true } },
    });
    const onOpenHelper = vi.fn();
    stack.use(
      await render(
        <RegistryContext value={registry}>
          <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
            <ToastProvider timeout={0}>
              <p>Drawer</p>
              <TuneWithAgent
                environmentId={ENV}
                threadId={options.threadId ?? TARGET}
                constitutionEnvironment={
                  { answerer: { run, permissionAtom: () => permission } } as never
                }
                serverEnvironment={{ configValueAtom: () => config } as never}
                onOpenHelper={onOpenHelper}
              />
            </ToastProvider>
          </CoordinatorQueuesRuntimeContext>
        </RegistryContext>,
      ),
    );
    await expect.element(page.getByText("Drawer")).toBeVisible();
    return { run, onOpenHelper, [Symbol.asyncDispose]: () => stack.disposeAsync() };
  }

  it.each([
    ["Tune with an agent", [shell(TARGET)]],
    ["Open the helper thread", [shell(TARGET), helper]],
  ])("%s asks the server one time and opens the helper", async (name, shells) => {
    await using view = await setupButton({ shells });
    const reply = Promise.withResolvers<{ threadId: ThreadId }>();
    view.run.mockReturnValue(Effect.promise(() => reply.promise));
    await userEvent.click(button(name));
    // The busy sign adds "Loading" to the name.
    await expect.element(page.getByRole("button", { name: new RegExp(name) })).toBeDisabled();
    reply.resolve({ threadId: HELPER });
    await vi.waitFor(() => expect(view.onOpenHelper).toHaveBeenCalledExactlyOnceWith(HELPER));
    expect(view.run.mock.calls.map(([, call]) => call)).toEqual([
      { environmentId: ENV, input: { threadId: TARGET, action: "tune" } },
    ]);
  });

  it.each([
    ["an old server", { tune: false }],
    ["no permission", { allowed: false }],
    ["a helper thread", { threadId: HELPER, shells: [shell(TARGET), helper] }],
  ])("has no button with %s", async (_name, options) => {
    await using _view = await setupButton(options);
    await expect.element(page.getByRole("button")).not.toBeInTheDocument();
  });

  it("is off for a closed thread, and says why", async () => {
    await using _view = await setupButton({
      shells: [shell(TARGET, { settledOverride: "settled" })],
    });
    await expect.element(button("Tune with an agent")).toBeDisabled();
    await expect.element(page.getByText(/^This thread is closed/)).toBeVisible();
  });

  it.each([
    [
      "the reason of the server",
      new ThreadConstitutionValidationError({ threadId: TARGET, reason: "Too many." }),
      "Too many.",
    ],
    ["a lost reply", LOST, /^The helper can be there already/],
  ])("shows %s and opens nothing", async (_name, error, text) => {
    await using view = await setupButton();
    view.run.mockReturnValue(Effect.fail(error));
    await userEvent.click(button("Tune with an agent"));
    await expect.element(page.getByText(text)).toBeVisible();
    expect(view.onOpenHelper).not.toHaveBeenCalled();
    expect(view.run).toHaveBeenCalledOnce();
    await expect.element(button("Tune with an agent")).toBeEnabled();
  });

  it("uses New Constitution heading for prompt-only and two-part proposals and puts Instructions (THREAD.md) before Role prompt", async () => {
    const twoPart = proposal({
      constitutionProposal: {
        targetThreadId: TARGET,
        targetTitle: "Owner: Shop",
        baseRevision: NonNegativeInt.make(3),
        promptSnapshot: { before: "You lead.", after: "You lead and verify." },
        threadDoc: SHORT,
      },
    });
    await using _view = await setup(twoPart);
    await expect.element(page.getByRole("heading", { name: HEADING })).toBeVisible();
    const text = box().element().textContent ?? "";
    expect(text).toContain("Instructions (THREAD.md)");
    expect(text).toContain("Role prompt");
    expect(text).not.toContain("Rules for this thread");
    expect(text.indexOf("Instructions (THREAD.md)")).toBeLessThan(text.indexOf("Role prompt"));
  });

  it("shows Instructions (THREAD.md) for document-only and Role prompt for prompt-only proposals", async () => {
    const docOnly = proposal({
      id: CoordinatorNeedsYouId.make("card-doc-only"),
      constitutionProposal: {
        targetThreadId: TARGET,
        targetTitle: "Owner: Shop",
        baseRevision: NonNegativeInt.make(4),
        threadDoc: SHORT,
      },
    });
    {
      await using _docView = await setup(docOnly);
      await expect.element(page.getByRole("heading", { name: HEADING })).toBeVisible();
      await expect
        .element(page.getByRole("heading", { name: "Instructions (THREAD.md)" }))
        .toBeVisible();
      await expect
        .element(page.getByRole("heading", { name: "Role prompt" }))
        .not.toBeInTheDocument();
    }

    const promptOnly = proposal({
      id: CoordinatorNeedsYouId.make("card-prompt-only"),
      constitutionProposal: {
        targetThreadId: TARGET,
        targetTitle: "Owner: Shop",
        baseRevision: NonNegativeInt.make(5),
        promptSnapshot: { before: "You lead.", after: "You lead carefully." },
      },
    });
    await using _promptView = await setup(promptOnly);
    await expect.element(page.getByRole("heading", { name: HEADING })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Role prompt" })).toBeVisible();
    await expect
      .element(page.getByRole("heading", { name: "Instructions (THREAD.md)" }))
      .not.toBeInTheDocument();
  });
});
