import {
  CoordinatorNeedsYouId,
  EnvironmentId,
  ThreadId,
  type AssetResource,
  type AwayDigest,
  type CoordinatorNeedsYouItem,
  type CoordinatorVisualArtifact,
} from "@deva/contracts";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };
type WebViewProps = {
  source: { uri: string };
  nestedScrollEnabled: boolean;
  onHttpError: () => void;
  onMessage: (event: object) => void;
  onOpenWindow: (event: object) => void;
  onShouldStartLoadWithRequest: (request: object) => boolean;
};
const harness = vi.hoisted(() => ({
  webView: null as unknown,
  image: null as unknown,
  viewer: vi.fn(),
  requests: vi.fn(),
  refresh: vi.fn(),
  openWebLink: vi.fn(),
}));
const webView = () => harness.webView as WebViewProps;
const image = () =>
  harness.image as {
    source: { uri: string };
    contentFit: string;
    onLoad: () => void;
    onError: () => void;
  };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views, the app shell and the device connection. The card, the web view wrapper and the navigation hooks are real. */
vi.mock("react-native", async () => {
  const { useEffect } = await import("react");
  const View = (
    props: Children & { onLayout?: (event: object) => void; style?: { width?: number } },
  ) => {
    useEffect(() => props.onLayout?.({ nativeEvent: { layout: { width: 320 } } }), []);
    return <div data-width={props.style?.width}>{props.children}</div>;
  };
  return {
    Platform: { OS: "android" },
    AppState: { currentState: "active" },
    Keyboard: { dismiss: () => {} },
    View,
    ScrollView: View,
    Pressable: (props: Children & { accessibilityLabel?: string; onPress: () => void }) => (
      <button type="button" aria-label={props.accessibilityLabel} onClick={props.onPress}>
        {props.children}
      </button>
    ),
  };
});
vi.mock("react-native-webview", () => ({
  WebView: (props: WebViewProps) => {
    harness.webView = props;
    return <iframe title="mock" sandbox="" />;
  },
}));
vi.mock("expo-image", () => ({
  Image: (props: object) => {
    harness.image = props;
    return <img alt="" />;
  },
}));
vi.mock("expo-notifications", () => ({}));
// The same rule as the library: a hook throws where neither a screen nor a container provides it.
vi.mock("@react-navigation/native", async () => {
  const { createContext, use } = await import("react");
  const NavigationContext = createContext<object | undefined>(undefined);
  const NavigationContainerRefContext = createContext<object | undefined>(undefined);
  return {
    NavigationContext,
    NavigationContainerRefContext,
    NavigationRouteContext: createContext(undefined),
    StackActions: {},
    createNavigationContainerRef: () => ({ isFocused: () => true, addListener: () => () => {} }),
    useNavigation: () => {
      const screen = use(NavigationContext);
      const navigation = screen ?? use(NavigationContainerRefContext);
      if (!navigation) throw new Error("Couldn't find a navigation object.");
      return navigation;
    },
  };
});
vi.mock("../../components/ui/FilePreviewModal", async () => {
  const { usePreviewPresentation } = await import("../../lib/previewPresentation");
  return {
    FilePreviewModal: (props: { source: object | null; onRequestClose: () => void }) => {
      usePreviewPresentation(props.source && "open", props.onRequestClose);
      if (props.source) harness.viewer(props.source);
      return null;
    },
  };
});
vi.mock("../../components/ui/NativePresentation", () => ({
  PresentationSource: ({ children }: Children) => children,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <i>loading</i>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children & { className?: string }) => (
    <span className={props.className}>{props.children}</span>
  ),
  AppTextInput: () => <input />,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string }) => <button type="button">{props.label}</button>,
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: vi.fn() }));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: (props: Children & { onClose: () => void }) => (
    <div>
      <button type="button" aria-label="Close sheet" onClick={props.onClose} />
      {props.children}
    </div>
  ),
}));
vi.mock("../../components/ui/SheetScrollView", () => ({
  SheetScrollView: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeId: "default", themeAppearance: "light" }),
}));
vi.mock("../../lib/htmlRenderTheme", () => {
  const theme = { appearance: "light", variables: {} };
  return { mobileHtmlRenderTheme: () => theme };
});
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenWebLink: harness.openWebLink }));
vi.mock("../../lib/pullRequestNavigation", () => ({}));
vi.mock("../../state/entities", () => ({ useProjects: () => [], useThreadShell: () => null }));
vi.mock("../../state/server", () => ({}));
vi.mock("../../state/issueTrackers", () => ({ issueTrackerEnvironment: {} }));
vi.mock("../../state/pull-requests", () => ({ composerPullRequests: {} }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../../state/use-thread-pr", () => ({}));
vi.mock("../agent-awareness/androidNotifications", () => ({}));
vi.mock("../agent-awareness/awayAlerts", () => ({}));
vi.mock("../agent-awareness/remoteRegistration", () => ({}));
vi.mock("../agent-awareness/foregroundNotificationBehavior", () => ({}));
vi.mock("../agent-awareness/notificationPayload", () => ({}));
vi.mock("../agent-awareness/notificationNavigation", () => ({}));
vi.mock("../agent-awareness/notificationPermissions", () => ({}));
vi.mock("../../state/atom-registry", () => ({
  get appAtomRegistry() {
    return registry;
  },
}));
vi.mock("../../state/presentation", () => ({
  get connectedEnvironmentIdsAtom() {
    return noIds;
  },
}));
vi.mock("../../state/awayNotifications", () => ({
  away: { ack: { permissionAtom: () => permission } },
  get selectedDigestAtom() {
    return selectedDigest;
  },
  get pendingDigestsAtom() {
    return pendingDigests;
  },
}));
vi.mock("../../state/coordinatorQueues", () => {
  const command = { run: vi.fn(), permissionAtom: () => permission };
  return {
    coordinatorQueuesEnvironment: {
      globalSnapshotAtom: () => snapshot,
      threadSnapshotAtom: () => snapshot,
      answerNeedsYouBatch: command,
      retrySteer: command,
      dismissNeedsYou: command,
      resolveNeedsYou: command,
    },
  };
});
vi.mock("../../state/assets", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  const useUrl = (environmentId: string, resource: AssetResource | null) => {
    const url = useAtomValue(assetUrl);
    if (!resource) return { _tag: "Loading" };
    harness.requests(environmentId, resource);
    return url === null ? { _tag: "Failure", reason: "failed" } : { _tag: "Success", url };
  };
  return {
    useAssetUrlState: useUrl,
    useImageAssetUrlState: useUrl,
    useRefreshAssetUrl: () => harness.refresh,
  };
});
/* oxlint-enable deva/no-mock-soup-in-tests */

import { AwayNotificationsHost, openAwayCard } from "../agent-awareness/AwayNotificationsHost";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

const registry = AtomRegistry.make();
const permission = Atom.make(true);
const noIds = Atom.make<ReadonlyArray<EnvironmentId>>([]);
const selectedDigest = Atom.make<string | null>(null).pipe(Atom.keepAlive);
const pendingDigests = Atom.make<ReadonlyArray<object>>([]).pipe(Atom.keepAlive);
const assetUrl = Atom.make<string | null>("https://host/first").pipe(Atom.keepAlive);
const snapshot = Atom.make(
  AsyncResult.success<{ needsYou: ReadonlyArray<CoordinatorNeedsYouItem> }>({ needsYou: [] }),
).pipe(Atom.keepAlive);

const environmentId = EnvironmentId.make("env");
const threadId = ThreadId.make("thread");
const picture = {
  kind: "image",
  attachmentId: "picture",
  mimeType: "image/png",
  alt: "Picture A",
  caption: "The new layout",
  width: 100,
  height: 50,
} as const satisfies CoordinatorVisualArtifact;
const mock = {
  kind: "html",
  attachmentId: "mock",
  title: "Layout",
  height: 900,
} as const satisfies CoordinatorVisualArtifact;
const diff = {
  kind: "diff",
  title: "Config",
  beforeLabel: "Today",
  afterLabel: "Proposed",
  diff: "@@ -1 +1 @@\n-old\n+new",
} as const satisfies CoordinatorVisualArtifact;

function setup() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const spy of [harness.viewer, harness.requests, harness.refresh, harness.openWebLink])
    spy.mockReset();
  registry.set(assetUrl, "https://host/first");
  registry.set(selectedDigest, null);
  // The server signs a new URL for each request.
  harness.refresh.mockImplementation(async () => {
    registry.set(assetUrl, "https://host/fresh");
    return "https://host/fresh";
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (element) => (element.getAttribute("aria-label") ?? element.textContent) === label,
    );
  const render = (element: ReactNode) =>
    act(async () =>
      root.render(<RegistryContext.Provider value={registry}>{element}</RegistryContext.Provider>),
    );
  return {
    container,
    button,
    text: () => container.textContent ?? "",
    render,
    press: (label: string) => act(async () => button(label)!.click()),
    [Symbol.dispose]() {
      act(() => button("Close sheet")?.click());
      act(() => root.unmount());
      vi.unstubAllGlobals();
    },
  };
}

