import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";
import { EnvironmentId, ThreadId } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type ViewProps = { children?: ReactNode; accessibilityLabel?: string; onPress?: () => void };
const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views. Keep the real heading, count controls and group count atoms. */
vi.mock("react-native", () => ({
  View: ({ children, className }: ViewProps & { className?: string }) => (
    <div className={className}>{children}</div>
  ),
  Pressable: ({ children, accessibilityLabel, onPress }: ViewProps) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
  useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => mocks }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: ViewProps) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Dialog", () => ({}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: ({ children }: ViewProps) => <div>{children}</div>,
}));
vi.mock("../../lib/mobileTheme", () => ({
  flattenThemeColor: () => "",
  themeColorWithAlpha: () => "",
}));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("../../state/server", () => ({}));
vi.mock("../../state/coordinatorQueues", async () => {
  const { createGroupQueueAtoms } = await import("@deva/client-runtime/state/group-queues");
  return {
    coordinatorQueuesGlobal: {},
    groupQueueCountsAtom: createGroupQueueAtoms({
      threadShellsAtom: Atom.make((get) => get(threads)),
      snapshotsAtom: Atom.make((get) => get(snapshots)),
    }).countsAtom,
  };
});
vi.mock("./PriorityQuota", () => ({ useGroupPriorityMenu: () => ({ actions: [] }) }));
vi.mock("./threadGroupActions", () => ({}));
vi.mock("./ThreadGroupEditSheet", () => ({}));
vi.mock("./thread-list-items", () => ({
  FOLDER_DOT_CLASS_NAME: { attention: "attention-dot" },
  useThreadRowMetrics: () => ({ projectIconSize: 20 }),
}));
vi.mock("./thread-list-row-appearance", () => ({ THREAD_LIST_GROUP_INSETS: { marginLeft: 0 } }));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { ThreadListGroupHeader } from "./ThreadListGroupHeader";

const environmentId = EnvironmentId.make("env");
const threads = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
const snapshots = Atom.make<ReadonlyArray<CoordinatorQueuesEnvironmentSnapshot>>([]).pipe(
  Atom.keepAlive,
);
const group = { id: "mobile", name: "Mobile" };
const member = (id: string, memberGroup: { id: string; name: string }) =>
  ({
    id: ThreadId.make(id),
    environmentId,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: ThreadId.make(id) },
    group: memberGroup,
  }) as unknown as EnvironmentThreadShell;
const queue = (needsYou: readonly string[], waits: readonly string[]) => {
  const items = (ids: readonly string[]) => ids.map((id) => ({ id, threadId: id, status: "open" }));
  return [
    {
      environmentId,
      snapshot: {
        sequence: 1,
        counts: { openNeedsYou: needsYou.length, openWaits: waits.length, activeDecisions: 0 },
        needsYou: items(needsYou),
        waits: items(waits),
        decisions: [],
      },
    } as unknown as CoordinatorQueuesEnvironmentSnapshot,
  ];
};
const heading: ThreadListGroupHeading = {
  key: "group:active:mobile",
  group,
  section: "active",
  depth: 0,
  parentGroupId: null,
  count: 2,
  partial: false,
  collapsed: true,
  active: false,
  dot: null,
  pullRequestCount: 0,
  sharedWakeAt: null,
  environmentIds: [environmentId],
};

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.navigate.mockReset();
  const registry = AtomRegistry.make();
  registry.set(threads, [member("a", group), member("b", { id: "web", name: "Web" })]);
  const container = document.createElement("div");
  const root = createRoot(container);
  const onToggle = vi.fn();
  const buttons = () => [...container.querySelectorAll("button")];
  return {
    onToggle,
    registry,
    dot: () => container.querySelector(".attention-dot"),
    labels: () => buttons().map((button) => button.getAttribute("aria-label")),
    button: (label: string) =>
      buttons().find((button) => button.getAttribute("aria-label") === label),
    publish: (needsYou: readonly string[], waits: readonly string[]) =>
      act(async () => registry.set(snapshots, queue(needsYou, waits))),
    render: (shown = heading) =>
      act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>
            <ThreadListGroupHeader
              heading={shown}
              sharedWakeLabelText={undefined}
              canEdit
              onToggle={onToggle}
            />
          </RegistryContext.Provider>,
        ),
      ),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

it("shows the red count on a closed group until the card is answered", async () => {
  using screen = setup();
  await screen.publish(["a", "b"], []);
  await screen.render();
  expect(screen.labels()).toEqual([
    "Mobile, Needs You, 1 item needs you, 2 threads",
    "Mobile, Needs You, 1 item needs you",
  ]);
  expect(screen.button("Mobile, Needs You, 1 item needs you")?.textContent).toBe("1");
  await screen.publish(["b"], []);
  expect(screen.labels()).toEqual(["Mobile, 2 threads"]);
});

it("opens the queue of the group at each section and still toggles the group", async () => {
  using screen = setup();
  await screen.publish(["a"], ["a", "a"]);
  await screen.render({ ...heading, collapsed: false });
  await act(async () => screen.button("Mobile, Needs You, 1 item needs you")!.click());
  await act(async () => screen.button("Mobile, Waiting For, 2 waits")!.click());
  expect(mocks.navigate.mock.calls).toEqual([
    ["CoordinatorQueues", { section: "needs-you", group }],
    ["CoordinatorQueues", { section: "waiting-for", group }],
  ]);
  expect(screen.onToggle).not.toHaveBeenCalled();
  await act(async () =>
    screen.button("Mobile, Needs You, 1 item needs you, Waiting For, 2 waits, 2 threads")!.click(),
  );
  expect(screen.onToggle).toHaveBeenCalledOnce();
});

it("shows no count on the Settled heading of a group", async () => {
  using screen = setup();
  await screen.publish(["a"], ["a"]);
  await screen.render({ ...heading, section: "settled" });
  expect(screen.labels()).toEqual(["Mobile, 2 threads"]);
});

it("keeps the attention dot beside the red count", async () => {
  using screen = setup();
  await screen.publish(["a"], []);
  await screen.render({ ...heading, dot: "attention" });
  expect(screen.dot()).not.toBeNull();
  expect(screen.button("Mobile, Needs You, 1 item needs you")).toBeDefined();
});
