import { RegistryContext } from "@effect/atom-react";
import {
  MERGE_ACTION_SETTLE_MS,
  setMergeGuardClockForTesting,
} from "@deva/client-runtime/state/merge-approval-card";
import type { EnvironmentThreadState } from "@deva/client-runtime/state/threads";
import { RunId } from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AsyncResult, type Atom, AtomRegistry } from "effect/reactivity";
import { createRef, Profiler, type ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  threadState: null as unknown as Atom.Writable<AsyncResult.AsyncResult<EnvironmentThreadState>>,
  workflow: null as unknown,
  commandResult: undefined as unknown,
  commandCalls: 0,
  commandInputs: [] as Array<unknown>,
  capabilities: {} as { readonly queueDelivery?: boolean },
}));

vi.mock(import("@deva/client-runtime/state/thread-workflows"), async (importOriginal) => ({
  ...(await importOriginal()),
  deriveThreadQueueWorkflowState: (() => state.workflow) as never,
}));

vi.mock(import("../../state/entities"), async (importOriginal) => ({
  ...(await importOriginal()),
  useServerConfigs: (() =>
    new Map([
      ["environment:test", { environment: { capabilities: state.capabilities } }],
    ])) as never,
  // The linked environment is connected, but its thread is not in the loaded shell.
  useQuietThreadShellSelector: ((
    target: { readonly environmentId: string } | null,
    select: (shell: { readonly title: string } | null) => unknown,
  ) =>
    select(
      target === null || target.environmentId === "environment:linked"
        ? null
        : { title: "Release lead" },
    )) as never,
}));

vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === "environment:linked" ? { environmentId } : null) as never,
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: (() => ({
    data: { tasks: [{ id: "task:webhook", title: "PR dispatcher" }] },
  })) as never,
}));

// The thread detail atoms are real, fed by one state atom the test writes.
vi.mock(import("../../state/threads"), async (importOriginal) => {
  const { createEnvironmentThreadDetailAtoms, EMPTY_ENVIRONMENT_THREAD_STATE } =
    await import("@deva/client-runtime/state/threads");
  const { AsyncResult, Atom } = await import("effect/reactivity");
  const Option = await import("effect/Option");
  const { makeThreadProjectionFixture } = await import("../../test-fixtures");
  state.threadState = Atom.make<AsyncResult.AsyncResult<EnvironmentThreadState>>(
    AsyncResult.success({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some(makeThreadProjectionFixture()),
    }),
  ).pipe(Atom.keepAlive);
  return {
    ...(await importOriginal()),
    environmentThreadDetails: createEnvironmentThreadDetailAtoms(() => state.threadState),
  };
});

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: { readonly input: unknown }) => {
    state.commandCalls += 1;
    state.commandInputs.push(value.input);
    return state.commandResult;
  }) as never,
}));

vi.mock(import("../../assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrls: ((_environmentId: never, resources: ReadonlyArray<{ attachmentId: string }>) =>
    resources.map((resource) => `https://assets.test/${resource.attachmentId}`)) as never,
}));

import "~/index.css";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@deva/client-runtime/state/threads";

import { act, render as renderUi } from "../../../test/render";
import { makeStreamingTimelineFixture, makeThreadProjectionFixture } from "../../test-fixtures";
import { QueuedRunsControl, type QueuedRunsControlHandle } from "./QueuedRunsControl";

function setup() {
  state.workflow = null;
  state.commandResult = undefined;
  state.commandCalls = 0;
  state.commandInputs = [];
  state.capabilities = {};
}

function queueOf(count: number, first = 1) {
  return {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: Array.from({ length: count }, (_, index) => ({
      run: { id: RunId.make(`run:${first + index}`), userMessageId: `message:${first + index}` },
      text: `Message ${first + index}`,
      attachments: [],
      stopBlocksPromotion: false,
    })),
  };
}

