import { setMergeGuardClockForTesting } from "@deva/client-runtime/state/merge-approval-card";
import type { ThreadQueueWorkflowState } from "@deva/client-runtime/state/thread-workflows";
import { EnvironmentId, ThreadId } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import * as Cause from "effect/Cause";
import { Atom, AtomRegistry } from "effect/reactivity";
import { RpcClientError } from "effect/rpc";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

type NativeProps = {
  children?: ReactNode;
  accessibilityLabel?: string;
  disabled?: boolean;
  onPressIn?: () => void;
  onPressOut?: () => void;
  onPress?: () => void;
  onLayout?: (event: { nativeEvent: { layout: { height: number } } }) => void;
};
type MenuItem = { id: string; title: string; attributes?: { disabled?: boolean } };

const mocks = vi.hoisted(() => ({
  promote: vi.fn(),
  cancel: vi.fn(),
  reorder: vi.fn(),
  resume: vi.fn(),
  goBack: vi.fn(),
  sendAll: vi.fn(),
  updateMetadata: vi.fn(),
  alert: vi.fn(),
  announce: vi.fn(),
  headerLayout: (_event: { nativeEvent: { layout: { height: number } } }) => {},
  firstDrawn: 0,
  canOperate: true,
  editing: null as { runId: string } | null,
  fontScale: 1,
  nextId: 0,
  serverCapabilities: {} as object,
}));
const DRAWN_ROWS = 12;

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The sheet, its rows and the tap guard are real. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  useWindowDimensions: () => ({ fontScale: mocks.fontScale }),
  AccessibilityInfo: { announceForAccessibilityWithOptions: mocks.announce },
  View: ({ children, onLayout }: NativeProps) => {
    if (onLayout) mocks.headerLayout = onLayout;
    return <div>{children}</div>;
  },
  Pressable: (props: NativeProps) => (
    <button
      type="button"
      aria-label={props.accessibilityLabel}
      disabled={props.disabled}
      onMouseDown={props.onPressIn}
      onMouseUp={props.onPressOut}
      onClick={(event) => {
        event.stopPropagation();
        props.onPress?.();
      }}
    >
      {props.children}
    </button>
  ),
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: (props: {
    data: readonly unknown[];
    keyExtractor: (item: unknown) => string;
    renderItem: (row: { item: unknown; index: number }) => ReactNode;
    onViewableItemsChanged: (info: { viewableItems: { item: unknown }[] }) => void;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
  }) => {
    const first = mocks.firstDrawn;
    const drawn = props.data.slice(first, first + DRAWN_ROWS);
    return (
      <section
        ref={(node) => {
          if (node)
            props.onViewableItemsChanged({ viewableItems: drawn.map((item) => ({ item })) });
        }}
      >
        {props.ListHeaderComponent}
        {drawn.map((item, offset) => (
          <article key={props.keyExtractor(item)}>
            {props.renderItem({ item, index: first + offset })}
          </article>
        ))}
        {props.data.length === 0 ? props.ListEmptyComponent : null}
      </section>
    );
  },
}));
vi.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: ({ children }: NativeProps) => <main>{children}</main>,
}));
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: ({ children }: NativeProps) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-haptics", () => ({ selectionAsync: async () => {} }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => mocks }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../../lib/assetImageSource", () => ({ assetImageSource: () => null }));
vi.mock("../../components/ui/Dialog", () => ({ alert: mocks.alert }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: {
    label: string;
    disabled?: boolean;
    loading?: boolean;
    onPress: () => void;
  }) => (
    <button
      type="button"
      aria-label={props.label}
      disabled={props.disabled || props.loading}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("../../components/ui/ThemedSwitch", () => ({
  ThemedSwitch: (props: {
    value: boolean;
    disabled: boolean;
    onValueChange: (value: boolean) => void;
  }) => (
    <button
      type="button"
      role="switch"
      aria-checked={props.value}
      disabled={props.disabled}
      onClick={() => props.onValueChange(!props.value)}
    />
  ),
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: NativeProps) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: ({ title, trailing }: { title: string; trailing?: ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {trailing}
    </header>
  ),
}));
vi.mock("../../components/ui/Menu", () => ({
  Menu: (props: {
    children: ReactNode;
    actions: MenuItem[];
    canOpen: () => boolean;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => (
    <div>
      {props.children}
      <button
        type="button"
        data-long-press
        onClick={(event) =>
          event.currentTarget.setAttribute("data-opened", String(props.canOpen()))
        }
      />
      {props.actions.map(({ id, title, attributes }) => (
        <button
          key={id}
          type="button"
          data-menu={id}
          disabled={attributes?.disabled}
          onClick={() => props.onPressAction({ nativeEvent: { event: id } })}
        >
          {title}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("../agent-awareness/remoteRegistration", () => ({
  armAgentAwarenessLiveActivityForLocalWork: vi.fn(),
}));
vi.mock("./useThreadWorkspace", () => ({ useMissingWorkspace: () => null }));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => null } }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: { threadId: string } | null) =>
    ref?.threadId === "known" ? { title: "Sample build" } : null,
  useEnvironmentServerConfig: () => ({
    environment: { label: "Desk", capabilities: mocks.serverCapabilities },
  }),
}));
vi.mock("../../state/coordinatorQueues", () => ({ queueConnectedAtom: () => connected }));
vi.mock("../../state/orchestration", () => ({
  orchestrationEnvironment: { sendQueuedMessages: mocks.sendAll },
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => `id-${(mocks.nextId += 1)}` }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: {}, serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => mocks.canOperate }));
vi.mock("../../state/queued-run-edit", () => ({
  beginQueuedRunEdit: vi.fn(),
  useQueuedRunEdit: () => mocks.editing,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    queueWorkflowAtom: () => workflow,
    pendingRequestsAtom: () => noRequests,
    quietThreadAtom: () => thread,
    sequenceAtom: () => sequence,
  },
  threadEnvironment: {
    promoteQueuedRun: mocks.promote,
    cancelQueuedRun: mocks.cancel,
    reorderQueuedRun: mocks.reorder,
    resumeThreadQueue: mocks.resume,
    updateMetadata: mocks.updateMetadata,
  },
}));
/* oxlint-enable deva/no-mock-soup-in-tests */
import { ThreadQueueSheet } from "./ThreadQueueControl";

const workflow = Atom.make<ThreadQueueWorkflowState | null>(null).pipe(Atom.keepAlive);
const noRequests = Atom.make(null);
const connected = Atom.make(true).pipe(Atom.keepAlive);
const sequence = Atom.make(1).pipe(Atom.keepAlive);
const threadWith = (directDelivery?: boolean) => ({ projection: { thread: { directDelivery } } });
const thread = Atom.make(threadWith()).pipe(Atom.keepAlive);
const target = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, offset) => `${from + offset}`);
const queueOf = (ids: readonly string[], message: object = {}) =>
  ({
    activeRun: { id: "active" },
    isHeld: false,
    canPromoteToSteer: true,
    promoteSkipsCompaction: false,
    canSendNow: false,
    agentKnown: true,
    takesNextTurnOnly: false,
    queuedRuns: ids.map((id) => ({
      run: { id },
      text: `Message ${id}`,
      attachments: [],
      messageId: `m${id}`,
      stopBlocksPromotion: false,
      startsOwnTurn: false,
      message: { role: "user", createdBy: "user", text: `Message ${id}`, ...message },
    })),
  }) as unknown as ThreadQueueWorkflowState;

let registry: AtomRegistry.AtomRegistry;
let root: Root;
let host: HTMLElement;
let now = 10_000;
let restoreClock: () => void;

const show = (state: ThreadQueueWorkflowState) => act(async () => registry.set(workflow, state));
const row = (id: string) =>
  [...host.querySelectorAll("article")].find((item) =>
    item.querySelector(`[aria-label="Message ${id}"]`),
  )!;
const sendNow = (id: string) =>
  row(id).querySelector<HTMLElement>('[aria-label^="Send now, queued message"]')!;
const press = (button: HTMLElement) =>
  act(async () => button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
// React Native ends the touch first and then reports the press.
const release = (button: HTMLElement) =>
  act(async () => {
    button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    button.click();
  });
const scrollAway = (button: HTMLElement) =>
  act(async () => button.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
const menu = (id: string, entry: string) =>
  row(id).querySelector<HTMLElement>(`[data-menu="${entry}"]`)!;
const sentRuns = () => mocks.promote.mock.calls.map(([call]) => call.input.queuedRunId);

const openSheet = async () => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <ThreadQueueSheet route={{ params: target } as never} />
      </RegistryContext>,
    ),
  );
};
const closeSheet = async () => {
  await act(async () => root.unmount());
  host.remove();
};

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  now = 10_000;
  restoreClock = setMergeGuardClockForTesting(() => now);
  mocks.firstDrawn = 0;
  mocks.canOperate = true;
  mocks.editing = null;
  mocks.fontScale = 1;
  mocks.serverCapabilities = { queueDelivery: true };
  for (const mock of [mocks.promote, mocks.cancel, mocks.reorder, mocks.sendAll])
    mock.mockReset().mockResolvedValue({ _tag: "Success" });
  mocks.sendAll.mockResolvedValue(success({ sent: 0, left: 500, started: true }));
  mocks.updateMetadata.mockReset().mockResolvedValue({ _tag: "Success", value: { sequence: 2 } });
  mocks.alert.mockReset();
  mocks.announce.mockReset();
  registry = AtomRegistry.make();
  registry.set(workflow, queueOf(range(1, 500)));
  await openSheet();
});
afterEach(async () => {
  await closeSheet();
  restoreClock();
  registry.dispose();
  vi.unstubAllGlobals();
});

