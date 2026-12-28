import { setMergeGuardClockForTesting } from "@deva/client-runtime/state/merge-approval-card";
import type { ThreadQueueWorkflowState } from "@deva/client-runtime/state/thread-workflows";
import { EnvironmentId, ThreadId } from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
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
};
type MenuItem = { id: string; title: string; attributes?: { disabled?: boolean } };

const mocks = vi.hoisted(() => ({
  promote: vi.fn(),
  cancel: vi.fn(),
  reorder: vi.fn(),
  resume: vi.fn(),
  goBack: vi.fn(),
  firstDrawn: 0,
}));
const DRAWN_ROWS = 12;

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom cannot load native views, navigation or the device connection. The sheet, its rows and the tap guard are real. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: ({ children }: NativeProps) => <div>{children}</div>,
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
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: NativeProps) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string }) => <button type="button">{props.label}</button>,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: NativeProps) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({
  SheetHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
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
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null }) }));
vi.mock("../../state/server", () => ({ environmentServerConfigsAtom: {}, serverEnvironment: {} }));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/queued-run-edit", () => ({
  beginQueuedRunEdit: vi.fn(),
  useQueuedRunEdit: () => null,
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: (command: unknown) => command }));
vi.mock("../../state/threads", () => ({
  environmentThreadDetails: {
    queueWorkflowAtom: () => workflow,
    pendingRequestsAtom: () => noRequests,
  },
  threadEnvironment: {
    promoteQueuedRun: mocks.promote,
    cancelQueuedRun: mocks.cancel,
    reorderQueuedRun: mocks.reorder,
    resumeThreadQueue: mocks.resume,
  },
}));
/* oxlint-enable deva/no-mock-soup-in-tests */
import { ThreadQueueSheet } from "./ThreadQueueControl";

const workflow = Atom.make<ThreadQueueWorkflowState | null>(null).pipe(Atom.keepAlive);
const noRequests = Atom.make(null);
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
    queuedRuns: ids.map((id) => ({
      run: { id },
      text: `Message ${id}`,
      attachments: [],
      messageId: `m${id}`,
      stopBlocksPromotion: false,
      startsOwnTurn: false,
      message: { role: "user", text: `Message ${id}`, ...message },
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

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  now = 10_000;
  restoreClock = setMergeGuardClockForTesting(() => now);
  mocks.firstDrawn = 0;
  for (const mock of [mocks.promote, mocks.cancel, mocks.reorder])
    mock.mockReset().mockResolvedValue({ _tag: "Success" });
  registry = AtomRegistry.make();
  registry.set(workflow, queueOf(range(1, 500)));
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      <RegistryContext value={registry}>
        <ThreadQueueSheet route={{ params: target } as never} />
      </RegistryContext>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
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