/** Renders the queue on its own registry, so a test can let rows leave as the server does. */
async function renderChangingQueue(count: number) {
  await using stack = new AsyncDisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  const show = (workflow: unknown) => {
    state.workflow = workflow;
    registry.set(
      state.threadState,
      AsyncResult.success<EnvironmentThreadState>({
        ...EMPTY_ENVIRONMENT_THREAD_STATE,
        data: Option.some(makeThreadProjectionFixture()),
      }),
    );
  };
  show(queueOf(count));
  const control = (props: Partial<ComponentProps<typeof QueuedRunsControl>>) => (
    <RegistryContext.Provider value={registry}>
      <QueuedRunsControl {...baseProps} {...props} />
    </RegistryContext.Provider>
  );
  const screen = stack.use(await renderUi(control({})));
  const resources = stack.move();
  return {
    show: (props: Partial<ComponentProps<typeof QueuedRunsControl>>) =>
      screen.rerender(control(props)),
    change: (workflow: unknown) => act(() => show(workflow)),
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

const baseProps = {
  canOperateThread: true,
  environmentId: "environment:test" as never,
  optimisticMessages: [],
  threadId: "thread:test" as never,
  editingRunId: null,
  editBlockedReason: null,
  onEditQueuedRun: () => undefined,
  onCancelEdit: () => undefined,
  timestampFormat: "locale",
  onOpenThread: () => undefined,
  onImageExpand: () => undefined,
} satisfies ComponentProps<typeof QueuedRunsControl>;

async function renderQueue(props: Partial<ComponentProps<typeof QueuedRunsControl>> = {}) {
  return renderUi(<QueuedRunsControl {...baseProps} {...props} />);
}

it("does not re-render while assistant text streams into the thread", async () => {
  setup();
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: "run:queued", userMessageId: "message:queued" },
        text: "Run the tests next",
        attachments: [],
      },
    ],
  };
  const base = makeThreadProjectionFixture();
  // Each delta replaces only the streaming reply; every other item keeps its identity.
  const timeline = makeStreamingTimelineFixture().visibleTurnItems;
  const thread = (text: string, done = false) => {
    const items = timeline.map((entry) =>
      entry.item.type === "assistant_message" && entry.item.streaming
        ? {
            ...entry,
            item: done
              ? { ...entry.item, text, streaming: false, status: "completed" as const }
              : { ...entry.item, text },
          }
        : entry,
    );
    return AsyncResult.success<EnvironmentThreadState>({
      ...EMPTY_ENVIRONMENT_THREAD_STATE,
      data: Option.some({
        ...base,
        turnItems: items.map(({ item }) => item),
        visibleTurnItems: items,
      }),
    });
  };
  const registry = AtomRegistry.make();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => registry.dispose());
  registry.set(state.threadState, thread("Hel"));
  let renders = 0;
  await using _screen = await renderUi(
    <RegistryContext.Provider value={registry}>
      <Profiler id="queue" onRender={() => (renders += 1)}>
        <QueuedRunsControl {...baseProps} />
      </Profiler>
    </RegistryContext.Provider>,
  );
  await expect.element(page.getByText("Run the tests next", { exact: true })).toBeVisible();
  const settled = renders;

  await act(() => registry.set(state.threadState, thread("Hello")));
  await act(() => registry.set(state.threadState, thread("Hello there")));
  expect(renders).toBe(settled);

  await act(() => registry.set(state.threadState, thread("Hello there", true)));
  expect(renders).toBeGreaterThan(settled);
});