const awayItem = (visualArtifact: CoordinatorVisualArtifact, id = "card") =>
  ({
    id: CoordinatorNeedsYouId.make(id),
    threadId,
    title: "Which one?",
    summary: "",
    status: "open",
    options: [],
    questions: [{ id: "q", prompt: "Which one?", options: [{ id: "a", label: "A" }] }],
    visualArtifact,
  }) as unknown as CoordinatorNeedsYouItem;

/** The sheet of a push notification. It opens outside the navigator. */
async function openAwaySheet(
  screen: ReturnType<typeof setup>,
  visualArtifact: CoordinatorVisualArtifact,
) {
  registry.set(snapshot, AsyncResult.success({ needsYou: [awayItem(visualArtifact)] }));
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
}

it("shows a picture at its own size and opens it large in the sheet of a push", async () => {
  using screen = setup();
  await openAwaySheet(screen, picture);
  expect(screen.text()).toContain("The new layout");
  expect(harness.requests).toHaveBeenCalledWith(
    environmentId,
    expect.objectContaining({ _tag: "attachment", attachmentId: "picture" }),
  );
  expect(screen.container.querySelector("[data-width]")?.getAttribute("data-width")).toBe("100");
  await screen.press("Open Picture A");
  expect(harness.viewer).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "image",
      name: "Picture A",
      environmentId,
      resource: expect.objectContaining({ attachmentId: "picture" }),
    }),
  );
});

