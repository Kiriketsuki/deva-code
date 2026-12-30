import { RegistryContext } from "@effect/atom-react";
import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import {
  CoordinatorNeedsYouId,
  CoordinatorQueueConflictError,
  EnvironmentId,
  ThreadId,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { CoordinatorQueuesRuntimeContext } from "~/state/coordinatorQueues";
import {
  createFixtureSnapshot,
  createPanelTestHarness,
} from "../../../test/coordinatorQueuesHarness";
import { render } from "../../../test/render";
import { ToastProvider } from "../ui/toast";
import { CoordinatorQueuesPanel } from "./CoordinatorQueuesPanel";
import { ThreadQuestionsDock } from "./ThreadQuestionsDock";

it("shares drafts across the dock and cards, reconciles updates and keeps a conflicted batch for resend", async () => {
  const environmentId = EnvironmentId.make("env-dock");
  const threadId = ThreadId.make("thread-dock");
  const threadRef = { environmentId, threadId };
  using harness = createPanelTestHarness({ ...threadRef, conflictOnce: true });
  const legacy = createFixtureSnapshot(threadId).needsYou[0]!;
  const other = {
    ...legacy,
    id: CoordinatorNeedsYouId.make("ny-skip"),
    title: "Skip this",
    options: [],
    allowCustomAnswer: true,
  };
  const dock = (revision: number) => (
    <RegistryContext value={harness.registry}>
      <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
        <ThreadQuestionsDock
          threadRef={threadRef}
          working
          openInbox={vi.fn()}
          items={openThreadQuestions(
            [
              {
                ...legacy,
                links: [
                  { kind: "file", target: "src/app.ts" },
                  { kind: "thread", target: "../bad" },
                ],
              },
              {
                ...legacy,
                id: CoordinatorNeedsYouId.make("ny-2"),
                revision,
                questions: [
                  {
                    id: "platform",
                    prompt: "Where should I test?",
                    multiSelect: true,
                    options: [
                      { id: "web", label: "Web" },
                      { id: "mobile", label: "Mobile" },
                      ...(revision === 1 ? [{ id: "old", label: "Legacy" }] : []),
                    ],
                  },
                  { id: "notes", prompt: "Which device?", options: [] },
                ],
              },
              other,
            ],
            threadId,
          )}
        />
      </CoordinatorQueuesRuntimeContext>
    </RegistryContext>
  );
  await using screen = await render(dock(1));
  const send = screen.getByRole("button", { name: "Send answers" });
  const radio = screen.getByRole("radio", { name: /Use Cloudflare Worker/ });
  await expect.element(radio).toBeEnabled();
  expect(screen.container.textContent).not.toContain("../bad");
  await userEvent.click(screen.getByRole("button", { name: "src/app.ts" }));
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
  ).toMatchObject({ isOpen: true, activeSurfaceId: "file:src/app.ts" });
  await expect.element(radio).not.toBeChecked();
  await expect.element(send).toBeDisabled();
  for (const name of ["Web", "Mobile", "Legacy"]) {
    await userEvent.click(screen.getByRole("checkbox", { name }));
  }
  await expect.element(send).toBeDisabled();
  await userEvent.click(radio);
  await userEvent.click(screen.getByRole("button", { name: "Other" }).first());
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Choose deployment topology" }),
    "Keep logs",
  );
  await userEvent.fill(screen.getByRole("textbox", { name: "Which device?" }), "Tablet");
  await userEvent.click(screen.getByRole("button", { name: "Collapse questions" }));
  await userEvent.click(screen.getByRole("button", { name: "Expand questions" }));
  await expect.element(radio).toBeChecked();
  await screen.rerender(
    <RegistryContext value={harness.registry}>
      <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
        <CoordinatorQueuesPanel threadRef={threadRef} />
      </CoordinatorQueuesRuntimeContext>
    </RegistryContext>,
  );
  await expect.element(radio).toBeChecked();
  await expect.element(screen.getByRole("textbox")).toHaveValue("Keep logs");
  await screen.rerender(dock(2));
  await expect.element(screen.getByText("Updated")).toBeVisible();
  await expect.element(screen.getByRole("checkbox", { name: "Web" })).toBeChecked();
  await userEvent.click(send);
  await expect
    .element(screen.getByText("Questions changed. Review your answers and try again."))
    .toBeVisible();
  await expect
    .element(screen.getByRole("textbox", { name: "Which device?" }))
    .toHaveValue("Tablet");
  await screen.rerender(dock(3));
  await userEvent.click(send);
  await vi.waitFor(() => expect(harness.resolveCalls).toHaveLength(2));
  expect(harness.resolveCalls[1]).toEqual({
    threadId,
    steerThread: true,
    items: [
      {
        id: legacy.id,
        expectedRevision: 1,
        answers: [{ questionId: legacy.id, optionIds: ["opt-cf"], customText: "Keep logs" }],
      },
      {
        id: "ny-2",
        expectedRevision: 3,
        answers: [
          { questionId: "platform", optionIds: ["web", "mobile"] },
          { questionId: "notes", optionIds: [], customText: "Tablet" },
        ],
      },
    ],
  });
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }).last());
  await vi.waitFor(() => expect(harness.dismissCalls).toEqual([{ id: other.id }]));
});

