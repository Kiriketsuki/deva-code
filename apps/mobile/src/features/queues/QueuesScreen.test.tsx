import {
  CoordinatorQueueConflictError,
  EnvironmentId,
  ThreadId,
  type CoordinatorDecisionItem,
  type CoordinatorNeedsYouItem,
  type CoordinatorWaitItem,
} from "@deva/contracts";
import type { CoordinatorQueuesEnvironmentSnapshot } from "@deva/client-runtime/state/coordinator-queues";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ComponentType, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  retry: vi.fn(),
  dismiss: vi.fn(),
  resolveWait: vi.fn(),
  override: vi.fn(),
  confirm: vi.fn(),
  navigate: vi.fn(),
  dispatch: vi.fn(),
  goBack: vi.fn(),
  selectDetail: vi.fn(),
  openPullRequest: vi.fn(),
  openUrl: vi.fn(),
}));
type Children = { children?: ReactNode };
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views, navigation and the device connection. The registry and command runner are real. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({ children }: Children) => <div>{children}</div>,
  ScrollView: (props: Children & { keyboardShouldPersistTaps?: string }) => (
    <div data-scroll-view data-persist-taps={props.keyboardShouldPersistTaps}>
      {props.children}
    </div>
  ),
  Pressable: (
    props: Children & { disabled?: boolean; accessibilityLabel?: string; onPress: () => void },
  ) => (
    <button
      type="button"
      disabled={props.disabled}
      aria-label={props.accessibilityLabel}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAwareScrollView: (props: Children & { bottomOffset: number }) => (
    <div data-keyboard-clearance={props.bottomOffset}>{props.children}</div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: {
    data: readonly unknown[];
    keyExtractor: (item: never) => string;
    renderItem: (row: { item: unknown }) => ReactElement;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
    renderScrollComponent: ComponentType<Children>;
  }) => (
    <props.renderScrollComponent>
      {props.ListHeaderComponent}
      {props.data.length === 0
        ? props.ListEmptyComponent
        : props.data.map((item) => (
            <section key={props.keyExtractor(item as never)}>{props.renderItem({ item })}</section>
          ))}
    </props.renderScrollComponent>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: { replace: (name: string, params: object) => ({ type: "REPLACE", name, params }) },
  useNavigation: () => mocks,
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => mocks.selectDetail,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollViewMarker: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useNavigateToPullRequest: () => mocks.openPullRequest,
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: mocks.openUrl }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <i>spinner</i>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: { actions: { accessibilityLabel: string; onPress: () => void }[] }) =>
    props.actions.map((action) => (
      <button key="action" type="button" onClick={action.onPress}>
        {action.accessibilityLabel}
      </button>
    )),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: ({ title }: { title: string }) => <h2>{title}</h2>,
}));
vi.mock("../../components/ui/Toast", () => ({
  Toast: (props: { message: string; action?: { label: string; onPress: () => void } }) => (
    <output>
      {props.message}
      {props.action ? (
        <button type="button" onClick={props.action.onPress}>
          {props.action.label}
        </button>
      ) : null}
    </output>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({ confirm: mocks.confirm }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
  AppTextInput: (props: {
    value: string;
    accessibilityLabel: string;
    onChangeText: (text: string) => void;
  }) => (
    <input
      aria-label={props.accessibilityLabel}
      value={props.value}
      onInput={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: { threadId: string }) => ({ title: `Title ${ref.threadId}` }),
  readThreadShell: () => ({ projectId: "project" }),
}));
vi.mock("../../state/workspace", () => ({ useWorkspaceEnvironments: () => environments }));
vi.mock("../../state/coordinatorQueues", () => {
  const command = (run: unknown) => ({ run, permissionAtom: () => permission });
  return {
    get coordinatorQueuesGlobal() {
      return {
        globalSnapshotsAtom: snapshots,
        globalSnapshotsWithResolvedAtom: resolvedSnapshots,
        globalCountsAtom: counts,
      };
    },
    get failedQueueEnvironmentIdsAtom() {
      return failed;
    },
    coordinatorQueuesEnvironment: {
      globalSnapshotAtom: () => environmentSnapshot,
      threadSnapshotAtom: () => environmentSnapshot,
      answerNeedsYouBatch: command(mocks.send),
      retrySteer: command(mocks.retry),
      dismissNeedsYou: command(mocks.dismiss),
      resolveWait: command(mocks.resolveWait),
      overrideDecision: command(mocks.override),
    },
  };
});

/* oxlint-enable deva/no-mock-soup-in-tests */
import { QueueControls } from "./QueueControls";
import { QueuesScreen } from "./QueuesScreen";
import { ThreadWaitsPill } from "./ThreadWaitsPill";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const environments = [
  { environmentId, environmentLabel: "Desk", isEnabled: true, connectionState: "connected" },
];
const permission = Atom.make(true);
const failed = Atom.make<ReadonlySet<EnvironmentId>>(new Set<EnvironmentId>());
const updatedAt = "2026-12-18T10:00:00.000Z";
const question = {
  id: "question",
  threadId,
  title: "Colour?",
  summary: "",
  category: "ui",
  priority: "urgent",
  options: [{ id: "red", label: "Red" }],
  allowCustomAnswer: false,
  defaultTaken: null,
  status: "open",
  chosenOptionId: null,
  humanNote: null,
  steerStatus: "none",
  steerError: null,
  updatedAt,
} as unknown as CoordinatorNeedsYouItem;
const wait = {
  id: "wait",
  threadId,
  projectId: null,
  label: "CI on the branch",
  kind: "pr",
  targetThreadId: "target",
  targetUrl: "https://github.com/o/r/pull/1",
  summary: null,
  status: "open",
  wakeOnResolve: true,
  resolutionSummary: null,
  wakeStatus: "none",
  wakeError: null,
  updatedAt,
} as unknown as CoordinatorWaitItem;
const decision = {
  id: "decision",
  threadId,
  actor: "agent",
  category: "risk",
  title: "Storage",
  chosenOption: "SQLite",
  rationale: "",
  alternatives: ["Postgres"],
  reversible: false,
  status: "active",
  version: 3,
  overrideChoice: null,
  overrideNote: null,
  steerStatus: "none",
  steerError: null,
  updatedAt,
} as unknown as CoordinatorDecisionItem;

type Items = {
  needsYou?: CoordinatorNeedsYouItem[];
  waits?: CoordinatorWaitItem[];
  decisions?: CoordinatorDecisionItem[];
};
const snapshot = ({ needsYou = [], waits = [], decisions = [] }: Items) => ({
  sequence: 1,
  counts: {
    openNeedsYou: needsYou.filter((item) => item.status === "open").length,
    openWaits: waits.filter((item) => item.status === "open").length,
    activeDecisions: decisions.length,
  },
  needsYou,
  waits,
  decisions,
});
const snapshots = Atom.make<readonly CoordinatorQueuesEnvironmentSnapshot[]>([]);
const resolvedSnapshots = Atom.make<readonly CoordinatorQueuesEnvironmentSnapshot[]>([]);
const environmentSnapshot = Atom.make(AsyncResult.success(snapshot({})));
const counts = Atom.make({ openNeedsYou: 0, openWaits: 0, activeDecisions: 0 });

function setup(items: Items | null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(mocks)) mock.mockReset();
  const registry = AtomRegistry.make();
  registry.mount(snapshots);
  registry.mount(resolvedSnapshots);
  registry.mount(environmentSnapshot);
  registry.mount(counts);
  const publish = (next: Items) => {
    const value = snapshot(next);
    registry.set(snapshots, [{ environmentId, snapshot: value }]);
    registry.set(environmentSnapshot, AsyncResult.success(value));
  };
  if (items) publish(items);
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent) === label,
    );
  return {
    registry,
    container,
    publish,
    button,
    text: () => container.textContent ?? "",
    render: (element: ReactNode) =>
      act(async () =>
        root.render(
          <RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>,
        ),
      ),
    press: (label: string) => act(async () => button(label)!.click()),
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
      vi.unstubAllGlobals();
    },
  };
}

