import { NonNegativeInt, ThreadId, type CoordinatorNeedsYouItem } from "@deva/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  constitutionChange,
  constitutionTuneOffer,
  currentConstitutionProposal,
  markHiddenCharacters,
  type ConstitutionChangeLine,
} from "./constitutionProposal.ts";

const SIGNS = { added: "+", removed: "-", same: " " } as const;
const show = (lines: ReadonlyArray<ConstitutionChangeLine>) =>
  lines.map((line) => (line.kind === "gap" ? `@${line.count}` : `${SIGNS[line.kind]}${line.text}`));
const numbered = (count: number, name = "Rule") =>
  Array.from({ length: count }, (_, index) => `${name} ${index + 1}`);

describe("constitutionChange", () => {
  it("shows removed and added lines with two lines around them", () => {
    const before = numbered(12);
    const after = before.with(5, "Rule six, shorter");
    expect(show(constitutionChange(before.join("\n"), after.join("\n")).lines)).toEqual([
      "@3",
      " Rule 4",
      " Rule 5",
      "-Rule 6",
      "+Rule six, shorter",
      " Rule 7",
      " Rule 8",
      "@4",
    ]);
  });

  it("shows a line that a gap of one would hide", () => {
    const before = numbered(9);
    const after = before.with(0, "First").with(6, "Seventh");
    const { lines } = constitutionChange(before.join("\n"), after.join("\n"));
    expect(lines.some((line) => line.kind === "gap")).toBe(false);
    expect(show(lines)).toContain(" Rule 4");
  });

  it("has only added lines for a new text and only removed lines for an empty one", () => {
    expect(show(constitutionChange("", "One\nTwo").lines)).toEqual(["+One", "+Two"]);
    expect(show(constitutionChange("One\nTwo", "").lines)).toEqual(["-One", "-Two"]);
  });

  it("shows a change of only white space or line ends", () => {
    expect(show(constitutionChange("One", "One\n").lines)).toEqual([" One", "+"]);
    expect(show(constitutionChange("One\r\nTwo", "One\nTwo").lines)).toEqual([
      "-One[U+000D]",
      "+One",
      " Two",
    ]);
  });

  it("loses no line of the two texts", () => {
    const before = "a\nb\n\nc\nd\nb\ne".split("\n");
    const after = "b\n\nx\nc\nb\nb\ne\nf".split("\n");
    const { lines } = constitutionChange(before.join("\n"), after.join("\n"));
    const without = (kind: "added" | "removed") =>
      lines.flatMap((line) => (line.kind === "gap" || line.kind === kind ? [] : [line.text]));
    expect(without("added")).toEqual(before);
    expect(without("removed")).toEqual(after);
  });

  it("stops the comparison of two very different long texts and says it", () => {
    const before = "a\n".repeat(8_000);
    const after = numbered(2_000).join("\n");
    const { lines, whole } = constitutionChange(before, after);
    expect(whole).toBe(true);
    expect(lines).toHaveLength(8_001 + 2_000);
    expect(constitutionChange("One", "Two").whole).toBe(false);
  });

  it("gives the same result when the comparison takes too much time", () => {
    // Each look at the clock is one minute later than the one before.
    let minutes = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (minutes += 1) * 60_000);
    try {
      const { lines, whole } = constitutionChange("One\nTwo\nThree", "One\n2\nThree\nFour");
      expect(whole).toBe(true);
      expect(show(lines)).toEqual(["-One", "-Two", "-Three", "+One", "+2", "+Three", "+Four"]);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("markHiddenCharacters", () => {
  it("shows characters that hide or turn a text", () => {
    expect(markHiddenCharacters("Merge \u202Eesuaceb\u202C\u200B now\u{E0041}")).toBe(
      "Merge [U+202E]esuaceb[U+202C][U+200B] now[U+E0041]",
    );
  });

  it.each([
    ["accents, scripts and tabs", "\tÜber 規則 مرحبا e\u0301"],
    ["a family", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"],
    ["a skin tone and a job", "\u{1F469}\u{1F3FD}\u200D\u{1F4BB}"],
    ["a red heart, a keycap and a flag", "\u2764\uFE0F 1\uFE0F\u20E3 \u{1F1F8}\u{1F1EC}"],
    ["a Persian word", "\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645"],
    ["a Sinhala word", "\u0DC1\u0DCA\u200D\u0DBB\u0DD3"],
  ])("keeps %s", (_name, text) => {
    expect(markHiddenCharacters(text)).toBe(text);
  });

  it.each([
    ["\u200C", "200C"],
    ["\u200D", "200D"],
    ["\uFE00", "FE00"],
    ["\uFE0F", "FE0F"],
    ["\u034F", "034F"],
    ["\u17B4", "17B4"],
    ["\u17B5", "17B5"],
    ["\u180B", "180B"],
    ["\u180D", "180D"],
    ["\u180F", "180F"],
    ["\u{1D173}", "1D173"],
    ["\u{1D17A}", "1D17A"],
    ["\u{E0101}", "E0101"],
  ])("marks a single hidden character %# in a Latin word", (character, code) => {
    expect(markHiddenCharacters(`mer${character}ge`)).toBe(`mer[U+${code}]ge`);
  });

  it("marks each run, also next to an emoji and between joining letters", () => {
    expect(markHiddenCharacters("a\uFE00\uFE01\u200Db")).toBe("a[U+FE00][U+FE01][U+200D]b");
    expect(markHiddenCharacters("\u0645\u200C\u200C\u0646")).toBe("\u0645[U+200C][U+200C]\u0646");
    expect(markHiddenCharacters("\u2764\uFE0F\uFE0F\uFE01")).toBe("\u2764\uFE0F[U+FE0F][U+FE01]");
    expect(markHiddenCharacters("\u{1F468}\u200D now")).toBe("\u{1F468}[U+200D] now");
  });
});

const HELPER = ThreadId.make("helper");
const TARGET = ThreadId.make("target");
const card = (id: string, status: "open" | "resolved", createdAt: string, threadId = HELPER) =>
  ({
    id,
    threadId,
    status,
    createdAt,
    constitutionProposal: { targetThreadId: TARGET, targetTitle: "Owner", baseRevision: 1 },
  }) as unknown as CoordinatorNeedsYouItem;

describe("currentConstitutionProposal", () => {
  it("prefers the open card, then the last closed one, and reads one thread only", () => {
    const old = card("old", "resolved", "2026-12-29T01:00:00.000Z");
    const last = card("last", "resolved", "2026-12-29T02:00:00.000Z");
    const open = card("open", "open", "2026-12-29T00:00:00.000Z");
    const other = card("other", "open", "2026-12-29T03:00:00.000Z", TARGET);
    const question = { ...card("question", "open", "2026-12-29T04:00:00.000Z") };
    delete (question as { constitutionProposal?: unknown }).constitutionProposal;
    expect(currentConstitutionProposal([old, last, open, other, question], HELPER)).toBe(open);
    expect(currentConstitutionProposal([last, old, other, question], HELPER)).toBe(last);
    expect(currentConstitutionProposal([other, question], HELPER)).toBeNull();
  });
});

describe("constitutionTuneOffer", () => {
  const thread = (
    id: ThreadId,
    tunesThreadId?: ThreadId,
    state: { archivedAt?: string; settledOverride?: "settled" } = {},
  ) => ({
    id,
    archivedAt: state.archivedAt ?? null,
    settledOverride: state.settledOverride ?? null,
    constitutionSummary: {
      threadRole: "none" as const,
      revision: NonNegativeInt.make(1),
      hasThreadDoc: false,
      ...(tunesThreadId ? { tunesThreadId } : {}),
    } as never,
  });

  it("starts a helper, or opens the open one", () => {
    const target = thread(TARGET);
    expect(constitutionTuneOffer(target, [target])).toBe("start");
    expect(constitutionTuneOffer(target, [target, thread(HELPER, TARGET)])).toBe("open");
    expect(constitutionTuneOffer(target, [thread(HELPER, ThreadId.make("other"))])).toBe("start");
  });

  it("does not open a helper that is settled or archived", () => {
    const target = thread(TARGET);
    const settled = thread(HELPER, TARGET, { settledOverride: "settled" });
    const archived = thread(HELPER, TARGET, { archivedAt: "2026-12-29T00:00:00.000Z" });
    expect(constitutionTuneOffer(target, [settled, archived])).toBe("start");
  });

  it("offers nothing for a helper, and says when the thread is closed", () => {
    expect(constitutionTuneOffer(null, [])).toBeNull();
    expect(constitutionTuneOffer(thread(HELPER, TARGET), [])).toBeNull();
    expect(
      constitutionTuneOffer(thread(TARGET, undefined, { settledOverride: "settled" }), []),
    ).toBe("closed");
  });
});
