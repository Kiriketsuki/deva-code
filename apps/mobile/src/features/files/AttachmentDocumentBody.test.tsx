import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };
const harness = vi.hoisted(() => ({ webView: {} as Record<string, unknown> }));

/* oxlint-disable deva/no-mock-soup-in-tests -- jsdom needs substitutes for native views and for the other file viewers. The web view wrapper is real. */
vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  Pressable: ({ children }: Children) => children,
  View: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-webview", () => ({
  WebView: (props: Record<string, unknown>) => {
    harness.webView = props;
    return <i>page</i>;
  },
}));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/EmptyState", () => ({
  EmptyState: (props: { detail: string; onAction: () => void }) => (
    <button type="button" onClick={props.onAction}>
      {props.detail}
    </button>
  ),
}));
vi.mock("../../components/ui/useBarInset", () => ({ useContentTopInset: () => 0 }));
vi.mock("../../lib/htmlRenderTheme", () => {
  const theme = { appearance: "light", variables: {} };
  return { mobileHtmlRenderTheme: () => theme };
});
vi.mock("../../native/useOpenPullRequest", () => ({ useOpenPullRequest: () => vi.fn() }));
vi.mock("../../state/assets", () => ({}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({}),
}));
vi.mock("./AudioFilePreview", () => ({}));
vi.mock("./DelimitedFilePreview", () => ({}));
vi.mock("./EpubFilePreview", () => ({}));
vi.mock("./FileMarkdownPreview", () => ({}));
vi.mock("./FilePreviewFeedback", () => ({}));
vi.mock("./SourceFileSurface", () => ({}));
vi.mock("./WorkspaceFileWebPreview", () => ({}));
/* oxlint-enable deva/no-mock-soup-in-tests */

import { AttachmentDocumentBody } from "./AttachmentDocumentBody";

it("keeps the thread rights of a rendered page and handles its load error", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const retry = vi.fn();
  const page = { kind: "html", uri: "https://host/page", retry } as unknown as ComponentProps<
    typeof AttachmentDocumentBody
  >["document"];
  await act(async () =>
    root.render(
      <AttachmentDocumentBody
        document={page}
        name="Layout.html"
        environmentId={null}
        htmlRender
        nativeViewer={null}
        nativeError={null}
        onOpenNative={() => {}}
      />,
    ),
  );
  expect(harness.webView).not.toHaveProperty("javaScriptEnabled");
  expect(harness.webView.injectedJavaScript).toEqual(expect.any(String));
  expect(harness.webView.onMessage).toEqual(expect.any(Function));
  // Without a handler the library logs the event, and the event holds the signed URL.
  await act(async () => (harness.webView.onError as () => void)());
  expect(container.textContent).toBe("Could not load the page.");
  await act(async () => container.querySelector("button")!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(container.textContent).toBe("page");
});