it("retries a failed delivery after the dock closes without submitting the answers again", async () => {
  const environmentId = EnvironmentId.make("env-delivery");
  const threadId = ThreadId.make("thread-delivery");
  const threadRef = { environmentId, threadId };
  using harness = createPanelTestHarness({ ...threadRef, failDelivery: true });
  const view = (open: boolean) => (
    <RegistryContext value={harness.registry}>
      <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
        <ToastProvider>
          {open && (
            <ThreadQuestionsDock
              threadRef={threadRef}
              items={openThreadQuestions(createFixtureSnapshot(threadId).needsYou, threadId)}
              working={false}
              openInbox={vi.fn()}
            />
          )}
        </ToastProvider>
      </CoordinatorQueuesRuntimeContext>
    </RegistryContext>
  );
  await using screen = await render(view(true));
  const option = screen.getByRole("radio", { name: /Use Cloudflare Worker/ });
  await expect.element(option).toBeEnabled();
  await userEvent.click(option);
  await userEvent.click(screen.getByRole("button", { name: "Send answers" }));
  await expect.element(page.getByText("Answers saved. Delivery failed.")).toBeVisible();
  await screen.rerender(view(false));
  await userEvent.click(page.getByRole("button", { name: "Retry", exact: true }));
  await expect.element(page.getByText("Answers sent. The agent started a run.")).toBeVisible();
  expect(harness.retryCalls).toEqual([{ targetKind: "needs_you", id: "ny-1" }]);
  expect(harness.resolveCalls).toHaveLength(1);
});

