import {
  CoordinatorQueueConflictError,
  CoordinatorQueuePersistenceError,
  EnvironmentId,
  ThreadId,
  type CoordinatorDecisionItem,
  type CoordinatorNeedsYouItem,
  type CoordinatorQueueSnapshot,
  type CoordinatorWaitItem,
  type ServerConfig,
} from "@deva/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@deva/client-runtime/connection";
import type { EnvironmentCatalogState } from "@deva/client-runtime/state/connections";
import {
  MERGE_ACTION_SETTLE_MS,
  setMergeGuardClockForTesting,
} from "@deva/client-runtime/state/merge-approval-card";
import type { EnvironmentThreadShell } from "@deva/client-runtime/state/models";
import { RegistryContext } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ComponentType, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  resolveNeedsYou: vi.fn(),
  follow: vi.fn(),
  speak: vi.fn(),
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
  projectSubscription: vi.fn(),
  openUrl: vi.fn(),
}));
type Children = { children?: ReactNode };
/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views, navigation and the device connection. The registry and command runner are real. */
vi.mock("react-native", () => ({
  AccessibilityInfo: { announceForAccessibilityWithOptions: mocks.speak },
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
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
    onViewableItemsChanged: (info: { viewableItems: { item: unknown }[] }) => void;
    keyExtractor: (item: never) => string;
    renderItem: (row: { item: unknown }) => ReactElement;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
    renderScrollComponent: ComponentType<Children>;
  }) => (
    <props.renderScrollComponent>
      <button
        type="button"
        aria-label="Scroll to the last card"
        onClick={() =>
          props.onViewableItemsChanged({
            viewableItems: props.data.slice(-1).map((item) => ({ item })),
          })
        }
      />
      {props.ListHeaderComponent}
      {props.data.length === 0
        ? props.ListEmptyComponent
        : props.data.map((item) => (
            <section key={props.keyExtractor(item as never)}>{props.renderItem({ item })}</section>
          ))}
    </props.renderScrollComponent>
  ),
}));
vi.mock("@react-navigation/native", async () => ({
  NavigationContext: (await import("react")).createContext(undefined),
  StackActions: {
    push: (name: string, params: object) => ({ type: "PUSH", name, params }),
    replace: (name: string, params: object) => ({ type: "REPLACE", name, params }),
  },
  useNavigation: () => mocks,
}));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => mocks.selectDetail,
}));
vi.mock("../../native/NativeScrollViewMarker", () => ({
  NativeScrollViewMarker: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../native/useOpenPullRequest", () => ({
  useNavigateToPullRequest: () => {
    mocks.projectSubscription();
    return mocks.openPullRequest;
  },
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: mocks.openUrl }));
vi.mock("../../native/SelectableMarkdownText", () => import("../threads/agentText.test-support"));
vi.mock(
  "../files/FileMarkdownPreview",
  async () => (await import("../threads/agentText.test-support")).settings,
);
vi.mock(
  "../settings/appearance/AppearancePreferencesProvider",
  async () => (await import("../threads/agentText.test-support")).settings,
);
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <i>spinner</i>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: (props: {
    title: string;
    subtitle?: string;
    onClose: () => void;
    actions: { accessibilityLabel: string; onPress: () => void }[];
  }) => (
    <>
      <header>{props.title}</header>
      {props.subtitle ? <h1>{props.subtitle}</h1> : null}
      <button type="button" aria-label="Back" onClick={props.onClose} />
      {props.actions.map((action) => (
        <button key={action.accessibilityLabel} type="button" onClick={action.onPress}>
          {action.accessibilityLabel}
        </button>
      ))}
    </>
  ),
}));
vi.mock("../../components/ui/Notice", () => ({
  Notice: ({ message }: { message: string }) => <p>{message}</p>,
}));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { title: string; actionLabel?: string; onAction?: () => void }) => (
    <>
      <h2>{props.title}</h2>
      {props.actionLabel ? (
        <button type="button" onClick={props.onAction}>
          {props.actionLabel}
        </button>
      ) : null}
    </>
  ),
}));
vi.mock("../../components/ui/Toast", () => ({
  Toast: (props: {
    message: string;
    description?: string;
    action?: { label: string; onPress: () => void };
  }) => (
    <output>
      {props.message}
      {props.description}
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
    editable?: boolean;
    onChangeText: (text: string) => void;
  }) => (
    <input
      disabled={props.editable === false}
      aria-label={props.accessibilityLabel}
      value={props.value}
      onInput={(event) => props.onChangeText(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../agent-awareness/awaySheet", () => ({
  get awaySheetOpenAtom() {
    return awaySheetOpen;
  },
}));
vi.mock("./QuestionPicture", async () => {
  const { useVisualVisible } = await import("./visualLoading");
  return {
    QuestionPicture: (props: {
      environmentId: string;
      pictures: readonly { image: { attachmentId: string } }[];
      index: number;
    }) => (
      <figure>
        {useVisualVisible()
          ? `${props.environmentId}/${props.pictures[props.index]!.image.attachmentId}`
          : "not loaded"}
      </figure>
    ),
  };
});
vi.mock("./VisualArtifactPreview", async () => {
  const { useVisualVisible } = await import("./visualLoading");
  return {
    VisualArtifactPreview: (props: {
      environmentId: string;
      artifact: { attachmentId: string };
    }) => (
      <figure>
        {useVisualVisible()
          ? `${props.environmentId}/${props.artifact.attachmentId}`
          : "not loaded"}
      </figure>
    ),
  };
});
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: { cachedAtom: () => Atom.make(null) },
}));

vi.mock("../../state/entities", () => ({
  useProject: () => ({ workspaceRoot: "app" }),
  useQuietThreadShell: (ref: { environmentId: string; threadId: string }) => ({
    constitutionSummary: {
      threadRole: ref.environmentId === environmentId ? "owner" : "orch",
      revision: 1,
    },
    projectId: "project",
    title: `Title ${ref.threadId}`,
  }),
  readThreadShell: () => ({ projectId: "project" }),
}));
vi.mock("../../state/workspace", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  return { useWorkspaceEnvironments: () => useAtomValue(environments) };
});
vi.mock("../../state/coordinatorQueues", async () => {
  const { createCoordinatorQueuesGlobalAtoms } =
    await import("@deva/client-runtime/state/coordinator-queues");
  const { createGroupQueueAtoms } = await import("@deva/client-runtime/state/group-queues");
  const { createQueueViewAtom } = await import("../../state/queueView");
  const command = (run: unknown) => ({ run, permissionAtom: () => permission });
  type Options = { readonly includeResolved?: boolean; readonly includeDecisionImages?: boolean };
  const globalSnapshotAtom = (id: EnvironmentId, options?: Options) =>
    query(
      id,
      options?.includeResolved ? "all" : options?.includeDecisionImages ? "pictures" : "open",
    );
  const threadSnapshotAtom = (id: EnvironmentId, _thread: ThreadId, options?: Options) =>
    query(id, options?.includeResolved ? "thread-all" : "thread-open");
  const coordinatorQueuesGlobal = createCoordinatorQueuesGlobalAtoms({
    catalogValueAtom: Atom.make((get) => get(catalog)),
    connectionStateAtom: (id) => connection(id),
    serverConfigValueAtom: () =>
      Atom.make((get) => ({ environment: { alwaysOn: get(alwaysOn) } }) as unknown as ServerConfig),
    globalSnapshotAtom,
  });
  const groupQueues = createGroupQueueAtoms({
    threadShellsAtom: Atom.make((get) => get(groupThreads)),
    snapshotsAtom: coordinatorQueuesGlobal.globalSnapshotsAtom,
  });
  return {
    coordinatorQueuesGlobal,
    queueConnectedAtom: () => Atom.make(true),
    queueConnectedSinceAtom: coordinatorQueuesGlobal.connectedSinceAtom,
    threadGroupNameAtom: groupQueues.groupNameAtom,
    queueViewAtom: createQueueViewAtom({
      catalogValueAtom: Atom.make((get) => get(catalog)),
      listedEnvironmentIdsAtom: coordinatorQueuesGlobal.listedEnvironmentIdsAtom,
      currentSessionAtom: (id: EnvironmentId) => currentSessionAtom(id),
      groupMembershipAtom: groupQueues.membershipAtom,
      globalSnapshotAtom,
      threadSnapshotAtom,
    }),
    coordinatorQueuesEnvironment: {
      currentSessionAtom: (id: EnvironmentId) => currentSessionAtom(id),
      globalSnapshotAtom,
      threadSnapshotAtom,
      followThreadQueue: { run: mocks.follow },
      answerNeedsYouBatch: command(mocks.send),
      resolveNeedsYou: command(mocks.resolveNeedsYou),
      retrySteer: command(mocks.retry),
      dismissNeedsYou: command(mocks.dismiss),
      resolveWait: command(mocks.resolveWait),
      overrideDecision: command(mocks.override),
    },
  };
});