it("counts all waiting messages and draws only the rows of the list", () => {
  expect(host.querySelector("h1")!.textContent).toBe("Queued (500)");
  expect(host.querySelectorAll("article")).toHaveLength(DRAWN_ROWS);
});

it("moves the last drawn row past a row that is not drawn", async () => {
  await release(menu("12", "moveDown"));
  expect(mocks.reorder.mock.calls[0]![0].input).toMatchObject({ runId: "12", beforeRunId: "14" });
});

it("moves the first drawn row past a row that is not drawn", async () => {
  mocks.firstDrawn = 100;
  await show(queueOf(range(1, 499)));
  await release(menu("101", "moveUp"));
  expect(mocks.reorder.mock.calls[0]![0].input).toMatchObject({ runId: "101", beforeRunId: "100" });
});

it("takes the next action after a blocked touch became a scroll", async () => {
  await show(queueOf(range(2, 500)));
  await press(sendNow("3"));
  await scrollAway(sendNow("3"));
  now += 1000;
  // A screen reader acts without a touch.
  await act(async () => sendNow("3").click());
  expect(sentRuns()).toEqual(["3"]);
  await release(menu("3", "remove"));
  expect(mocks.cancel).toHaveBeenCalledTimes(1);
});

it("takes the next action when the pressed button left the screen", async () => {
  await show(queueOf(range(2, 500)));
  await press(sendNow("3"));
  // The button leaves under the finger, so nobody reports the end of the touch.
  await show({ ...queueOf(range(2, 500)), canPromoteToSteer: false });
  now += 1000;
  await show(queueOf(range(2, 500)));
  await act(async () => sendNow("3").click());
  expect(sentRuns()).toEqual(["3"]);
});