const screenFor = (
  section: "needs-you" | "waiting-for" | "made-decisions",
  thread?: { environmentId: EnvironmentId; threadId: ThreadId },
) => <QueuesScreen route={{ params: { section, ...thread } } as never} />;

it("keeps the two counts apart and opens the matching section", async () => {
  using screen = setup(null);
  const onOpen = vi.fn();
  screen.registry.set(counts, { openNeedsYou: 1, openWaits: 120, activeDecisions: 4 });
  await screen.render(<QueueControls onOpen={onOpen} />);
  expect(screen.button("Needs You, 1 item needs you")?.textContent).toBe("1");
  expect(screen.button("Waiting For, 120 waits")?.textContent).toBe("99+");
  await screen.press("Needs You, 1 item needs you");
  await screen.press("Waiting For, 120 waits");
  expect(onOpen.mock.calls).toEqual([["needs-you"], ["waiting-for"]]);
});

it("keeps both controls reachable without a badge when nothing is open", async () => {
  using screen = setup(null);
  await screen.render(<QueueControls onOpen={vi.fn()} />);
  expect(screen.button("Needs You")?.textContent).toBe("");
  expect(screen.button("Waiting For")?.textContent).toBe("");
});

it("answers an item and keeps a failed delivery retryable after the item leaves the list", async () => {
  using screen = setup({ needsYou: [question] });
  mocks.send.mockReturnValue(
    Effect.sync(() => {
      screen.publish({});
      return {
        items: [{ ...question, status: "resolved", steerStatus: "failed", steerError: "Down" }],
        decisions: [],
      };
    }),
  );
  mocks.retry.mockReturnValue(
    Effect.succeed({ targetKind: "needs_you", item: { ...question, steerStatus: "sent" } }),
  );
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("Urgent");
  expect(screen.text().split("Colour?")).toHaveLength(2);
  await act(async () =>
    [...screen.container.querySelectorAll("button")]
      .find((element) => element.textContent === "Red")!
      .click(),
  );
  await screen.press("Send answers");
  expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
    environmentId,
    input: { threadId, items: [{ id: "question" }] },
  });
  expect(screen.text()).toContain("All clear");
  expect(screen.text()).toContain("Answers saved. Delivery failed.");
  await screen.press("Retry");
  expect(mocks.retry.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: { targetKind: "needs_you", id: "question" },
  });
  expect(screen.text()).toContain("Steer retried");
});

