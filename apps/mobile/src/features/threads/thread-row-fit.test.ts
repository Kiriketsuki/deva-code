import { describe, expect, it } from "vite-plus/test";

import {
  estimateTextWidth,
  fitThreadRow,
  fitThreadRowTrailing,
  widestDurationMs,
  type ThreadRowTrailing,
} from "./thread-row-fit";

const parts = {
  titleWidth: 64,
  titleMinWidth: 42,
  fixed: 60,
  pin: 16,
  badgeWords: 50,
  pullRequest: 38,
  statusWord: 58,
  statusWordMin: 58,
};
const shown = (available: number) =>
  Object.entries(fitThreadRow({ ...parts, available })).flatMap(([part, stays]) =>
    stays && part !== "squeezed" ? [part] : [],
  );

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

  it("never reports a part as gone that the line does not hold", () => {
    const none = { pin: 0, badgeWords: 0, pullRequest: 0, statusWord: 0, statusWordMin: 0 };
    expect(fitThreadRow({ ...parts, ...none, available: 0 })).toEqual({
      pin: true,
      badgeWords: true,
      pullRequest: true,
      statusWord: true,
      squeezed: true,
    });
  });

  it("ends the word of the status early when nothing else can give way", () => {
    const kept = { ...parts, statusWordMin: 26 };
    const at = (available: number) => {
      const { statusWord, squeezed } = fitThreadRow({ ...kept, available });
      return { statusWord, squeezed };
    };
    expect(at(160)).toEqual({ statusWord: true, squeezed: false });
    expect(at(159)).toEqual({ statusWord: true, squeezed: true });
    expect(at(128)).toEqual({ statusWord: true, squeezed: true });
    // No letter fits, so the icon and the time stay alone.
    expect(at(127)).toEqual({ statusWord: false, squeezed: false });
    expect(at(101)).toEqual({ statusWord: false, squeezed: true });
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
      shrunkItems: 0,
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
    expect(line(280, 2, { status })).toMatchObject({ statusWord: true, squeezed: true });
    const settingUp = { ...working("59m", "Setting up"), wordCanYield: false };
    const badges: [] = [];
    expect(line(280, 2, { status: settingUp, badges })).toMatchObject({
      statusWord: true,
      squeezed: true,
    });
    const plain = { ...settingUp, wordCanYield: true };
    expect(line(280, 2, { status: plain, badges })).toMatchObject({
      statusWord: false,
      squeezed: false,
    });
  });

  it("counts the items that share the line", () => {
    const row = { badges: [], pin: true };
    expect(line(300, 1, row).pin).toBe(true);
    expect(line(300, 1, { ...row, items: ["P0"] }).pin).toBe(false);
    expect(line(300, 1, { ...row, shrunkItems: 40 }).pin).toBe(false);
    expect(line(300, 1, { ...row, icons: 2 }).pin).toBe(false);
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

  it.each([1, 1.3, 2])("leaves the title 42 dp beside a timer at font scale %s", (fontScale) => {
    const text = (value: string) => estimateTextWidth(value, 13 * fontScale);
    for (const width of [280, 304, 350, 380]) {
      for (const timer of ["59m", "9h 59m"]) {
        const { statusWord } = line(width, fontScale, { status: working(timer), badges: [] });
        const used = 7 + 19.5 + text(timer) + (statusWord ? text("Working") + 3.5 : 0);
        expect(width - 48 - 20 * fontScale - 7 - used).toBeGreaterThanOrEqual(42);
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

  it("is not smaller than the glyphs of DM Sans Bold", () => {
    // The advance widths in em, from the font file.
    const glyphs = { 0: 0.7, 6: 0.63, "#": 0.86, W: 1.02, "&": 0.78, _: 0.72, m: 0.94, o: 0.61 };
    for (const [glyph, width] of Object.entries(glyphs)) {
      expect(estimateTextWidth(glyph, 1), glyph).toBeGreaterThanOrEqual(width);
    }
    expect(estimateTextWidth("Woke", 1)).toBeGreaterThanOrEqual(2.81);
    expect(estimateTextWidth("Working", 1)).toBeGreaterThanOrEqual(4.1);
  });

  it("measures an accented letter as its base letter", () => {
    expect(estimateTextWidth("é", 1)).toBe(estimateTextWidth("e", 1));
    expect(estimateTextWidth("한", 1)).toBe(1);
  });
});

it("reserves one width for each range of a timer", () => {
  const minutes = (hour: boolean, tenHours: boolean) =>
    widestDurationMs({ hour, tenHours }) / 60_000;
  expect([minutes(false, false), minutes(true, false), minutes(true, true)]).toEqual([
    59, 599, 5999,
  ]);
});