it("keeps the send shortcut without sending while editing the first queued message", async () => {
  setup();
  const firstRunId = RunId.make("run:first");
  const secondRunId = RunId.make("run:second");
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: true,
    queuedRuns: [
      {
        run: { id: firstRunId, userMessageId: "message:first" },
        text: "First follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
      {
        run: { id: secondRunId, userMessageId: "message:second" },
        text: "Second follow up",
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using screen = await renderQueue({ ref, editingRunId: firstRunId });

  await expect.element(page.getByText("First follow up", { exact: true })).toBeVisible();
  expect(ref.current?.steerNext(false)).toBe(true);
  expect(state.commandCalls).toBe(0);

  await screen.rerender(<QueuedRunsControl {...baseProps} ref={ref} editingRunId={secondRunId} />);
  await act(async () => {
    expect(ref.current?.steerNext(false)).toBe(true);
  });
  expect(state.commandCalls).toBe(1);
  const moveDown = page.getByRole("button", { name: "Move down" });
  await expect.element(moveDown).toBeEnabled();
  await screen.rerender(<QueuedRunsControl {...baseProps} canOperateThread={false} />);
  await expect.element(moveDown).not.toBeInTheDocument();
});

it("shows a queued code fragment with its first line's indentation", async () => {
  setup();
  const fragment = "  retries: 3\n  timeout: 30";
  state.workflow = {
    activeRun: { id: "run:active" },
    canPromoteToSteer: false,
    queuedRuns: [
      {
        run: { id: RunId.make("run:indented"), userMessageId: "message:indented" },
        text: fragment,
        attachments: [],
        stopBlocksPromotion: false,
      },
    ],
  };
  await using _screen = await renderQueue();

  const bubble = page.getByText("retries: 3", { exact: false });
  await expect.element(bubble).toBeVisible();
  expect(bubble.element().textContent).toBe(fragment);
});

it("ignores a pointer press on a row that just moved under the pointer", async () => {
  setup();
  let now = 10_000;
  const restoreClock = setMergeGuardClockForTesting(() => now);
  await using stack = new AsyncDisposableStack();
  stack.defer(restoreClock);
  const queue = stack.use(await renderChangingQueue(3));
  const list = page.getByRole("list");
  const box = list.element().getBoundingClientRect();
  const button = page
    .getByRole("button", { name: "Send now" })
    .first()
    .element()
    .getBoundingClientRect();
  const position = {
    x: button.x + button.width / 2 - box.x,
    y: button.y + button.height / 2 - box.y,
  };

  await queue.change(queueOf(2, 2));
  await expect.element(page.getByText("Message 1", { exact: true })).not.toBeInTheDocument();
  now += MERGE_ACTION_SETTLE_MS - 1;
  await list.click({ position });
  expect(state.commandInputs).toEqual([]);

  // The keyboard names its button, so it does not wait.
  page.getByRole("button", { name: "Send now" }).nth(1).element().focus();
  await userEvent.keyboard("{Enter}");
  expect(state.commandInputs).toEqual([expect.objectContaining({ queuedRunId: "run:3" })]);

  // The browser can report the new height only now, after the clock moved.
  now += MERGE_ACTION_SETTLE_MS;
  await list.click({ position });
  expect(state.commandInputs).toEqual([
    expect.objectContaining({ queuedRunId: "run:3" }),
    expect.objectContaining({ queuedRunId: "run:2" }),
  ]);

  // Another window makes a message longer: the same messages, but the buttons move.
  const { queuedRuns, ...workflow } = queueOf(2, 2);
  const longer = queuedRuns.map((entry, index) =>
    index === 1 ? { ...entry, text: "One\nTwo\nThree" } : entry,
  );
  await queue.change({ ...workflow, queuedRuns: longer });
  await expect.element(page.getByText("Three", { exact: false })).toBeVisible();
  await list.click({ position });
  expect(state.commandCalls).toBe(2);
  now += MERGE_ACTION_SETTLE_MS;

  // Two edits at once can move the buttons and leave the height of the list as it was.
  const swapped = longer.map((entry, index) => ({ ...entry, text: longer[1 - index]!.text }));
  await queue.change({ ...workflow, queuedRuns: swapped });
  await list.click({ position });
  expect(state.commandCalls).toBe(2);
  now += MERGE_ACTION_SETTLE_MS;

  // A press on "Send all" does not take a message that came after it.
  state.capabilities = { queueDelivery: true };
  await queue.show({});
  const sendAll = page.getByRole("button", { name: "Send all" }).element();
  sendAll.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  // The keyboard can use another button in the meantime.
  list.element().dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
  await queue.change(queueOf(2, 3));
  sendAll.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  expect(state.commandCalls).toBe(2);
});

it("opens a long queue in steps and reaches its last message", async () => {
  setup();
  await using _queue = await renderChangingQueue(120);
  const rows = page.getByRole("listitem");
  expect(rows.elements()).toHaveLength(2);

  await page.getByRole("button", { name: "Show 50 of 120 queued" }).click();
  await expect.poll(() => rows.elements().length).toBe(50);
  await page.getByRole("button", { name: "Show 50 more" }).click();
  await page.getByRole("button", { name: "Show 20 more" }).click();
  await expect.element(page.getByText("Message 120", { exact: true })).toBeInTheDocument();
  await page.getByRole("button", { name: "Show fewer" }).click();
  await expect.poll(() => rows.elements().length).toBe(2);
});

it("names the thread of a waiting event and offers no way to its raw text", async () => {
  setup();
  const [entry] = queueOf(1).queuedRuns;
  const text = "[event thread.run_completed] thread:0a1b2c3d finished run:4e5f6a7b";
  state.workflow = {
    ...queueOf(0),
    queuedRuns: [
      {
        ...entry,
        text,
        message: {
          id: "message:1",
          role: "user",
          text,
          createdBy: "agent",
          creationSource: "server",
          createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
          envelope: {
            origin: "system_event",
            eventType: "thread.run_completed",
            sourceId: "thread:0a1b2c3d",
          },
        },
      },
    ],
  };
  const ref = createRef<QueuedRunsControlHandle>();
  await using _screen = await renderQueue({ ref });

  await expect
    .element(page.getByText("Release lead ended its turn", { exact: true }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("0a1b2c3d");
  await expect
    .element(page.getByRole("button", { name: "Edit queued message" }))
    .not.toBeInTheDocument();
  expect(ref.current?.editLatest(false)).toBe(false);
});

it("sends the whole queue with one call, also after a change of the thread", async () => {
  setup();
  const answer = Promise.withResolvers<unknown>();
  state.commandResult = answer.promise;
  await using queue = await renderChangingQueue(3);
  // A server without the capability has neither the button nor the switch.
  await expect.element(page.getByText("Message 3", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Send all" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("switch")).not.toBeInTheDocument();

  state.capabilities = { queueDelivery: true };
  await queue.show({});
  await expect.element(page.getByRole("switch")).toBeChecked();

  await page.getByRole("button", { name: "Send all" }).click();
  await expect.element(page.getByRole("button", { name: "Sent 0 of 3" })).toBeDisabled();
  await expect
    .element(page.getByRole("button", { name: "Edit queued message" }).first())
    .toBeDisabled();

  await queue.change(queueOf(2, 2));
  await queue.show({ threadId: "thread:other" as never });
  await expect.element(page.getByRole("button", { name: "Send all" })).toBeEnabled();
  await queue.show({});
  await expect.element(page.getByRole("button", { name: "Sent 1 of 3" })).toBeDisabled();
  expect(state.commandInputs).toEqual([{ threadId: "thread:test", commandId: expect.any(String) }]);

  await act(() => answer.resolve(AsyncResult.success({ sent: 3, left: 0, started: false })));
  await expect.element(page.getByRole("button", { name: "Send all" })).toBeEnabled();
});
