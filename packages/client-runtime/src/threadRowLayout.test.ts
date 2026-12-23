import { describe, expect, it } from "vite-plus/test";

import {
  insertSidebarRowSpacer,
  isDefaultMobileRowLayout,
  MOBILE_DEFAULT_STORED_LAYOUT,
  moveSidebarRowToken,
  newestAgentSidebarRowLayout,
  PHONE_DEFAULT_STORED_LAYOUT,
  resolveMobileRowLayout,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  SIDEBAR_ROW_ITEMS,
  storedMobileRowLayout,
  storedSidebarRowLayout,
  withoutSidebarRowItem,
  type SidebarRowLayout,
} from "./threadRowLayout.ts";

const ids = (tokens: ReadonlyArray<{ id: string }> | null) => tokens?.map((token) => token.id);
const LINES = ["top", "middle", "bottom", "hidden"] as const;
const VISIBLE_LINES = ["top", "middle", "bottom"] as const;

describe("stored thread row layouts", () => {
  it.each([
    {
      name: "unknown ids, junk, and bad forms",
      stored: { top: ["", ":", "bogus", "branch:bogus"] },
    },
  ])("tolerates $name and fills in what it never mentions", ({ stored }) => {
    const layout = resolveSidebarRowLayout(stored);
    const placed = LINES.flatMap((line) => layout[line]).filter((token) => token.id !== "spacer");
    expect(placed.map((token) => token.id).toSorted()).toEqual(
      SIDEBAR_ROW_ITEMS.map((item) => item.id)
        .filter((id) => id !== "spacer")
        .toSorted(),
    );
    expect(layout.hidden.map((token) => token.id)).not.toContain("title");
    expect(layout.keepLines).toEqual([]);
    expect(resolveSidebarRowLayout(storedSidebarRowLayout(layout))).toEqual(layout);
  });
});

// Mulberry32: seeded, so a failure reproduces from its iteration.
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe.each([
  { name: "web", defaults: undefined },
  { name: "mobile", defaults: MOBILE_DEFAULT_STORED_LAYOUT },
  { name: "phone", defaults: PHONE_DEFAULT_STORED_LAYOUT },
])("$name layout edits", ({ defaults }) => {
  it("keep every item once, the title visible, and survive a save after any edit sequence", () => {
    const next = random(42);
    const pick = <T>(values: ReadonlyArray<T>) => values[Math.floor(next() * values.length)]!;
    for (let run = 0; run < 60; run++) {
      let layout: SidebarRowLayout = resolveSidebarRowLayout({}, defaults);
      for (let step = 0; step < 20; step++) {
        const keys = LINES.flatMap((line) => layout[line].map((token) => token.key));
        const index = pick([0, 1, 3, Number.POSITIVE_INFINITY]);
        layout = pick([
          () => moveSidebarRowToken(layout, pick(keys), pick(LINES), index),
          () => setSidebarRowTokenForm(layout, pick(keys), pick(["wide", "compact"] as const)),
          () => {
            // Both settings screens toggle both lines together.
            const kept = next() < 0.5;
            return setSidebarRowLineKept(
              setSidebarRowLineKept(layout, "middle", kept),
              "bottom",
              kept,
            );
          },
          () => insertSidebarRowSpacer(layout, pick(VISIBLE_LINES), index).layout,
          () => withoutSidebarRowItem(layout, pick(SIDEBAR_ROW_ITEMS).id),
        ])();
        const tokens = LINES.flatMap((line) => layout[line]);
        const keysAfter = tokens.map((token) => token.key);
        expect(new Set(keysAfter).size, `run ${run} step ${step}`).toBe(keysAfter.length);
        expect(tokens.filter((token) => token.id !== "spacer")).toHaveLength(
          SIDEBAR_ROW_ITEMS.length - 1,
        );
        expect(ids(layout.hidden)).not.toContain("title");
        expect(ids(layout.hidden)).not.toContain("spacer");
        const saved = storedSidebarRowLayout(layout, defaults);
        const reloaded = resolveSidebarRowLayout(saved, defaults);
        expect(storedSidebarRowLayout(reloaded, defaults), `run ${run} step ${step}`).toEqual(
          saved,
        );
      }
    }
  });
});

it("takes the newest agent set across servers, and none older than a local edit", () => {
  const config = (setAt: string) => ({
    settings: { defaultSidebarRowLayout: { top: [setAt] }, defaultSidebarRowLayoutSetAt: setAt },
  });
  const configs = ["2026-11-27", "2026-11-29", "2026-11-28"].map(config);
  expect(newestAgentSidebarRowLayout(configs, "")).toEqual({
    layout: { top: ["2026-11-29"] },
    setAt: "2026-11-29",
  });
  expect(newestAgentSidebarRowLayout(configs, "2026-11-29")).toBeNull();
  expect(newestAgentSidebarRowLayout([config("")], "")).toBeNull();
});

describe("the phone row and the tablet sidebar share one saved layout", () => {
  const phoneDefault = resolveSidebarRowLayout({}, PHONE_DEFAULT_STORED_LAYOUT);
  const sidebarDefault = resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT);
  const custom = {
    top: ["title:wrap", "pullRequest", "time"],
    middle: ["branch:wide"],
    bottom: ["environment:compact", "agents"],
    hidden: ["projectIcon", "projectName", "terminals", "subagents", "issues"],
    keep: ["middle", "bottom"],
  };

  it("gives the phone a title line and a machine line", () => {
    expect(ids(phoneDefault.top)).toEqual(["title", "time"]);
    expect(ids(phoneDefault.middle)).toEqual([]);
    expect(ids(phoneDefault.bottom)).toEqual(["environment"]);
  });

  it.each([
    ["nothing saved", {}],
    ["the old default, saved in full", { ...MOBILE_DEFAULT_STORED_LAYOUT, keep: ["bottom"] }],
    ["the old default without its hidden items", { ...MOBILE_DEFAULT_STORED_LAYOUT, hidden: [] }],
  ])("moves only the phone to the new row for %s", (_, stored) => {
    expect(resolveMobileRowLayout(stored, "phone")).toEqual(phoneDefault);
    expect(resolveMobileRowLayout(stored, "sidebar")).toEqual(sidebarDefault);
  });

  it("keeps a custom layout as it was on both", () => {
    const before = resolveSidebarRowLayout(custom, MOBILE_DEFAULT_STORED_LAYOUT);
    expect(resolveMobileRowLayout(custom, "phone")).toEqual(before);
    expect(resolveMobileRowLayout(custom, "sidebar")).toEqual(before);
    // An older layout that never mentions an item takes the same line for it as before.
    const partial = { top: ["title", "time"] };
    expect(resolveMobileRowLayout(partial, "phone")).toEqual(
      resolveSidebarRowLayout(partial, MOBILE_DEFAULT_STORED_LAYOUT),
    );
  });

  it("saves each surface's own default as nothing, so Reset gives the new row", () => {
    expect(storedMobileRowLayout(phoneDefault, "phone")).toEqual({});
    expect(storedMobileRowLayout(sidebarDefault, "sidebar")).toEqual({});
    expect(isDefaultMobileRowLayout(phoneDefault, "phone")).toBe(true);
    expect(isDefaultMobileRowLayout(sidebarDefault, "phone")).toBe(false);
    const edited = moveSidebarRowToken(phoneDefault, "agents", "bottom", 1);
    const saved = storedMobileRowLayout(edited, "phone");
    expect(resolveMobileRowLayout(saved, "phone")).toEqual(edited);
  });
});
