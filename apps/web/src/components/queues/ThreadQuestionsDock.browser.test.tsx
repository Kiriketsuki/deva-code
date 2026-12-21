import { RegistryContext } from "@effect/atom-react";
import { openThreadQuestions } from "@deva/client-runtime/state/coordinator-queues";
import { CoordinatorNeedsYouId, EnvironmentId, ThreadId } from "@deva/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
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
              legacy,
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
