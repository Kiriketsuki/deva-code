import type { AssetResource, EnvironmentId } from "@deva/contracts";
import type { HtmlRenderTheme } from "@deva/shared/htmlRender";
import { fetch } from "expo/fetch";
import { useEffect, useRef, useState } from "react";
import { WebView } from "react-native-webview";

import { useAssetUrlState, useRefreshAssetUrl } from "../../state/assets";
import { useHtmlRenderTheme } from "../threads/HtmlRenderWebView";

const DOCUMENT_URL = "about:blank";
// The card shows the page without a tap, so the page must not contact a server that it names.
// The policy also stops a form post, which Android does not report to the navigation filter.
const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
// A policy counts only in the head, and the page can close its own head early. So this head is
// ours and comes before the page.
const DOCUMENT_START =
  '<!doctype html><html><head><meta charset="utf-8">' +
  `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
  '<meta name="viewport" content="width=device-width, initial-scale=1"></head><body>';
/** A policy does not cover connection hints or a refresh. */
const UNCOVERED_TAGS = /<(?:link|meta|base)(?![a-z0-9-])/gi;
/** An empty element that shows nothing and does nothing, so the layout of the page stays. */
const INERT_TAG = "<param";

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
  const [page, setPage] = useState<{ readonly html: string } | "failed" | null>(null);
  const [retrying, setRetrying] = useState(false);
  const url = page === null && !retrying && asset._tag === "Success" ? asset.url : null;
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- downloads the page and cancels the download when the card leaves the screen
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    const load = async () => {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error("The page is not available.");
      return response.text();
    };
    // The error can hold the signed URL, so nothing logs it.
    void load().then(
      (html) => {
        if (!controller.signal.aborted) setPage({ html });
      },
      () => {
        if (!controller.signal.aborted) setPage("failed");
      },
    );
    return () => controller.abort();
  }, [url]);
  return {
    html: page === null || page === "failed" ? null : page.html,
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

/**
 * Shows an untrusted page as a picture of itself: no script, no bridge, no storage, no navigation.
 * No prop can loosen that, because a card can open from a notification.
 */
export function StaticHtmlView(props: {
  readonly html: string;
  readonly title: string;
  readonly onError: () => void;
}) {
  const theme = useHtmlRenderTheme();
  const started = useRef(false);
  // A new source would be a second document load. The filter below refuses that.
  const [source] = useState(() => ({
    html: staticHtmlDocument(props.html, theme),
    baseUrl: DOCUMENT_URL,
  }));
  return (
    <WebView
      source={source}
      accessibilityLabel={props.title}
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
      directionalLockEnabled
      overScrollMode="never"
      showsVerticalScrollIndicator={false}
      // A wide page keeps horizontal drags. The patched Android view gives vertical ones to the list.
      nestedScrollEnabled={false}
      // The library hands a URL outside this list to the system. With "*" the filter below gets
      // every URL first.
      originWhitelist={["*"]}
      onShouldStartLoadWithRequest={(request) => {
        // iOS asks about the document itself too, and gives it this type. Android asks only about
        // later navigations, and gives them no type.
        const first =
          !started.current && request.navigationType === "other" && request.url === DOCUMENT_URL;
        started.current = true;
        return first;
      }}
      onLoadStart={({ nativeEvent }) => {
        // Android allows a navigation when the filter answers too late. Close the page then.
        if (!/^(about|data):/.test(nativeEvent.url)) props.onError();
      }}
      onError={props.onError}
      onHttpError={props.onError}
      onRenderProcessGone={props.onError}
      onContentProcessDidTerminate={props.onError}
    />
  );
}