it("keeps the menu closed for a touch that started while rows moved", async () => {
  const longPress = () => row("3").querySelector<HTMLElement>("[data-long-press]")!;
  await show(queueOf(range(2, 500)));
  await press(sendNow("3"));
  now += 600;
  await act(async () => longPress().click());
  expect(longPress().dataset["opened"]).toBe("false");
  await scrollAway(sendNow("3"));
  await act(async () => longPress().click());
  expect(longPress().dataset["opened"]).toBe("true");
});

it("sends the pressed message when rows leave while the finger is down", async () => {
  const button = sendNow("10");
  await press(button);
  for (const first of [2, 3, 4, 5, 6]) await show(queueOf(range(first, 500)));
  await release(button);
  expect(sentRuns()).toEqual(["10"]);
});

it("ignores a touch that starts just after rows moved, and takes the next one", async () => {
  await show(queueOf(range(2, 500)));
  now += 300;
  await press(sendNow("3"));
  now += 400;
  await release(sendNow("3"));
  expect(sentRuns()).toEqual([]);
  await press(sendNow("3"));
  await release(sendNow("3"));
  expect(sentRuns()).toEqual(["3"]);
});

it("ignores a menu entry that moved under the finger", async () => {
  await show(queueOf(range(2, 500)));
  await release(menu("3", "remove"));
  expect(mocks.cancel).not.toHaveBeenCalled();
});

