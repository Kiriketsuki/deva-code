import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import {
  rollUpThreadGroups,
  threadGroupCardPart,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import type { ThreadCoordinationState } from "@deva/client-runtime/state/thread-topology";
import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  PHONE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  withoutSidebarRowItem,
} from "@deva/client-runtime/thread-row-layout";
import { previewThreads } from "@deva/client-runtime/thread-row-preview-threads";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ThreadGroup,
} from "@deva/contracts";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { countOpenQuestionsByThread } from "../../state/openQuestionCounts";
import { makeThreadShellFixture } from "../../test-fixtures";
import { createGroupScreenItemsCache } from "../home/home-group-items";
import { buildThreadListItems, buildThreadListRowItems } from "./threadList";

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
  navigate: vi.fn(),
  clocks: 0,
  rowRenders: 0,
  press: (_id: string) => {},
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real row, its layout, status and menu. */
vi.mock("react-native", () => ({
  Platform: { OS: "android", select: () => undefined },
  View: ({ children, className, style }: NativeProps) => (
    <div className={className} style={{ opacity: style?.opacity }}>
      {children}
    </div>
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
  useNavigation: () => ({ navigate: state.navigate, dispatch: () => {} }),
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
  RowPressable: ({ children, accessibilityLabel }: NativeProps) => {
    state.rowRenders += 1;
    return <section aria-label={accessibilityLabel}>{children}</section>;
  },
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
  useScaledTextRole: (role: string) =>
    role === "label" ? { lineHeight: 17, fontSize: 13 } : { lineHeight: 20, fontSize: 16 },
}));
vi.mock("./use-visible-second-clock", () => ({
  useVisibleSecondClock: () => {
    state.clocks += 1;
    return 240_000;
  },
}));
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
  state.navigate.mockClear();
  state.clocks = 0;
  state.rowRenders = 0;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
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
        paneWidth={360}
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
  // The tests load the iOS insets, so this line is as long as in an Android pane of 280 dp.
  const narrow = { pane: "sidebar" as const, paneWidth: 256 };
  it("opens only the selected thread's Settle policy from the list and sidebar", async () => {
    for (const layout of [{}, wide]) {
      await row(quiet, { ...layout, settlePolicySupported: true });
      expect(menuIds()).toContain("settle-policy");
      for (const event of [
        "settle-policy:immune",
        "settle-policy:inherit",
        "settle-policy:bogus",
        "settle-policy-protections",
      ]) {
        await act(async () => state.press(event));
      }
      await act(async () => state.press("settle-policy"));
      expect(state.navigate).toHaveBeenLastCalledWith("ThreadConstitution", {
        environmentId: quiet.thread.environmentId,
        threadId: quiet.thread.id,
        focusSection: "settle-policy",
      });
    }
    expect(state.navigate).toHaveBeenCalledTimes(2);
  });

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

  /** The working sample, `minutes` into its run. */
  const workingFor = (minutes: number, thread: Partial<typeof working.thread> = {}) => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    vi.useFakeTimers({ now });
    const activityStartedAt = new Date(now - minutes * 60_000).toISOString();
    const runtime = { ...working.thread.runtime!, activityStartedAt };
    return { ...working, thread: { ...working.thread, runtime, ...thread } };
  };

  it("keeps the ring and the time when the word has no space, from the hour on", async () => {
    const { text, name } = await row(workingFor(59.9), { ...narrow, coordination: childWorks });
    expect(text).toContain("1 [circle.dashed] Working 4m");
    await act(async () => vi.advanceTimersByTime(10_000));
    expect(read(container)).toContain("1 [circle.dashed] 4m");
    expect(read(container)).not.toContain("Working");
    expect(name).toContain("Working");
  });

  it("keeps the word of a goal and of a workspace that is set up", async () => {
    const long = { ...narrow, coordination: childWorks };
    expect((await row(workingFor(700), long)).text).not.toContain("Working");
    const goal = { ...working.thread.goal, status: "active" } as typeof working.thread.goal;
    expect((await row(workingFor(700, { goal }), long)).text).toContain("[circle.dashed] Goal 4m");
    const sample = workingFor(700);
    const runtime = { ...sample.thread.runtime, status: "preparing" as const };
    const preparing = { ...sample, thread: { ...sample.thread, runtime } } as typeof sample;
    expect((await row(preparing, long)).text).toContain("[circle.dashed] Setting up 4m");
  });

  it("ends the word of a goal early when the ring and the time leave little space", async () => {
    const many = { ...childWorks, directActiveCount: 12, totalActiveChildCount: 12 };
    const goal = { ...working.thread.goal, status: "active" } as typeof working.thread.goal;
    const { text } = await row(workingFor(700, { goal, branch: "sample-branch" }), {
      pane: "sidebar",
      paneWidth: 249,
      coordination: many,
      rowLayout: layoutOf({
        top: ["title", "branch:wide", "time"],
        middle: [],
        bottom: [],
        hidden: ["projectIcon", "projectName", "environment", "pullRequest", "issues", "agents"],
        keep: [],
      }),
    });
    expect(text).toContain("12 [circle.dashed] Goal 4m");
    // Each level from the word to the line shrinks, and the branch keeps only its icon.
    const word = [...container.querySelectorAll("span")].find((x) => x.textContent === "Goal")!;
    expect(word.classList).toContain("shrink");
    expect(word.parentElement!.classList).toContain("shrink");
    expect(word.parentElement!.parentElement!.classList).toContain("shrink");
    const branch = [...container.querySelectorAll("span")].find(
      (x) => x.textContent === "sample-branch",
    )!;
    expect(branch.closest(".gap-2 > *")!.classList).toContain("shrink-0");
  });

  it("counts only what stands on the line of the title", async () => {
    const hidden = ["projectIcon", "projectName", "environment", "pullRequest", "issues", "agents"];
    const lines = (top: string[], bottom: string[]) =>
      layoutOf({ top, middle: [], bottom, hidden, keep: [] } as unknown as Parameters<
        typeof layoutOf
      >[0]);
    const pin = async (sample: typeof working, props: Partial<RowProps>) =>
      (await row(sample, { pane: "sidebar", pinned: true, ...props })).text.includes("[pin]");

    // A status on another line leaves the space to the pin.
    const status = { paneWidth: 230, coordination: childWorks };
    expect(await pin(workingFor(700), { ...status, rowLayout: lines(["title"], ["time"]) })).toBe(
      true,
    );
    expect(await pin(workingFor(700), { ...status, rowLayout: lines(["title", "time"], []) })).toBe(
      false,
    );
    // The icon of a branch and the badge of a priority take space.
    const branch = { ...quiet, thread: { ...quiet.thread, branch: "sample-branch" } };
    const withBranch = lines(["title", "branch:wide", "time"], []);
    expect(await pin(branch, { paneWidth: 124, rowLayout: withBranch })).toBe(false);
    const noBranch = { ...quiet, thread: { ...quiet.thread, branch: null } };
    expect(await pin(noBranch, { paneWidth: 124, rowLayout: withBranch })).toBe(true);
    const first = { ...quiet, thread: { ...quiet.thread, priority: "P0" as const } };
    expect(await pin(first, { paneWidth: 160, variant: "slim" })).toBe(false);
    expect(await pin(quiet, { paneWidth: 160, variant: "slim" })).toBe(true);
  });

  it("keeps the count of the questions and of the tasks", async () => {
    state.questions.value = new Map([[`env:${working.thread.id}`, 2]]);
    const asks = await row(workingFor(1), narrow);
    expect(asks.text).toContain("[exclamationmark.circle.fill] 2 [circle.dashed] Working");
    expect(asks.name).toContain("Needs you · 2");
    state.questions.value = new Map();
    const delegatedTasks = {
      summary: { totalCount: 3, runningCount: 1, attentionCount: 0 },
      expanded: false,
    } as unknown as RowProps["delegatedTasks"];
    const props = { delegatedTasks, onToggleDelegatedTasks: noop };
    expect((await row(workingFor(1), { ...narrow, ...props })).text).toContain(
      "[chevron.right] 3 [circle.dashed] Working",
    );
    expect((await row(workingFor(1), { ...wide, ...props })).text).toContain("3 tasks");
  });

  it("keeps a least width for the title of each kind of row", async () => {
    for (const variant of ["card", "slim", "folder"] as const) {
      await row(quiet, { ...narrow, variant });
      const title = [...container.querySelectorAll("span")].find((text) =>
        text.textContent?.includes(quiet.thread.title),
      )!;
      expect(title.closest(".min-w-12"), variant).not.toBeNull();
    }
  });

  it("reads the ticking clock only for the time that it shows", async () => {
    await row(quiet, narrow);
    expect(state.clocks).toBe(0);
    await row(workingFor(1), narrow);
    expect(state.clocks).toBe(1);
  });

  it("keeps its status on a narrow pane and drops the pin and the word of the child", async () => {
    const props = { pinned: true, coordination: childWorks };
    const { text, name } = await row(workingFor(4), { ...narrow, ...props });
    expect(text).toContain("[arrow.triangle.branch] 1 [circle.dashed] Working 4m");
    expect(text).not.toContain("[pin]");
    expect(name).toContain("Working · 1");
    expect(name).toContain("Pinned");
    const roomy = await row(workingFor(4), { ...wide, ...props });
    expect(roomy.text).toContain("Working · 1 [pin] [circle.dashed] Working 4m");
    expect(roomy.name).not.toContain("Pinned");
  });

  it("keeps the icon and the count of a child that needs the user", async () => {
    const child = coordination({ status: "child_needs_attention", attentionChildCount: 2 });
    const { text, name } = await row(workingFor(4), { ...narrow, coordination: child });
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
      ...workingFor(4, { pullRequests: withPullRequest.thread.pullRequests }),
    };
    const { text, name } = await row(sample, props);
    expect(text).not.toContain(number);
    expect(name).toContain(number);
    expect(menuIds()).toContain("open-pull-requests");
    expect((await row(sample, { ...props, paneWidth: 640 })).text).toContain(number);
  });

  it("gives way on a one-line row too", async () => {
    const props = { variant: "folder" as const, pinned: true, coordination: childWorks };
    const { text } = await row(workingFor(4), { ...narrow, ...props });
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

describe("the group card row", () => {
  const phone = { rowLayout: layoutOf(PHONE_DEFAULT_STORED_LAYOUT) };
  const workingSample = samples.find(({ thread }) => thread.runtime?.status === "running")!;
  const doneSample = {
    ...quiet,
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
  const approvalSample = {
    ...quiet,
    thread: { ...quiet.thread, hasPendingApprovals: true },
  };
  const limitedSample = {
    ...quiet,
    thread: {
      ...quiet.thread,
      runtime: {
        ...failed.thread.runtime,
        lastErrorClass: "usage_limit" as const,
        lastError: "Quota reached",
      },
    },
  };

  it.each([
    { status: "read", sample: quiet, label: "3h" },
    {
      status: "working",
      sample: { ...quiet, thread: { ...quiet.thread, runtime: workingSample.thread.runtime } },
      label: "Working",
    },
    { status: "unread", sample: doneSample, label: "Done" },
  ])(
    "keeps the $status parent under Needs a look when its listed child asks",
    async ({ sample, label }) => {
      const parent = sample.thread;
      const child = makeThreadShellFixture({
        environmentId,
        id: ThreadId.make("child"),
        hierarchyParentThreadId: parent.id,
        group: parent.group,
      });
      const threads = [parent, child];
      const key = `env:${parent.id}`;
      const paths = [[`env:${child.id}`, key]];
      state.questions.value = new Map(countOpenQuestionsByThread(paths));
      const rollup = rollUpThreadGroups({
        threads,
        open: [threads],
        snoozed: [],
        settled: [],
        coordination: new Map(),
        openQuestionPaths: paths,
        pendingSyncKeys: new Set(),
        staleEnvironmentIds: new Set(),
      });
      expect(rollup.tiles[0]?.needsYou).toBe(1);
      expect(rollup.needsYou).toEqual([child]);
      const groupCardState = rollup.stateByThreadKey.get(key)!;
      const groupCardPart = threadGroupCardPart(groupCardState);
      expect(groupCardPart).toBe("needs-a-look");
      const result = await row(sample, {
        ...phone,
        groupCardPart,
        groupCardState,
        groupCardHideMachine: true,
      });
      expect(result.text).toBe("[questionmark.circle.fill] TITLE Needs you");
      expect(result.name).toBe(`${parent.title}, ${label}, Needs you · 1, Studio`);
    },
  );

  it("shows the state icon on the left, specific words under Needs a look, timer for Working, and nothing for Done", async () => {
    const ask = await row(approvalSample, {
      ...phone,
      groupCardPart: "needs-a-look",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    expect(ask.text).toBe("[exclamationmark.circle.fill] TITLE Approval");
    expect(ask.name).toContain("Approval");
    expect(ask.name).toContain("Studio");

    const limit = await row(limitedSample, {
      ...phone,
      groupCardPart: "needs-a-look",
      groupCardState: "limited",
      groupCardHideMachine: true,
    });
    expect(limit.text).toBe("[exclamationmark.circle.fill] TITLE Limited Quota reached");
    expect(limit.name).toContain("Limited");
    expect(limit.name).toContain("Quota reached");

    const fail = await row(failed, {
      ...phone,
      groupCardPart: "needs-a-look",
      groupCardState: "failed",
      groupCardHideMachine: true,
    });
    expect(fail.text).toBe("[xmark.circle] TITLE Failed Broken pipe");

    const work = await row(workingSample, {
      ...phone,
      groupCardPart: "working",
      groupCardState: "working",
      groupCardHideMachine: true,
    });
    expect(work.text).toBe("[circle.dashed] TITLE 4m");
    expect(work.name).toContain("Working");
    expect(work.name).toContain("Studio");

    const finished = await row(doneSample, {
      ...phone,
      groupCardPart: "done",
      groupCardState: "done",
      groupCardHideMachine: true,
    });
    expect(finished.text).toBe("[checkmark.circle.fill] TITLE");
    expect(finished.name).toContain("Done");
    expect(finished.name).toContain("Studio");

    const idle = await row(quiet, {
      ...phone,
      groupCardPart: "quiet",
      groupCardState: "quiet",
      groupCardHideMachine: true,
    });
    expect(idle.text).toBe("TITLE");
    expect(idle.name).toContain("Studio");
    const lead = await row(quiet, {
      ...phone,
      groupCardPart: "lead",
      groupCardState: "quiet",
      groupCardHideMachine: true,
    });
    expect(lead.text).toBe(idle.text);
    expect(lead.name).toContain("Quiet");
    const waiting = await row(approvalSample, {
      ...phone,
      groupCardPart: "lead",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    expect(waiting).toMatchObject({ text: ask.text, name: ask.name });
  });

  it("announces Waiting without Quiet when a lead still awaits background work", async () => {
    const { name } = await row(
      {
        ...doneSample,
        thread: {
          ...doneSample.thread,
          runtime: { ...workingSample.thread.runtime!, status: "idle", activeRunId: null },
          pendingBackgroundTasks: [{ taskId: "build", kind: "command", awaited: true }],
        },
      },
      { ...phone, groupCardPart: "lead", groupCardState: "quiet" },
    );
    expect(name).toContain("Waiting");
    expect(name).not.toContain("Quiet");
  });

  it("keeps Working titles at full foreground contrast and mutes only quiet titles", async () => {
    const titleClassOf = async (
      sample: (typeof samples)[number],
      groupCardPart: NonNullable<RowProps["groupCardPart"]>,
      groupCardState: NonNullable<RowProps["groupCardState"]>,
    ) => {
      await row(sample, {
        ...phone,
        groupCardPart,
        groupCardState,
        groupCardHideMachine: true,
      });
      const titleSpan = [...container.querySelectorAll("span")].find(
        (el) => el.textContent === sample.thread.title,
      )!;
      return titleSpan.className;
    };
    const workClass = await titleClassOf(workingSample, "working", "working");
    const doneClass = await titleClassOf(doneSample, "done", "done");
    const quietClass = await titleClassOf(quiet, "quiet", "quiet");
    expect(workClass).toContain("text-foreground");
    expect(workClass).not.toContain("text-foreground-busy");
    expect(doneClass).toContain("text-foreground");
    expect(quietClass).toContain("text-foreground-muted");
  });

  it("shows the machine when hideMachine is false, and lets a saved custom layout win over points 8 and 9", async () => {
    const differentMachine = await row(doneSample, {
      ...phone,
      groupCardPart: "done",
      groupCardState: "done",
      groupCardHideMachine: false,
    });
    expect(differentMachine.text).toBe("[checkmark.circle.fill] TITLE [machine] Studio");

    const custom = await row(withPullRequest, {
      rowLayout: layoutOf(MOBILE_DEFAULT_STORED_LAYOUT),
      groupCardPart: "done",
      groupCardState: "done",
      groupCardHideMachine: true,
    });
    expect(custom.text).toContain("[machine] Studio");
    expect(custom.text).toContain(String(withPullRequest.thread.pullRequests![0]!.number));
    expect(custom.text).toContain("[provider]");
  });

  it("keeps the title minimum width in a narrow indented card", async () => {
    await row(approvalSample, {
      ...phone,
      paneWidth: 190,
      groupCardPart: "needs-a-look",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    const title = [...container.querySelectorAll("span")].find((el) =>
      el.textContent?.includes(approvalSample.thread.title),
    )!;
    expect(title.closest(".min-w-12")).not.toBeNull();
  });

  it("uses Approval in the accessible name when a working parent has an unlisted subagent waiting for approval", async () => {
    const parentWorkingWithSubagentApproval = {
      ...workingSample,
      thread: {
        ...workingSample.thread,
        pendingSubagentRequest: "approval" as const,
      },
    };
    const res = await row(parentWorkingWithSubagentApproval, {
      ...phone,
      coordination: coordination({
        status: "working",
        ownWorking: true,
        runningChildCount: 1,
        directRunningCount: 1,
        totalActiveChildCount: 1,
      }),
      groupCardPart: "needs-a-look",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    expect(res.text).toContain("Approval");
    expect(res.name).toContain(`${workingSample.thread.title}, Approval`);
    expect(res.name).not.toContain(`${workingSample.thread.title}, Working`);
  });

  it("lets the roll-up state win for a failed parent with a subagent approval while keeping both facts in the accessible name", async () => {
    const failedParentWithSubagentApproval = {
      ...failed,
      thread: {
        ...failed.thread,
        pendingSubagentRequest: "approval" as const,
      },
    };
    const res = await row(failedParentWithSubagentApproval, {
      ...phone,
      coordination: waitsOnChildren,
      groupCardPart: "needs-a-look",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    expect(res.text).toContain("Approval");
    expect(res.text).not.toContain("Failed");
    expect(res.name).toContain("Approval");
    expect(res.name).toContain("Failed");
    expect(res.name).toContain("Broken pipe");

    const failedParentWithChildNeedsYou = await row(failed, {
      ...phone,
      coordination: coordination({ status: "child_needs_attention", attentionChildCount: 1 }),
      groupCardPart: "needs-a-look",
      groupCardState: "needs-you",
      groupCardHideMachine: true,
    });
    expect(failedParentWithChildNeedsYou.text).toContain("Needs you");
    expect(failedParentWithChildNeedsYou.text).not.toContain("Failed");
    expect(failedParentWithChildNeedsYou.name).toContain("Needs you");
    expect(failedParentWithChildNeedsYou.name).toContain("Failed");
    expect(failedParentWithChildNeedsYou.name).toContain("Broken pipe");
  });

  it("does not redraw unaffected ThreadListRow memos in a 60-thread group on a tick or single-thread edit", async () => {
    const desk = EnvironmentId.make("desk");
    const farm: ThreadGroup = { id: "farm", name: "Farm" };
    const subs: ThreadGroup[] = Array.from({ length: 10 }, (_, index) => ({
      id: `sub-${index}`,
      name: `Sub ${index}`,
      parentGroupId: index < 4 ? "farm" : `sub-${index - 4}`,
    }));
    const makeThread = (index: number, extra: Partial<EnvironmentThreadShell> = {}) =>
      makeThreadShellFixture({
        id: ThreadId.make(`t-${index}`),
        environmentId: desk,
        title: `Thread ${index}`,
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
        group: index < 6 ? farm : subs[(index - 6) % subs.length]!,
        runtime:
          index % 2 === 0
            ? {
                status: "running",
                activeRunId: null,
                providerInstanceId: ProviderInstanceId.make("codex"),
                providerName: null,
                lastError: null,
                updatedAt: "2026-12-20T12:00:00.000Z",
              }
            : null,
        hasPendingApprovals: index % 2 === 1,
        ...extra,
      });

    const initialThreads = Array.from({ length: 60 }, (_, index) => makeThread(index));
    const cache = createGroupScreenItemsCache();
    const buildItems = (threads: ReadonlyArray<EnvironmentThreadShell>, now: string) => {
      const layout = buildThreadListItems({
        threads,
        environmentId: null,
        searchQuery: "",
        now,
        workingShelfEnabled: true,
        workingShelfExpanded: true,
        snoozedShelfExpanded: false,
        settledShelfExpanded: false,
      });
      const rows = buildThreadListRowItems({
        items: layout.items,
        pendingTasks: [],
        snoozeLabelNow: now,
        snoozeEnvironmentIds: new Set(),
        ...(layout.groupHeadings ? { groupHeadings: layout.groupHeadings } : {}),
      });
      const rollup = rollUpThreadGroups({
        threads,
        open: layout.workspaceSections,
        snoozed: layout.parkedThreads.snoozed,
        settled: layout.parkedThreads.settled,
        coordination: layout.coordinationByThreadKey,
        openQuestionPaths: [],
        pendingSyncKeys: new Set(),
        staleEnvironmentIds: new Set(),
      });
      return cache({
        rows,
        content: threadGroupContent(rollup, "farm"),
        stateByThreadKey: rollup.stateByThreadKey,
        collapsedGroupIds: new Set(),
        expandedQuietCardIds: new Set(),
      });
    };

    const rowLayout = phone.rowLayout;
    const settleTrue = async () => true;
    const renderRows = (items: ReturnType<typeof buildItems>) =>
      act(async () =>
        root.render(
          <div>
            {items.map((item) =>
              item.type === "group-card-thread" ? (
                <ThreadListRow
                  key={item.key}
                  thread={item.row.item.thread}
                  pane="screen"
                  paneWidth={360}
                  variant={item.row.item.variant}
                  pinned={item.row.item.pinned}
                  wokeAt={item.row.item.wokeAt}
                  timeLabel={item.row.timeLabel}
                  snoozePresetMinute={item.row.snoozePresetMinute}
                  resolvedSnoozePresets={undefined}
                  project={null}
                  projectIconFallbacks={undefined}
                  providers={undefined}
                  providerInstance={provider}
                  environmentLabel="Desk"
                  rowLayout={rowLayout}
                  groupCardPart={item.part}
                  groupCardState={item.state}
                  groupCardHideMachine={item.hideMachine}
                  settlementSupported
                  snoozeSupported
                  snoozePresets={undefined}
                  pinningSupported
                  settlePolicySupported={false}
                  titleRegenerationSupported={false}
                  canOperateThread
                  triageOnly={false}
                  canMoveThreads={false}
                  onSelectThread={noop}
                  onOpenThreadPullRequests={noop}
                  onDeleteThread={noop}
                  onNewThreadOnBranch={noop}
                  onRenameThread={noop}
                  onRegenerateThreadTitle={noop}
                  onSettleThread={settleTrue}
                  onSnoozeThread={noop}
                  onUnsnoozeThread={noop}
                  onUnsettleThread={noop}
                  onArchiveThread={noop}
                  onPinThread={noop}
                  onUnpinThread={noop}
                  onSwipeableWillOpen={noop}
                  onSwipeableClose={noop}
                />
              ) : null,
            )}
          </div>,
        ),
      );

    const first = buildItems(initialThreads, "2026-12-20T12:00:00.000Z");
    await renderRows(first);
    expect(state.rowRenders).toBe(60);

    // A minute tick with no visible change returns the same list and skips every ThreadListRow memo.
    const afterTick = buildItems(initialThreads, "2026-12-20T12:01:00.000Z");
    expect(afterTick).toBe(first);
    await renderRows(afterTick);
    expect(state.rowRenders).toBe(60);

    // Editing one thread redraws only that ThreadListRow and none of the other 59.
    const edited = initialThreads.map((thread, index) =>
      index === 12 ? { ...thread, title: "Thread 12 edited" } : thread,
    );
    const afterEdit = buildItems(edited, "2026-12-20T12:01:00.000Z");
    await renderRows(afterEdit);
    expect(state.rowRenders).toBe(61);
  });

  it("keeps phone Threads and tablet sidebar rows unchanged when groupCardPart is omitted", async () => {
    const phoneThreadsAsk = await row(approvalSample, { ...phone, pane: "screen" });
    expect(phoneThreadsAsk.text).toBe(
      "TITLE [exclamationmark.circle.fill] Needs you [machine] Studio",
    );
    const phoneThreadsDone = await row(doneSample, { ...phone, pane: "screen" });
    expect(phoneThreadsDone.text).toBe("TITLE [checkmark.circle.fill] Done [machine] Studio");

    const sidebarLayout = layoutOf(MOBILE_DEFAULT_STORED_LAYOUT);
    const sidebarAsk = await row(approvalSample, { pane: "sidebar", rowLayout: sidebarLayout });
    expect(sidebarAsk.text).toContain("Approval");
    expect(sidebarAsk.text).toContain("[provider]");
    expect(sidebarAsk.text).toContain("[machine] Studio");
    const sidebarWork = await row(workingSample, { pane: "sidebar", rowLayout: sidebarLayout });
    expect(sidebarWork.text).toContain("Working");
    expect(sidebarWork.text).toContain("[provider]");
  });
});
