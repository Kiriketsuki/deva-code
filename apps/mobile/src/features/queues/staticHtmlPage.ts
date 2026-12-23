import { useEffect, useEffectEvent, useRef, useState } from "react";

interface StaticHtmlPageInput {
  readonly assetUrl: string | null;
  readonly assetFailed: boolean;
  /** Renews `assetUrl`. */
  readonly refresh: () => Promise<unknown>;
  /** Null for a page over the size limit. */
  readonly load: (url: string, signal: AbortSignal) => Promise<string | null>;
}

export function useStaticHtmlPage(input: StaticHtmlPageInput) {
  const { assetUrl, assetFailed, refresh, load } = input;
  const [page, setPage] = useState<{ readonly html: string } | "failed" | "too-large" | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retried = useRef(false);
  const url = page === null && !retrying ? assetUrl : null;
  const retry = () => {
    setRetrying(true);
    void refresh().finally(() => {
      setPage(null);
      setRetrying(false);
    });
  };
  // The cached URL can expire while the app is away, so the first failure asks for a new one.
  const handleLoadError = useEffectEvent(() => {
    if (retried.current) {
      setPage("failed");
      return;
    }
    retried.current = true;
    retry();
  });
  // oxlint-disable-next-line deva/no-unreasoned-state-sync -- downloads the page and cancels the download when the card leaves the screen
  useEffect(() => {
    if (url === null) return;
    const controller = new AbortController();
    // The error can hold the signed URL, so nothing logs it.
    void load(url, controller.signal).then(
      (html) => {
        if (!controller.signal.aborted) setPage(html === null ? "too-large" : { html });
      },
      () => {
        if (!controller.signal.aborted) handleLoadError();
      },
    );
    return () => controller.abort();
  }, [url, load]);
  return {
    html: page !== null && typeof page === "object" ? page.html : null,
    tooLarge: page === "too-large",
    failed: !retrying && (page === "failed" || (page === null && assetFailed)),
    fail: () => setPage("failed"),
    retry,
  };
}
