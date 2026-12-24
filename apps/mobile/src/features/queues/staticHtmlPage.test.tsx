import { act, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { StaticHtmlRefusedError, useStaticHtmlPage } from "./staticHtmlPage";

const refused = () => new StaticHtmlRefusedError({ status: 403 });

async function mountPage(load: (url: string) => Promise<string | null>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const shown: { current: ReturnType<typeof useStaticHtmlPage> | null } = { current: null };
  const renewed = vi.fn();
  function Probe() {
    const [assetUrl, setAssetUrl] = useState("expired");
    const page = useStaticHtmlPage({
      assetUrl,
      assetFailed: false,
      refresh: async () => {
        renewed();
        setAssetUrl("new");
      },
      load,
    });
    useLayoutEffect(() => {
      shown.current = page;
    });
    return null;
  }
  await act(async () => root.render(<Probe />));
  // The first load, the renewal and the second load each change the state in turn.
  for (let step = 0; step < 4; step += 1) await act(async () => {});
  return { shown, renewed, unmount: () => act(() => root.unmount()) };
}

it("renews the URL one time when the cached one has expired", async () => {
  const { shown, renewed, unmount } = await mountPage(async (url) => {
    if (url === "expired") throw refused();
    return "<p>ready</p>";
  });
  expect(shown.current).toMatchObject({ html: "<p>ready</p>", failed: false });
  expect(renewed).toHaveBeenCalledTimes(1);
  unmount();
});

it("shows the failure when the new URL also fails", async () => {
  const load = vi.fn(async (_url: string): Promise<string | null> => {
    throw refused();
  });
  const { shown, renewed, unmount } = await mountPage(load);
  expect(shown.current).toMatchObject({ html: null, failed: true });
  expect(renewed).toHaveBeenCalledTimes(1);
  expect(load.mock.calls.map(([url]) => url)).toEqual(["expired", "new"]);
  unmount();
});

it("shows a network failure at once and keeps the URL", async () => {
  const { shown, renewed, unmount } = await mountPage(async () => {
    throw new Error("offline");
  });
  expect(shown.current).toMatchObject({ html: null, failed: true });
  expect(renewed).not.toHaveBeenCalled();
  unmount();
});
