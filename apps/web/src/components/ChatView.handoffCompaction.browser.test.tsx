import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  HandheldCompactionId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  WS_METHODS,
  type HandheldCompactionSession,
  type OrchestrationV2ProviderThread,
} from "@deva/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@deva/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

/** A Claude thread whose 250k-token context went cold long ago, with its native thread kept for handoff. */
function coldClaudeThread(threadId = "thread-claude") {
  const thread = threadWithHistory(threadId, 3, {
    instanceId: CLAUDE,
    model: "claude-opus-4-6",
  });
  const at = DateTime.makeUnsafe("2026-03-17T19:12:28.000Z");
  const providerThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread-claude"),
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE,
    providerSessionId: null,
    appThreadId: thread.id,
    ownerNodeId: null,
    nativeThreadRef: { driver: CLAUDE_DRIVER, nativeId: "native-claude", strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: 1,
    lastRunOrdinal: 3,
    handoffIds: [],
    forkedFrom: null,
    pendingBackgroundTasks: [],
    contextUsage: { usedTokens: 250_000, maxTokens: 1_000_000 },
    nativeMetadata: null,
    goal: null,
    createdAt: at,
    updatedAt: at,
  };
  return { ...thread, providerThreads: [providerThread] };
}

it("sends a Codex follow-up on a cold Claude thread without compacting first", async () => {
  await page.viewport(1280, 800);
  const thread = coldClaudeThread();
  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText(`Answer 2 for ${thread.id}.`)).toBeVisible();
  const compactAndSend = page.getByRole("button", { name: "Compact and send" });
  await expect.element(compactAndSend).toBeVisible();

  await page.getByRole("button", { name: "Claude Opus 4.6", exact: true }).click();
  // The picker lists only the active provider's models until you search.
  await userEvent.type(page.getByPlaceholder("Search models..."), "GPT-5.4");
  await page.getByRole("option", { name: "GPT-5.4", exact: false }).click();
  await vi.waitFor(() =>
    expect(dispatchedCommands()).toContainEqual(
      expect.objectContaining({
        type: "thread.model-selection.set",
        threadId: thread.id,
        modelSelection: expect.objectContaining({ instanceId: CODEX_PROVIDER.instanceId }),
      }),
    ),
  );
  await expect.element(page.getByRole("button", { name: "GPT-5.4", exact: true })).toBeVisible();
  await expect.element(compactAndSend).not.toBeInTheDocument();
  // Picking a model leaves the composer's settings menu open.
  await userEvent.keyboard("{Escape}");

  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.type(editor, "keep going");
  await userEvent.keyboard("{Enter}");

  const messages = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "message.dispatch"
        ? [{ text: command.text, instanceId: command.modelSelection?.instanceId }]
        : [],
    );
  const sent = { text: "keep going", instanceId: CODEX_PROVIDER.instanceId };
  await vi.waitFor(() => expect(messages()).toContainEqual(sent));
  expect(messages()).toEqual([sent]);
});

it("shows the handheld compaction paused banner, opens the sheet, and supports Clear & Reseed and Resume", async () => {
  await page.viewport(1280, 800);
  const thread = coldClaudeThread("thread-handheld");
  const at = DateTime.makeUnsafe("2026-12-19T00:00:00.000Z");
  let currentSession: HandheldCompactionSession | null = {
    id: HandheldCompactionId.make("hc-chat-1"),
    threadId: thread.id,
    providerThreadId: ProviderThreadId.make("provider-thread-claude"),
    status: "paused_for_compaction",
    triggerReason: "threshold",
    awayModePaused: false,
    usage: {
      usedTokens: 250_000,
      maxTokens: 1_000_000,
      autoCompactThreshold: 300_000,
      triggerThresholdTokens: 255_000,
      source: "provider_turn",
    },
    items: [
      {
        id: "item-goal",
        category: "goal",
        text: "Complete guided compaction handoff",
        checked: true,
        source: "extracted",
        tokenEstimate: 1_200,
      },
    ],
    sections: [],
    userNotes: "",
    estimatedReseedTokens: 1_200,
    extractionError: null,
    reseedRunId: null,
    reseedError: null,
    createdAt: at,
    updatedAt: at,
  };
  const subscribers = new Set<Queue.Queue<HandheldCompactionSession | null>>();
  const publishSession = (next: HandheldCompactionSession | null) => {
    currentSession = next;
    for (const queue of subscribers) {
      Queue.offerUnsafe(queue, next);
    }
  };
  const confirmedInputs: unknown[] = [];
  const cancelledInputs: unknown[] = [];

  using _environment = installFakeEnvironment([thread], {
    acceptCommands: true,
    providers: [CLAUDE_PROVIDER, CODEX_PROVIDER],
    settings: {
      handheldCompactionEnabled: true,
      handheldCompactionThresholdRatio: 0.85,
    },
  });
  using _subscribe = answerRpc(WS_METHODS.handheldCompactionSubscribe, () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.unbounded<HandheldCompactionSession | null>();
        yield* Queue.offer(queue, currentSession);
        subscribers.add(queue);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            subscribers.delete(queue);
          }),
        );
        return Stream.fromQueue(queue);
      }),
    ),
  );
  using _confirm = answerRpc(WS_METHODS.handheldCompactionConfirmReseed, (input: unknown) =>
    Effect.sync(() => {
      confirmedInputs.push(input);
      if (currentSession) {
        publishSession({ ...currentSession, status: "reseeding" });
      }
      return currentSession;
    }),
  );
  using _cancel = answerRpc(WS_METHODS.handheldCompactionCancel, (input: unknown) =>
    Effect.sync(() => {
      cancelledInputs.push(input);
      publishSession(null);
      return { threadId: thread.id, cancelled: true, resumedQueuedRuns: true };
    }),
  );

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  await expect.element(page.getByText("Paused for pre-compaction review")).toBeVisible();
  await page.getByRole("button", { name: "Review & Reseed" }).click();
  await expect.element(page.getByText("Pre-compaction handoff")).toBeVisible();
  await expect.element(page.getByText("Complete guided compaction handoff")).toBeVisible();

  await page.getByRole("button", { name: "Clear & Reseed" }).click();
  await vi.waitFor(() => expect(confirmedInputs).toHaveLength(1));
  expect(confirmedInputs[0]).toEqual({
    threadId: thread.id,
    pauseId: HandheldCompactionId.make("hc-chat-1"),
  });
  await expect.element(page.getByText("Reseeding fresh context…")).toBeVisible();

  // Re-pause to verify inverse Resume action clears the banner.
  publishSession({
    ...currentSession!,
    status: "paused_for_compaction",
  });
  await expect.element(page.getByText("Paused for pre-compaction review")).toBeVisible();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await vi.waitFor(() => expect(cancelledInputs).toHaveLength(1));
  await expect.element(page.getByText("Paused for pre-compaction review")).not.toBeInTheDocument();
});
