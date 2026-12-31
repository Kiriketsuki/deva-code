import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef } from "@deva/client-runtime/environment";
import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2ProjectedTurnItem,
  RunId,
  ThreadId,
  TurnItemId,
} from "@deva/contracts";
import { formatThreadLink } from "@deva/shared/threadLinks";
import { DateTime } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadCommsActivityLine, ThreadCommsPopover } from "./ThreadCommsPopover";

const ENV = EnvironmentId.make("env-1");
const PARENT = ThreadId.make("parent-1");
const REF = scopeThreadRef(ENV, PARENT);
const NOW = DateTime.makeUnsafe("2026-12-30T04:30:00Z");

const state = vi.hoisted(() => ({
  items: [] as readonly OrchestrationV2ProjectedTurnItem[],
  shells: new Map<string, { title: string; projectId: null; lineage: { sideChat: false } }>(),
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- browser component test isolates ThreadCommsPopover state atoms. */
vi.mock(import("../../state/entities"), () => ({
  readThreadShell: ((ref: { threadId: string } | null) =>
    ref ? (state.shells.get(ref.threadId) ?? null) : null) as never,
  useAssistantMessageText: () => null,
  useProject: () => null,
  useQuietThreadShellSelector: ((
    ref: { threadId: string } | null,
    select: (shell: { title: string } | null) => string | null,
  ) => select(ref ? (state.shells.get(ref.threadId) ?? null) : null)) as never,
  useThreadHistory: (() => ({ hasMoreHistory: false })) as never,
  useThreadRefs: () => [],
  useTimelineVisibleTurnItems: () => state.items,
}));
vi.mock(import("../../state/threads"), async () => {
  const { Atom: EffectAtom } = await import("effect/reactivity");
  const byId = new Map<string, Atom.Atom<unknown>>();
  return {
    environmentThreadShells: {
      quietThreadShellAtom: (ref: { threadId: string }) => {
        let atom = byId.get(ref.threadId);
        if (!atom) {
          atom = EffectAtom.make(() => state.shells.get(ref.threadId) ?? null);
          byId.set(ref.threadId, atom);
        }
        return atom;
      },
    } as never,
  };
});
vi.mock(import("../../state/environments"), () => ({
  useEnvironments: (() => []) as never,
  usePrimaryEnvironment: (() => null) as never,
  usePrimaryEnvironmentId: () => ENV,
  useEnvironmentIdentities: () => [{ environmentId: ENV, label: "Office" }],
  useConnectedEnvironmentIds: () => [ENV] as never,
}));
vi.mock(import("../../state/peerLinks"), () => ({
  useLinkedEnvironments: () => new Map(),
}));
vi.mock(import("../../state/orchestration"), () => ({
  orchestrationEnvironment: { threadLinkMetadata: () => ({ key: "meta" }) } as never,
}));
vi.mock(import("../../state/query"), () => ({
  useEnvironmentQuery: (() => ({ data: {}, isSuccess: true, isPending: false })) as never,
}));
vi.mock(import("../ThreadChipHoverCard"), () => ({ ThreadChipHoverCard: () => <span /> }));
/* oxlint-enable deva/no-mock-soup-in-tests */

function makeCommsItem(
  id: string,
  text: string,
  envelope: { origin: "system_event"; eventType: string; sourceId?: string; summary?: string },
): OrchestrationV2ProjectedTurnItem {
  return {
    position: 0,
    sourceThreadId: PARENT,
    sourceItemId: TurnItemId.make(id),
    visibility: "local",
    item: {
      id: TurnItemId.make(id),
      messageId: MessageId.make(id),
      type: "user_message",
      threadId: PARENT,
      runId: RunId.make(`run-${id}`),
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "completed",
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      text,
      attachments: [],
      createdBy: "agent",
      creationSource: "server",
      inputIntent: "turn_start",
      envelope,
    },
  };
}

async function mountPopover(
  items: readonly OrchestrationV2ProjectedTurnItem[],
  onOpenThread = vi.fn(),
) {
  state.items = items;
  const registry = AtomRegistry.make();
  return render(
    <RegistryContext.Provider value={registry}>
      <ThreadCommsPopover
        threadDetailRef={REF}
        workflowOpeningMessageId={null}
        onOpenThread={onOpenThread}
      />
    </RegistryContext.Provider>,
  );
}

it("renders child result links, formatted answers and no duplicate Open thread button", async () => {
  const childId = ThreadId.make("mcp:launch:parser-fix");
  const title = "[PR #42] Fix · parser_core";
  state.shells.clear();
  state.shells.set(childId, { title, projectId: null, lineage: { sideChat: false } });
  const link = formatThreadLink({ environmentId: ENV, threadId: childId }, title);
  await using _screen = await mountPopover([
    makeCommsItem(
      "m1",
      `${link} completed.\n\n- Fixed **parser**\n- Ran \`vp test\`\n- ![pic](https://example.com/a.png)\n- <img src="https://example.com/b.png">`,
      { origin: "system_event", eventType: "thread.run_completed", sourceId: childId },
    ),
  ]);

  await userEvent.click(page.getByRole("button", { name: /Comms/i }));
  const row = page.getByRole("button", { name: /\[PR #42\] Fix · parser_core completed\./i });
  await expect.element(row).toBeVisible();
  expect(document.body.textContent).not.toContain("deva-thread://");

  await userEvent.click(row);
  const chip = page.getByRole("link", { name: `Thread, ${title}` });
  await expect.element(chip).toBeVisible();
  expect(document.querySelector("strong")?.textContent).toBe("parser");
  expect(document.querySelector("code")?.textContent).toBe("vp test");
  expect(document.querySelector("img")).toBeNull();
  expect(document.body.textContent).not.toContain("Open thread");
});

it("renders all ten child links in one batch without duplicate buttons and keeps legacy rows", async () => {
  state.shells.clear();
  const batchText = Array.from({ length: 10 }, (_, index) => {
    const id = ThreadId.make(`mcp:launch:worker-${index + 1}`);
    const title = `[Build #${index + 1}] Worker · ${index + 1}`;
    state.shells.set(id, { title, projectId: null, lineage: { sideChat: false } });
    return `${formatThreadLink({ environmentId: ENV, threadId: id }, title)} completed.\n\n> Finished **step ${index + 1}**.`;
  }).join("\n\n");
  const legacyId = ThreadId.make("mcp:launch:legacy");
  const onOpenThread = vi.fn();
  await using _screen = await mountPopover(
    [
      makeCommsItem(
        "m-old",
        `Legacy settled (${legacyId}) at 2026-12-20T10:00:00.000Z. [thread.settled]`,
        { origin: "system_event", eventType: "thread.settled", sourceId: legacyId },
      ),
      makeCommsItem("m10", batchText, {
        origin: "system_event",
        eventType: "event_bus.batch",
        sourceId: PARENT,
      }),
    ],
    onOpenThread,
  );

  await userEvent.click(page.getByRole("button", { name: /Comms/i }));
  const batchRow = page.getByRole("button", { name: /\[Build #1\] Worker · 1 completed\./i });
  await userEvent.click(batchRow);
  await expect
    .element(page.getByRole("link", { name: "Thread, [Build #10] Worker · 10" }))
    .toBeVisible();
  expect(document.body.textContent).not.toContain("Open thread");

  await userEvent.click(page.getByRole("button", { name: /Legacy settled/i }));
  const openLegacy = page.getByRole("button", { name: "Open thread" });
  await expect.element(openLegacy).toBeVisible();
  await userEvent.click(openLegacy);
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(legacyId);
});

it("keeps the child heading link clickable when the answer exceeds single-card parser limits", async () => {
  const childId = ThreadId.make("mcp:launch:pipe-heavy");
  const title = "Build: Pipe Table";
  state.shells.clear();
  state.shells.set(childId, { title, projectId: null, lineage: { sideChat: false } });
  const link = formatThreadLink({ environmentId: ENV, threadId: childId }, title);
  await using _screen = await mountPopover([
    makeCommsItem("m-pipes", `${link} completed.\n\n${"|".repeat(520)}`, {
      origin: "system_event",
      eventType: "thread.run_completed",
      sourceId: childId,
    }),
  ]);

  await userEvent.click(page.getByRole("button", { name: /Comms/i }));
  await userEvent.click(page.getByRole("button", { name: /Build: Pipe Table completed\./i }));
  await expect.element(page.getByRole("link", { name: `Thread, ${title}` })).toBeVisible();
  expect(document.body.textContent).not.toContain("deva-thread://");
  expect(document.body.textContent).toContain("|".repeat(520));
});

it("keeps a 300-bracket child title clickable and leaves Comms open when clicking an unavailable chip", async () => {
  const bracketId = ThreadId.make("mcp:launch:brackets");
  const missingId = ThreadId.make("mcp:launch:deleted");
  const bracketTitle = "[".repeat(300);
  state.shells.clear();
  state.shells.set(bracketId, {
    title: bracketTitle,
    projectId: null,
    lineage: { sideChat: false },
  });
  const bracketLink = formatThreadLink({ environmentId: ENV, threadId: bracketId }, bracketTitle);
  const missingLink = formatThreadLink(
    { environmentId: ENV, threadId: missingId },
    "Removed child",
  );
  await using _screen = await mountPopover([
    makeCommsItem("m-brackets", `${bracketLink} completed.\n\n**Done**`, {
      origin: "system_event",
      eventType: "thread.run_completed",
      sourceId: bracketId,
    }),
    makeCommsItem("m-missing", `${missingLink} completed.\n\nOld result.`, {
      origin: "system_event",
      eventType: "thread.run_completed",
      sourceId: missingId,
    }),
  ]);

  await userEvent.click(page.getByRole("button", { name: /Comms/i }));
  await userEvent.click(page.getByRole("button", { name: /Removed child completed\./i }));
  const unavailableChip = document.querySelector<HTMLElement>("[data-context-unresolved]");
  expect(unavailableChip).not.toBeNull();
  await userEvent.click(unavailableChip!);
  await expect.element(page.getByRole("button", { name: /All/i })).toBeVisible();

  await userEvent.click(page.getByRole("button", { name: /\[\[\[.*completed\./i }));
  const chip = page.getByRole("link", { name: `Thread, ${bracketTitle}` });
  await expect.element(chip).toBeVisible();
  expect(document.body.textContent).not.toContain("deva-thread://");
  expect(document.body.textContent).not.toContain("Open thread");
  await userEvent.click(chip);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("clears the header error dot after a newer Comms turn succeeds and shows trailing Comms activity", async () => {
  const failedRun = RunId.make("run-comms-err");
  const okRun = RunId.make("run-comms-ok");
  const first = makeCommsItem("m-err", "Old update failed.", {
    origin: "system_event",
    eventType: "thread.run_completed",
  });
  const second = makeCommsItem("m-ok", "Latest update succeeded.", {
    origin: "system_event",
    eventType: "thread.run_completed",
  });
  await using _screen = await mountPopover([
    { ...first, item: { ...first.item, runId: failedRun } } as OrchestrationV2ProjectedTurnItem,
    {
      position: 1,
      sourceThreadId: PARENT,
      sourceItemId: TurnItemId.make("ti-err"),
      visibility: "local",
      item: {
        id: TurnItemId.make("ti-err"),
        type: "error",
        threadId: PARENT,
        runId: failedRun,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "failed",
        title: "Provider error",
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        failure: {
          class: "provider_error",
          message: "Old error",
          code: null,
          retryable: null,
        },
      },
    },
    {
      ...second,
      position: 2,
      item: { ...second.item, runId: okRun },
    } as OrchestrationV2ProjectedTurnItem,
  ]);

  const trigger = page.getByRole("button", { name: /Comms/i });
  await expect.element(trigger).toBeVisible();
  expect(document.body.textContent).not.toContain("1 error");

  const onOpenComms = vi.fn();
  await using _line = await render(
    <ThreadCommsActivityLine
      threadDetailRef={REF}
      afterConversation={{
        count: 2,
        succeededCount: 1,
        runningCount: 0,
        latestAt: "2026-12-30T04:30:00.000Z",
        latestStatus: "completed",
        latestMessageId: MessageId.make("m-ok"),
        latestSummary: "Latest update succeeded.",
        supersedesConversationError: true,
      }}
      onOpenComms={onOpenComms}
    />,
  );
  await expect.element(page.getByText(/Active since then · 1 Comms turn succeeded/)).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Open Comms" }));
  expect(onOpenComms).toHaveBeenCalledOnce();
});

it("marks unread Comms seen when opened from the Open Comms status line", async () => {
  const controlledRef = scopeThreadRef(ENV, ThreadId.make("parent-controlled-seen"));
  const registry = AtomRegistry.make();
  const first = makeCommsItem("m-c1", "First update.", {
    origin: "system_event",
    eventType: "thread.run_completed",
  });
  const second = makeCommsItem("m-c2", "Second update.", {
    origin: "system_event",
    eventType: "thread.run_completed",
  });
  const renderPair = (open: boolean, onOpenComms: () => void) => (
    <RegistryContext.Provider value={registry}>
      <ThreadCommsPopover
        threadDetailRef={controlledRef}
        workflowOpeningMessageId={null}
        onOpenThread={vi.fn()}
        open={open}
      />
      <ThreadCommsActivityLine
        threadDetailRef={controlledRef}
        afterConversation={{
          count: 2,
          succeededCount: 2,
          runningCount: 0,
          latestAt: "2026-12-30T04:30:00.000Z",
          latestStatus: "completed",
          latestMessageId: MessageId.make("m-c2"),
          latestSummary: "Second update.",
          supersedesConversationError: false,
        }}
        onOpenComms={onOpenComms}
      />
    </RegistryContext.Provider>
  );
  let opened = false;
  state.items = [first];
  await using screen = await render(
    renderPair(false, () => {
      opened = true;
    }),
  );

  state.items = [first, { ...second, position: 1 }];
  await screen.rerender(
    renderPair(false, () => {
      opened = true;
    }),
  );
  expect(document.querySelector(".bg-info")).not.toBeNull();

  await userEvent.click(page.getByRole("button", { name: "Open Comms" }));
  expect(opened).toBe(true);
  await screen.rerender(
    renderPair(true, () => {
      opened = true;
    }),
  );
  await expect.element(page.getByText("Second update.")).toBeVisible();
  expect(document.querySelector(".bg-info")).toBeNull();
});
