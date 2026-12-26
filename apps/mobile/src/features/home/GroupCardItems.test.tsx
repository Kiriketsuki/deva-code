import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import {
  rollUpThreadGroups,
  threadGroupContent,
} from "@deva/client-runtime/state/thread-group-rollup";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/shell";
import { EnvironmentId, ProviderInstanceId, ThreadId, type ThreadGroup } from "@deva/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems, buildThreadListRowItems } from "../threads/threadList";
import { createGroupScreenItemsCache } from "./home-group-items";

type NativeProps = {
  children?: ReactNode;
  accessibilityLabel?: string;
  accessibilityRole?: string;
  accessibilityState?: { readonly expanded?: boolean };
  className?: string;
  pointerEvents?: string;
  style?: Record<string, unknown>;
  onPress?: () => void;
};
type MenuItem = { id?: string; title: string };

const mockState = vi.hoisted(() => ({
  queueCounts: { openNeedsYou: 0, openWaits: 0 },
  menuActions: [] as MenuItem[],
  pressMenu: (_id: string) => {},
  viewRenders: 0,
}));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real group card items and labels. */
vi.mock("react-native", () => ({
  useWindowDimensions: () => ({ width: 411, height: 900, scale: 2.625, fontScale: 1 }),
  View: ({
    children,
    accessibilityLabel,
    accessibilityRole,
    className,
    pointerEvents,
    style,
  }: NativeProps) => {
    mockState.viewRenders += 1;
    return (
      <div
        role={accessibilityRole}
        aria-label={accessibilityLabel}
        data-class={className}
        data-pointer-events={pointerEvents}
        data-style={style ? JSON.stringify(style) : undefined}
      >
        {children}
      </div>
    );
  },
  Pressable: ({ children, accessibilityLabel, accessibilityState, onPress }: NativeProps) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-expanded={accessibilityState?.expanded}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: () => mockState.queueCounts,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({
  SymbolView: ({ name }: { name: string }) => <i data-symbol={name} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    children: ReactNode;
    actions: MenuItem[];
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => {
    mockState.menuActions = props.actions;
    mockState.pressMenu = (event) => props.onPressAction({ nativeEvent: { event } });
    return <>{props.children}</>;
  },
}));
vi.mock("../../state/coordinatorQueues", () => ({
  groupQueueCountsAtom: () => ({}),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    themeVariables: { "--color-border": "#00000080", "--color-screen": "#FFFFFF" },
  }),
}));
vi.mock("../queues/QueueControls", () => ({
  GroupQueueControls: () => null,
  useQueueCountLabels: () => ({
    needsYou: (n: number) => `${n} needs you`,
    waits: (n: number) => `${n} waiting`,
  }),
}));
vi.mock("../threads/ThreadGroupEditSheet", () => ({ ThreadGroupIcon: () => null }));
vi.mock("../threads/ThreadListGroupHeader", () => ({
  useThreadGroupMenu: () => ({
    actions: [
      { id: "group:edit", title: "Edit group" },
      { id: "group:ungroup", title: "Ungroup threads" },
    ],
    select: vi.fn(),
  }),
}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import {
  GroupCardEnd,
  GroupCardHeader,
  GroupCardPartHeader,
  GroupCardQuietToggle,
  GroupCardRowShell,
} from "./GroupCardItems";

let container: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockState.queueCounts = { openNeedsYou: 0, openWaits: 0 };
  mockState.menuActions = [];
  mockState.viewRenders = 0;
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
const render = (node: ReactNode) => act(async () => root.render(node));

const heading: ThreadListGroupHeading = {
  key: "group:active:barn",
  group: { id: "barn", name: "Barn", parentGroupId: "farm" },
  section: "active",
  depth: 1,
  parentGroupId: "farm",
  count: 4,
  partial: false,
  collapsed: false,
  active: false,
  dot: null,
  pullRequestCount: 0,
  sharedWakeAt: null,
  environmentIds: [EnvironmentId.make("desk")],
};

describe("GroupCardItems", () => {
  it("renders a folded sub-group header with its count, urgent state icon and word, and group menu", async () => {
    const onToggle = vi.fn();
    await render(
      <GroupCardHeader
        item={{
          type: "group-card-header",
          key: "group-card-header:barn",
          heading: { ...heading, collapsed: true },
          stateCounts: { needsYou: 1, failed: 0, limited: 0, offline: 0, working: 2, done: 1 },
          collapsed: true,
          closesCard: true,
          rail: { depth: 1, ancestorContinues: [], ownContinues: false },
          childRailColumn: null,
        }}
        canEdit
        indentStep={22}
        onToggle={onToggle}
      />,
    );
    const button = container.querySelector("button")!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe(
      "Barn, 1 needs you, 2 working, 1 done, 4 threads",
    );
    expect(container.textContent).toContain("Barn");
    expect(container.textContent).toContain("4 threads");
    expect(container.textContent).toContain("1 needs you");
    // Urgent state shows an icon beside its word, never colour only.
    expect([...container.querySelectorAll("i")].map((icon) => icon.dataset.symbol)).toContain(
      "exclamationmark.circle.fill",
    );
    expect(mockState.menuActions.map((action) => action.id)).toEqual([
      "group:edit",
      "group:ungroup",
    ]);
    await act(async () => button.click());
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("exposes part headings with header role and readable count", async () => {
    await render(
      <GroupCardPartHeader
        item={{
          type: "group-card-part-header",
          key: "group-card-part::needs-a-look",
          cardId: "",
          part: "needs-a-look",
          count: 2,
          isCardTop: true,
          hasPreviousPart: false,
          rail: { depth: 0, ancestorContinues: [], ownContinues: false },
        }}
        indentStep={22}
      />,
    );
    const header = container.querySelector('[role="header"]')!;
    expect(header.getAttribute("aria-label")).toBe("Needs a look, 2");
    expect(container.textContent).toBe("Needs a look2");
  });

  it("exposes the quiet line as a toggle with expanded state", async () => {
    const onToggle = vi.fn();
    await render(
      <GroupCardQuietToggle
        item={{
          type: "group-card-quiet-toggle",
          key: "group-card-quiet:barn",
          cardId: "barn",
          count: 3,
          expanded: false,
          isCardTop: false,
          rail: { depth: 1, ancestorContinues: [], ownContinues: false },
        }}
        indentStep={22}
        onToggle={onToggle}
      />,
    );
    const closedButton = container.querySelector("button")!;
    expect(closedButton.getAttribute("aria-label")).toBe("3 quiet threads");
    expect(closedButton.getAttribute("aria-expanded")).toBe("false");
    expect(closedButton.textContent).toBe("3 quiet");
    await act(async () => closedButton.click());
    expect(onToggle).toHaveBeenCalledWith("barn");

    await render(
      <GroupCardQuietToggle
        item={{
          type: "group-card-quiet-toggle",
          key: "group-card-quiet:barn",
          cardId: "barn",
          count: 3,
          expanded: true,
          isCardTop: false,
          rail: { depth: 1, ancestorContinues: [], ownContinues: false },
        }}
        indentStep={22}
        onToggle={onToggle}
      />,
    );
    expect(container.querySelector("button")!.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders the card end cap without errors", async () => {
    await render(
      <GroupCardEnd
        item={{
          type: "group-card-end",
          key: "group-card-end:",
          cardId: "",
          rail: { depth: 0, ancestorContinues: [], ownContinues: false },
          childRailColumn: 0,
        }}
        indentStep={22}
      />,
    );
    expect(container.innerHTML).not.toBe("");
  });

  it("does not redraw unaffected group card chrome memos in a 60-thread group on a tick or single-thread edit", async () => {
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
        openQuestionCounts: new Map(),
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

    const onToggleHeader = vi.fn();
    const onToggleQuiet = vi.fn();
    const renderChrome = (items: ReturnType<typeof buildItems>) =>
      render(
        <div>
          {items.map((item) => {
            switch (item.type) {
              case "group-card-header":
                return (
                  <GroupCardHeader
                    key={item.key}
                    item={item}
                    canEdit
                    indentStep={22}
                    onToggle={onToggleHeader}
                  />
                );
              case "group-card-part-header":
                return <GroupCardPartHeader key={item.key} item={item} indentStep={22} />;
              case "group-card-quiet-toggle":
                return (
                  <GroupCardQuietToggle
                    key={item.key}
                    item={item}
                    indentStep={22}
                    onToggle={onToggleQuiet}
                  />
                );
              case "group-card-end":
                return <GroupCardEnd key={item.key} item={item} indentStep={22} />;
              default:
                return null;
            }
          })}
        </div>,
      );

    const first = buildItems(initialThreads, "2026-12-20T12:00:00.000Z");
    await renderChrome(first);
    const initialViewRenders = mockState.viewRenders;
    expect(initialViewRenders).toBeGreaterThan(0);

    // A minute tick with no visible change returns the exact same list and draws 0 card chrome again.
    const afterTick = buildItems(initialThreads, "2026-12-20T12:01:00.000Z");
    expect(afterTick).toBe(first);
    await renderChrome(afterTick);
    expect(mockState.viewRenders).toBe(initialViewRenders);

    // Changing one thread title redraws 0 card headers, part headers, quiet lines, or card ends.
    const edited = initialThreads.map((thread, index) =>
      index === 12 ? { ...thread, title: "Thread 12 edited" } : thread,
    );
    const afterEdit = buildItems(edited, "2026-12-20T12:01:00.000Z");
    await renderChrome(afterEdit);
    expect(mockState.viewRenders).toBe(initialViewRenders);
  });

  it("paints non-interactive seam bridges only on continuing edges", async () => {
    const seamStyles = () =>
      [...container.querySelectorAll('[data-pointer-events="none"]')]
        .filter((el) => el.getAttribute("data-class")?.includes("bg-card"))
        .map((el) => el.getAttribute("data-style"))
        .filter((raw): raw is string => raw !== null)
        .map((raw) => JSON.parse(raw) as Record<string, unknown>);

    // Open header bridges only its bottom edge.
    await render(
      <GroupCardHeader
        item={{
          type: "group-card-header",
          key: "h-open",
          heading: { ...heading, collapsed: false },
          stateCounts: { needsYou: 0, failed: 0, limited: 0, offline: 0, working: 1, done: 0 },
          collapsed: false,
          closesCard: false,
          rail: { depth: 1, ancestorContinues: [], ownContinues: true },
          childRailColumn: null,
        }}
        canEdit
        indentStep={22}
        onToggle={vi.fn()}
      />,
    );
    const rails = container.querySelectorAll('[data-class="absolute inset-0"] > div');
    expect(rails).toHaveLength(3);
    for (const segment of rails) {
      expect(JSON.parse(segment.getAttribute("data-style")!)).toMatchObject({
        backgroundColor: "#7f7f7f",
      });
    }
    expect(seamStyles()).toEqual([
      expect.objectContaining({
        bottom: -0.875,
        height: 1.75,
      }),
    ]);

    // Folded header paints no card seam bridge at all.
    await render(
      <GroupCardHeader
        item={{
          type: "group-card-header",
          key: "h-folded",
          heading: { ...heading, collapsed: true },
          stateCounts: { needsYou: 1, failed: 0, limited: 0, offline: 0, working: 0, done: 0 },
          collapsed: true,
          closesCard: true,
          rail: { depth: 1, ancestorContinues: [], ownContinues: true },
          childRailColumn: null,
        }}
        canEdit
        indentStep={22}
        onToggle={vi.fn()}
      />,
    );
    expect(seamStyles()).toEqual([]);

    // Middle row bridges both top and bottom edges.
    await render(
      <GroupCardRowShell
        rail={{ depth: 1, ancestorContinues: [], ownContinues: true }}
        indentStep={22}
      >
        <div>Row</div>
      </GroupCardRowShell>,
    );
    expect(seamStyles()).toHaveLength(2);
    expect(seamStyles()[0]).toMatchObject({ top: -0.875, height: 1.75 });
    expect(seamStyles()[1]).toMatchObject({ bottom: -0.875, height: 1.75 });

    // Card end bridges only its top edge so rounded bottom corners stay untouched.
    await render(
      <GroupCardEnd
        item={{
          type: "group-card-end",
          key: "end-1",
          cardId: "barn",
          rail: { depth: 1, ancestorContinues: [], ownContinues: false },
          childRailColumn: 1,
        }}
        indentStep={22}
      />,
    );
    expect(seamStyles()).toHaveLength(1);
    expect(seamStyles()[0]).toMatchObject({ top: -0.875, height: 1.75 });
  });
});
