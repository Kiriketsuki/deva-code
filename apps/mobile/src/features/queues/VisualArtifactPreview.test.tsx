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
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { flushRootNavigationQueue } from "../../lib/rootNavigation";
import { NavigationContext } from "@react-navigation/native";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };
type WebViewProps = Record<string, unknown> & {
  source: { html: string; baseUrl: string };
  onError: (event: object) => void;
  onLoadStart: (event: { nativeEvent: { url: string } }) => void;
  onShouldStartLoadWithRequest: (request: object) => boolean;
};
const harness = vi.hoisted(() => ({
  webView: null as unknown,
  image: null as unknown,
  send: vi.fn(),
  resolve: vi.fn(),
  openLink: vi.fn(),
  ready: false,
  routes: [] as { name: string; params: object }[],
  workspace: false,
  viewer: vi.fn(),
  requests: vi.fn(),
  refresh: vi.fn(),
  fetch: vi.fn(),
  download: vi.fn(),
  disposeFile: vi.fn(),
}));
const webView = () => harness.webView as WebViewProps;
const image = () =>
  harness.image as {
    source: { uri: string };
    contentFit: string;
    onLoad: (event: { source: { width: number; height: number } }) => void;
    onError: () => void;
  };

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views, the app shell and the device connection. The card, the web view wrapper and the navigation hooks are real. */
vi.mock("react-native", async () => {
  const { useEffect } = await import("react");
  const View = (
    props: Children & {
      onLayout?: (event: object) => void;
      accessible?: boolean;
      pointerEvents?: string;
      accessibilityLabel?: string;
      importantForAccessibility?: string;
      style?: { width?: number; height?: number; minHeight?: number };
    },
  ) => {
    useEffect(() => props.onLayout?.({ nativeEvent: { layout: { width: 320, height: 640 } } }), []);
    return (
      <div
        data-width={props.style?.width}
        data-height={props.style?.height}
        data-min-height={props.style?.minHeight}
        data-accessible={props.accessible}
        data-touches={props.pointerEvents}
        data-readers={props.importantForAccessibility}
        aria-label={props.accessibilityLabel}
      >
        {props.children}
      </div>
    );
  };
  return {
    AccessibilityInfo: { announceForAccessibilityWithOptions: () => {} },
    Platform: { OS: "android" },
    Modal: View,
    useWindowDimensions: () => ({ width: 360 }),
    AppState: { currentState: "active" },
    Keyboard: { dismiss: () => {} },
    View,
    ScrollView: View,
    Pressable: (
      props: Children & {
        accessibilityLabel?: string;
        accessibilityState?: { checked?: boolean; expanded?: boolean };
        onPress: () => void;
      },
    ) => (
      <button
        type="button"
        aria-label={props.accessibilityLabel}
        aria-checked={props.accessibilityState?.checked}
        aria-expanded={props.accessibilityState?.expanded}
        onClick={props.onPress}
      >
        {props.children}
      </button>
    ),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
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
vi.mock("expo/fetch", () => ({ fetch: harness.fetch }));
vi.mock("../../lib/attachmentDownload", () => ({
  downloadAttachmentForPreview: harness.download,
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
    StackActions: {
      push: (name: string, params: object) => ({ type: "PUSH", payload: { name, params } }),
    },
    createNavigationContainerRef: () => ({
      isFocused: () => true,
      addListener: () => () => {},
      isReady: () => harness.ready,
      dispatch: (action: { payload: { name: string; params: object } }) => {
        if (harness.ready) harness.routes.push(action.payload);
      },
    }),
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
    FilePreviewModal: (props: { source: object; onRequestClose: () => void }) => {
      usePreviewPresentation("open", props.onRequestClose);
      harness.viewer(props.source);
      return <button type="button" aria-label="Close picture" onClick={props.onRequestClose} />;
    },
  };
});
vi.mock("../../components/ui/NativePresentation", () => ({
  PresentationSource: ({ children }: Children) => children,
}));
vi.mock("../../native/SelectableMarkdownText", () => import("../threads/agentText.test-support"));
vi.mock(
  "../files/FileMarkdownPreview",
  async () => (await import("../threads/agentText.test-support")).settings,
);
vi.mock(
  "../settings/appearance/AppearancePreferencesProvider",
  async () => (await import("../threads/agentText.test-support")).settings,
);
vi.mock("../../native/useOpenPullRequest", () => ({
  useNavigateToPullRequest: () => harness.openLink,
}));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: () =>
    harness.workspace ? { worktreePath: "app", projectId: "project" } : null,
  useProject: () => null,
}));
vi.mock("../../state/threadConstitution", () => ({
  threadConstitutionEnvironment: { cachedAtom: () => Atom.make(null) },
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <i>loading</i>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: (props: Children & { className?: string; numberOfLines?: number }) => (
    <span data-lines={props.numberOfLines} className={props.className}>
      {props.children}
    </span>
  ),
  AppTextInput: (props: { value: string; onChangeText: (text: string) => void }) => (
    <input value={props.value} onInput={(event) => props.onChangeText(event.currentTarget.value)} />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean }) => (
    <button type="button" disabled={props.disabled}>
      {props.label}
    </button>
  ),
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
  SheetScrollView: ({
    children,
    onScrollBeginDrag,
  }: Children & { onScrollBeginDrag?: () => void }) => (
    <div data-sheet onScroll={onScrollBeginDrag}>
      {children}
    </div>
  ),
}));
vi.mock("../threads/HtmlRenderWebView", () => {
  const theme = { appearance: "dark", variables: { "--background": "#123456" } };
  return { useHtmlRenderTheme: () => theme };
});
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
    queueConnectedAtom: () => permission,
    queueConnectedSinceAtom: () => Atom.make(0),
    coordinatorQueuesEnvironment: {
      currentSessionAtom: () => session,
      followThreadQueue: command,
      globalSnapshotAtom: () => snapshot,
      threadSnapshotAtom: () => snapshot,
      answerNeedsYouBatch: { ...command, run: harness.send },
      retrySteer: command,
      dismissNeedsYou: command,
      resolveNeedsYou: { ...command, run: harness.resolve },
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
    refreshAssetUrl: () => harness.refresh(),
  };
});
/* oxlint-enable deva/no-mock-soup-in-tests */

