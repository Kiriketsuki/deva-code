import { expect, it } from "vite-plus/test";

import { createHomeScrollOffsets } from "./home-scroll-offsets";

it("keeps a place for each view, so the list never opens at the offset of the tiles", () => {
  const offsets = createHomeScrollOffsets();
  offsets.record("groups", 320);
  expect(offsets.get("threads")).toBe(0);
  offsets.record("threads", 90);
  expect(offsets.get("groups")).toBe(320);
  expect(offsets.get("threads")).toBe(90);
});