it("takes a touch at once when only rows above the screen left", async () => {
  mocks.firstDrawn = 100;
  await show(queueOf(range(1, 499)));
  now += 1000;
  mocks.firstDrawn = 95;
  await show(queueOf(range(6, 499)));
  await press(sendNow("103"));
  await release(sendNow("103"));
  expect(sentRuns()).toEqual(["103"]);
});

it.each([
  ["known", "Sample build ended its turn"],
  ["mcp:launch:0123", "A thread ended its turn"],
])("names the thread of an event from %s", async (sourceId, expected) => {
  const envelope = { origin: "system_event", eventType: "thread.run_completed", sourceId };
  await show(queueOf(["1"], { envelope }));
  expect(host.querySelector(`article [aria-label="${expected}"]`)).not.toBeNull();
  expect(host.textContent).not.toContain("0123");
});

type Reply = { sent: number; left: number; started: boolean; stoppedBy?: string };
const sendAllButton = () => host.querySelector<HTMLButtonElement>('[aria-label="Send all"]');
const toggle = () => host.querySelector<HTMLButtonElement>('[role="switch"]')!;
const isOn = () => toggle().getAttribute("aria-checked") === "true";
const tap = (button: HTMLElement) => act(async () => button.click());
const replyLater = (mock: ReturnType<typeof vi.fn>) => {
  let answer: (result: object) => void = () => {};
  mock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  return (result: object) => act(async () => answer(result));
};
const success = (value: Reply) => ({ _tag: "Success", value });
const failure = (error: unknown) => ({ _tag: "Failure", cause: Cause.fail(error) });
const lostReply = { _tag: "Failure", cause: Cause.interrupt(1) };
const callIds = () => mocks.sendAll.mock.calls.map(([call]) => call.input.commandId);

it("shows the progress of Send all, takes one call at a time and then says what happened", async () => {
  const answer = replyLater(mocks.sendAll);
  // Both taps come before the button can turn off.
  await act(async () => {
    sendAllButton()!.click();
    sendAllButton()!.click();
  });
  expect(mocks.sendAll).toHaveBeenCalledTimes(1);
  // Message 501 arrived later, so it does not count.
  await show(queueOf(range(121, 501)));
  expect(host.textContent).toContain("Sent 120 of 500. You can close this sheet.");
  expect(sendNow("121").hasAttribute("disabled")).toBe(true);
  await answer(success({ sent: 120, left: 381, started: false, stoppedBy: "turn_busy" }));
  expect(host.textContent).toContain("120 sent. The turn is busy now. The rest waits.");
  await tap(sendAllButton()!);
  expect(new Set(callIds()).size).toBe(2);
});