import { AwayNotificationsHost, openAwayCard } from "../agent-awareness/AwayNotificationsHost";
import { ThreadQuestionsCard } from "../threads/ThreadQuestionsCard";
import { STATIC_HTML_MAX_BYTES, staticHtmlLoadFilter } from "./StaticHtmlPreview";
import { VisualArtifactPreview } from "./VisualArtifactPreview";

const registry = AtomRegistry.make();
const permission = Atom.make(true);
const session = Atom.make<Pick<WeakSet<object>, "has"> | null>({ has: () => true }).pipe(
  Atom.keepAlive,
);
const noIds = Atom.make<ReadonlyArray<EnvironmentId>>([]);
const selectedDigest = Atom.make<string | null>(null).pipe(Atom.keepAlive);
const pendingDigests = Atom.make<ReadonlyArray<object>>([]).pipe(Atom.keepAlive);
const assetUrl = Atom.make<string | null>("https://host/first").pipe(Atom.keepAlive);
const snapshot = Atom.make<
  AsyncResult.AsyncResult<{ needsYou: ReadonlyArray<CoordinatorNeedsYouItem> }>
>(AsyncResult.success<{ needsYou: ReadonlyArray<CoordinatorNeedsYouItem> }>({ needsYou: [] })).pipe(
  Atom.keepAlive,
);

const PAGE =
  '<!doctype html><head><style id="t3-theme">:root{--background:#fff}</style></head><p>Row</p>';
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
  harness.ready = false;
  harness.workspace = false;
  harness.routes = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const spy of [
    harness.send,
    harness.resolve,
    harness.openLink,
    harness.viewer,
    harness.requests,
    harness.refresh,
    harness.fetch,
    harness.download,
    harness.disposeFile,
  ])
    spy.mockReset();
  harness.fetch.mockImplementation(async () => new Response(PAGE));
  harness.download.mockImplementation(async () => ({
    uri: "file:///cache/picture.png",
    dispose: harness.disposeFile,
  }));
  registry.set(assetUrl, "https://host/first");
  registry.set(selectedDigest, null);
  registry.set(session, { has: () => true });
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

/** The sheet of a push notification. It opens outside the navigator, with its visual folded. */
async function openAwaySheet(
  screen: ReturnType<typeof setup>,
  visualArtifact: CoordinatorVisualArtifact,
  show: string | null,
) {
  registry.set(snapshot, AsyncResult.success({ needsYou: [awayItem(visualArtifact)] }));
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  if (show) await screen.press(show);
}