/* oxlint-enable deva/no-mock-soup-in-tests */
import { ThreadQuestionsCard } from "../threads/ThreadQuestionsCard";
import { QueueControls } from "./QueueControls";
import { QueuesScreen } from "./QueuesScreen";
import { ThreadWaitsPill } from "./ThreadWaitsPill";

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const otherEnvironmentId = EnvironmentId.make("other");
const hosts = Atom.make<ReadonlyArray<EnvironmentId>>([environmentId]);
const catalog = Atom.make(
  (get) =>
    ({
      isReady: true,
      entries: new Map(get(hosts).map((id) => [id, { enabled: true }])),
    }) as unknown as EnvironmentCatalogState,
);
const phase = Atom.family((_id: EnvironmentId) =>
  Atom.make<"connected" | "reconnecting">("connected").pipe(Atom.keepAlive),
);
const received = Atom.family((_id: EnvironmentId) =>
  Atom.make<Pick<WeakSet<object>, "has">>({ has: () => true }).pipe(Atom.keepAlive),
);
const currentSessionAtom = Atom.family((id: EnvironmentId) =>
  Atom.make((get) => (get(phase(id)) === "connected" ? get(received(id)) : null)),
);
const connectedSince = Atom.make(0).pipe(Atom.keepAlive);
const connection = Atom.family((id: EnvironmentId) =>
  Atom.make((get) =>
    AsyncResult.success<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: get(phase(id)) === "connected" ? "connected" : "backoff",
      connectedSince: get(connectedSince),
    }),
  ),
);
const environments = Atom.make((get) =>
  get(hosts).map((id) => ({
    environmentId: id,
    environmentLabel: id === environmentId ? "Desk" : "Laptop",
    isEnabled: true,
    connectionState: get(phase(id)),
  })),
);
type Query = "open" | "pictures" | "all" | "thread-open" | "thread-all";
type QueryResult = AsyncResult.AsyncResult<CoordinatorQueueSnapshot, Error>;
// Every query has its own atom, so a surface that reads the wrong one fails its test.
const queries = Atom.family((_key: string) =>
  Atom.make<QueryResult>(AsyncResult.initial()).pipe(Atom.keepAlive),
);
const query = (id: EnvironmentId, name: Query) => queries(`${id}:${name}`);
const permission = Atom.make(true);
const awaySheetOpen = Atom.make(false);
const alwaysOn = Atom.make(false).pipe(Atom.keepAlive);
const groupThreads = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]).pipe(Atom.keepAlive);
const groupThread = (id: string, group: { id: string; name: string } | null) =>
  ({
    id,
    environmentId,
    createdAt: updatedAt,
    updatedAt,
    archivedAt: null,
    settledOverride: null,
    delegatedFrom: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    group,
  }) as unknown as EnvironmentThreadShell;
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
const snapshot = ({
  needsYou = [],
  waits = [],
  decisions = [],
}: Items): CoordinatorQueueSnapshot => ({
  sequence: 1,
  counts: {
    openNeedsYou: needsYou.filter((item) => item.status === "open").length,
    openWaits: waits.filter((item) => item.status === "open").length,
    activeDecisions: decisions.filter((item) => item.status === "active").length,
  },
  needsYou,
  waits,
  decisions,
});
/** What the server sends for a query without resolved items. */
const openItems = ({ needsYou = [], waits = [], decisions = [] }: Items): Items => ({
  needsYou: needsYou.filter((item) => item.status === "open"),
  waits: waits.filter((item) => item.status === "open"),
  decisions: decisions.filter((item) => item.status === "active"),
});

function setup(items: Items | null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(mocks)) mock.mockReset();
  const registry = AtomRegistry.make();
  const set = (name: Query, value: Items | Error, id = environmentId) =>
    registry.set(
      query(id, name),
      value instanceof Error ? AsyncResult.fail(value) : AsyncResult.success(snapshot(value)),
    );
  const publish = (next: Items, id = environmentId) => {
    set("open", openItems(next), id);
    set("thread-open", openItems(next), id);
    set("all", next, id);
    set("pictures", next, id);
    set("thread-all", next, id);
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
    set,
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
  screen.publish({
    needsYou: [question],
    waits: Array.from({ length: 120 }, (_, index) => ({ ...wait, id: `wait-${index}` }) as never),
  });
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
  screen.set("all", {
    needsYou: [{ ...question, status: "resolved", chosenOptionId: "red" as never }],
  });
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("All clear");
  await screen.press("Show resolved");
  expect(screen.text()).toContain("Chosen: Red");
  expect(screen.button("Send answers")).toBeUndefined();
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

const UNDELIVERED = "Saved, but the agent did not get it";
const typeInto = (screen: ReturnType<typeof setup>, label: string, value: string) =>
  act(async () => {
    const input = screen.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const field = (screen: ReturnType<typeof setup>, label: string) =>
  screen.container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)?.value;
const pressAnswer = (screen: ReturnType<typeof setup>, text: string) =>
  act(async () =>
    [...screen.container.querySelectorAll("button")]
      .find((element) => element.textContent === text)!
      .click(),
  );
const overridden = (patch: Partial<CoordinatorDecisionItem> = {}) =>
  ({
    ...decision,
    reversible: true,
    status: "overridden",
    version: 4,
    overrideChoice: "MySQL",
    steerStatus: "sent",
    ...patch,
  }) as CoordinatorDecisionItem;
const reversible = { ...decision, reversible: true };

it("keeps an override draft on the version the user read when the decision changes", async () => {
  using screen = setup({ decisions: [reversible] });
  mocks.override.mockReturnValue(Effect.succeed({ decision: overridden({ version: 5 }) }));
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await typeInto(screen, "New decision choice", "MariaDB");
  // Another client overrides the decision, so it leaves the list of open items.
  await act(async () => screen.publish({ decisions: [overridden()] }));
  expect(field(screen, "New decision choice")).toBe("MariaDB");
  expect(screen.text()).toContain("This decision changed while you edited. It is now: MySQL");
  expect(screen.button("Apply override & steer")?.disabled).toBe(true);
  await screen.press("Continue on the new decision");
  expect(field(screen, "New decision choice")).toBe("MariaDB");
  await screen.press("Apply override & steer");
  expect(mocks.override).toHaveBeenCalledOnce();
  expect(mocks.override.mock.calls[0]?.[1].input).toMatchObject({
    expectedVersion: 4,
    overrideChoice: "MariaDB",
  });
});

it("confirms an irreversible override with the version the user read", async () => {
  using screen = setup({ decisions: [decision] });
  mocks.override.mockReturnValue(
    Effect.fail(
      new CoordinatorQueueConflictError({ entity: "decision", id: decision.id, reason: "Changed" }),
    ),
  );
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  await act(async () =>
    screen.publish({ decisions: [overridden({ reversible: false, status: "active" })] }),
  );
  await act(async () => mocks.confirm.mock.calls[0]![0].onConfirm());
  expect(mocks.override.mock.calls[0]?.[1].input.expectedVersion).toBe(3);
  expect(field(screen, "New decision choice")).toBe("Postgres");
});

it("reports an undelivered override and keeps its card with a live Retry", async () => {
  using screen = setup({ decisions: [reversible] });
  const failed = overridden({ overrideChoice: "Postgres", steerStatus: "failed" });
  mocks.override.mockReturnValue(
    Effect.sync(() => {
      screen.publish({ decisions: [failed] });
      return { decision: failed };
    }),
  );
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  expect(screen.container.querySelector("output")?.textContent).toBe(`${UNDELIVERED}Storage`);
  expect(screen.text()).not.toContain("Decision overridden and steered");
  expect(screen.text()).toContain("Overridden to: Postgres");
  expect(screen.button("Retry steer")?.disabled).toBe(false);
});

it("leaves resolved items hidden after a delivered override", async () => {
  using screen = setup({ decisions: [reversible] });
  let finish = (_: unknown) => {};
  mocks.override.mockReturnValue(
    Effect.promise(() => new Promise((resolve) => (finish = resolve))),
  );
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await act(async () => {
    screen.button("Apply override & steer")!.click();
    screen.button("Apply override & steer")!.click();
  });
  expect(mocks.override).toHaveBeenCalledOnce();
  // The server publishes the change before the command returns.
  await act(async () => screen.publish({ decisions: [overridden()] }));
  await act(async () => finish({ decision: overridden() }));
  expect(screen.text()).toContain("Decision overridden and steered");
  expect(screen.button("Show resolved")).toBeDefined();
  expect(screen.text()).toContain("No decisions recorded");
});

it("reports a wait whose owner did not wake and keeps its card with a live Retry", async () => {
  using screen = setup({ waits: [wait] });
  const failed = { ...wait, status: "resolved", wakeStatus: "failed" } as const;
  mocks.resolveWait.mockReturnValue(
    Effect.sync(() => {
      screen.publish({ waits: [failed] });
      return { wait: failed };
    }),
  );
  await screen.render(screenFor("waiting-for"));
  await screen.press("Resolve");
  expect(screen.container.querySelector("output")?.textContent).toBe(
    `${UNDELIVERED}CI on the branch`,
  );
  expect(screen.button("Retry steer")).toBeDefined();
});

it("reports an undelivered answer, keeps its card, and retries from the live row", async () => {
  using screen = setup({ needsYou: [question] });
  const answered = { ...question, status: "resolved", steerStatus: "failed" } as const;
  mocks.send.mockReturnValue(
    Effect.sync(() => {
      screen.publish({ needsYou: [answered] });
      return { items: [answered], decisions: [] };
    }),
  );
  mocks.retry.mockReturnValue(
    Effect.sync(() => {
      const item = { ...answered, steerStatus: "sent" } as const;
      screen.publish({ needsYou: [item] });
      return { targetKind: "needs_you", item };
    }),
  );
  await screen.render(screenFor("needs-you"));
  expect(screen.text().split("Colour?")).toHaveLength(2);
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
    environmentId,
    input: { threadId, items: [{ id: "question" }] },
  });
  expect(screen.container.querySelector("output")?.textContent).toBe(`${UNDELIVERED}Colour?`);
  await screen.press("Retry steer");
  expect(mocks.retry.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: { targetKind: "needs_you", id: "question" },
  });
  expect(screen.text()).toContain("Steer retried");
  expect(screen.text()).not.toContain(UNDELIVERED);
  expect(screen.button("Retry steer")).toBeUndefined();
});

it("keeps a failure when another card succeeds and its notice expires", async () => {
  vi.useFakeTimers();
  try {
    const second = { ...question, id: "second", title: "Shape?" } as CoordinatorNeedsYouItem;
    using screen = setup({ needsYou: [question, second] });
    mocks.send
      .mockReturnValueOnce(Effect.succeed({ items: [{ ...question, steerStatus: "failed" }] }))
      .mockReturnValueOnce(Effect.succeed({ items: [{ ...second, steerStatus: "sent" }] }));
    await screen.render(screenFor("needs-you"));
    await pressAnswer(screen, "Red");
    await screen.press("Send answers");
    await act(async () => screen.publish({ needsYou: [second] }));
    await pressAnswer(screen, "Red");
    await screen.press("Send answers");
    const notices = () =>
      [...screen.container.querySelectorAll("output")].map((n) => n.textContent);
    expect(notices()).toEqual(["Answers sent.Shape?", `${UNDELIVERED}Colour?`]);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(notices()).toEqual([`${UNDELIVERED}Colour?`]);
  } finally {
    vi.useRealTimers();
  }
});