describe("the sign of a running command", () => {
  const environmentId = EnvironmentId.make("env-sign");

  /** The dock, the list and the toasts of one thread whose server replies when the test says so. */
  function setup(name: string) {
    // The commands and toasts of one item outlive its cards, so each test has its own thread.
    const threadId = ThreadId.make(`thread-${name}`);
    const threadRef = { environmentId, threadId };
    const fixture = createFixtureSnapshot(threadId);
    const item: CoordinatorNeedsYouItem = {
      ...fixture.needsYou[0]!,
      id: CoordinatorNeedsYouId.make(`ny-${name}`),
    };
    let sequence = 1;
    const snapshot = (change: Partial<CoordinatorNeedsYouItem> = {}): CoordinatorQueueSnapshot => ({
      ...fixture,
      sequence: ++sequence,
      needsYou: [{ ...item, ...change }],
    });
    const harness = createPanelTestHarness({
      ...threadRef,
      holdReplies: true,
      snapshot: snapshot(),
      resolvedSnapshot: snapshot(),
    });
    const saved = {
      status: "resolved",
      answers: [{ questionId: item.id, optionIds: ["opt-cf"] }],
      steerStatus: "sent",
      steerDelivery: "steered",
    } satisfies Partial<CoordinatorNeedsYouItem>;
    const view = (show: { dock?: boolean; list?: boolean }) => (
      <RegistryContext value={harness.registry}>
        <CoordinatorQueuesRuntimeContext value={harness.runtimeValue}>
          <ToastProvider>
            {show.dock && (
              <ThreadQuestionsDock
                threadRef={threadRef}
                items={openThreadQuestions([item], threadId)}
                working={false}
                openInbox={vi.fn()}
              />
            )}
            {show.list && <CoordinatorQueuesPanel threadRef={threadRef} />}
          </ToastProvider>
        </CoordinatorQueuesRuntimeContext>
      </RegistryContext>
    );
    return { harness, item, saved, snapshot, view };
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  async function answer() {
    const option = page.getByRole("radio", { name: /Use Cloudflare Worker/ }).first();
    await expect.element(option).toBeEnabled();
    await userEvent.click(option);
    await userEvent.click(button("Send answers").first());
  }

  it("belongs to the item, so each place and a later mount show it, and one click sends once", async () => {
    const { harness, view } = setup("places");
    using _harness = harness;
    await using screen = await render(view({ dock: true, list: true }));
    const width = () => button("Send answers").first().element().getBoundingClientRect().width;
    await expect.element(button("Send answers").first()).toBeVisible();
    const idleWidth = width();
    using now = vi.spyOn(Date, "now").mockReturnValue(0);
    await answer();
    await expect.element(button("Sending").first()).toBeDisabled();
    expect(button("Sending").elements()).toHaveLength(2);
    expect(button("Sending").first().element().getBoundingClientRect().width).toBe(idleWidth);
    for (const dismiss of button("Dismiss").elements()) expect(dismiss).toBeDisabled();
    expect(harness.resolveCalls).toHaveLength(1);
    const spoken = [...screen.container.querySelectorAll('[aria-live="polite"]')];
    expect(spoken.map((region) => region.textContent)).toEqual(["Sending"]);

    await screen.rerender(view({}));
    now.mockReturnValue(5_000);
    await screen.rerender(view({ dock: true }));
    await expect.element(button("Sending")).toBeDisabled();
    await expect.element(page.getByText(/^Your answer is not lost\./)).toBeVisible();
    harness.setConnected(false);
    await expect.element(page.getByText(/^Connection lost\./)).toBeVisible();
    await expect.element(button("Send answers")).toBeDisabled();
    expect(harness.resolveCalls).toHaveLength(1);
  });

  it("asks the server after a lost reply, and says a save that comes late without a second send", async () => {
    const { harness, saved, snapshot, view } = setup("lost");
    using _harness = harness;
    await using screen = await render(view({ dock: true }));
    await answer();
    await expect.element(button("Sending")).toBeVisible();
    harness.reply(Effect.interrupt);
    await expect.element(page.getByText(/^Not saved yet\./)).toBeVisible();
    await expect.element(button("Send answers")).toBeEnabled();
    await screen.rerender(view({}));
    harness.publishResolved(snapshot(saved));
    await expect.element(page.getByText("Answers sent to the active run.")).toBeVisible();
    expect(harness.resolveCalls).toHaveLength(1);
  });

  it.each([
    ["Send answers", /^Not saved yet\./],
    ["Dismiss", /^Not dismissed yet\./],
  ] as const)("says a lost %s in a toast when no card is open", async (name, line) => {
    const { harness, snapshot, view } = setup(`gone-${name}`);
    using _harness = harness;
    await using screen = await render(view({ dock: true }));
    await expect.element(button(name)).toBeVisible();
    if (name === "Dismiss") await userEvent.click(button(name));
    else await answer();
    await vi.waitFor(() =>
      expect([...harness.resolveCalls, ...harness.dismissCalls]).toHaveLength(1),
    );
    await screen.rerender(view({}));
    harness.reply(Effect.interrupt);
    await expect.element(page.getByText(line)).toBeVisible();
    harness.publishResolved(
      snapshot({ status: "resolved", answers: [{ questionId: "other", optionIds: ["other"] }] }),
    );
    await expect
      .element(
        page.getByText(
          name === "Dismiss"
            ? "Not dismissed. This question was already answered."
            : "Not saved. This question was already closed in another way.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByText(line)).not.toBeInTheDocument();
  });

  it("says a refusal in the form or in a toast, and never in the delivery row", async () => {
    for (const when of ["before", "after"] as const) {
      const { harness, item, saved, snapshot, view } = setup(`refused-${when}`);
      using _harness = harness;
      await using _screen = await render(view({ list: true }));
      await userEvent.click(button("Show resolved"));
      await answer();
      await vi.waitFor(() => expect(harness.resolveCalls).toHaveLength(1));
      const refusal = page.getByText("Questions changed. Review your answers and try again.");
      const refuse = () =>
        harness.reply(
          Effect.fail(
            new CoordinatorQueueConflictError({
              entity: "needs_you",
              id: item.id,
              reason: "Already resolved",
            }),
          ),
        );
      if (when === "before") {
        refuse();
        await expect.element(refusal).toBeVisible();
      }
      harness.publishResolved(snapshot(saved));
      await expect.element(page.getByText("Steered")).toBeVisible();
      if (when === "after") {
        refuse();
        // No card can say it now, so a toast does.
        await expect.element(refusal).toBeVisible();
      }
      const card = document.querySelector(`[data-decision-id="${item.id}"]`)!;
      expect(card.textContent).not.toContain("Questions changed");
    }
  });

  it("shows a running Retry in the toast, and a second click sends nothing", async () => {
    const { harness, item, saved, snapshot, view } = setup("retry");
    using _harness = harness;
    await using screen = await render(view({ dock: true }));
    await answer();
    await vi.waitFor(() => expect(harness.resolveCalls).toHaveLength(1));
    await screen.rerender(view({}));
    const failed = { ...item, ...saved, steerStatus: "failed", steerDelivery: null } as const;
    harness.publishResolved(snapshot(failed));
    harness.reply(Effect.succeed({ items: [failed], decisions: [] }));
    await userEvent.click(button("Retry"));
    await userEvent.click(button("Retrying"));
    harness.reply(Effect.interrupt);
    await expect.element(page.getByText(/^Not delivered yet\./)).toBeVisible();
    await expect.element(button("Retry")).toBeVisible();
    harness.publishResolved(snapshot({ ...failed, steerStatus: "pending" }));
    await expect.element(page.getByText(/^The server has your retry\./)).toBeVisible();
    harness.publishResolved(snapshot(saved));
    await expect.element(page.getByText("Answers sent to the active run.")).toBeVisible();
    await expect.element(page.getByText(/Delivery failed/)).not.toBeInTheDocument();
    expect(harness.retryCalls).toHaveLength(1);
  });
});