/** A screen of the navigator that another screen can cover. */
function createScreen() {
  const listeners = new Set<() => void>();
  let focused = true;
  const navigate = vi.fn();
  const navigation = {
    navigate,
    isFocused: () => focused,
    addListener: (_event: string, listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    navigate,
    navigation: navigation as unknown as ComponentProps<typeof NavigationContext>["value"],
    setFocused: (next: boolean) =>
      act(async () => {
        focused = next;
        for (const listener of listeners) listener();
      }),
  };
}

const card = (artifact: CoordinatorVisualArtifact) => (
  <VisualArtifactPreview environmentId={environmentId} threadId={threadId} artifact={artifact} />
);

it("shows a picture at its own size and opens it large from a local file", async () => {
  using screen = setup();
  await openAwaySheet(screen, picture, "Show Picture A");
  expect(screen.text()).toContain("The new layout");
  expect(harness.requests).toHaveBeenCalledWith(
    environmentId,
    expect.objectContaining({ _tag: "attachment", attachmentId: "picture" }),
  );
  expect(screen.container.querySelector("[data-width]")?.getAttribute("data-width")).toBe("100");
  await screen.press("Open Picture A");
  // The Android viewer keeps each URI after it closes, so the signed URL must not reach it.
  expect(harness.viewer).toHaveBeenLastCalledWith(
    expect.objectContaining({ uri: "file:///cache/picture.png", name: "Picture A" }),
  );
  expect(JSON.stringify(harness.viewer.mock.calls)).not.toContain("https://host");
  expect(harness.disposeFile).not.toHaveBeenCalled();
  await screen.press("Close picture");
  expect(harness.disposeFile).toHaveBeenCalledTimes(1);
});

it("deletes a picture that arrives after the card is gone", async () => {
  using screen = setup();
  let finish = (_file: object) => {};
  harness.download.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await screen.render(card(picture));
  await screen.press("Open Picture A");
  await screen.render(null);
  await act(async () => finish({ uri: "file:///late", dispose: harness.disposeFile }));
  expect(harness.disposeFile).toHaveBeenCalledTimes(1);
});

it.each([
  ["an empty text", { alt: "", caption: "The new layout" }, "The new layout"],
  ["a long text", { alt: "A".repeat(5_000) }, "A".repeat(5_000)],
])("asks for a picture with %s and keeps the full name", async (_name, text, label) => {
  using screen = setup();
  await screen.render(
    <NavigationContext value={createScreen().navigation}>
      {card({ kind: "image", attachmentId: "p", mimeType: "image/png", ...text })}
    </NavigationContext>,
  );
  const resource = harness.requests.mock.calls[0]![1] as Extract<
    AssetResource,
    { _tag: "attachment" }
  >;
  expect(resource.fileName).toBeUndefined();
  await screen.press(`Open ${label}`);
  expect(harness.viewer.mock.lastCall![0].name.length).toBeLessThanOrEqual(80);
});

it("uses the box of an unknown size for a collapsed one", async () => {
  using screen = setup();
  await screen.render(card({ ...picture, width: 100_000, height: 1 }));
  expect(screen.container.querySelector('[data-height="200"]')).not.toBeNull();
  expect(image().contentFit).toBe("scale-down");
});

it("loads a failed picture again from a fresh URL", async () => {
  using screen = setup();
  await screen.render(card(picture));
  await act(async () => image().onError());
  expect(screen.text()).toContain("Could not load the picture.");
  expect(screen.button("Open Picture A")).toBeUndefined();
  await screen.press("Retry");
  expect(image().source.uri).toBe("https://host/fresh");
  expect(screen.button("Open Picture A")).toBeDefined();
});

const expectLocked = () => {
  const props = webView();
  expect(props).toMatchObject({
    javaScriptEnabled: false,
    javaScriptCanOpenWindowsAutomatically: false,
    setSupportMultipleWindows: false,
    domStorageEnabled: false,
    thirdPartyCookiesEnabled: false,
    allowFileAccess: false,
    allowFileAccessFromFileURLs: false,
    allowUniversalAccessFromFileURLs: false,
    originWhitelist: ["*"],
    onError: expect.any(Function),
  });
  for (const name of ["onMessage", "injectedJavaScript", "injectedJavaScriptBeforeContentLoaded"])
    expect(props).not.toHaveProperty(name);
  // The page never learns its signed URL, and the library cannot log it.
  expect(JSON.stringify(props)).not.toContain("https://host");
  expect(props.source.baseUrl).toBe("about:blank");
  expect(props.source.html).toContain("default-src 'none'");
};

it("shows a mock without scripts and offers no live page in a sheet", async () => {
  using screen = setup();
  await openAwaySheet(screen, mock, "Show Layout");
  expectLocked();
  expect(webView().source.html).toContain("--background:#123456");
  expect(webView().scrollEnabled).toBe(false);
  // One element for a screen reader: the named picture is outside the part that is hidden.
  const hidden = screen.container.querySelector("iframe")!.closest("[data-readers]")!;
  expect(hidden.getAttribute("data-readers")).toBe("no-hide-descendants");
  const named = hidden.closest("[aria-label]")!;
  expect(named).not.toBe(hidden);
  expect(named.getAttribute("aria-label")).toBe("Layout");
  expect(named.getAttribute("data-accessible")).toBe("true");
  // No tap, drag or file picker reaches the page.
  expect(named.getAttribute("data-touches")).toBe("none");
  expect(screen.text()).toContain("Static preview. Scripts, links and remote files are off.");
  expect(screen.button("Open Layout")).toBeUndefined();
});

it.each([
  "<p>Row</p>",
  `</head></html><!-- --><head><meta http-equiv="Content-Security-Policy" content="default-src *"><p>Row</p>`,
  `--></style></title><base href="https://named.test/"><p>Row</p>`,
  `<META http-equiv=refresh content="0;url=https://named.test/"><p>Row</p>`,
  `<meta name="viewport" content="width=device-width"><link/rel=preconnect href="https://named.test"><LINK rel="dns-prefetch" href="//named.test"><p>Row</p>`,
  `</html><html><body><input autofocus><input type="file"><p>Row</p>`,
  `<iframe srcdoc="<p>Nested</p>"></iframe><IFRAME src="https://named.test"></IFRAME><p>Row</p>`,
  `<object data="https://named.test"></object><embed src="https://named.test"><p>Row</p>`,
  `<frame src="https://named.test"><portal src="https://named.test"></portal><p>Row</p>`,
  `<noscript><link rel="stylesheet" href="https://named.test/a.css"></noscript><p>Row</p>`,
])("puts its own policy before the content of the mock %s", async (html) => {
  using screen = setup();
  harness.fetch.mockImplementation(async () => new Response(html));
  await screen.render(card(mock));
  const page = new DOMParser().parseFromString(webView().source.html, "text/html");
  const [charset, policy] = page.head.children;
  expect(charset?.getAttribute("charset")).toBe("utf-8");
  expect(policy?.getAttribute("http-equiv")).toBe("Content-Security-Policy");
  expect(policy?.getAttribute("content")?.split("; ").sort()).toEqual([
    "base-uri 'none'",
    "default-src 'none'",
    "font-src data:",
    "form-action 'none'",
    "img-src data:",
    "style-src 'unsafe-inline'",
  ]);
  // A policy does not cover connection hints or a refresh, so no such tag of the mock may stay.
  expect(page.querySelectorAll("link, base, meta[http-equiv]")).toHaveLength(1);
  expect(page.querySelector("iframe, frame, object, embed, portal")).toBeNull();
  // The root of the app keeps focus off every control, and the mock cannot take that away.
  expect(page.documentElement.hasAttribute("inert")).toBe(true);
  // The content keeps its place in the body, so the layout rules of the mock still apply.
  expect(page.querySelector("p")?.parentElement).toBe(page.body);
});

it("opens the live page of a mock from a screen only after a tap", async () => {
  using screen = setup();
  const thread = createScreen();
  await screen.render(
    <NavigationContext value={thread.navigation}>{card(mock)}</NavigationContext>,
  );
  expectLocked();
  expect(thread.navigate).not.toHaveBeenCalled();
  await screen.press("Open Layout");
  expect(thread.navigate).toHaveBeenCalledExactlyOnceWith(
    "ThreadAttachment",
    expect.objectContaining({ environmentId, threadId, attachmentId: "mock", htmlRender: "1" }),
  );
});

it.each([
  "https://elsewhere.test/",
  "http://10.0.2.2/",
  "intent://scan/#Intent;scheme=zxing;end",
  "tel:123",
  "mailto:a@example.test",
  "file:///data/secret",
  "about:blank",
])("refuses the navigation of a mock to %s", async (url) => {
  using screen = setup();
  await screen.render(card(mock));
  expect(webView().onShouldStartLoadWithRequest({ isTopFrame: true, url })).toBe(false);
  expect(webView().onShouldStartLoadWithRequest({ isTopFrame: false, url })).toBe(false);
});

it("allows only the first document of the main frame, and only on iOS", () => {
  const first = { url: "about:blank", isTopFrame: true, navigationType: "other" };
  const ios = staticHtmlLoadFilter("ios");
  expect([ios(first), ios(first)]).toEqual([true, false]);
  expect(staticHtmlLoadFilter("ios")({ ...first, isTopFrame: false })).toBe(false);
  expect(staticHtmlLoadFilter("ios")({ ...first, navigationType: "click" })).toBe(false);
  expect(staticHtmlLoadFilter("ios")({ ...first, url: "https://named.test/" })).toBe(false);
  expect(staticHtmlLoadFilter("android")(first)).toBe(false);
});

it.each([
  ["its header", () => new Response("", { headers: { "content-length": "3000000" } })],
  ["its content", () => new Response("x".repeat(STATIC_HTML_MAX_BYTES + 1))],
])("does not decode a page that is too large by %s", async (_name, response) => {
  using screen = setup();
  harness.fetch.mockResolvedValue(response());
  await screen.render(
    <NavigationContext value={createScreen().navigation}>{card(mock)}</NavigationContext>,
  );
  await vi.waitFor(() => expect(screen.text()).toContain("too large for the preview. Use Open"));
  expect(screen.container.querySelector("iframe")).toBeNull();
  expect(screen.button("Retry")).toBeUndefined();
  expect(screen.button("Open Layout")).toBeDefined();
});

it("cancels a large picture that still loads when its screen is covered", async () => {
  using screen = setup();
  const thread = createScreen();
  let finish = (_file: object) => {};
  harness.download.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await screen.render(
    <NavigationContext value={thread.navigation}>{card(picture)}</NavigationContext>,
  );
  await screen.press("Open Picture A");
  await thread.setFocused(false);
  expect(harness.download.mock.calls[0]![0].signal.aborted).toBe(true);
  await act(async () => finish({ uri: "file:///late", dispose: harness.disposeFile }));
  await thread.setFocused(true);
  expect(harness.viewer).not.toHaveBeenCalled();
  expect(harness.disposeFile).toHaveBeenCalledTimes(1);
});

it("closes a mock that navigates before the filter can answer", async () => {
  using screen = setup();
  await screen.render(card(mock));
  await act(async () => webView().onLoadStart({ nativeEvent: { url: "about:blank" } }));
  expect(screen.container.querySelector("iframe")).not.toBeNull();
  await act(async () => webView().onLoadStart({ nativeEvent: { url: "https://elsewhere.test/" } }));
  expect(screen.container.querySelector("iframe")).toBeNull();
});

it("loads a failed mock again from a fresh URL and logs nothing", async () => {
  using screen = setup();
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  using error = vi.spyOn(console, "error").mockImplementation(() => {});
  harness.fetch.mockRejectedValueOnce(new Error("Failed: https://host/first"));
  await openAwaySheet(screen, mock, "Show Layout");
  expect(screen.text()).toContain("Could not load the page.");
  await screen.press("Retry");
  expect(harness.fetch).toHaveBeenLastCalledWith("https://host/fresh", expect.anything());
  expect(screen.container.querySelector("iframe")).not.toBeNull();
  expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain("https://host");
});

it.each([picture, mock])("stops the $kind of a covered screen", async (artifact) => {
  using screen = setup();
  const thread = createScreen();
  await thread.setFocused(false);
  const element = <NavigationContext value={thread.navigation}>{card(artifact)}</NavigationContext>;
  const live = () => screen.container.querySelectorAll("img, iframe").length;
  await screen.render(element);
  expect(harness.requests).not.toHaveBeenCalled();
  await thread.setFocused(true);
  expect(live()).toBe(1);
  await thread.setFocused(false);
  expect(live()).toBe(0);
});

it("runs one mock when a push opens its sheet over the thread of the card", async () => {
  using screen = setup();
  const thread = createScreen();
  registry.set(snapshot, AsyncResult.success({ needsYou: [awayItem(mock)] }));
  await screen.render(
    <>
      <NavigationContext value={thread.navigation}>
        <section>{card(mock)}</section>
      </NavigationContext>
      <AwayNotificationsHost navigate={() => {}} />
    </>,
  );
  expect(screen.container.querySelectorAll("section iframe")).toHaveLength(1);
  await act(async () => openAwayCard({ environmentId, threadId, needsYouId: "card" }));
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
  await screen.press("Show Layout");
  expect(screen.container.querySelectorAll("section iframe")).toHaveLength(0);
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
});

it("shows a diff with the labels of both sides", async () => {
  using screen = setup();
  await openAwaySheet(screen, diff, "Show Config");
  for (const text of ["Config", "Today → Proposed", "-old", "+new"])
    expect(screen.text()).toContain(text);
  expect(screen.button("Show full diff")).toBeUndefined();
  expect(harness.requests).not.toHaveBeenCalled();
});

it("mounts a bounded number of rows for the largest diff", async () => {
  using screen = setup();
  const rows = () => screen.container.querySelectorAll(".font-mono").length;
  await screen.render(card({ kind: "diff", diff: "+\n".repeat(32_768) }));
  expect(rows()).toBe(12);
  await screen.press("Show full diff");
  expect(rows()).toBe(150);
  await screen.press("Later lines");
  expect(rows()).toBe(150);
  expect(screen.text()).toContain("Lines 151 to 300 of 32768");
  await screen.press("Show less");
  expect(rows()).toBe(12);
});

it("folds one very long line and never mounts all of it", async () => {
  using screen = setup();
  await screen.render(card({ kind: "diff", diff: `+${"x".repeat(65_535)}` }));
  expect(screen.text().length).toBeLessThan(1_000);
  await screen.press("Show full diff");
  expect(screen.text().length).toBeLessThan(7_000);
  await screen.press("Later lines");
  expect(screen.text().length).toBeLessThan(7_000);
});

it.each([
  ["Picture A", picture],
  ["Layout", mock],
  ["Config", diff],
])("starts %s in the sheet of a push as one button above the question", async (name, artifact) => {
  using screen = setup();
  await openAwaySheet(screen, artifact, null);
  expect(screen.button(`Show ${name}`)?.getAttribute("aria-expanded")).toBe("false");
  expect(screen.container.querySelector("img, iframe, .font-mono")).toBeNull();
  expect(harness.requests).not.toHaveBeenCalled();
  expect(harness.fetch).not.toHaveBeenCalled();
  // Nothing keeps the place of the visual, so the question follows the button.
  expect(screen.container.querySelector("[data-height], [data-min-height]")).toBeNull();
  expect(screen.text()).toContain(`Show ${name}Which one?`);
  await screen.press(`Show ${name}`);
  expect(screen.button(`Hide ${name}`)?.getAttribute("aria-expanded")).toBe("true");
  expect(screen.container.querySelector("img, iframe, .font-mono")).not.toBeNull();
  await screen.press(`Hide ${name}`);
  expect(screen.container.querySelector("img, iframe, .font-mono")).toBeNull();
  expect(screen.text()).toContain(`Show ${name}Which one?`);
});

it.each(["Brief", "Context ".repeat(50)])(
  "shows one summary after the question in a sheet (%#)",
  async (summary) => {
    using screen = setup();
    registry.set(snapshot, AsyncResult.success({ needsYou: [{ ...awayItem(picture), summary }] }));
    openAwayCard({ environmentId, threadId, needsYouId: "card" });
    await screen.render(<AwayNotificationsHost navigate={() => {}} />);
    expect(screen.text().split(summary)).toHaveLength(2);
    expect(screen.text()).toContain("Show Picture AWhich one?" + summary);
    if (summary === "Brief") {
      expect(screen.button("Show more")).toBeUndefined();
      return;
    }
    expect(screen.container.querySelector('[data-lines="3"]')?.textContent).toBe(summary);
    expect(screen.button("Show more")?.getAttribute("aria-expanded")).toBe("false");
    await screen.press("Show more");
    expect(screen.button("Show less")?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.container.querySelector('[data-lines="3"]')).toBeNull();
    await screen.press("Show less");
    expect(screen.container.querySelector('[data-lines="3"]')).not.toBeNull();
  },
);

it("keeps the summary on a sheet card without questions", async () => {
  using screen = setup();
  const summary = "Context ".repeat(50);
  registry.set(
    snapshot,
    AsyncResult.success({ needsYou: [{ ...awayItem(picture), questions: [], summary }] }),
  );
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(screen.container.querySelector('[data-lines="3"]')?.textContent).toBe(summary);
  expect(screen.text().split(summary)).toHaveLength(2);
});

it("points to resolved requests for a large mock on a closed card", async () => {
  using screen = setup();
  harness.fetch.mockImplementation(
    async () => new Response("", { headers: { "content-length": "2097153" } }),
  );
  registry.set(
    snapshot,
    AsyncResult.success({
      needsYou: [{ ...awayItem(mock), status: "resolved" as const, summary: "Closed summary" }],
    }),
  );
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  await screen.press("Show Layout");
  expect(screen.text()).toContain("Closed summary");
  expect(screen.text()).toMatch(/Needs You.*Show resolved.*Open/);
});

it("folds a different kind with the same source", async () => {
  using screen = setup();
  await openAwaySheet(screen, picture, "Show Picture A");
  await act(async () => {
    registry.set(
      snapshot,
      AsyncResult.success({
        needsYou: [awayItem({ ...mock, attachmentId: picture.attachmentId })],
      }),
    );
  });
  expect(screen.button("Show Layout")).toBeDefined();
});

async function cancelPicture(screen: ReturnType<typeof setup>, action: "drag" | "fold") {
  let finish = (_file: object) => {};
  harness.download.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await screen.press("Open Picture A");
  const abort = vi.fn();
  harness.download.mock.calls[0]![0].signal.addEventListener("abort", abort);
  if (action === "fold") await screen.press("Hide Picture A");
  else
    await act(async () => {
      screen.container.querySelector("[data-sheet]")!.dispatchEvent(new Event("scroll"));
    });
  expect(abort).toHaveBeenCalledTimes(1);
  await act(async () => finish({ uri: "file:///late", dispose: harness.disposeFile }));
  expect(harness.viewer).not.toHaveBeenCalled();
  expect(harness.disposeFile).toHaveBeenCalledTimes(1);
  if (action === "drag") {
    await screen.press("Open Picture A");
    expect(harness.viewer).toHaveBeenCalled();
    await act(async () => {
      screen.container.querySelector("[data-sheet]")!.dispatchEvent(new Event("scroll"));
    });
    expect(screen.button("Close picture")).toBeDefined();
  }
}

it.each(["drag", "fold"] as const)("cancels a pending picture on %s", async (action) => {
  using screen = setup();
  await openAwaySheet(screen, picture, "Show Picture A");
  await cancelPicture(screen, action);
});

it("keeps the option, the text and the step while the user opens and folds a visual", async () => {
  using screen = setup();
  const second = { id: "q2", prompt: "Which size?", options: [{ id: "b", label: "B" }] };
  const item = awayItem(picture, "steps");
  const needsYou = [{ ...item, questions: [...item.questions!, second] }];
  registry.set(snapshot, AsyncResult.success({ needsYou }));
  openAwayCard({ environmentId, threadId, needsYouId: "steps" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  await screen.press("Next");
  await screen.press("B");
  act(() => {
    const input = screen.container.querySelector("input")!;
    input.value = "Larger";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const field = screen.container.querySelector("input");
  for (const label of ["Show Picture A", "Hide Picture A", "Show Picture A"]) {
    await screen.press(label);
    expect(screen.text()).toContain("Which size?");
    expect(screen.button("B")?.getAttribute("aria-checked")).toBe("true");
    expect(screen.container.querySelector("input")).toBe(field);
    expect(field?.value).toBe("Larger");
  }
});

it.each([picture, mock, diff])(
  "shows the $kind at once in the list and in a thread, with no button to open it",
  async (artifact) => {
    using screen = setup();
    const item = { ...awayItem(artifact), summary: "Context ".repeat(50) };
    registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
    for (const listItem of [{ item }, { maxHeight: 290 }]) {
      await screen.render(
        <NavigationContext value={createScreen().navigation}>
          <ThreadQuestionsCard
            key={Object.keys(listItem)[0]}
            environmentId={environmentId}
            threadId={threadId}
            onInputFocusChange={() => {}}
            {...listItem}
          />
        </NavigationContext>,
      );
      expect(screen.container.querySelector("img, iframe, .font-mono")).not.toBeNull();
      expect(screen.text().split(item.summary)).toHaveLength(2);
      expect(screen.container.querySelector('[data-lines="3"]')).toBeNull();
      expect(screen.container.querySelector("[aria-expanded=false]")).toBeNull();
      expect(screen.text()).not.toMatch(/(Show|Hide) (Picture A|Layout|Config)/);
    }
  },
);

function selectDigest(needsYou: CoordinatorNeedsYouItem[], offline = false) {
  registry.set(selectedDigest, "digest");
  registry.set(pendingDigests, [
    {
      key: "digest",
      offline,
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
            needsYou,
            decisions: [],
            readyForReview: [],
            blockedOrFailed: [],
          },
        ],
      } as unknown as AwayDigest,
    },
  ]);
}

it("keeps merge actions off in alerts and digests until their thread answers", async () => {
  using screen = setup();
  const item = {
    ...awayItem(picture),
    mergeApproval: {
      approvalId: "review",
      repository: "sample-org/app",
      prNumber: 42,
      prTitle: "Keep the search bar",
      baseRef: "main",
      prUrl: "https://github.com/sample-org/app/pull/42",
      headSha: "abcdef1234",
      changedLines: null,
      checksPassed: null,
      checksTotal: null,
      lastError: null,
      lastErrorCode: null,
      reasons: [],
    },
  } as unknown as CoordinatorNeedsYouItem;
  registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  for (const surface of ["alert", "digest"]) {
    if (surface === "digest") {
      await screen.press("Close sheet");
      await act(async () => selectDigest([item]));
    }
    const approve = () => screen.button("Approve and merge");
    expect(approve()?.disabled).toBe(false);
    expect(screen.button("View merge rules")).toBeUndefined();
    await act(async () => registry.set(session, null));
    expect(approve()?.disabled).toBe(true);
    const fresh = { needsYou: [item] };
    await act(async () => registry.set(session, new WeakSet([fresh])));
    expect(approve()?.disabled).toBe(true);
    expect(screen.button("Decline")?.disabled).toBe(true);
    await act(async () => registry.set(snapshot, AsyncResult.success(fresh)));
    expect(approve()?.disabled).toBe(false);
    expect(screen.button("Decline")?.disabled).toBe(false);
  }
  const empty = { needsYou: [] };
  await act(async () => {
    registry.set(session, new WeakSet([empty]));
    registry.set(snapshot, AsyncResult.success(empty));
  });
  expect(screen.button("Approve and merge")).toBeUndefined();
  expect(screen.button("Decline")).toBeUndefined();
});

it.each(["alert", "digest"])(
  "opens a file from a cold %s once the navigator is ready",
  async (source) => {
    using screen = setup();
    harness.workspace = true;
    const item: CoordinatorNeedsYouItem = {
      ...awayItem(picture),
      links: [{ kind: "file", target: "src/app.ts" }],
    };
    registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
    if (source === "alert") openAwayCard({ environmentId, threadId, needsYouId: "card" });
    else selectDigest([item]);
    await screen.render(<AwayNotificationsHost navigate={() => {}} />);
    await screen.press("src/app.ts");
    expect(screen.button("Close sheet")).toBeDefined();
    expect(harness.routes).toEqual([]);
    harness.ready = true;
    await act(async () => flushRootNavigationQueue());
    expect(harness.routes).toEqual([
      {
        name: "ThreadFile",
        params: { environmentId, threadId, cwd: "app", path: ["src", "app.ts"] },
      },
    ]);
    expect(screen.button("Close sheet")).toBeUndefined();
    expect(harness.send).not.toHaveBeenCalled();
    expect(harness.resolve).not.toHaveBeenCalled();
  },
);

it("keeps a sheet open for external destinations and reports a failed link", async () => {
  using screen = setup();
  const item: CoordinatorNeedsYouItem = {
    ...awayItem(picture),
    links: [{ kind: "issue", target: "https://example.org/issues/7" }],
  };
  registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  harness.openLink.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await screen.press("example.org/issues/7");
  expect(screen.text()).toContain("Could not open this address");
  expect(screen.button("Close sheet")).toBeDefined();
  await screen.press("example.org/issues/7");
  expect(screen.text()).not.toContain("Could not open this address");
  expect(harness.openLink).toHaveBeenCalledWith("https://example.org/issues/7", null);
  expect(screen.button("Close sheet")).toBeDefined();
  expect(harness.send).not.toHaveBeenCalled();
  expect(harness.resolve).not.toHaveBeenCalled();
});

it("guards a direct alert answer and digest actions until their own data returns", async () => {
  using screen = setup();
  const item = {
    ...awayItem(picture),
    questions: [],
    options: [{ id: "yes", label: "Yes" }],
  } as unknown as CoordinatorNeedsYouItem;
  registry.set(snapshot, AsyncResult.success({ needsYou: [item] }, { timestamp: 1 }));
  openAwayCard({ environmentId, threadId, needsYouId: "card" });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(screen.button("Yes")?.disabled).toBe(false);
  await act(async () => registry.set(session, null));
  expect(screen.button("Yes")?.disabled).toBe(true);
  expect(screen.text()).toContain("Not connected");
  const fresh = { needsYou: [item] };
  await act(async () => registry.set(session, new WeakSet([fresh])));
  expect(screen.button("Yes")?.disabled).toBe(true);
  await act(async () => registry.set(snapshot, AsyncResult.success(fresh)));
  expect(screen.button("Yes")?.disabled).toBe(false);
  await screen.press("Close sheet");
  await act(async () => selectDigest([item], true));
  expect(screen.button("Yes")?.disabled).toBe(true);
  expect(screen.button("Mark all reviewed")?.disabled).toBe(true);
  expect(screen.button("Later")?.disabled).toBe(false);
  await act(async () => selectDigest([item]));
  expect(screen.button("Yes")?.disabled).toBe(false);
  expect(screen.button("Mark all reviewed")?.disabled).toBe(false);
  expect(screen.text()).not.toContain("Connected");
  expect(screen.text()).not.toContain("Not connected");
});

it.each(["New context", ""])(
  "uses the live summary %j until the question leaves the digest snapshot",
  async (summary) => {
    using screen = setup();
    const item = { ...awayItem(picture), summary: "Old context" };
    selectDigest([item]);
    registry.set(snapshot, AsyncResult.success({ needsYou: [{ ...item, summary }] }));
    await screen.render(<AwayNotificationsHost navigate={() => {}} />);
    const expectLive = () => {
      expect(screen.text()).not.toContain(item.summary);
      expect(screen.text().split("New context")).toHaveLength(summary ? 2 : 1);
    };
    expectLive();
    const toggle = [...screen.container.querySelectorAll("button")].find((button) =>
      button.textContent?.startsWith("Questions"),
    );
    await act(async () => toggle!.click());
    expect(screen.button("A")).toBeUndefined();
    expectLive();
    await act(async () => {
      registry.set(snapshot, AsyncResult.success({ needsYou: [] }));
    });
    expect(screen.text().split(item.summary)).toHaveLength(2);
    expect(screen.text()).not.toContain("New context");
  },
);

it.each(["missing", "loading", "answered elsewhere", "folded", "sent", "same prompt"])(
  "shows the digest summary once when %s",
  async (state) => {
    using screen = setup();
    const summary = "Choose a layout";
    const base = awayItem(picture);
    const item = {
      ...base,
      summary,
      questions: base.questions!.map((question) => ({
        ...question,
        prompt: state === "same prompt" ? summary : "Which layout?",
      })),
    };
    selectDigest([item]);
    registry.set(
      snapshot,
      state === "loading"
        ? AsyncResult.initial()
        : AsyncResult.success({ needsYou: state === "missing" ? [] : [item] }),
    );
    await screen.render(<AwayNotificationsHost navigate={() => {}} />);
    const once = () => expect(screen.text().split(summary)).toHaveLength(2);
    const resolved = {
      ...item,
      status: "resolved" as const,
      steerStatus: "sent" as const,
      steerDelivery: "steered" as const,
    };
    if (state === "folded" || state === "same prompt") {
      once();
      const toggle = [...screen.container.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith("Questions"),
      );
      await act(async () => toggle!.click());
      expect(screen.button("A")).toBeUndefined();
    }
    if (state === "answered elsewhere" || state === "sent") {
      once();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        if (state === "sent") {
          harness.send.mockReturnValueOnce(Effect.succeed({ items: [resolved], decisions: [] }));
          await screen.press("A");
          await screen.press("Send answers");
        }
        await act(async () => {
          registry.set(snapshot, AsyncResult.success({ needsYou: [resolved] }));
        });
        expect(screen.button("A")).toBeUndefined();
        if (state === "sent") {
          expect(screen.text()).toContain("Answers sent");
          once();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(4500);
          });
          expect(screen.text()).not.toContain("Answers sent");
        }
      } finally {
        vi.useRealTimers();
      }
    }
    once();
  },
);

