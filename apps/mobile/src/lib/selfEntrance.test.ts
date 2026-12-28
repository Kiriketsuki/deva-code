import { expect, it } from "vite-plus/test";

import { selfEntrance } from "./selfEntrance";

const FADE = { name: "fade" };

it("shows a part that appears by itself at once on Android", () => {
  expect(selfEntrance("android", FADE)).toBeUndefined();
});

it("keeps the same entry animation on iOS", () => {
  expect(selfEntrance("ios", FADE)).toBe(FADE);
  expect(selfEntrance("ios", undefined)).toBeUndefined();
});