it("runs one command of a card at a time and keeps its failure", async () => {
  vi.useFakeTimers();
  try {
    using screen = setup({ decisions: [overridden({ steerStatus: "failed" })] });
    screen.set("open", { decisions: [overridden({ steerStatus: "failed" })] });
    let finish = (_: unknown) => {};
    mocks.retry.mockReturnValue(Effect.promise(() => new Promise((resolve) => (finish = resolve))));
    await screen.render(screenFor("made-decisions"));
    await screen.press("Override & steer");
    await act(async () => {
      screen.button("Retry steer")!.click();
      screen.button("Retry steer")!.click();
      screen.button("Apply override & steer")!.click();
    });
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(mocks.override).not.toHaveBeenCalled();
    expect(screen.button("Apply override & steer")?.disabled).toBe(true);
    await act(async () => {
      finish({ targetKind: "decision", decision: overridden({ steerStatus: "failed" }) });
      await vi.advanceTimersByTimeAsync(0);
    });
    const notice = () => screen.container.querySelector("output");
    expect(notice()?.textContent).toBe(`${UNDELIVERED}Storage`);
    expect(notice()?.querySelector("button")).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(notice()?.textContent).toBe(`${UNDELIVERED}Storage`);
    mocks.retry.mockReturnValue(
      Effect.succeed({ targetKind: "decision", decision: overridden({ steerStatus: "failed" }) }),
    );
    await screen.press("Retry steer");
    expect(mocks.retry).toHaveBeenCalledTimes(2);
    expect(screen.container.querySelectorAll("output")).toHaveLength(1);
    expect(notice()?.textContent).toBe(`${UNDELIVERED}Storage`);
  } finally {
    vi.useRealTimers();
  }
});

it("offers Retry only with the permission", async () => {
  using screen = setup({});
  screen.set("open", { decisions: [overridden({ steerStatus: "failed" })] });
  await screen.render(screenFor("made-decisions"));
  expect(screen.button("Retry steer")).toBeDefined();
  await act(async () => screen.registry.set(permission, false));
  expect(screen.button("Retry steer")).toBeUndefined();
});

it("sends one answer for a double tap", async () => {
  using screen = setup({ needsYou: [question] });
  mocks.send.mockReturnValue(Effect.never);
  await screen.render(screenFor("needs-you"));
  await pressAnswer(screen, "Red");
  await act(async () => {
    screen.button("Send answers")!.click();
    screen.button("Send answers")!.click();
  });
  expect(mocks.send).toHaveBeenCalledOnce();
});

it("reports a failure of the query on screen, not of another query", async () => {
  using screen = setup(null);
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("spinner");
  await act(async () => screen.set("open", {}));
  expect(screen.text()).toContain("All clear");
  await screen.press("Show resolved");
  expect(screen.text()).toContain("spinner");
  await act(async () => screen.set("all", new Error("Down")));
  expect(screen.text()).toContain("Could not load the queues");
});

it("keeps the open cards and their text until the resolved items arrive", async () => {
  using screen = setup(null);
  screen.set("open", { decisions: [reversible] });
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await typeInto(screen, "Optional override note", "Because");
  await screen.press("Show resolved");
  expect(field(screen, "Optional override note")).toBe("Because");
  await act(async () => screen.set("all", new Error("Down")));
  expect(field(screen, "Optional override note")).toBe("Because");
  expect(screen.text()).toContain("Could not load every item from Desk.");
});

it("drops the wait count from the pill but keeps visible waits while the host reconnects", async () => {
  using screen = setup({ waits: [wait] });
  const thread = { environmentId, threadId };
  const surfaces = (
    <>
      <ThreadWaitsPill {...thread} />
      {screenFor("waiting-for", thread)}
      {screenFor("waiting-for")}
    </>
  );
  await screen.render(surfaces);
  expect(screen.button("Waiting For, 1 wait")).toBeDefined();
  expect(screen.text().split("CI on the branch")).toHaveLength(3);
  await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
  expect(screen.button("Waiting For, 1 wait")).toBeUndefined();
  expect(screen.text().split("CI on the branch")).toHaveLength(3);
  for (const card of screen.container.querySelectorAll("section")) {
    expect(card.textContent).toContain("Not connected");
  }
  expect(screen.button("Resolve")?.disabled).toBe(true);
  expect(screen.button("Open target thread")?.disabled).toBe(false);
});

it.each([true, false])(
  "keeps both cards and their drafts through a short loss (always on %s)",
  async (always) => {
    const items = { needsYou: [{ ...question, allowCustomAnswer: true }] };
    using screen = setup(items);
    screen.registry.set(alwaysOn, always);
    screen.registry.set(hosts, [environmentId, otherEnvironmentId]);
    screen.publish({ needsYou: [{ ...question, title: "Size?" }] }, otherEnvironmentId);
    await screen.render(screenFor("needs-you"));
    const cards = [...screen.container.querySelectorAll("section")];
    const card = cards.find((node) => node.textContent?.includes("Colour?"))!;
    const other = cards.find((node) => node !== card)!;
    const action = (node: Element, label: string) =>
      [...node.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
      )!;
    const old = screen.registry.get(query(environmentId, "open"));
    if (!AsyncResult.isSuccess(old)) throw new Error("Missing open queue");
    await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
    expect(screen.container.querySelector("header")?.textContent).toBe("Not connected to Desk");
    expect(screen.container.querySelector("p")).toBeNull();
    expect(card.textContent).toContain("Not connected");
    expect(action(card, "Dismiss").disabled).toBe(true);
    expect(action(other, "Dismiss").disabled).toBe(false);
    await typeInto(screen, "Other", "Green");
    expect(action(card, "Send answers").disabled).toBe(true);
    const fresh = snapshot(items);
    await act(async () => {
      screen.registry.set(received(environmentId), new WeakSet([fresh]));
      screen.registry.set(connectedSince, old.timestamp + 1);
      screen.registry.set(phase(environmentId), "connected");
    });
    expect(action(card, "Send answers").disabled).toBe(true);
    expect(action(card, "Dismiss").disabled).toBe(true);
    await act(async () =>
      screen.registry.set(
        query(environmentId, "open"),
        AsyncResult.success(fresh, { timestamp: old.timestamp - 1000 }),
      ),
    );
    expect(field(screen, "Other")).toBe("Green");
    expect(action(card, "Send answers").disabled).toBe(false);
    expect(action(card, "Dismiss").disabled).toBe(false);
    expect(card.textContent).not.toContain("Not connected");
    expect(screen.container.querySelector("header")?.textContent).toBe("Coordinator queues");
    expect([...screen.container.querySelectorAll("section")]).toEqual(cards);
  },
);

it("waits for the thread query before it enables a wait or its retry", async () => {
  using screen = setup({ waits: [{ ...wait, wakeStatus: "failed" }] });
  await screen.render(screenFor("waiting-for", { environmentId, threadId }));
  const old = screen.registry.get(query(environmentId, "thread-open"));
  if (!AsyncResult.isSuccess(old)) throw new Error("Missing thread queue");
  expect(screen.text()).not.toContain("Connected");
  await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
  expect(screen.button("Retry steer")?.disabled).toBe(true);
  const fresh = { ...old.value };
  await act(async () => {
    screen.registry.set(received(environmentId), new WeakSet([fresh]));
    screen.registry.set(connectedSince, old.timestamp + 1);
    screen.registry.set(phase(environmentId), "connected");
    screen.registry.set(
      query(environmentId, "open"),
      AsyncResult.success(old.value, { timestamp: old.timestamp + 2 }),
    );
  });
  expect(screen.button("Retry steer")?.disabled).toBe(true);
  expect(screen.button("Resolve")?.disabled).toBe(true);
  await act(async () =>
    screen.registry.set(
      query(environmentId, "thread-open"),
      AsyncResult.success(fresh, { timestamp: old.timestamp - 1000 }),
    ),
  );
  expect(screen.button("Retry steer")?.disabled).toBe(false);
  expect(screen.button("Resolve")?.disabled).toBe(false);
});

it("does not confirm an override after a disconnect and keeps the draft editable", async () => {
  using screen = setup({ decisions: [decision] });
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
  await act(async () => mocks.confirm.mock.calls[0]![0].onConfirm());
  expect(mocks.override).not.toHaveBeenCalled();
  expect(screen.button("Apply override & steer")?.disabled).toBe(true);
  await typeInto(screen, "Optional override note", "Keep this");
  await act(async () => {
    screen.registry.set(phase(environmentId), "connected");
    screen.publish({ decisions: [decision] });
  });
  expect(field(screen, "Optional override note")).toBe("Keep this");
  expect(screen.button("Apply override & steer")?.disabled).toBe(false);
});

it("reads a thread from its own query", async () => {
  using screen = setup(null);
  screen.set("open", new Error("Down"));
  screen.set("thread-open", { needsYou: [question] });
  await screen.render(screenFor("needs-you", { environmentId, threadId }));
  expect(screen.text()).toContain("Colour?");
  expect(screen.button("Send answers")).toBeDefined();
});