it("loads nothing in the digest sheet until the user asks for it", async () => {
  using screen = setup();
  const needsYou = [awayItem(picture, "one"), awayItem(mock, "two")];
  selectDigest(needsYou);
  registry.set(snapshot, AsyncResult.success({ needsYou }));
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(harness.requests).not.toHaveBeenCalled();
  expect(screen.container.querySelector("iframe")).toBeNull();
  await screen.press("Show Layout");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(1);
  await screen.press("Show Picture A");
  expect(screen.container.querySelectorAll("iframe")).toHaveLength(0);
  expect(screen.container.querySelectorAll("img")).toHaveLength(1);
  await cancelPicture(screen, "drag");
});

it("keeps the answer when a person opens another picture or an image fails in an alert", async () => {
  using screen = setup();
  const item = {
    ...awayItem(diff, "compare"),
    questions: [
      {
        id: "layout",
        prompt: "Choose a layout",
        image: { ...picture, attachmentId: "question", alt: "Current view" },
        options: [
          { id: "a", label: "Cards", image: picture },
          { id: "b", label: "List", image: { ...picture, attachmentId: "list", alt: "Picture B" } },
        ],
      },
    ],
  };
  registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
  openAwayCard({ environmentId, threadId, needsYouId: item.id });
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(screen.button("Open Current view")).toBeDefined();
  await screen.press("Cards");
  await screen.press("Open Picture B");
  expect(screen.button("Close image")).toBeDefined();
  expect(harness.requests).toHaveBeenLastCalledWith(environmentId, {
    _tag: "attachment",
    attachmentId: "list",
    mimeType: "image/png",
  });
  await act(async () => image().onLoad({ source: { width: 1600, height: 900 } }));
  await screen.press("3×");
  const enlarged = '[data-width="960"][data-height="540"] img';
  expect(screen.container.querySelector(enlarged)).not.toBeNull();
  await screen.press("1×");
  expect(screen.container.querySelector(enlarged)).toBeNull();
  expect(screen.button("3×")).toBeDefined();
  await screen.press("Close image");
  expect(screen.button("Cards")?.getAttribute("aria-checked")).toBe("true");
  expect(screen.button("List")?.getAttribute("aria-checked")).toBe("false");
  expect(harness.send).not.toHaveBeenCalled();
  await act(async () => registry.set(assetUrl, null));
  expect(screen.button("Open Picture B")).toBeUndefined();
  await screen.press("List");
  expect(screen.button("List")?.getAttribute("aria-checked")).toBe("true");
  expect(harness.send).not.toHaveBeenCalled();
  harness.send.mockReturnValueOnce(Effect.succeed({ items: [], decisions: [] }));
  await screen.press("Send answers");
  expect(harness.send.mock.calls[0]?.[1]).toMatchObject({
    environmentId,
    input: {
      threadId,
      items: [{ id: item.id, answers: [{ questionId: "layout", optionIds: ["b"] }] }],
    },
  });
});