it("dismisses an item and opens its thread", async () => {
  using screen = setup({ needsYou: [question] });
  mocks.dismiss.mockReturnValue(Effect.succeed({ item: question }));
  await screen.render(screenFor("needs-you"));
  await screen.press("Dismiss");
  expect(mocks.dismiss.mock.calls[0]?.[1]).toEqual({ environmentId, input: { id: "question" } });
  await screen.press("Open thread, Title thread");
  expect(mocks.selectDetail).toHaveBeenCalledWith({
    name: "Thread",
    params: { environmentId, threadId },
  });
});

it("resolves a wait, opens its pull request and reports a conflict", async () => {
  using screen = setup({ waits: [wait] });
  mocks.resolveWait
    .mockReturnValueOnce(
      Effect.fail(
        new CoordinatorQueueConflictError({ entity: "wait", id: wait.id, reason: "Resolved" }),
      ),
    )
    .mockReturnValueOnce(Effect.succeed({ wait }));
  await screen.render(screenFor("waiting-for"));
  await screen.press("Open pull request");
  expect(mocks.openPullRequest).toHaveBeenCalledWith(wait.targetUrl, {
    environmentId,
    projectId: "project",
  });
  await screen.press("Resolve");
  expect(screen.text()).toContain("Already updated");
  await screen.press("Resolve");
  expect(mocks.resolveWait.mock.calls[1]?.[1]).toEqual({
    environmentId,
    input: { id: "wait", status: "resolved", wakeOwner: true },
  });
  expect(screen.text()).toContain("Wait marked as resolved");
});