it("opens context in the source workspace without selecting or sending an answer", async () => {
  using screen = setup({
    needsYou: [
      {
        ...question,
        links: [
          { kind: "file", target: "src/app.ts" },
          { kind: "thread", target: "topic" },
          { kind: "pr", target: "https://example.org/sample-org/app/pull/7" },
          { kind: "issue", target: "javascript:bad" },
        ],
      },
    ],
  });
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).not.toContain("javascript:");
  await screen.press("src/app.ts");
  expect(mocks.dispatch).toHaveBeenCalledWith({
    type: "PUSH",
    name: "ThreadFile",
    params: { environmentId, threadId, cwd: "app", path: ["src", "app.ts"] },
  });
  await screen.press("topic");
  expect(mocks.dispatch).toHaveBeenCalledWith({
    type: "PUSH",
    name: "Thread",
    params: { environmentId, threadId: "topic" },
  });
  mocks.openPullRequest.mockRejectedValueOnce(new Error("Offline"));
  await screen.press("example.org/sample-org/app/pull/7");
  expect(screen.text()).toContain("Could not open this address");
  expect(mocks.openPullRequest).toHaveBeenCalledExactlyOnceWith(
    "https://example.org/sample-org/app/pull/7",
    { environmentId, projectId: "project" },
  );
  expect(mocks.send).not.toHaveBeenCalled();
  expect(screen.button("Send answers")?.disabled).toBe(true);
});

it("shows the text of each card formatted, and names the card without the signs", async () => {
  const link = "[notes](https://example.com/notes)";
  const prompt = "Use **red**?";
  using screen = setup({
    needsYou: [
      { ...question, title: prompt, summary: `Read ${link}`, defaultTaken: "`red`" },
      {
        ...question,
        id: "closed" as typeof question.id,
        title: "The `old` card",
        summary: "- one",
        status: "resolved",
        humanNote: "My *own* words",
      },
    ],
  });
  await screen.render(screenFor("needs-you"));
  const shown = () => [...screen.container.querySelectorAll("pre")].map((view) => view.textContent);
  expect(shown()).toEqual([prompt, `Read ${link}`]);
  expect(screen.text()).toContain("Default already taken: red");
  await screen.press("https://example.com/notes");
  expect(mocks.openPullRequest).toHaveBeenCalledExactlyOnceWith("https://example.com/notes", {
    environmentId,
    projectId: "project",
  });
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.selectDetail).not.toHaveBeenCalled();
  await screen.press("Show resolved");
  expect(shown()).toContain("- one");
  expect(screen.text()).toContain("The old card");
  expect(screen.text()).toContain("My *own* words");
});

it("shows what the agent waits for formatted", async () => {
  using screen = setup({
    waits: [
      { ...wait, summary: "**Build** runs" },
      {
        ...wait,
        id: "done" as typeof wait.id,
        status: "resolved",
        resolutionSummary: "`abc` is green",
      },
    ],
  });
  await screen.render(screenFor("waiting-for"));
  await screen.press("Show resolved");
  expect([...screen.container.querySelectorAll("pre")].map((view) => view.textContent)).toEqual([
    "**Build** runs",
    "Resolution: `abc` is green",
  ]);
});

it("opens a link in the project of its item, also when the thread is not loaded", async () => {
  using screen = setup({
    needsYou: [
      {
        ...question,
        projectId: "item-project" as never,
        summary: "Read [notes](https://example.com/notes)",
      },
    ],
  });
  await screen.render(screenFor("needs-you"));
  await screen.press("https://example.com/notes");
  expect(mocks.openPullRequest).toHaveBeenCalledExactlyOnceWith("https://example.com/notes", {
    environmentId,
    projectId: "item-project",
  });
});

it("keeps the first block of a resolution", async () => {
  using screen = setup({
    waits: [{ ...wait, status: "resolved", resolutionSummary: "- one\n- two" }],
  });
  await screen.render(screenFor("waiting-for"));
  await screen.press("Show resolved");
  expect(screen.container.querySelector("pre")!.textContent).toBe("Resolution: \n\n- one\n- two");
});

it("opens pull requests through one hook for the whole screen", async () => {
  using screen = setup({
    waits: ["a", "b", "c"].map((id) => ({ ...wait, id }) as unknown as CoordinatorWaitItem),
  });
  await screen.render(screenFor("needs-you"));
  mocks.projectSubscription.mockClear();
  await screen.press("Waiting For, 3");
  expect(mocks.projectSubscription).toHaveBeenCalledOnce();
});

it("keeps items with the same id on two hosts apart", async () => {
  using screen = setup({ decisions: [reversible] });
  screen.registry.set(hosts, [environmentId, otherEnvironmentId]);
  screen.publish({ decisions: [{ ...reversible, title: "Laptop storage" }] }, otherEnvironmentId);
  mocks.override.mockReturnValue(Effect.never);
  await screen.render(screenFor("made-decisions"));
  const card = [...screen.container.querySelectorAll("section")].find((element) =>
    element.textContent?.includes("Laptop storage"),
  )!;
  const press = (label: string) =>
    act(async () =>
      [...card.querySelectorAll("button")]
        .find((element) => element.textContent === label)!
        .click(),
    );
  await press("Override & steer");
  expect(screen.container.querySelectorAll('input[aria-label="New decision choice"]')).toHaveLength(
    1,
  );
  await press("Apply override & steer");
  expect(mocks.override.mock.calls[0]?.[1].environmentId).toBe(otherEnvironmentId);
});

it("loads the visual of a card on the screen only, from the machine of that card", async () => {
  const visualArtifact = { kind: "image", attachmentId: "same", mimeType: "image/png" } as const;
  using screen = setup({ needsYou: [{ ...question, visualArtifact }] });
  screen.registry.set(hosts, [environmentId, otherEnvironmentId]);
  screen.publish({ needsYou: [{ ...question, visualArtifact }] }, otherEnvironmentId);
  const visuals = () =>
    [...screen.container.querySelectorAll("figure")].map((element) => element.textContent);
  await screen.render(screenFor("needs-you"));
  expect(visuals()).toEqual(["not loaded", "not loaded"]);
  await screen.press("Scroll to the last card");
  expect(visuals()).toEqual(["not loaded", "other/same"]);
});

it.each(["needs-you", "made-decisions"] as const)(
  "shows the visual of a closed card in %s",
  async (section) => {
    const visualArtifact = { kind: "image", attachmentId: "same", mimeType: "image/png" } as const;
    using screen = setup({});
    screen.set("all", {
      needsYou: [{ ...question, status: "resolved", visualArtifact }],
      decisions: [{ ...decision, visualArtifact }],
    });
    await screen.render(screenFor(section));
    await screen.press("Show resolved");
    await screen.press("Scroll to the last card");
    expect(screen.container.querySelector("figure")?.textContent).toBe("env/same");
  },
);

it("announces the real count of a section", async () => {
  using screen = setup({
    waits: Array.from({ length: 120 }, (_, index) => ({ ...wait, id: `wait-${index}` }) as never),
  });
  await screen.render(screenFor("needs-you"));
  expect(screen.button("Waiting For, 120")?.textContent).toContain("99+");
});

it.each(["offline", "removed", "gone"])(
  "handles a draft when the host or decision is %s",
  async (state) => {
    using screen = setup({ decisions: [reversible] });
    await screen.render(screenFor("made-decisions"));
    await screen.press("Override & steer");
    await typeInto(screen, "Optional override note", "Because");
    await screen.press("Show resolved");
    await act(async () => {
      if (state === "offline") screen.registry.set(phase(environmentId), "reconnecting");
      if (state === "removed") screen.registry.set(hosts, []);
      if (state === "gone") screen.publish({ decisions: [] });
    });
    expect(field(screen, "Optional override note")).toBe(
      state === "offline" ? "Because" : undefined,
    );
    await screen.press("Hide resolved");
    await act(async () => {
      screen.registry.set(hosts, [environmentId]);
      screen.registry.set(phase(environmentId), "connected");
      screen.publish({ decisions: [reversible] });
    });
    expect(field(screen, "Optional override note")).toBe(
      state === "offline" ? "Because" : undefined,
    );
  },
);

it("closes the draft of an overridden decision when the user hides resolved items", async () => {
  using screen = setup({ decisions: [reversible] });
  await screen.render(screenFor("made-decisions"));
  await screen.press("Override & steer");
  await act(async () => screen.publish({ decisions: [overridden()] }));
  await screen.press("Hide resolved");
  expect(screen.text()).toContain("No decisions recorded");
  await screen.press("Show resolved");
  expect(field(screen, "New decision choice")).toBeUndefined();
});

const down = new CoordinatorQueuePersistenceError({ operation: "test" });
type ReplyError = CoordinatorQueuePersistenceError | CoordinatorQueueConflictError;
/** A command whose reply the test sends. */
function hold(mock: { mockReturnValue: (value: unknown) => unknown }) {
  let settle = (_: Effect.Effect<unknown, ReplyError>) => {};
  mock.mockReturnValue(
    Effect.promise(
      () => new Promise<Effect.Effect<unknown, ReplyError>>((resolve) => (settle = resolve)),
    ).pipe(Effect.flatten),
  );
  return (reply: Effect.Effect<unknown, ReplyError>) => act(async () => settle(reply));
}
const undelivered = overridden({ steerStatus: "failed" });
const remounts: Record<string, (screen: ReturnType<typeof setup>) => Promise<void>> = {
  "a section change": async (screen) => {
    await screen.press("Waiting For");
    await screen.press("Made Decisions");
  },
  "Hide and Show resolved": async (screen) => {
    await screen.press("Hide resolved");
    await screen.press("Show resolved");
  },
  "close and reopen": async (screen) => {
    await screen.render(null);
    await screen.render(screenFor("made-decisions"));
    await screen.press("Show resolved");
  },
};

it.each(Object.keys(remounts))("keeps a retry exclusive through %s", async (name) => {
  using screen = setup({ decisions: [undelivered] });
  const reply = hold(mocks.retry);
  await screen.render(screenFor("made-decisions"));
  await screen.press("Show resolved");
  await screen.press("Retry steer");
  await remounts[name]!(screen);
  expect(screen.button("Retrying")?.disabled).toBe(true);
  expect(screen.button("Override & steer")?.disabled).toBe(true);
  await screen.press("Retrying");
  await screen.press("Override & steer");
  expect(mocks.retry).toHaveBeenCalledOnce();
  expect(field(screen, "New decision choice")).toBeUndefined();
  await reply(Effect.succeed({ targetKind: "decision", decision: undelivered }));
  expect(screen.button("Retry steer")?.disabled).toBe(false);
  expect(screen.button("Override & steer")?.disabled).toBe(false);
});

