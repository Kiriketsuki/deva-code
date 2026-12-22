import type { AssetResource, EnvironmentId } from "@deva/contracts";
import type { HtmlRenderTheme } from "@deva/shared/htmlRender";
import { fetch } from "expo/fetch";
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { WebView } from "react-native-webview";

import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";

const DOCUMENT_URL = "about:blank";
// The card shows the page without a tap, so the page must not contact a server that it names.
// The policy also stops a form post, which Android does not report to the navigation filter.
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
// A policy counts only in the head, and the page can close its own head early. So this head is
// ours and comes before the page. "inert" on our root keeps focus and a screen reader away from
// every control of the page. With no fixed scale, the web view fits a wide page to the card.
const DOCUMENT_START =
  '<!doctype html><html inert><head><meta charset="utf-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
  '<meta name="viewport" content="width=device-width, minimum-scale=0.1"></head><body>';
/** A policy does not cover connection hints or a refresh, and a nested page can hold its own. */
const UNCOVERED_TAGS = /<(?:link|meta|base|iframe|frame|object|embed|portal)(?![a-z0-9-])/gi;
/** An empty element that shows nothing and does nothing, so the layout of the page stays. */
const INERT_TAG = "<param";

/** The server allows 25 MiB. A card holds the page as bytes, as text and in the web view. */
export const STATIC_HTML_MAX_BYTES = 2 * 1024 * 1024;

function themeStyle(theme: HtmlRenderTheme): string {
  const rules = Object.entries(theme.variables)
    .filter(([name]) => /^--[a-z0-9-]+$/.test(name))
    .map(([name, value]) => `${name}:${String(value).replace(/[;{}<>]/g, "")};`);
  return `<style id="t3-theme">:root{color-scheme:${theme.appearance};${rules.join("")}}</style>`;
}

/** The server puts a default theme into each page. A script replaces it in a thread, but not here. */
export function staticHtmlDocument(html: string, theme: HtmlRenderTheme): string {
  const themed = html.replace(/<style id="t3-theme">[^<]*<\/style>/, () => themeStyle(theme));
  return DOCUMENT_START + themed.replace(UNCOVERED_TAGS, INERT_TAG);
}

/** Null for a page over the limit. It stops the download there. */
async function readPage(response: Awaited<ReturnType<typeof fetch>>): Promise<string | null> {
  if (Number(response.headers.get("content-length")) > STATIC_HTML_MAX_BYTES) return null;
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let bytes = 0;
  let html = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return html + decoder.decode();
    bytes += value.byteLength;
    if (bytes > STATIC_HTML_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    html += decoder.decode(value, { stream: true });
  }
}

/** Loads the page as text. The web view never gets its signed URL. */
export function useStaticHtml(environmentId: EnvironmentId, attachmentId: string) {
  const resource: AssetResource = {
    _tag: "attachment",
    attachmentId,
    mimeType: "text/html",
    disposition: "inline",
  };
  const asset = useAssetUrlState(environmentId, resource);
  const refresh = useRefreshAssetUrl(environmentId, resource);
  const [page, setPage] = useState<{ readonly html: string } | "failed" | "too-large" | null>(null);
  const [retrying, setRetrying] = useState(false);
  const url = page === null && !retrying && asset._tag === "Success" ? asset.url : null;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- downloads the page and cancels the download when the card leaves the screen
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    const load = async () => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error("The page is not available.");
      return readPage(response);
    };
    // The error can hold the signed URL, so nothing logs it.
    void load().then(
      (html) => {
        if (!controller.signal.aborted) setPage(html === null ? "too-large" : { html });
      },
      () => {
        if (!controller.signal.aborted) setPage("failed");
      },
    );
    return () => controller.abort();
  }, [url]);
  return {
    html: page !== null && typeof page === "object" ? page.html : null,
    tooLarge: page === "too-large",
    failed: !retrying && (page === "failed" || (page === null && asset._tag === "Failure")),
    fail: () => setPage("failed"),
    retry: () => {
      setRetrying(true);
      void refresh().finally(() => {
        setPage(null);
        setRetrying(false);
      });
    },
  };
}

type LoadRequest = {
  readonly url: string;
  readonly isTopFrame?: boolean;
  readonly navigationType?: string;
};

/**
 * iOS asks about the document of the preview itself, so that one load passes once. Android asks
 * only about later navigations, so nothing passes there.
 */
export function staticHtmlLoadFilter(platform: string) {
  let started = platform !== "ios";
  return (request: LoadRequest): boolean => {
    const first =
      !started &&
      request.url === DOCUMENT_URL &&
      request.isTopFrame === true &&
      request.navigationType === "other";
    started = true;
    return first;
  };
}

/**
 * Shows an untrusted page as a picture of itself: no script, no bridge, no storage, no navigation,
 * no touch and no focus.
 * No prop can loosen that, because a card can open from a notification.
 */
export function StaticHtmlView(props: {
  readonly html: string;
  /** What a screen reader says for the whole picture. */
  readonly name: string;
  readonly onError: () => void;
}) {
  const theme = useHtmlRenderTheme();
  const [allowsLoad] = useState(() => staticHtmlLoadFilter(Platform.OS));
  // A new source would be a second document load. The filter below refuses that.
  const [source] = useState(() => ({
    html: staticHtmlDocument(props.html, theme),
    baseUrl: DOCUMENT_URL,
  }));
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={props.name}
      pointerEvents="none"
      style={{ flex: 1 }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ flex: 1 }}
      >
        <WebView
          source={source}
          style={{ flex: 1, backgroundColor: "transparent" }}
          javaScriptEnabled={false}
          javaScriptCanOpenWindowsAutomatically={false}
          setSupportMultipleWindows={false}
          domStorageEnabled={false}
          thirdPartyCookiesEnabled={false}
          sharedCookiesEnabled={false}
          cacheEnabled={false}
          allowFileAccess={false}
          allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false}
          allowsLinkPreview={false}
          geolocationEnabled={false}
          mediaPlaybackRequiresUserAction
          contentInsetAdjustmentBehavior="never"
          bounces={false}
          overScrollMode="never"
          showsVerticalScrollIndicator={false}
          scrollEnabled={false}
          showsHorizontalScrollIndicator={false}
          // The library hands a URL outside this list to the system. With "*" the filter below gets
          // every URL first.
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={allowsLoad}
          onLoadStart={({ nativeEvent }) => {
            // Android allows a navigation when the filter answers too late. Close the page then.
            if (!/^(about|data):/.test(nativeEvent.url)) props.onError();
          }}
          onError={props.onError}
          onHttpError={props.onError}
          onRenderProcessGone={props.onError}
          onContentProcessDidTerminate={props.onError}
        />
      </View>
    </View>
  );
}
