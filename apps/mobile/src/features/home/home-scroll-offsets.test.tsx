import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import {
  createHomeScrollOffsets,
  homeScrollOffsets,
  useTabScrollOffset,
} from "./home-scroll-offsets";

it("keeps a place for each view, so the list never opens at the offset of the tiles", () => {
  const offsets = createHomeScrollOffsets();
  offsets.record("groups", 320);
  expect(offsets.get("threads")).toBe(0);
  offsets.record("threads", 90);
  expect(offsets.get("groups")).toBe(320);
  expect(offsets.get("threads")).toBe(90);
});

it("gives the tab the offset of the list that it shows, so a cancelled search returns there", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tabOffset = 0;
  const record = (_tab: string, offset: number) => {
    tabOffset = offset;
  };
  function List({ view }: { readonly view: "groups" | "threads" }) {
    useTabScrollOffset(view, record);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<List view="groups" />));
  homeScrollOffsets.record("groups", 320);
  record("threads", 320);
  await act(async () => root.render(<List view="threads" />));
  expect(tabOffset).toBe(0);
  await act(async () => root.render(<List view="groups" />));
  expect(tabOffset).toBe(320);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
