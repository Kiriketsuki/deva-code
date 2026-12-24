import type { ThreadCoordinationState } from "@deva/client-runtime/state/thread-topology";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  PHONE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@deva/client-runtime/thread-row-layout";
import { previewThreads } from "@deva/client-runtime/thread-row-preview-threads";
import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@deva/contracts";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type NativeProps = {
  children?: ReactNode;
  className?: string;
  style?: { readonly opacity?: number };
  accessibilityLabel?: string;
  onPress?: () => void;
};
type MenuItem = { id?: string; title: string; subactions?: MenuItem[] };

const state = vi.hoisted(() => ({
  questions: { value: new Map<string, number>() },
  pending: { value: new Set<string>() },
  stale: { value: new Set<string>() },
  menu: [] as MenuItem[],
  press: (_id: string) => {},
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real row, its layout, status and menu. */
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: () => undefined },
  View: ({ children, style }: NativeProps) => (
    <div style={{ opacity: style?.opacity }}>{children}</div>
  ),
  Text: ({ children }: NativeProps) => <span>{children}</span>,
  Pressable: ({ children, onPress }: NativeProps) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
  useWindowDimensions: () => ({ width: 360, height: 800, fontScale: 1 }),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: { value: unknown }, select?: (value: unknown) => unknown) =>
    select ? select(atom.value) : atom.value,
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: {},
  useNavigation: () => ({ navigate: () => {}, dispatch: () => {} }),
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: NativeProps) => <span className={className}>{children}</span>,
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    children: ReactNode;
    actions: MenuItem[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => {
    state.menu = props.actions;
    state.press = (event) => props.onPressAction({ nativeEvent: { event } });
    return <>{props.children}</>;
  },
}));
vi.mock("../../components/ui/RowPressable", () => ({
  RowPressable: ({ children, accessibilityLabel }: NativeProps) => (
    <section aria-label={accessibilityLabel}>{children}</section>
  ),
}));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => <i data-symbol="machine" />,
}));
vi.mock("../../components/ProjectFavicon", () => ({
  ProjectFavicon: () => <i data-symbol="project" />,
}));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: () => <i data-symbol="provider" />,
  ProviderInstanceIcon: () => <i data-symbol="provider" />,
  providerInstanceNameLabel: () => null,
}));
vi.mock("../../components/ui/useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../lib/mobileTheme", () => ({}));
vi.mock("../../lib/copyTextWithHaptic", () => ({}));
vi.mock("../../lib/copyThreadReference", () => ({}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/coordinatorQueues", () => ({ openQuestionCountsAtom: state.questions }));
vi.mock("../../state/thread-order", () => ({}));
vi.mock("../../state/threads", () => ({
  staleThreadRowEnvironmentIdsAtom: state.stale,
  threadEnvironment: { pendingSyncAtom: () => state.pending },
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => () => {} }));
vi.mock("../../state/use-pending-new-tasks", () => ({}));
vi.mock("../../state/queries", () => ({}));
vi.mock("../../state/use-thread-pr", async () => {
  const { presentThreadLinkedPullRequests } = await import("../../state/thread-pr-presentation");
  return {
    useThreadPr: (thread: { pullRequests?: never } | null) =>
      thread?.pullRequests ? presentThreadLinkedPullRequests(thread.pullRequests) : null,
  };
});
vi.mock("../home/thread-swipe-actions", () => ({
  ThreadSwipeable: ({ children }: { children: (close: () => void) => ReactNode }) =>
    children(() => {}),
}));
vi.mock("../home/swipe-row-activation", () => ({ useSwipeRowDormant: () => false }));
vi.mock("../home/threadArchive", () => ({ threadCanArchive: () => true }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ lineHeight: 20, fontSize: 16 }),
}));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 240_000 }));
vi.mock("./CustomSnoozeSheet", () => ({}));
vi.mock("./PriorityQuota", () => ({
  ThreadPriorityBadge: () => null,
  useChangePriority: () => ({ canChange: false }),
}));
vi.mock("./ThreadGroupEditSheet", () => ({ ThreadGroupTint: () => null }));
vi.mock("./ThreadHostPressureIcon", () => ({ useThreadHostPressureNote: () => null }));
vi.mock("./thread-search-match", () => ({}));
vi.mock("./threadGroupActions", () => ({}));
vi.mock("./turnThreadIntoProject", () => ({ canTurnThreadIntoProject: () => false }));
vi.mock("./use-new-task-project-defaults", () => ({}));
vi.mock("./useThreadWorkspace", () => ({ useCanMoveThreadWorkspace: () => false }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ThreadListRow } from "./thread-list-items";

type RowProps = ComponentProps<typeof ThreadListRow>;

const environmentId = EnvironmentId.make("env");
const provider = {
  instanceId: ProviderInstanceId.make("codex"),
  driverKind: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  showBadge: false,
} as RowProps["providerInstance"];
const samples = previewThreads({
  environmentId,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse("2026-12-20T12:00:00Z"),
  random: null,
});
const quiet = samples.find(
  ({ thread, wokeAt }) =>
    wokeAt === null &&
    thread.runtime === null &&
    thread.pullRequests?.length === 0 &&
    thread.lastVisitedAt != null,
)!;
const failed = {
  ...quiet,
  thread: {
    ...quiet.thread,
    runtime: {
      status: "failed" as const,
      activeRunId: null,
      providerInstanceId: quiet.thread.providerInstanceId,
      providerName: null,
      lastError: "Broken pipe",
      updatedAt: quiet.thread.updatedAt,
    },
  },
};
const withPullRequest = samples.find(({ thread }) => thread.pullRequests?.length === 1)!;
const layoutOf = (stored: Parameters<typeof resolveSidebarRowLayout>[1]) =>
  withoutSidebarRowItem(resolveSidebarRowLayout({}, stored), "terminals");
const noop = () => {};

const coordination = (input: Partial<ThreadCoordinationState>): ThreadCoordinationState => ({
  ownWorking: false,
  directRunningCount: 0,
  nestedRunningCount: 0,
  directAttentionCount: 0,
  nestedAttentionCount: 0,
  directActiveCount: 0,
  nestedActiveCount: 0,
  status: "idle",
  runningChildCount: 0,
  attentionChildCount: 0,
  totalActiveChildCount: 0,
  watchedPullRequestCount: 0,
  activeChildren: [],
  ...input,
});
const waitsOnChildren = coordination({
  status: "waiting_on_children",
  directRunningCount: 3,
  directActiveCount: 3,
  runningChildCount: 3,
  totalActiveChildCount: 3,
});

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.questions.value = new Map();
  state.pending.value = new Set();
  state.stale.value = new Set();
  state.menu = [];
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

/** The row as a reader meets it: its words, and its symbols by name. */
function read(node: Node): string {
  if (node instanceof HTMLElement && node.dataset.symbol) return ` [${node.dataset.symbol}] `;
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  return [...node.childNodes]
    .map(read)
    .join(node instanceof HTMLDivElement ? " " : "")
    .replace(/\s+/g, " ");
}

async function row(sample: (typeof samples)[number], props: Partial<RowProps>) {
  await act(async () =>
    root.render(
      <ThreadListRow
        key={JSON.stringify([sample.thread.id, Object.keys(props)])}
        thread={sample.thread}
        variant="card"
        pinned={sample.pinned}
        wokeAt={sample.wokeAt}
        timeLabel="3h"
        snoozePresetMinute={undefined}
        resolvedSnoozePresets={[]}
        project={sample.project}
        projectIconFallbacks={undefined}
        providers={undefined}
        providerInstance={provider}
        environmentLabel="Studio"
        environmentMachine="laptop"
        rowLayout={layoutOf(MOBILE_DEFAULT_STORED_LAYOUT)}
        onSelectThread={noop}
        onOpenThreadPullRequests={noop}
        onDeleteThread={noop}
        onNewThreadOnBranch={noop}
        onRenameThread={noop}
        onRegenerateThreadTitle={noop}
        onSettleThread={async () => true}
        onSnoozeThread={noop}
        onUnsnoozeThread={noop}
        onUnsettleThread={noop}
        onArchiveThread={noop}
        onPinThread={noop}
        onUnpinThread={noop}
        onSetThreadSettlePolicy={noop}
        settlementSupported
        snoozeSupported={false}
        snoozePresets={undefined}
        pinningSupported
        settlePolicySupported={false}
        titleRegenerationSupported={false}
        canOperateThread
        triageOnly={false}
        canMoveThreads={false}
        onSwipeableWillOpen={noop}
        onSwipeableClose={noop}
        {...props}
      />,
    ),
  );
  return {
    text: read(container).trim().replace(sample.thread.title, "TITLE"),
    name: container.querySelector("section")!.getAttribute("aria-label")!,
  };
}

const menuIds = () =>
  state.menu.flatMap(({ id, subactions }) => [id, ...(subactions ?? []).map((item) => item.id)]);

describe("the tablet sidebar row", () => {
  const wide = { pane: "sidebar" as const, paneWidth: 640 };
  const narrow = { pane: "sidebar" as const, paneWidth: 280 };
  it("still draws every badge, the pin and the time", async () => {
    const seen: string[] = [];
    for (const variant of ["card", "slim", "folder"] as const) {
      for (const sample of samples) {
        seen.push(`${variant}: ${(await row(sample, { ...wide, variant })).text}`);
      }
    }
    seen.push(
      (
        await row(withPullRequest, {
          ...wide,
          pinned: true,
          hasQueuedMessages: true,
          coordination: waitsOnChildren,
        })
      ).text,
    );
    expect(menuIds()).not.toContain("open-pull-requests");
    state.questions.value = new Map([[`env:${quiet.thread.id}`, 2]]);
    seen.push((await row(quiet, wide)).text);
    expect(seen).toMatchSnapshot();
  });

  const working = samples.find(({ thread }) => thread.runtime?.status === "running")!;
  const childWorks = coordination({
    status: "working",
    ownWorking: true,
    directRunningCount: 1,
    directActiveCount: 1,
    runningChildCount: 1,
    totalActiveChildCount: 1,
  });

  it("keeps its status on a narrow pane and drops the pin and the word of the child", async () => {
    const props = { pinned: true, coordination: childWorks };
    const { text, name } = await row(working, { ...narrow, ...props });
    expect(text).toContain("[arrow.triangle.branch] 1 [circle.dashed] Working 4m");
    expect(text).not.toContain("[pin]");
    expect(name).toContain("Working · 1");
    expect(name).toContain("Pinned");
    const roomy = await row(working, { ...wide, ...props });
    expect(roomy.text).toContain("Working · 1 [pin] [circle.dashed] Working 4m");
    expect(roomy.name).not.toContain("Pinned");
  });

  it("keeps the icon and the count of a child that needs the user", async () => {
    const child = coordination({ status: "child_needs_attention", attentionChildCount: 2 });
    const { text, name } = await row(working, { ...narrow, coordination: child });
    expect(text).toContain("[exclamationmark.circle.fill] 2 ");
    expect(text).not.toContain("children need you");
    expect(name).toContain("2 children need you");
  });

  it("moves a pull request that gives way into the name and the menu", async () => {
    const top = resolveSidebarRowLayout({
      top: ["title", "pullRequest", "time"],
      hidden: ["projectIcon", "terminals"],
    });
    const props = {
      ...narrow,
      rowLayout: top,
      coordination: childWorks,
      hasQueuedMessages: true,
    };
    const number = String(withPullRequest.thread.pullRequests![0]!.number);
    const sample = {
      ...working,
      thread: { ...working.thread, pullRequests: withPullRequest.thread.pullRequests },
    };
    const { text, name } = await row(sample, props);
    expect(text).not.toContain(number);
    expect(name).toContain(number);
    expect(menuIds()).toContain("open-pull-requests");
    expect((await row(sample, { ...props, paneWidth: 640 })).text).toContain(number);
  });

  it("gives way on a one-line row too", async () => {
    const props = { variant: "folder" as const, pinned: true, coordination: childWorks };
    const { text } = await row(working, { ...narrow, ...props });
    expect(text).toContain("[arrow.triangle.branch] 1 [circle.dashed] Working 4m");
    expect(text).not.toContain("[pin]");
  });
});

describe("the phone row", () => {
  const phone = { rowLayout: layoutOf(PHONE_DEFAULT_STORED_LAYOUT) };

  it("shows a title, a machine and one status for each sample thread", async () => {
    const seen: string[] = [];
    for (const sample of samples) seen.push((await row(sample, phone)).text);
    expect(seen).toMatchSnapshot();
  });

  it("moves the pull request, the queue and the pin into the name and the menu", async () => {
    const { text, name } = await row(withPullRequest, {
      ...phone,
      pinned: true,
      hasQueuedMessages: true,
    });
    const number = String(withPullRequest.thread.pullRequests![0]!.number);
    expect(text).not.toContain(number);
    expect(text).not.toContain("[pin]");
    expect(name).toContain(number);
    expect(name).toContain("Pinned");
    expect(name).toContain("messages queued to send");
    expect(menuIds()).toContain("open-pull-requests");
    expect(menuIds()).toEqual(expect.arrayContaining(["pin"]));
  });

  it("opens the pull request from the menu, also without the right to change the thread", async () => {
    const onOpenThreadPullRequests = vi.fn();
    await row(withPullRequest, { ...phone, onOpenThreadPullRequests });
    await act(async () => state.press("open-pull-requests"));
    expect(onOpenThreadPullRequests).toHaveBeenCalledOnce();
    await row(withPullRequest, { ...phone, canOperateThread: false, triageOnly: false });
    expect(menuIds()).toEqual(["open-pull-requests"]);
  });

  it("says what a waiting parent waits for on line two, without a ring", async () => {
    const { text } = await row(quiet, { ...phone, coordination: waitsOnChildren });
    expect(text).toBe("TITLE [machine] Studio · 3 children at work");
    const alone = await row(quiet, {
      ...phone,
      coordination: waitsOnChildren,
      environmentLabel: null,
    });
    expect(alone.text).toBe("TITLE 3 children at work");
  });

  it("keeps one line for a quiet thread on the only machine", async () => {
    expect((await row(quiet, { ...phone, environmentLabel: null })).text).toBe("TITLE");
  });

  it("puts an open queue question before every other status", async () => {
    const working = samples.find(({ thread }) => thread.runtime?.status === "running")!;
    state.questions.value = new Map([[`env:${working.thread.id}`, 2]]);
    const { text, name } = await row(working, phone);
    expect(text).toContain("Needs you");
    expect(text).not.toContain("4m");
    expect(name).toContain("Needs you · 2");
  });

  it("quiets a working row by color, without an opacity that fades its text", async () => {
    const working = samples.find(({ thread }) => thread.runtime?.status === "running")!;
    const look = async (props: Partial<RowProps>) => {
      await row(working, props);
      return {
        opacities: [...container.querySelectorAll("div")].map((div) => div.style.opacity).join(""),
        colors: [...container.querySelectorAll("span[class]")].map(
          (text) => /\btext-(?:adaptive|foreground|drawer)[\w-]*/.exec(text.className)?.[0],
        ),
      };
    };
    expect(await look(phone)).toEqual({
      opacities: "",
      colors: ["text-foreground-busy", "text-adaptive-sky-700-400", "text-foreground-busy"],
    });
    const picked = await look({ ...phone, selectionMode: true, multiSelected: true });
    expect(picked).toEqual({
      opacities: "",
      colors: ["text-foreground", "text-foreground", "text-foreground"],
    });
    expect((await look({ pane: "sidebar" })).opacities).toBe("0.55");
  });

  it("shows Pending for a message that waits to send", async () => {
    state.pending.value = new Set([quiet.thread.id]);
    expect((await row(quiet, phone)).text).toBe("TITLE Pending [machine] Studio");
  });

  it("shows Done before Woke, and names both", async () => {
    const done = {
      ...quiet,
      wokeAt: "2026-12-20T11:59:00Z",
      thread: {
        ...quiet.thread,
        latestRun: {
          ...quiet.thread.latestRun!,
          status: "completed" as const,
          completedAt: "2026-12-20T11:00:00Z",
        },
        lastVisitedAt: "2026-12-20T10:00:00Z",
      },
    };
    const { text, name } = await row(done, phone);
    expect(text).toContain("Done");
    expect(text).not.toContain("Woke");
    expect(name).toContain("Woke");
  });

  it("keeps a snoozed row's wake time, and a settled row on one line", async () => {
    const slim = { ...phone, variant: "slim" as const, pinned: true };
    const snoozed = await row(quiet, { ...slim, snoozed: true, snoozeWakeLabelText: "in 2h" });
    expect(snoozed.text).toContain("[alarm] in 2h");
    const settled = await row(quiet, slim);
    expect(settled.text).toBe("[project] TITLE 3h");
    expect(settled.name).toContain("Pinned");
  });

  it("names the status of a settled or snoozed row that shows one", async () => {
    const slim = { ...phone, variant: "slim" as const };
    const waitsForApproval = {
      ...quiet,
      thread: { ...quiet.thread, hasPendingApprovals: true },
    };
    const settled = await row(waitsForApproval, slim);
    expect(settled.text).toContain("Needs you");
    expect(settled.name).toContain("Approval");
    const snoozed = await row(failed, { ...slim, snoozed: true, snoozeWakeLabelText: "in 2h" });
    expect(snoozed.text).toContain("Failed");
    expect(snoozed.name).toContain("Failed");
    expect(snoozed.name).toContain("in 2h");
    expect((await row(quiet, slim)).name).toContain(`${quiet.thread.title}, 3h`);
  });

  it("shows a child that needs the user beside the error of its failed parent", async () => {
    const child = coordination({ status: "child_needs_attention", attentionChildCount: 1 });
    const { text } = await row(failed, { ...phone, coordination: child });
    expect(text).toContain("Child needs you · Broken pipe");
    // Work of a child does not ask for the user, so the error keeps the line for itself.
    const working = await row(failed, { ...phone, coordination: waitsOnChildren });
    expect(working.text).toContain("Broken pipe");
    expect(working.text).not.toContain("children at work");
  });

  it("keeps the items of a custom layout, with one status at the right", async () => {
    const { text } = await row(withPullRequest, {
      pinned: true,
      hasQueuedMessages: true,
      coordination: waitsOnChildren,
    });
    expect(text).toContain(String(withPullRequest.thread.pullRequests![0]!.number));
    expect(text).toContain("[provider]");
    expect(text).toContain("3 children at work");
    expect(text).not.toContain("[pin]");
  });
});