it.each(["a section change", "nothing"])(
  "locks an override whose new version arrives before its reply, through %s",
  async (name) => {
    using screen = setup({ decisions: [reversible] });
    const reply = hold(mocks.override);
    await screen.render(screenFor("made-decisions"));
    await screen.press("Show resolved");
    await screen.press("Override & steer");
    await typeInto(screen, "Optional override note", "Because");
    await screen.press("Apply override & steer");
    await act(async () => screen.publish({ decisions: [overridden({ steerStatus: "pending" })] }));
    await remounts[name]?.(screen);
    expect([...screen.container.querySelectorAll("input")].map((input) => input.disabled)).toEqual([
      true,
      true,
    ]);
    expect(screen.button("Cancel")?.disabled).toBe(true);
    expect(screen.button("Apply override & steer")?.disabled).toBe(true);
    await reply(Effect.fail(down));
    expect(field(screen, "Optional override note")).toBe("Because");
    expect(screen.button("Cancel")?.disabled).toBe(false);
  },
);

it("does not bring back a draft that the user closed while its override ran", async () => {
  using screen = setup({ decisions: [reversible] });
  const reply = hold(mocks.override);
  await screen.render(screenFor("made-decisions"));
  await screen.press("Show resolved");
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  await act(async () => screen.publish({ decisions: [overridden()] }));
  await screen.press("Hide resolved");
  await reply(Effect.fail(down));
  expect(screen.button("Show resolved")).toBeDefined();
  await screen.press("Show resolved");
  expect(field(screen, "New decision choice")).toBeUndefined();
});

it("frees an item after a failure and after an interrupt", async () => {
  using screen = setup({ decisions: [undelivered] });
  await screen.render(screenFor("made-decisions"));
  await screen.press("Show resolved");
  for (const reply of [Effect.fail(down), Effect.interrupt]) {
    mocks.retry.mockReturnValue(reply);
    await screen.press("Retry steer");
    expect(screen.button("Retry steer")?.disabled).toBe(false);
  }
  expect(mocks.retry).toHaveBeenCalledTimes(2);
});

it("keeps an answer and a resolved wait exclusive through close and reopen", async () => {
  using screen = setup({ needsYou: [question], waits: [wait] });
  const replyToAnswer = hold(mocks.send);
  hold(mocks.resolveWait);
  await screen.render(screenFor("needs-you"));
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  await screen.press("Waiting For, 1");
  await screen.press("Resolve");
  await screen.render(null);
  await screen.render(screenFor("waiting-for"));
  expect(screen.button("Resolve")?.disabled).toBe(true);
  await screen.press("Needs You, 1");
  expect(screen.button("Sending")?.disabled).toBe(true);
  expect(screen.button("Dismiss")?.disabled).toBe(true);
  await replyToAnswer(Effect.fail(down));
  expect(screen.button("Send answers")?.disabled).toBe(false);
});

it("shows the sign only on the card that works, and on the thread card of the same item", async () => {
  const second = { ...question, id: "second", title: "Shape?" } as CoordinatorNeedsYouItem;
  using screen = setup({ needsYou: [question, second] });
  const reply = hold(mocks.send);
  await screen.render(
    <>
      {screenFor("needs-you")}
      <ThreadQuestionsCard
        environmentId={environmentId}
        threadId={threadId}
        requestId={question.id}
        onInputFocusChange={() => {}}
      />
    </>,
  );
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  const labels = () =>
    [...screen.container.querySelectorAll("button")]
      .map((element) => element.getAttribute("aria-label"))
      .filter((label) => label === "Sending" || label === "Send answers");
  expect(labels()).toEqual(["Sending", "Send answers", "Sending"]);
  await reply(Effect.fail(down));
  expect(labels()).toEqual(["Send answers", "Send answers", "Send answers"]);
});

it("leaves a conflict to the toast, so a screen reader hears it one time", async () => {
  using screen = setup({ needsYou: [question] });
  const reply = hold(mocks.send);
  await screen.render(screenFor("needs-you"));
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  await act(async () => screen.publish({}));
  await reply(
    Effect.fail(
      new CoordinatorQueueConflictError({
        entity: "needs_you",
        id: question.id,
        reason: "Already resolved",
      }),
    ),
  );
  expect(screen.container.querySelector("output")?.textContent).toContain("Already resolved");
  expect(mocks.speak.mock.calls.map(([text]) => text)).toEqual(["Sending"]);
});

it.each([0, 1])(
  "goes on with the check of the other card after card %i is dismissed",
  async (index) => {
    const second = { ...question, id: "second", title: "Shape?" } as CoordinatorNeedsYouItem;
    const pair = [question, second];
    using screen = setup({ needsYou: pair });
    const readers = new Set<(items: Items) => void>();
    mocks.follow.mockImplementation(
      (_registry: unknown, input: { until: (value: CoordinatorQueueSnapshot) => boolean }) =>
        Effect.callback<void>((resume) => {
          const read = (items: Items) => {
            if (input.until(snapshot(items))) resume(Effect.void);
          };
          readers.add(read);
          return Effect.sync(() => readers.delete(read));
        }),
    );
    const read = (items: Items) => act(async () => readers.forEach((each) => each(items)));
    mocks.send.mockReturnValue(Effect.interrupt);
    await screen.render(
      <>
        <main>
          <ThreadQuestionsCard
            environmentId={environmentId}
            threadId={threadId}
            onInputFocusChange={() => {}}
          />
        </main>
        <aside>{screenFor("needs-you")}</aside>
      </>,
    );
    const press = (scope: string, label: string, at = 0) =>
      act(async () =>
        [...screen.container.querySelectorAll(`${scope} button`)]
          .filter((el) => (el.getAttribute("aria-label") ?? el.textContent) === label)
          .at(at)!
          .dispatchEvent(new MouseEvent("click", { bubbles: true })),
      );
    await press("main", "Red");
    await press("main", "Next");
    await press("main", "Red");
    await press("main", "Send answers");
    await read({ needsYou: pair });
    const queue = () => screen.container.querySelector("aside")!.textContent!;
    expect(queue().split("Not saved yet")).toHaveLength(3);

    const cards = [...screen.container.querySelectorAll("aside section")];
    const gone = pair.find(({ title }) => cards[index]!.textContent!.includes(title))!;
    const open = pair.find((item) => item !== gone)!;
    mocks.dismiss.mockReturnValue(
      Effect.sync(() => {
        screen.publish({ needsYou: [open] });
        return { item: gone };
      }),
    );
    await press("aside", "Dismiss", index);
    expect(queue().split("Not saved yet")).toHaveLength(2);

    const answered = {
      ...open,
      status: "resolved",
      steerStatus: "sent",
      steerDelivery: "steered",
      answers: [{ questionId: open.id, optionIds: ["red"] }],
    } as CoordinatorNeedsYouItem;
    await act(async () => screen.publish({}));
    await read({ needsYou: [{ ...gone, status: "dismissed" }, answered] });
    expect(queue()).toContain("All clear");
    expect(screen.container.querySelector("main")!.textContent).toContain(
      "Answers sent. Agent kept working.",
    );
  },
);

it("keeps the card of an item that leaves the list before the reply", async () => {
  using screen = setup({ needsYou: [question] });
  const reply = hold(mocks.send);
  await screen.render(screenFor("needs-you"));
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  await act(async () => screen.publish({}));
  expect(screen.button("Sending")).toBeDefined();
  const item = { ...question, status: "resolved", steerStatus: "sent", steerDelivery: "steered" };
  await reply(Effect.succeed({ items: [item], decisions: [] }));
  expect(screen.button("Sending")).toBeUndefined();
  expect(screen.container.querySelector("output")?.textContent).toBe(
    "Answers sent. Agent kept working.Colour?",
  );
  expect(screen.text()).toContain("All clear");
});

const proposal = {
  ...question,
  id: "proposal",
  title: "New rules for Owner: Shop",
  options: [],
  allowCustomAnswer: true,
  revision: 1,
  constitutionProposal: {
    targetThreadId: "target",
    targetTitle: "Owner: Shop",
    baseRevision: 1,
    threadDoc: { before: "Ask first.", after: "Ask first.\nShort messages." },
  },
} as unknown as CoordinatorNeedsYouItem;
const closedProposal = (chosenOptionId: string, humanNote: string | null = null) =>
  ({
    ...proposal,
    status: chosenOptionId === "apply" || chosenOptionId === "change" ? "resolved" : "dismissed",
    chosenOptionId,
    humanNote,
  }) as CoordinatorNeedsYouItem;