it("shows the running call again when the sheet opens again", async () => {
  const answer = replyLater(mocks.sendAll);
  await tap(sendAllButton()!);
  await closeSheet();
  await show(queueOf(range(201, 500)));
  await openSheet();
  expect(host.textContent).toContain("Sent 200 of 500.");
  expect(sendAllButton()!.disabled).toBe(true);
  await answer(success({ sent: 500, left: 0, started: false }));
  expect(host.textContent).toContain("500 sent.");
});

it("does not show an answer that came before the sheet opened", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1000 });
  const answer = replyLater(mocks.sendAll);
  await tap(sendAllButton()!);
  await closeSheet();
  await answer(success({ sent: 3, left: 497, started: false, stoppedBy: "turn_busy" }));
  vi.setSystemTime(2000);
  await openSheet();
  vi.useRealTimers();
  expect(host.textContent).not.toContain("3 sent");
  expect(sendAllButton()!.disabled).toBe(false);
});

const closedSocket = new RpcClientError.RpcClientError({
  reason: new RpcClientError.RpcClientDefect({ message: "Socket closed", cause: null }),
});
it.each([
  [
    "had arrived",
    lostReply,
    { sent: 0, left: 9, started: false },
    "The connection was lost for a moment. The server can still be sending.",
  ],
  [
    "never arrived",
    failure(closedSocket),
    { sent: 9, left: 1, started: false },
    "9 sent. The rest",
  ],
  [
    "met a busy turn",
    failure(closedSocket),
    { sent: 0, left: 9, started: false, stoppedBy: "turn_busy" },
    "The turn is busy now. The messages wait.",
  ],
])("repeats the same call after a lost reply that %s", async (_, lost, value, text) => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const answer = replyLater(mocks.sendAll);
  mocks.sendAll.mockResolvedValueOnce(success(value));
  await tap(sendAllButton()!);
  await act(async () => registry.set(connected, false));
  await answer(lost);
  await act(async () => vi.advanceTimersByTime(5000));
  expect(mocks.sendAll).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Not connected to Desk");
  await act(async () => registry.set(connected, true));
  await act(async () => vi.advanceTimersByTime(1000));
  vi.useRealTimers();
  expect(new Set(callIds()).size).toBe(1);
  expect(mocks.sendAll).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain(text);
  await show(queueOf([]));
  expect(host.textContent).not.toContain(text);
});

it("speaks only the start and the end of Send all", async () => {
  const answer = replyLater(mocks.sendAll);
  await tap(sendAllButton()!);
  for (const first of [2, 3, 4]) await show(queueOf(range(first, 500)));
  await answer(success({ sent: 3, left: 497, started: false, stoppedBy: "turn_busy" }));
  expect(mocks.announce.mock.calls.map(([text]) => text)).toEqual([
    "The messages are being sent.",
    "3 sent. The turn is busy now. The rest waits.",
  ]);
});

it("ignores a touch just after the header changed its height", async () => {
  const layout = (height: number) =>
    act(async () => mocks.headerLayout({ nativeEvent: { layout: { height } } }));
  await layout(120);
  await release(sendNow("3"));
  expect(sentRuns()).toEqual(["3"]);
  await layout(120);
  await press(sendNow("4"));
  await release(sendNow("4"));
  expect(sentRuns()).toEqual(["3", "4"]);
  await layout(140);
  now += 300;
  await press(sendNow("5"));
  await release(sendNow("5"));
  expect(sentRuns()).toEqual(["3", "4"]);
});

it("tells that Send all failed, also after the sheet closed", async () => {
  const answer = replyLater(mocks.sendAll);
  await tap(sendAllButton()!);
  await closeSheet();
  await answer(failure(new Error("No.")));
  expect(mocks.alert).toHaveBeenCalledTimes(1);
  await openSheet();
  expect(sendAllButton()!.disabled).toBe(false);
});

it("hides Send all and the switch for an old server", async () => {
  await closeSheet();
  mocks.serverCapabilities = {};
  await openSheet();
  expect(sendAllButton()).toBeNull();
  expect(toggle()).toBeNull();
  expect(row("1")).toBeDefined();
});