it("asks before it overrides an irreversible decision", async () => {
  using screen = setup({ decisions: [decision] });
  mocks.override.mockReturnValue(Effect.succeed({ decision }));
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  expect(mocks.override).not.toHaveBeenCalled();
  await act(async () => mocks.confirm.mock.calls[0]![0].onConfirm());
  expect(mocks.override.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: {
      id: "decision",
      expectedVersion: 3,
      overrideChoice: "Postgres",
      steerThread: true,
    },
  });
  expect(screen.text()).toContain("Decision overridden and steered");
});

it("disables every action without permission", async () => {
  using screen = setup({ needsYou: [question], waits: [wait], decisions: [decision] });
  screen.registry.set(permission, false);
  await screen.render(screenFor("needs-you"));
  expect(screen.button("Dismiss")?.disabled).toBe(true);
  expect(screen.button("Send answers")?.disabled).toBe(true);
  await screen.press("Waiting For, 1");
  expect(screen.button("Resolve")?.disabled).toBe(true);
  await screen.press("Made Decisions, 1");
  expect(screen.button("Override & steer")?.disabled).toBe(true);
});

it("shows resolved items on request", async () => {
  using screen = setup({});
  const resolved = { ...question, status: "resolved", chosenOptionId: "red" } as const;
  screen.registry.set(resolvedSnapshots, [
    { environmentId, snapshot: snapshot({ needsYou: [resolved] }) },
  ]);
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("All clear");
  await screen.press("Show resolved");
  expect(screen.text()).toContain("Chosen: Red");
  expect(screen.button("Send answers")).toBeUndefined();
});

it("loads until the first snapshot and reports a failed read", async () => {
  using screen = setup(null);
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("spinner");
  await act(async () => screen.registry.set(failed, new Set([environmentId])));
  expect(screen.text()).toContain("Could not load the queues");
});

it("opens the waits of one thread and returns there from the target", async () => {
  using screen = setup({ waits: [wait] });
  await screen.render(<ThreadWaitsPill environmentId={environmentId} threadId={threadId} />);
  await screen.press("Waiting For, 1 wait");
  expect(mocks.navigate).toHaveBeenCalledWith("CoordinatorQueues", {
    section: "waiting-for",
    environmentId,
    threadId,
  });
  await screen.render(screenFor("waiting-for", { environmentId, threadId }));
  expect(screen.button("Open thread, Title thread")).toBeUndefined();
  await screen.press("Open target thread");
  expect(mocks.dispatch).toHaveBeenCalledWith({
    type: "REPLACE",
    name: "Thread",
    params: { environmentId, threadId: "target" },
  });
  await act(async () => screen.publish({}));
  await screen.render(<ThreadWaitsPill environmentId={environmentId} threadId={threadId} />);
  expect(screen.text()).toBe("");
});

it("keeps the section tabs and the card buttons usable while the keyboard is open", async () => {
  using screen = setup({ decisions: [decision] });
  await screen.render(screenFor("made-decisions"));
  const list = screen.button("Override & steer")!.closest("[data-keyboard-clearance]");
  expect(Number(list?.getAttribute("data-keyboard-clearance"))).toBeGreaterThanOrEqual(120);
  const tabs = screen.button("Needs You")!.closest("[data-persist-taps]");
  expect(tabs?.getAttribute("data-persist-taps")).toBe("handled");
});

it("leaves the answer field to the keyboard-aware list, without a nested scroll view", async () => {
  using screen = setup({ needsYou: [{ ...question, allowCustomAnswer: true }] });
  await screen.render(screenFor("needs-you"));
  const field = screen.container.querySelector('input[aria-label="Other"]')!;
  expect(field.closest("[data-keyboard-clearance]")).not.toBeNull();
  expect(field.closest("[data-scroll-view]")).toBeNull();
});