const nextProposal = {
  ...proposal,
  id: "next",
  updatedAt: "2026-12-18T11:00:00.000Z",
} as unknown as CoordinatorNeedsYouItem;
const APPLY = "Apply the new text to Owner: Shop";
const writeWords = (screen: ReturnType<typeof setup>, words: string) =>
  act(async () => {
    const input = screen.container.querySelector("input")!;
    input.value = words;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
/** The pause of a new card before it takes a decision. */
async function proposalList() {
  let now = 1_000;
  const restore = setMergeGuardClockForTesting(() => now);
  const screen = setup({ needsYou: [proposal] });
  await screen.render(screenFor("needs-you"));
  now += 10_000;
  return Object.assign(screen, {
    settleCard: () => (now += MERGE_ACTION_SETTLE_MS),
    [Symbol.dispose]: ((dispose) => () => {
      dispose();
      restore();
    })(screen[Symbol.dispose]),
  });
}

it.each([
  ["apply", APPLY, "Applied", "Owner: Shop has the new text."],
  ["discard", "Discard", "Discarded", "Nothing was saved."],
])(
  "keeps the card of a proposal with its result after %s",
  async (choice, button, result, saved) => {
    using screen = await proposalList();
    const reply = hold(mocks.send);
    await screen.press(button);
    // The server drops the item from the open list before its reply arrives.
    await act(async () => screen.publish({ needsYou: [closedProposal(choice)] }));
    await reply(Effect.succeed({ items: [closedProposal(choice)], decisions: [] }));
    expect(screen.text()).toContain(result);
    expect(screen.text()).toContain(saved);
    expect(screen.text()).not.toContain("All clear");
    expect(screen.button(APPLY)).toBeUndefined();
  },
);

it("says that an outdated proposal saved nothing", async () => {
  using screen = await proposalList();
  const reply = hold(mocks.send);
  await screen.press(APPLY);
  await act(async () => screen.publish({ needsYou: [closedProposal("outdated")] }));
  await reply(
    Effect.fail(
      new CoordinatorQueueConflictError({
        entity: "needs_you",
        id: "proposal",
        reason: "Changed.",
      }),
    ),
  );
  expect(screen.text()).toContain("Not applied");
  expect(screen.text()).toContain("nothing was saved");
  expect(screen.text()).not.toContain("Applied");
});

it("keeps the words of a change, and shows the next proposal as its own card", async () => {
  using screen = await proposalList();
  await screen.press("Change it");
  await writeWords(screen, "Less strict.");
  const closed = closedProposal("change", "Less strict.");
  mocks.send.mockReturnValue(Effect.succeed({ items: [closed], decisions: [] }));
  await screen.press("Send to the helper");
  await act(async () => screen.publish({ needsYou: [closed] }));
  expect(screen.text()).toContain("You asked for a change");
  expect(screen.text()).toContain(
    "Nothing was saved. The helper makes a new proposal.Less strict.",
  );
  await act(async () => screen.publish({ needsYou: [closed, nextProposal] }));
  const cards = [...screen.container.querySelectorAll("section")].map((card) => card.textContent);
  expect(cards).toHaveLength(2);
  expect(cards[0]).toContain("Apply");
  expect(cards[1]).toContain("You asked for a change");
  expect(cards[1]).not.toContain("Apply");

  // The words of the new card are no unsent words of the closed one.
  await screen.press("Change it");
  await writeWords(screen, "More");
  expect(screen.text()).not.toContain("The helper did not get your words");
  hold(mocks.send);
  screen.settleCard();
  await screen.press("Send to the helper");
  expect(mocks.send).toHaveBeenCalledTimes(2);
  expect(screen.text()).toContain("You asked for a change");
  expect(screen.text()).not.toContain("The helper did not get your words");
});

it("keeps unsent words on their closed card until the person sends them with the next one", async () => {
  using screen = await proposalList();
  await screen.press("Change it");
  await writeWords(screen, "Less strict.");
  const closed = closedProposal("outdated");
  await act(async () => screen.publish({ needsYou: [closed] }));
  expect(screen.text()).toContain("The helper did not get your words:Less strict.");
  await act(async () => screen.publish({ needsYou: [closed, nextProposal] }));
  expect(screen.text()).toContain("The helper did not get your words:Less strict.");
  expect(screen.container.querySelector("input")!.value).toBe("Less strict.");
  hold(mocks.send);
  await screen.press("Send to the helper");
  expect(mocks.send).not.toHaveBeenCalled();
  screen.settleCard();
  await screen.press("Send to the helper");
  expect(mocks.send.mock.calls[0]![1].input.items[0]).toMatchObject({
    id: "next",
    humanNote: "Less strict.",
  });
  expect(screen.text()).not.toContain("The helper did not get your words");
});

it("shows Applied after a lost reply only when the server confirms it", async () => {
  using screen = await proposalList();
  mocks.send.mockReturnValue(Effect.interrupt);
  const read = Promise.withResolvers<void>();
  let until: ((next: CoordinatorQueueSnapshot) => boolean) | undefined;
  mocks.follow.mockImplementation((_registry: unknown, input: { until: typeof until }) => {
    until = input.until;
    return Effect.promise(() => read.promise);
  });
  await screen.press(APPLY);
  expect(screen.text()).toContain("This card checks the result with the server.");
  expect(screen.text()).not.toContain("Applied");
  const applied = closedProposal("apply");
  await act(async () => {
    until!(snapshot({ needsYou: [applied] }));
    read.resolve();
  });
  await act(async () => screen.publish({ needsYou: [applied] }));
  expect(screen.text()).toContain("AppliedOwner: Shop has the new text.");
});

it("shows the result of a lost reply, and of a decision on another device", async () => {
  using screen = await proposalList();
  mocks.send.mockReturnValue(Effect.interrupt);
  mocks.follow.mockReturnValue(Effect.never);
  await screen.press(APPLY);
  expect(screen.text()).toContain("This card checks the result with the server.");
  expect(screen.text()).not.toContain("Applied");
  await act(async () => screen.publish({ needsYou: [closedProposal("discard")] }));
  expect(screen.text()).toContain("Discarded");
});

it("drops the closed card of a proposal with the list", async () => {
  using screen = await proposalList();
  await act(async () => screen.publish({ needsYou: [closedProposal("ended")] }));
  await screen.press("Waiting For");
  await screen.press("Needs You");
  expect(screen.text()).toContain("Ended");
  await screen.render(null);
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("All clear");
});

it("shows a closed proposal one time with Show resolved, and no more after a new visit", async () => {
  using screen = await proposalList();
  await act(async () => screen.publish({ needsYou: [closedProposal("discard")] }));
  await screen.press("Show resolved");
  expect(screen.container.querySelectorAll("section")).toHaveLength(1);
  expect(screen.text().split("Discarded")).toHaveLength(2);
  await screen.render(null);
  await screen.render(screenFor("needs-you"));
  expect(screen.text()).toContain("All clear");
});

it("counts only open cards, and guards the next proposal when the closed card changes", async () => {
  let now = 1_000;
  const restore = setMergeGuardClockForTesting(() => now);
  try {
    using screen = setup({
      needsYou: [mergeItem("m-1", 412, "2026-12-24T08:00:00.000Z"), proposal],
    });
    await screen.render(screenFor("needs-you"));
    expect(screen.text()).toContain("Questions (1)");
    const closed = closedProposal("change", "Shorter.");
    await act(async () =>
      screen.publish({ needsYou: [mergeItem("m-1", 412, "2026-12-24T08:00:00.000Z"), closed] }),
    );
    expect(screen.text()).toContain("You asked for a change");
    expect(screen.text()).toContain("Questions (0)");
    now += 10_000;
    await act(async () =>
      screen.publish({
        needsYou: [mergeItem("m-1", 412, "2026-12-24T08:00:00.000Z"), closed, nextProposal],
      }),
    );
    expect(screen.text()).toContain("Questions (1)");
    mocks.send.mockReturnValue(Effect.never);
    await screen.press(APPLY);
    expect(mocks.send).not.toHaveBeenCalled();
    now += 10_000;
    await screen.press(APPLY);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send.mock.calls[0]![1].input.items[0].id).toBe("next");
  } finally {
    restore();
  }
});

it("ignores a tap when another card moves an open proposal", async () => {
  let now = 1_000;
  const restore = setMergeGuardClockForTesting(() => now);
  try {
    using screen = setup({ needsYou: [proposal] });
    await screen.render(screenFor("needs-you"));
    now += 10_000;
    mocks.send.mockReturnValue(Effect.never);
    await act(async () => screen.publish({ needsYou: [question, proposal] }));
    await screen.press(APPLY);
    expect(mocks.send).not.toHaveBeenCalled();
    now += 10_000;
    await screen.press(APPLY);
    expect(mocks.send).toHaveBeenCalledOnce();
  } finally {
    restore();
  }
});

it("hides a proposal that was closed before with the other resolved items", async () => {
  using screen = setup({ needsYou: [closedProposal("discard")] });
  await screen.render(screenFor("needs-you"));
  await screen.press("Show resolved");
  expect(screen.text()).toContain("Discarded");
  await screen.press("Hide resolved");
  expect(screen.text()).toContain("All clear");
});

it("does not keep an open proposal whose thread leaves the group", async () => {
  using screen = setup({ needsYou: [proposal] });
  const group = { id: "group", name: "Sample" };
  screen.registry.set(groupThreads, [groupThread(threadId, group)]);
  await screen.render(
    <QueuesScreen route={{ params: { section: "needs-you", group } } as never} />,
  );
  expect(screen.button(APPLY)).toBeDefined();
  await act(async () => screen.registry.set(groupThreads, [groupThread(threadId, null)]));
  expect(screen.button(APPLY)).toBeUndefined();
});

it("hides a resolved question while its retry check continues without a sign", async () => {
  vi.useFakeTimers();
  try {
    const item = { ...question, status: "resolved", steerStatus: "failed" } as const;
    using screen = setup({ needsYou: [item] });
    let read = (_: Items) => {};
    mocks.follow.mockImplementation(
      (_registry: unknown, input: { until: (value: CoordinatorQueueSnapshot) => boolean }) =>
        Effect.callback<void>((resume) => {
          read = (items) => {
            if (input.until(snapshot(items))) resume(Effect.void);
          };
        }),
    );
    mocks.retry.mockReturnValue(Effect.interrupt);
    await screen.render(screenFor("needs-you"));
    await screen.press("Show resolved");
    await screen.press("Retry steer");
    await act(async () => read({ needsYou: [{ ...item, steerStatus: "pending" }] }));
    expect(screen.text()).toContain("The server has your retry.");
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    await screen.press("Hide resolved");
    expect(screen.text()).not.toContain("Colour?");
    await act(async () => read({ needsYou: [{ ...item, steerStatus: "sent" }] }));
    expect(screen.text()).toContain("Steer retried");
    expect(mocks.retry).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("reads the result of a retry whose reply was lost", async () => {
  using screen = setup({ decisions: [undelivered] });
  let read = (_: Items) => {};
  mocks.follow.mockImplementation(
    (_registry: unknown, input: { until: (value: CoordinatorQueueSnapshot) => boolean }) =>
      Effect.callback<void>((resume) => {
        read = (items) => {
          if (input.until(snapshot(items))) resume(Effect.void);
        };
      }),
  );
  mocks.retry.mockReturnValue(Effect.interrupt);
  await screen.render(screenFor("made-decisions"));
  await screen.press("Show resolved");
  await screen.press("Retry steer");
  expect(screen.text()).toContain("Checking with the server.");
  expect(screen.button("Override & steer")?.disabled).toBe(true);
  await act(async () => read({ decisions: [undelivered] }));
  expect(screen.text()).toContain("Not delivered yet");
  expect(screen.button("Retry steer")?.disabled).toBe(false);
  await act(async () => read({ decisions: [overridden({ steerStatus: "pending" })] }));
  expect(screen.text()).toContain("The server has your retry. The agent did not get it yet.");
  expect(screen.text()).not.toContain("Steer retried");
  await act(async () => read({ decisions: [overridden()] }));
  expect(screen.text()).toContain("Steer retried");
  expect(mocks.retry).toHaveBeenCalledOnce();
});

const MOBILE = { id: "mobile", name: "Mobile" };
const groupScreenFor = (section: "needs-you" | "waiting-for" | "made-decisions") => (
  <QueuesScreen route={{ params: { section, group: MOBILE } } as never} />
);
const title = (screen: ReturnType<typeof setup>) =>
  screen.container.querySelector("h1")?.textContent;

it("lists only the items of one group, with and without resolved items", async () => {
  const inGroup = { ...question, title: "In the group" };
  const outside = {
    ...question,
    id: "outside",
    threadId: ThreadId.make("outside"),
    title: "Outside",
  } as CoordinatorNeedsYouItem;
  const resolved = { ...inGroup, id: "resolved", title: "Answered", status: "resolved" };
  using screen = setup({
    needsYou: [inGroup, outside, resolved as CoordinatorNeedsYouItem],
    waits: [wait, { ...wait, id: "other-wait", threadId: outside.threadId } as CoordinatorWaitItem],
  });
  screen.registry.set(groupThreads, [
    groupThread("thread", MOBILE),
    groupThread("outside", { id: "web", name: "Web" }),
  ]);
  await screen.render(groupScreenFor("needs-you"));
  expect(screen.container.querySelector("h1")?.textContent).toBe("Mobile");
  expect(screen.button("Needs You, 1")).toBeDefined();
  expect(screen.button("Waiting For, 1")).toBeDefined();
  expect(screen.text()).toContain("In the group");
  expect(screen.text()).not.toContain("Outside");
  await screen.press("Show resolved");
  expect(screen.text()).toContain("Answered");
  expect(screen.text()).not.toContain("Outside");
});

it("keeps an override draft of a decision whose thread leaves the group", async () => {
  using screen = setup({ decisions: [reversible, overridden({ id: "old" as never })] });
  const moveThread = (group: typeof MOBILE) =>
    act(async () =>
      screen.registry.set(groupThreads, [
        groupThread("thread", group),
        groupThread("other", MOBILE),
      ]),
    );
  await moveThread(MOBILE);
  await screen.render(groupScreenFor("made-decisions"));
  await screen.press("Override & steer");
  await typeInto(screen, "Optional override note", "Because");
  await moveThread({ id: "web", name: "Web" });
  // The decision is still active, so the screen does not turn to the history.
  expect(screen.button("Show resolved")).toBeDefined();
  expect(field(screen, "Optional override note")).toBeUndefined();
  await screen.press("Show resolved");
  await screen.press("Hide resolved");
  await moveThread(MOBILE);
  expect(field(screen, "Optional override note")).toBe("Because");
  // An override from elsewhere still shows the decision with its new choice.
  await act(async () => screen.publish({ decisions: [overridden()] }));
  expect(screen.button("Hide resolved")).toBeDefined();
  expect(field(screen, "Optional override note")).toBe("Because");
});

it("reports an undelivered override of a group and retries it on its own machine", async () => {
  const failed = overridden({ overrideChoice: "Postgres", steerStatus: "failed" });
  using screen = setup({ decisions: [reversible] });
  screen.registry.set(groupThreads, [groupThread("thread", MOBILE)]);
  mocks.override.mockReturnValue(
    Effect.sync(() => {
      screen.publish({ decisions: [failed] });
      return { decision: failed };
    }),
  );
  mocks.retry.mockReturnValue(Effect.succeed({ targetKind: "decision", decision: failed }));
  await screen.render(groupScreenFor("made-decisions"));
  await screen.press("Override & steer");
  await screen.press("Apply override & steer");
  expect(screen.text()).toContain(UNDELIVERED);
  expect(title(screen)).toBe("Mobile");
  await screen.press("Retry steer");
  expect(mocks.retry.mock.calls[0]?.[1]).toMatchObject({
    environmentId,
    input: { targetKind: "decision", id: "decision" },
  });
});

const NOT_LISTED = "This group is not in your thread list now";
const setGroup = (screen: ReturnType<typeof setup>, group: typeof MOBILE | null) =>
  act(async () => screen.registry.set(groupThreads, [groupThread("thread", group)]));

it("follows a rename, and clears the filter of a group that is not listed on request", async () => {
  using screen = setup({ needsYou: [question] });
  await setGroup(screen, MOBILE);
  await screen.render(groupScreenFor("needs-you"));
  await setGroup(screen, { ...MOBILE, name: "Phone" });
  expect(title(screen)).toBe("Phone");
  await setGroup(screen, null);
  expect(title(screen)).toBeUndefined();
  // The tag filter removes the thread. With Thread groups off, the thread reads as ungrouped.
  for (const hidden of [[], [groupThread("thread", null)]]) {
    await setGroup(screen, MOBILE);
    await act(async () => screen.registry.set(groupThreads, hidden));
    expect(screen.text()).toContain(NOT_LISTED);
    expect(screen.text()).not.toContain("All clear");
    expect(screen.text()).not.toContain("Colour?");
  }
  await screen.press("Show all items");
  expect(screen.text()).toContain("Colour?");
  expect(title(screen)).toBeUndefined();
  expect(mocks.dispatch).not.toHaveBeenCalled();
});

it("keeps the edit of a decision when the last thread leaves the group", async () => {
  using screen = setup({ decisions: [reversible] });
  await setGroup(screen, MOBILE);
  await screen.render(groupScreenFor("needs-you"));
  await screen.press("Made Decisions, 1");
  await screen.press("Override & steer");
  await typeInto(screen, "New decision choice", "MariaDB");
  await typeInto(screen, "Optional override note", "Because");
  await setGroup(screen, null);
  expect(screen.text()).toContain(NOT_LISTED);
  await screen.press("Show all items");
  expect(field(screen, "New decision choice")).toBe("MariaDB");
  expect(field(screen, "Optional override note")).toBe("Because");
  expect(screen.button("Show resolved")).toBeDefined();
});

it("does not claim all clear while a listed host has not answered", async () => {
  using screen = setup(null);
  // An always-on host stays in the list while it reconnects.
  screen.registry.set(alwaysOn, true);
  screen.registry.set(phase(otherEnvironmentId), "reconnecting");
  screen.publish({});
  await setGroup(screen, MOBILE);
  await screen.render(groupScreenFor("needs-you"));
  await act(async () => screen.registry.set(hosts, [environmentId, otherEnvironmentId]));
  expect(screen.text()).toContain("Not connected");
  expect(screen.text()).not.toContain("All clear");
  await setGroup(screen, null);
  expect(screen.text()).toContain("Not connected");
  expect(screen.text()).not.toContain(NOT_LISTED);
  await act(async () => screen.publish({}, otherEnvironmentId));
  expect(screen.text()).toContain(NOT_LISTED);
  await setGroup(screen, MOBILE);
  expect(screen.text()).toContain("All clear");
});

it("keeps loading and offline apart from a group that is gone, and Back works", async () => {
  using screen = setup(null);
  screen.registry.set(groupThreads, []);
  await screen.render(groupScreenFor("needs-you"));
  expect(screen.text()).not.toContain(NOT_LISTED);
  expect(screen.container.querySelector("i")?.textContent).toBe("spinner");
  await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
  expect(screen.text()).toContain("Not connected");
  expect(screen.text()).not.toContain(NOT_LISTED);
  await screen.press("Back");
  expect(mocks.goBack).toHaveBeenCalledOnce();
});

const mergeItem = (id: string, prNumber: number, createdAt: string, updatedAt = createdAt) =>
  ({
    id: `merge-approval:${id}`,
    threadId,
    projectId: null,
    title: `Merge #${prNumber} into main, shop-app`,
    summary: "",
    category: "risk",
    priority: "high",
    options: [
      { id: "approve_once", label: "Approve once", tone: "primary" },
      { id: "decline", label: "Decline", tone: "danger" },
    ],
    allowCustomAnswer: false,
    defaultTaken: null,
    visualArtifact: null,
    mergeApproval: {
      approvalId: id,
      prUrl: `https://github.com/acme/shop-app/pull/${prNumber}`,
      repository: "acme/shop-app",
      prNumber,
      prTitle: `PR ${prNumber}`,
      baseRef: "main",
      headSha: `abcdef${prNumber}`,
      changedLines: 12,
      checksPassed: 4,
      checksTotal: 4,
      reasons: ["Human only."],
      lastError: null,
      lastErrorCode: null,
    },
    status: "open",
    chosenOptionId: null,
    humanNote: null,
    steerStatus: "none",
    steerError: null,
    createdAt,
    updatedAt,
    resolvedAt: null,
  }) as unknown as CoordinatorNeedsYouItem;

it("groups merges above normal questions in createdAt order and keeps closed cards in place so a late tap never merges the next PR", async () => {
  let guardNow = 1_000;
  const restoreGuardClock = setMergeGuardClockForTesting(() => guardNow);
  using _restoreGuard = { [Symbol.dispose]: restoreGuardClock };
  const first = mergeItem("m-1", 412, "2026-12-24T08:00:00.000Z");
  const second = mergeItem("m-2", 415, "2026-12-24T09:00:00.000Z");
  using screen = setup({ needsYou: [second, first, question] });
  mocks.resolveNeedsYou.mockImplementation(() =>
    Effect.sync(() => {
      const merged = {
        ...first,
        status: "resolved",
        steerStatus: "sent",
      } as CoordinatorNeedsYouItem;
      screen.publish({ needsYou: [merged, second, question] });
      return { item: merged, decision: {} };
    }),
  );
  mocks.send.mockReturnValue(Effect.succeed({ items: [], decisions: [] }));

  await screen.render(screenFor("needs-you"));
  guardNow += 600;
  expect(screen.text()).toContain("Merges (2)");
  expect(screen.text()).toContain("Questions (1)");
  expect(screen.text().indexOf("Merge #412")).toBeLessThan(screen.text().indexOf("Merge #415"));
  expect(screen.text().indexOf("Merge #415")).toBeLessThan(screen.text().indexOf("Colour?"));

  // Tap first merge, wait for its result, then tap the first card slot again: never merges the second PR.
  const firstSlotButton = screen.button("Approve and merge #412 into main, shop-app")!;
  await act(async () => {
    firstSlotButton.click();
  });
  // First card stays in place as Merged with no merge or Dismiss button; second card stays in slot 1.
  const sections = [...screen.container.querySelectorAll("section")];
  const firstMergeSection = sections.find((el) => el.textContent?.includes("Merge #412"))!;
  const secondMergeSection = sections.find((el) => el.textContent?.includes("Merge #415"))!;
  expect(sections.indexOf(firstMergeSection)).toBeLessThan(sections.indexOf(secondMergeSection));
  await act(async () => {
    firstSlotButton.click();
    firstMergeSection.querySelector("button")?.click();
  });
  expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);
  expect(mocks.resolveNeedsYou.mock.calls[0]?.[1]).toEqual({
    environmentId,
    input: { id: "merge-approval:m-1", chosenOptionId: "approve_once", steerThread: true },
  });
  expect(screen.text()).toContain("Merges (1)");
  expect(screen.text()).toContain("Merged");
  expect(firstMergeSection.textContent).not.toContain("Dismiss");
  expect(screen.button("Approve and merge #412 into main, shop-app")).toBeUndefined();
  expect(screen.button("Approve and merge #415 into main, shop-app")).toBeDefined();

  // Normal question submits only the question, never the remaining open merge.
  await pressAnswer(screen, "Red");
  await screen.press("Send answers");
  expect(mocks.send.mock.calls[0]?.[1]).toMatchObject({
    environmentId,
    input: { threadId, items: [{ id: "question" }] },
  });
});

it("keeps a merge card open as Not connected when its computer goes offline, and unchanged when its thread leaves a group filter", async () => {
  const first = mergeItem("m-offline", 420, "2026-12-24T08:00:00.000Z");
  using screen = setup({ needsYou: [first] });
  screen.registry.set(alwaysOn, false);
  await setGroup(screen, MOBILE);

  await screen.render(groupScreenFor("needs-you"));
  expect(screen.text()).toContain("Merge #420 into main, shop-app");
  expect(screen.button("Approve and merge #420 into main, shop-app")?.disabled).toBe(false);

  // (a) Computer with alwaysOn === false goes offline: card stays in place, buttons off, says Not connected, never Closed.
  await act(async () => {
    screen.registry.set(phase(environmentId), "reconnecting");
  });
  expect(screen.text()).toContain("Merge #420 into main, shop-app");
  expect(screen.text()).toContain("Not connected");
  expect(screen.text()).not.toContain("Closed");
  expect(screen.button("Approve and merge #420 into main, shop-app")?.disabled).toBe(true);
  expect(screen.button("Decline #420 into main, shop-app")?.disabled).toBe(true);

  // Computer comes back online, then (b) thread moves out of the group filter: card stays open and enabled.
  await act(async () => {
    screen.registry.set(phase(environmentId), "connected");
    screen.registry.set(groupThreads, [
      groupThread("thread", { ...MOBILE, id: "other-group", name: "Other" }),
    ]);
  });
  expect(screen.text()).toContain("Merge #420 into main, shop-app");
  expect(screen.text()).not.toContain("Closed");
  expect(screen.text()).not.toContain("Not connected");
  expect(screen.button("Approve and merge #420 into main, shop-app")?.disabled).toBe(false);
});

it("keeps the merge buttons off after a lost connection until new data arrives", async () => {
  const first = mergeItem("m-saved", 421, "2026-12-24T08:00:00.000Z");
  using screen = setup({ needsYou: [first] });
  screen.registry.set(alwaysOn, true);
  await screen.render(screenFor("needs-you"));
  const approve = () => screen.button("Approve and merge #421 into main, shop-app");
  expect(approve()?.disabled).toBe(false);

  const decline = () => screen.button("Decline #421 into main, shop-app");
  for (let i = 0; i < 3; i++) {
    const old = screen.registry.get(query(environmentId, "open"));
    if (!AsyncResult.isSuccess(old)) throw new Error("Missing open queue");
    await act(async () => screen.registry.set(phase(environmentId), "reconnecting"));
    expect(approve()?.disabled).toBe(true);
    expect(decline()?.disabled).toBe(true);
    expect(screen.text()).toContain("Not connected");

    const next = { ...old.value };
    await act(async () => {
      screen.registry.set(received(environmentId), new WeakSet([next]));
      screen.registry.set(connectedSince, old.timestamp + (i === 2 ? 60_000 : 1));
      screen.registry.set(phase(environmentId), "connected");
    });
    expect(approve()?.disabled).toBe(true);
    expect(decline()?.disabled).toBe(true);
    await act(async () =>
      screen.registry.set(
        query(environmentId, "open"),
        AsyncResult.success(next, { timestamp: old.timestamp }),
      ),
    );
    expect(approve()?.disabled).toBe(false);
    expect(decline()?.disabled).toBe(false);
  }
});

it("blocks taps for 500 ms when a new merge arrives above a question and keeps Merged when reply beats push (F2, F4)", async () => {
  let guardNow = 1_000;
  const restoreGuardClock = setMergeGuardClockForTesting(() => guardNow);
  using _restoreGuard = { [Symbol.dispose]: restoreGuardClock };
  const arriving = mergeItem("m-arrive", 430, "2026-12-24T10:00:00.000Z");
  using screen = setup({ needsYou: [question] });
  mocks.resolveNeedsYou.mockReturnValue(
    Effect.succeed({
      item: { ...arriving, status: "resolved", steerStatus: "sent" },
      decision: {},
    }),
  );

  await screen.render(screenFor("needs-you"));
  guardNow += 1_000;

  // A new merge arrives above the normal question: press within 500 ms does nothing while button looks enabled.
  await act(async () => {
    screen.publish({ needsYou: [arriving, question] });
  });
  const approveBtn = screen.button("Approve and merge #430 into main, shop-app")!;
  expect(approveBtn.disabled).toBe(false);
  guardNow += 200;
  await act(async () => {
    approveBtn.click();
  });
  expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();

  // After 500 ms, a normal tap merges. Reply returns BEFORE snapshot removes the item: card immediately shows Merged.
  guardNow += 300;
  await act(async () => {
    approveBtn.click();
  });
  expect(mocks.resolveNeedsYou).toHaveBeenCalledTimes(1);
  expect(screen.text()).toContain("Merges (0)");
  expect(screen.text()).toContain("Merged");
  expect(screen.button("Approve and merge #430 into main, shop-app")).toBeUndefined();
});

it("opens the Owner rules from a queue without deciding the merge", async () => {
  const item = mergeItem("m-view", 441, "2026-12-24T08:00:00.000Z");
  using screen = setup({ needsYou: [item] });
  await screen.render(screenFor("needs-you"));
  await screen.press("View merge rules");
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("ThreadConstitution", {
    environmentId,
    threadId: item.threadId,
    focusSection: "main-merges",
  });
  expect(mocks.resolveNeedsYou).not.toHaveBeenCalled();
});

it("opens Merge rules for the card's machine when two machines have merge cards", async () => {
  const first = mergeItem("m-env-a", 441, "2026-12-24T08:00:00.000Z");
  const pausedBase = mergeItem("m-env-b", 442, "2026-12-24T09:00:00.000Z");
  const pausedOnOther = {
    ...pausedBase,
    mergeApproval: {
      ...pausedBase.mergeApproval!,
      lastError: "Pause main merges is on.",
      lastErrorCode: "main_merges_paused" as const,
    },
  } as CoordinatorNeedsYouItem;
  using screen = setup({ needsYou: [first] });
  screen.registry.set(hosts, [environmentId, otherEnvironmentId]);
  screen.publish({ needsYou: [pausedOnOther] }, otherEnvironmentId);

  await screen.render(screenFor("needs-you"));
  expect(screen.text().match(/View merge rules/g)).toHaveLength(1);
  await screen.press("Open computer settings");
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith("SettingsGovernance", {
    environmentId: otherEnvironmentId,
  });
});

it("shows the original options of a decision only from its own host and thread", async () => {
  const original = {
    ...question,
    status: "resolved" as const,
    options: [
      {
        id: "red",
        label: "Red",
        image: { kind: "image" as const, attachmentId: "red", mimeType: "image/png" },
      },
    ],
  };
  using screen = setup({
    decisions: [{ ...decision, sourceNeedsYouId: question.id }],
    needsYou: [{ ...original, threadId: ThreadId.make("elsewhere") }],
  });
  screen.registry.set(hosts, [environmentId, otherEnvironmentId]);
  screen.publish({ needsYou: [original] }, otherEnvironmentId);
  await screen.render(screenFor("made-decisions"));
  await screen.press("Scroll to the last card");
  expect(screen.container.querySelector("figure")).toBeNull();
  await act(async () => screen.set("pictures", { needsYou: [original] }));
  expect(screen.container.querySelector("figure")?.textContent).toBe("env/red");
  expect(screen.button("Send answers")).toBeUndefined();
});
