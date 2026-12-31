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
import * as Option from "effect/Option";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  items: [] as readonly OrchestrationV2ProjectedTurnItem[],
  openLinkedThread: vi.fn(),
  openLinkedThreadRead: vi.fn(),
  openThreadLink: vi.fn(),
  openPullRequest: vi.fn(),
  titles: new Map<string, string>(),
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views and navigation. */
vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn(async () => true) },
  Pressable: ({
    children,
    onPress,
    accessibilityRole,
  }: {
    children?: ReactNode;
    onPress?: () => void;
    accessibilityRole?: string;
  }) => (
    <button type="button" data-role={accessibilityRole} onClick={onPress}>
      {children}
    </button>
  ),
  View: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useWindowDimensions: () => ({ fontScale: 1 }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ children, title }: { children?: ReactNode; title: string }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("../../components/ui/SheetScrollView", () => ({
  SheetScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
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
vi.mock("../../native/useEnrichedLinkVariants", () => ({
  enrichedThreadLinkCustomization: () => undefined,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useOpenPullRequest: () => mocks.openPullRequest,
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: () => Option.none() },
}));
vi.mock("../../state/entities", () => ({
  resolveThreadLink: () => null,
  useLiveThreadLinkLabels: (markdown: string) => markdown,
  useQuietThreadShellSelector: (
    ref: { threadId: string } | null,
    select: (shell: { title: string } | null) => string | null,
  ) => {
    const title = ref ? mocks.titles.get(ref.threadId) : undefined;
    return select(title ? { title } : null);
  },
}));
vi.mock("../../state/peerLinks", () => ({
  useLinkedEnvironments: () => new Map(),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { preparedConnectionValueAtom: () => ({}) },
}));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: { assistantMessageTextAtom: () => ({}) },
}));
vi.mock("../../state/use-thread-detail", () => ({
  useThreadHistory: () => ({ hasMoreHistory: false }),
  useTimelineVisibleTurnItems: () => mocks.items,
}));
vi.mock("./useMessageTimeFormatter", () => ({
  useMessageTimeFormatter: () => () => "04:30",
}));
vi.mock("./thread-workflow-opening", () => ({
  useWorkflowOpening: () => null,
}));
vi.mock("./useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => mocks.openLinkedThread,
  useOpenLinkedThreadRead: () => mocks.openLinkedThreadRead,
}));
vi.mock("./useOpenThreadLink", () => ({
  useOpenThreadLink: () => mocks.openThreadLink,
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ThreadCommsActivityStatusLine, ThreadCommsPill } from "./ThreadCommsSheet";

const ENV = EnvironmentId.make("env-1");
const PARENT = ThreadId.make("parent-1");
const REF = scopeThreadRef(ENV, PARENT);
const NOW = DateTime.makeUnsafe("2026-12-30T04:30:00Z");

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

async function mount(items: readonly OrchestrationV2ProjectedTurnItem[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.items = items;
  mocks.openLinkedThread.mockClear();
  mocks.openLinkedThreadRead.mockClear();
  mocks.openThreadLink.mockClear();
  mocks.openPullRequest.mockClear();
  mocks.titles.clear();
  const container = document.createElement("div");
  await act(async () => createRoot(container).render(<ThreadCommsPill detailRef={REF} />));
  const clickButton = (label: string) =>
    act(async () => {
      const button = [...container.querySelectorAll("button")].find((node) =>
        node.textContent?.includes(label),
      );
      if (!button) throw new Error(`Button not found: ${label}`);
      button.click();
    });
  return { container, clickButton };
}

it("shows clean child names, opens inline thread links with one tap, and omits duplicate buttons", async () => {
  const childId = ThreadId.make("mcp:launch:parser-fix");
  const title = "[PR #42] Fix · parser_core";
  const link = formatThreadLink({ environmentId: ENV, threadId: childId }, title);
  const { container, clickButton } = await mount([
    makeCommsItem(
      "m1",
      `${link} completed.\n\n- Fixed **parser**\n- Ran \`vp test\`\n- ![pic](https://example.com/a.png)`,
      { origin: "system_event", eventType: "thread.run_completed", sourceId: childId },
    ),
  ]);
  await clickButton("Comms");
  expect(container.textContent).toContain("[PR #42] Fix · parser_core completed.");
  expect(container.textContent).not.toContain("deva-thread://");

  await clickButton("[PR #42] Fix · parser_core completed.");
  expect(container.textContent).not.toContain("deva-thread://");
  expect(container.textContent).not.toContain("Open thread");
  const linkButton = [
    ...container.querySelectorAll<HTMLButtonElement>('button[data-role="link"]'),
  ].find((node) => node.textContent === title);
  expect(linkButton).toBeDefined();
  await act(async () => linkButton!.click());
  expect(mocks.openThreadLink).toHaveBeenCalledExactlyOnceWith(scopeThreadRef(ENV, childId));
  // Sheet closes after opening the child.
  expect(container.querySelector('section[aria-label="Comms"]')).toBeNull();
});

it("opens any child from a ten-child batch without rendering a wall of buttons", async () => {
  const batchText = Array.from({ length: 10 }, (_, index) => {
    const id = ThreadId.make(`mcp:launch:worker-${index + 1}`);
    const label = `[Build #${index + 1}] Worker · ${index + 1}`;
    return `${formatThreadLink({ environmentId: ENV, threadId: id }, label)} completed.\n\n> **Done** with step ${index + 1}.`;
  }).join("\n\n");
  const { container, clickButton } = await mount([
    makeCommsItem("m10", batchText, {
      origin: "system_event",
      eventType: "event_bus.batch",
      sourceId: PARENT,
    }),
  ]);
  await clickButton("Comms");
  expect(container.textContent).toContain("[Build #1] Worker · 1 completed.");
  expect(container.textContent).not.toContain("deva-thread://");

  await clickButton("[Build #1] Worker · 1 completed.");
  expect(container.textContent).not.toContain("deva-thread://");
  expect(container.textContent).not.toContain("Open thread");
  const seventhId = ThreadId.make("mcp:launch:worker-7");
  const seventh = [
    ...container.querySelectorAll<HTMLButtonElement>('button[data-role="link"]'),
  ].find((node) => node.textContent === "[Build #7] Worker · 7");
  expect(seventh).toBeDefined();
  await act(async () => seventh!.click());
  expect(mocks.openThreadLink).toHaveBeenCalledExactlyOnceWith(scopeThreadRef(ENV, seventhId));
});

it("keeps older settled messages and their Open thread button unchanged", async () => {
  const childId = ThreadId.make("mcp:launch:legacy");
  const { container, clickButton } = await mount([
    makeCommsItem(
      "m-old",
      `Build settled (${childId}) at 2026-12-20T10:00:00.000Z. [thread.settled]`,
      { origin: "system_event", eventType: "thread.settled", sourceId: childId },
    ),
  ]);
  await clickButton("Comms");
  expect(container.textContent).toContain("Build settled");
  await clickButton("Build settled");
  expect(container.textContent).toContain("Open thread");
  await clickButton("Open thread");
  expect(mocks.openLinkedThread).toHaveBeenCalledExactlyOnceWith(scopeThreadRef(ENV, childId));
});

it("keeps the child heading link tappable when the answer exceeds single-card parser limits or the title has 300 brackets", async () => {
  const childId = ThreadId.make("mcp:launch:pipe-heavy");
  const title = "[".repeat(300);
  const link = formatThreadLink({ environmentId: ENV, threadId: childId }, title);
  const { container, clickButton } = await mount([
    makeCommsItem("m-pipes", `${link} completed.\n\n${"|".repeat(520)}`, {
      origin: "system_event",
      eventType: "thread.run_completed",
      sourceId: childId,
    }),
  ]);
  await clickButton("Comms");
  expect(container.textContent).not.toContain("deva-thread://");
  await clickButton(`${title} completed.`);
  expect(container.textContent).not.toContain("deva-thread://");
  expect(container.textContent).toContain("|".repeat(520));
  expect(container.textContent).not.toContain("Open thread");
  const linkButton = [
    ...container.querySelectorAll<HTMLButtonElement>('button[data-role="link"]'),
  ].find((node) => node.textContent === title);
  expect(linkButton).toBeDefined();
  await act(async () => linkButton!.click());
  expect(mocks.openThreadLink).toHaveBeenCalledExactlyOnceWith(scopeThreadRef(ENV, childId));
});

it("shows later successful Comms activity after a failed scheduled turn and clears stale pill errors", async () => {
  const scheduledRun = RunId.make("run-sched-fail");
  const failedCommsRun = RunId.make("run-comms-fail");
  const okCommsRun = RunId.make("run-comms-ok");
  const items: OrchestrationV2ProjectedTurnItem[] = [
    {
      ...makeCommsItem("m-sched", "Nightly check", {
        origin: "system_event",
        eventType: "scheduled",
      }),
      item: {
        ...makeCommsItem("m-sched", "Nightly check", {
          origin: "system_event",
          eventType: "scheduled",
        }).item,
        runId: scheduledRun,
        scheduledTaskId: "nightly" as never,
      },
    } as OrchestrationV2ProjectedTurnItem,
    {
      position: 1,
      sourceThreadId: PARENT,
      sourceItemId: TurnItemId.make("ti-sched-err"),
      visibility: "local",
      item: {
        id: TurnItemId.make("ti-sched-err"),
        type: "error",
        threadId: PARENT,
        runId: scheduledRun,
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
          message: "Process exited",
          code: null,
          retryable: null,
        },
      },
    },
    {
      ...makeCommsItem("m-c1", "First update", {
        origin: "system_event",
        eventType: "thread.run_completed",
      }),
      position: 2,
      item: {
        ...makeCommsItem("m-c1", "First update", {
          origin: "system_event",
          eventType: "thread.run_completed",
        }).item,
        runId: failedCommsRun,
      },
    } as OrchestrationV2ProjectedTurnItem,
    {
      position: 3,
      sourceThreadId: PARENT,
      sourceItemId: TurnItemId.make("ti-c1-err"),
      visibility: "local",
      item: {
        id: TurnItemId.make("ti-c1-err"),
        type: "error",
        threadId: PARENT,
        runId: failedCommsRun,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 3,
        status: "failed",
        title: "Provider error",
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
        failure: {
          class: "provider_error",
          message: "Old comms failure",
          code: null,
          retryable: null,
        },
      },
    },
    {
      ...makeCommsItem("m-c2", "Second update", {
        origin: "system_event",
        eventType: "thread.run_completed",
      }),
      position: 4,
      item: {
        ...makeCommsItem("m-c2", "Second update", {
          origin: "system_event",
          eventType: "thread.run_completed",
        }).item,
        runId: okCommsRun,
      },
    } as OrchestrationV2ProjectedTurnItem,
  ];
  const errorOnlyContainer = document.createElement("div");
  const errorOnlyRoot = createRoot(errorOnlyContainer);
  mocks.items = items.slice(0, 4);
  await act(async () => errorOnlyRoot.render(<ThreadCommsPill detailRef={REF} />));
  // When the latest Comms entry errored, the pill shows the danger dot.
  expect(errorOnlyContainer.querySelector(".bg-danger")).not.toBeNull();
  await act(async () => errorOnlyRoot.unmount());

  const { container } = await mount(items);
  // Stale Comms error is superseded by newer successful Comms turn: pill shows recency, no danger dot.
  expect(container.textContent).toContain("Comms");
  expect(container.textContent).toContain("04:30");
  expect(container.querySelector(".bg-danger")).toBeNull();

  // Opening Comms from the "Open Comms" status line marks updates seen and clears the unread dot.
  const controlledRef = scopeThreadRef(ENV, ThreadId.make("parent-controlled-seen"));
  const controlledContainer = document.createElement("div");
  const controlledRoot = createRoot(controlledContainer);
  let controlledOpen = false;
  const renderControlled = () =>
    controlledRoot.render(
      <>
        <ThreadCommsPill
          detailRef={controlledRef}
          open={controlledOpen}
          onOpenChange={(next) => {
            controlledOpen = next;
          }}
        />
        <ThreadCommsActivityStatusLine
          detailRef={controlledRef}
          iconColor="#888"
          onOpenComms={() => {
            controlledOpen = true;
          }}
        />
      </>,
    );
  mocks.items = items.slice(0, 4);
  await act(async () => renderControlled());
  mocks.items = items;
  await act(async () => renderControlled());
  expect(controlledContainer.querySelector(".bg-primary")).not.toBeNull();
  const controlledOpenButton = [...controlledContainer.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Open Comms"),
  );
  expect(controlledOpenButton).toBeDefined();
  await act(async () => {
    controlledOpenButton!.click();
  });
  await act(async () => renderControlled());
  expect(controlledContainer.querySelector('section[aria-label="Comms"]')).not.toBeNull();
  expect(controlledContainer.querySelector(".bg-primary")).toBeNull();
  await act(async () => controlledRoot.unmount());

  const onOpenComms = vi.fn();
  const statusContainer = document.createElement("div");
  await act(async () =>
    createRoot(statusContainer).render(
      <ThreadCommsActivityStatusLine detailRef={REF} iconColor="#888" onOpenComms={onOpenComms} />,
    ),
  );
  expect(statusContainer.textContent).toContain("Active since then");
  expect(statusContainer.textContent).toContain("1 Comms turn succeeded");
  expect(statusContainer.textContent).toContain("Open Comms");
  const openButton = [...statusContainer.querySelectorAll("button")].find((node) =>
    node.textContent?.includes("Open Comms"),
  );
  expect(openButton).toBeDefined();
  await act(async () => openButton!.click());
  expect(onOpenComms).toHaveBeenCalledOnce();
});