it("loads a failed picture again from a fresh URL", async () => {
  using screen = setup();
  await screen.render(
    <VisualArtifactPreview environmentId={environmentId} threadId={threadId} artifact={picture} />,
  );
  await act(async () => image().onError());
  expect(screen.text()).toContain("Could not load the picture.");
  expect(screen.button("Open Picture A")).toBeUndefined();
  await screen.press("Retry");
  expect(image().source.uri).toBe("https://host/fresh");
  expect(screen.button("Open Picture A")).toBeDefined();
});

it("keeps a mock locked in the sheet of a push, and its links leave the card", async () => {
  using screen = setup();
  await openAwaySheet(screen, mock);
  expect(webView().source.uri).toContain("https://host/first");
  const start = webView().onShouldStartLoadWithRequest;
  expect(start({ isTopFrame: true, url: "https://elsewhere.test/" })).toBe(false);
  await act(async () =>
    webView().onMessage({
      nativeEvent: { data: JSON.stringify({ type: "t3-html-render-overflow", x: false, y: true }) },
    }),
  );
  expect(webView().nestedScrollEnabled).toBe(false);
  webView().onOpenWindow({ nativeEvent: { targetUrl: "https://example.test/" } });
  expect(harness.openWebLink).toHaveBeenCalledWith("https://example.test/", "pull-request");
  // The full page would open behind the sheet.
  expect(screen.button("Open Layout")).toBeUndefined();
});

it("loads a failed mock again from a fresh URL", async () => {
  using screen = setup();
  registry.set(assetUrl, null);
  await openAwaySheet(screen, mock);
  expect(screen.text()).toContain("Could not load the page.");
  await screen.press("Retry");
  expect(webView().source.uri).toContain("https://host/fresh");
  expect(screen.text()).not.toContain("Could not load the page.");
});

it("shows a diff with the labels of both sides", async () => {
  using screen = setup();
  await openAwaySheet(screen, diff);
  for (const text of ["Config", "Today → Proposed", "-old", "+new"])
    expect(screen.text()).toContain(text);
  expect(screen.button("Show full diff")).toBeUndefined();
  expect(harness.requests).not.toHaveBeenCalled();
});

it("mounts a bounded number of rows for the largest diff", async () => {
  using screen = setup();
  const rows = () => screen.container.querySelectorAll(".font-mono").length;
  await screen.render(
    <VisualArtifactPreview
      environmentId={environmentId}
      threadId={threadId}
      artifact={{ kind: "diff", diff: "+\n".repeat(32_768) }}
    />,
  );
  expect(rows()).toBe(12);
  await screen.press("Show full diff");
  expect(rows()).toBe(150);
  await screen.press("Later lines");
  expect(rows()).toBe(150);
  expect(screen.text()).toContain("Lines 151 to 300 of 32768");
  await screen.press("Show less");
  expect(rows()).toBe(12);
});

it("loads nothing in the digest sheet until the user asks for it", async () => {
  using screen = setup();
  registry.set(pendingDigests, [
    {
      key: "digest",
      environmentId,
      digest: {
        digestId: "digest",
        windowStart: "2026-12-22T00:00:00.000Z",
        windowEnd: "2026-12-22T01:00:00.000Z",
        counts: {},
        truncated: { needsYou: 0, decisions: 0, readyForReview: 0, blockedOrFailed: 0 },
        groups: [
          {
            key: "group",
            name: "Group",
            needsYou: [awayItem(picture, "one"), awayItem(mock, "two")],
            decisions: [],
            readyForReview: [],
            blockedOrFailed: [],
          },
        ],
      } as unknown as AwayDigest,
    },
  ]);
  registry.set(
    snapshot,
    AsyncResult.success({ needsYou: [awayItem(picture, "one"), awayItem(mock, "two")] }),
  );
  registry.set(selectedDigest, "digest");
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(harness.requests).not.toHaveBeenCalled();
  expect(screen.container.querySelector("iframe")).toBeNull();
  await screen.press("Show Layout");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
  expect(screen.button("Show picture")).toBeDefined();
});
