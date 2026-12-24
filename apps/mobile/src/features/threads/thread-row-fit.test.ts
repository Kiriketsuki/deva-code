import { describe, expect, it } from "vite-plus/test";

import {
  estimateTextWidth,
  fitThreadRow,
  fitThreadRowTrailing,
  THREAD_ROW_TITLE_MIN_WIDTH,
  widestDurationMs,
  type ThreadRowTrailing,
} from "./thread-row-fit";

const parts = {
  titleWidth: 64,
  fixed: 60,
  pin: 16,
  badgeWords: 50,
  pullRequest: 38,
  statusWord: 58,
};
const shown = (available: number) => {
  const { titleMinWidth: _, ...fit } = fitThreadRow({ ...parts, available });
  return Object.entries(fit).flatMap(([part, stays]) => (stays ? [part] : []));
};

describe("fitThreadRow", () => {
  it("gives way in order: the pin, the badge words, the pull request, the status word", () => {
    expect(shown(286)).toEqual(["pin", "badgeWords", "pullRequest", "statusWord"]);
    expect(shown(285)).toEqual(["badgeWords", "pullRequest", "statusWord"]);
    expect(shown(269)).toEqual(["pullRequest", "statusWord"]);
    expect(shown(219)).toEqual(["statusWord"]);
    expect(shown(160)).toEqual(["statusWord"]);
    expect(shown(159)).toEqual([]);
  });

  it("never brings a part back when the row gets narrower", () => {
    let last = 4;
    for (let available = 320; available >= 0; available -= 1) {
      const count = shown(available).length;
      expect(count).toBeLessThanOrEqual(last);
      last = count;
    }
  });

  it("lets the title shrink below its minimum only when nothing else can give way", () => {
    expect(fitThreadRow({ ...parts, available: 160 }).titleMinWidth).toBe(
      THREAD_ROW_TITLE_MIN_WIDTH,
    );
    expect(fitThreadRow({ ...parts, available: 90 }).titleMinWidth).toBe(30);
    expect(fitThreadRow({ ...parts, available: 40 }).titleMinWidth).toBe(0);
  });
});

describe("fitThreadRowTrailing", () => {
  // The title line of a grouped row on Android: the pane, less its insets, the indent and a gap.
  const line = (paneWidth: number, fontScale: number, row: Partial<ThreadRowTrailing> = {}) =>
    fitThreadRowTrailing({
      available: paneWidth - 48 - 20 * fontScale - 7,
      holdsTitle: true,
      titleFontSize: 16 * fontScale,
      labelFontSize: 13 * fontScale,
      status: working("59m"),
      badges: [{ label: "Working · 1", count: "1" }],
      pin: false,
      icons: 0,
      pullRequest: null,
      items: [],
      ...row,
    });
  const working = (timer: string, text = "Working") => ({
    icon: true,
    text,
    timer,
    wordCanYield: true,
  });

  it("keeps everything while the space is enough", () => {
    const row = { badges: [], pin: true };
    expect(line(380, 1, row)).toMatchObject({ pin: true, statusWord: true });
    expect(line(280, 1, { ...row, status: null })).toMatchObject({ pin: true });
    expect(line(380, 1)).toMatchObject({ badgeWords: true, statusWord: true });
  });

  it("drops the word of the child before the word of the status", () => {
    expect(line(280, 1)).toMatchObject({ badgeWords: false, statusWord: true });
    expect(line(280, 1, { status: working("99h 59m") })).toMatchObject({
      badgeWords: false,
      statusWord: false,
    });
  });

  it("keeps the pull request on another line, and drops it here before the status word", () => {
    expect(line(280, 1)).toMatchObject({ pullRequest: true });
    expect(line(280, 1, { pullRequest: "+2", pin: true })).toMatchObject({
      pin: false,
      badgeWords: false,
      pullRequest: false,
      statusWord: true,
    });
  });

  it("keeps the word of a status that its icon does not tell", () => {
    const status = { icon: true, text: "Reconnecting", timer: null, wordCanYield: false };
    const fit = line(280, 2, { status });
    expect(fit.statusWord).toBe(true);
    expect(fit.titleMinWidth).toBeLessThan(THREAD_ROW_TITLE_MIN_WIDTH);
  });

  it("measures the translated text", () => {
    const german = working("59m", "Wird bearbeitet");
    expect(line(280, 1, { status: german })).toMatchObject({ statusWord: false });
    const child = [{ label: "Untergeordneter Thread benötigt dich", count: "1" }];
    expect(line(380, 1, { status: null })).toMatchObject({ badgeWords: true });
    expect(line(380, 1, { status: working("59m"), badges: child })).toMatchObject({
      badgeWords: false,
    });
  });

  it.each([1, 1.3, 2])("leaves the title its width at font scale %s", (fontScale) => {
    for (const width of [280, 304, 350, 380]) {
      for (const timer of ["59m", "9h 59m"]) {
        const fit = line(width, fontScale, { status: working(timer), badges: [], pin: true });
        expect(fit.titleMinWidth).toBe(THREAD_ROW_TITLE_MIN_WIDTH);
      }
    }
  });
});

describe("estimateTextWidth", () => {
  it("follows the text itself, not its number of letters", () => {
    expect(estimateTextWidth("作業中", 13)).toBe(39);
    expect(estimateTextWidth("Wird bearbeitet", 13)).toBeGreaterThan(
      estimateTextWidth("Working", 13) * 1.8,
    );
  });

  it("is not smaller than the widths on a device", () => {
    // Read from a screen of 841 dp.
    expect(estimateTextWidth("Working 1m", 13)).toBeGreaterThanOrEqual(76);
    expect(estimateTextWidth("Working · 1", 11)).toBeGreaterThanOrEqual(56);
  });
});

it("reserves one width for each range of a timer", () => {
  const minutes = [0, 59, 60, 599, 600, 5999, 6000].map(
    (m) => widestDurationMs(m * 60_000) / 60_000,
  );
  expect(minutes).toEqual([59, 59, 599, 599, 5999, 5999, 59_999]);
});