it("keeps the choice and delivery receipt for a pictured legacy option in the digest", async () => {
  using screen = setup();
  const { questions: _, ...legacy } = awayItem(diff, "legacy-pictures");
  const item = { ...legacy, options: [{ id: "a", label: "Cards", image: picture }] };
  selectDigest([item]);
  registry.set(snapshot, AsyncResult.success({ needsYou: [item] }));
  await screen.render(<AwayNotificationsHost navigate={() => {}} />);
  expect(harness.requests).not.toHaveBeenCalled();
  await screen.press("Show picture");
  await screen.press("Open Picture A");
  await screen.press("Close image");
  expect(screen.button("Cards")?.getAttribute("aria-checked")).toBe("false");
  await screen.press("Cards");
  expect(screen.button("Cards")?.getAttribute("aria-checked")).toBe("true");
  expect(harness.resolve).not.toHaveBeenCalled();
  expect(harness.send).not.toHaveBeenCalled();
  await act(async () => registry.set(session, null));
  expect(screen.text()).toContain("Not connected");
  await screen.press("Send answers");
  expect(harness.send).not.toHaveBeenCalled();
  await act(async () => registry.set(session, { has: () => true }));
  const saved = { ...item, status: "resolved" as const, steerStatus: "failed" as const };
  harness.send.mockReturnValueOnce(Effect.succeed({ items: [saved], decisions: [] }));
  await screen.press("Send answers");
  expect(harness.send).toHaveBeenCalledOnce();
  await act(async () => registry.set(snapshot, AsyncResult.success({ needsYou: [] })));
  expect(screen.text()).toContain("Answers saved. Delivery failed.");
  expect(screen.button("Retry")).toBeDefined();
});