it.each([
  ["no connection", () => registry.set(connected, false), "Not connected to Desk", true],
  ["no right", () => (mocks.canOperate = false), "This connection cannot change threads.", true],
  [
    "an open edit",
    () => (mocks.editing = { runId: "3" }),
    "Save or cancel the edit before you send all.",
    false,
  ],
])("turns the actions off and gives the reason: %s", async (_, change, reason, switchOff) => {
  await closeSheet();
  change();
  await openSheet();
  expect(host.textContent).toContain(reason);
  expect(sendAllButton()!.disabled).toBe(true);
  expect(toggle().disabled).toBe(switchOff);
});

it("puts Send all into the list for large text", async () => {
  expect(sendAllButton()!.closest("header")).not.toBeNull();
  await closeSheet();
  mocks.fontScale = 2;
  await openSheet();
  expect(sendAllButton()!.closest("section")).not.toBeNull();
  expect(host.querySelectorAll('[aria-label="Send all"]')).toHaveLength(1);
});

it("shows the switch on without a value, and saves only this field", async () => {
  expect(isOn()).toBe(true);
  const answer = replyLater(mocks.updateMetadata);
  await tap(toggle());
  expect(isOn()).toBe(false);
  expect(toggle().disabled).toBe(true);
  expect(mocks.updateMetadata.mock.calls[0]![0].input).toEqual({
    threadId: "thread",
    directDelivery: false,
  });
  await answer({ _tag: "Success", value: { sequence: 7 } });
  // The thread still has the old value here, and the switch must not jump back.
  expect(isOn()).toBe(false);
  // Another device turned it on again before this device saw its own change.
  await act(async () => {
    registry.set(thread, threadWith(true));
    registry.set(sequence, 8);
  });
  expect(isOn()).toBe(true);
});

it("puts the switch back and tells why when the save fails", async () => {
  mocks.updateMetadata.mockResolvedValue(failure(new Error("No.")));
  await tap(toggle());
  expect(isOn()).toBe(true);
  expect(mocks.alert).toHaveBeenCalledTimes(1);
});

it("follows a change of the switch on another device", async () => {
  await act(async () => registry.set(thread, threadWith(false)));
  expect(isOn()).toBe(false);
});

it.each([
  [{ agentKnown: true, takesNextTurnOnly: false }, "They go into the running turn. Off:"],
  [{ agentKnown: true, takesNextTurnOnly: true }, "This agent takes them in the next turn."],
  [{ agentKnown: false, takesNextTurnOnly: false }, "if the agent can take them. Off:"],
])("tells what the agent takes: %o", async (agent, text) => {
  await show({ ...queueOf(["1"]), ...agent });
  expect(host.textContent).toContain(text);
});

it.each([
  ["a person", { createdBy: "user" }, "You"],
  ["the server", { createdBy: "system", creationSource: "server" }, "Deva Code"],
  [
    "an event",
    {
      createdBy: "agent",
      creationSource: "server",
      envelope: { origin: "system_event", eventType: "wait.resolved" },
    },
    "Deva Code",
  ],
  [
    "a known thread",
    { createdBy: "agent", creationSource: "mcp", senderThreadId: "known" },
    "Sample build",
  ],
  ["an unknown thread", { createdBy: "agent", creationSource: "mcp" }, "Agent"],
])("names %s on a row, also with an old server", async (_, message, sender) => {
  mocks.serverCapabilities = {};
  await show(queueOf(["1"], message));
  const texts = [...host.querySelectorAll("article span")].map((item) => item.textContent);
  expect(texts[0]).toBe(sender);
});

it("shows a waiting answer of a card without its ID", async () => {
  const text = "Answers to open questions:\n[needs-you:1 r1] Color\n- Answer: Blue";
  await show(queueOf(["1"], { id: "coord:needs-you:needs-you:1", creationSource: "server", text }));
  expect(host.querySelector("article")!.textContent).toContain("questions:\nColor\n- Answer: Blue");
});
