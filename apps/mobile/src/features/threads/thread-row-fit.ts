/** The parts of a row's title line that can give way, each as the width in dp that it frees. */
export interface ThreadRowFitInput {
  /** The width between the start of the title and the end of the line. */
  readonly available: number;
  /** The width the title gets before another part gives way. */
  readonly titleWidth: number;
  /** The width the title gets before the status gives its word. */
  readonly titleMinWidth: number;
  /** The parts that always stay: the status, the badge icons with their counts, and the gaps. */
  readonly fixed: number;
  readonly pin: number;
  /** The words of the badges. Their icons and counts are in `fixed`. */
  readonly badgeWords: number;
  readonly pullRequest: number;
  readonly statusWord: number;
  /** Below this width the word goes away instead of ending early. 0 when it always stays. */
  readonly statusWordMin: number;
}

export interface ThreadRowFit {
  readonly pin: boolean;
  readonly badgeWords: boolean;
  readonly pullRequest: boolean;
  readonly statusWord: boolean;
  /** Nothing else can give way, so the text of the status ends early. */
  readonly squeezed: boolean;
}

/** `min-w-12`, which each row title keeps. */
const TITLE_MIN_WIDTH = 42;

/** Says what gives way on a narrow title line, in order, until the title has its width. */
export function fitThreadRow(input: ThreadRowFitInput): ThreadRowFit {
  const fixed = input.fixed + input.statusWord;
  const fits = (parts: number, title: number) => fixed + parts + title <= input.available;
  const pin = fits(input.pin + input.badgeWords + input.pullRequest, input.titleWidth);
  const badgeWords = pin || fits(input.badgeWords + input.pullRequest, input.titleWidth);
  const pullRequest = badgeWords || fits(input.pullRequest, input.titleWidth);
  const shown =
    (pin ? input.pin : 0) +
    (badgeWords ? input.badgeWords : 0) +
    (pullRequest ? input.pullRequest : 0);
  const wordSpace = input.available - input.titleMinWidth - input.fixed - shown;
  // The word is the most useful part, so it stays until the title meets its hard minimum.
  const statusWord = wordSpace >= input.statusWordMin;
  return {
    // A part that this line does not hold cannot give way, wherever else the row shows it.
    pin: pin || input.pin === 0,
    badgeWords: badgeWords || input.badgeWords === 0,
    pullRequest: pullRequest || input.pullRequest === 0,
    statusWord: statusWord || input.statusWordMin === 0,
    squeezed: wordSpace < (statusWord || input.statusWordMin === 0 ? input.statusWord : 0),
  };
}

const WIDE_SCRIPT = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;

// The widest glyph of each class in DM Sans Bold, in em. The first match counts.
const GLYPH_WIDTHS: ReadonlyArray<readonly [RegExp, number]> = [
  [/[ .,:;'’|·!iljI]/, 0.31],
  [/[frt()/]/, 0.43],
  [/[acegh-kn-osu-vx-z+-]/, 0.62],
  [/[bdpq]/, 0.66],
  [/[0-9]/, 0.7],
  [/w/, 0.82],
  [/[mM#%]/, 0.94],
  [/[W@…]/, 1.05],
  [/[A-Z&_?]/, 0.78],
  [WIDE_SCRIPT, 1],
  [/[ЖШЩЮжшщюмМ]/, 0.95],
];
const OTHER_GLYPH_WIDTH = 0.75;

/** The width of bold text, a little too large so that a wrong estimate does not cut a word. */
export function estimateTextWidth(text: string, fontSize: number): number {
  // An accent does not widen its letter. NFC keeps a Hangul syllable whole.
  const plain = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC");
  let width = 0;
  for (const character of plain) {
    width += GLYPH_WIDTHS.find(([glyph]) => glyph.test(character))?.[1] ?? OTHER_GLYPH_WIDTH;
  }
  return width * fontSize;
}

export const HOUR_MS = 3_600_000;

/** The longest time that a timer shows until it passes its next range: 1 hour, then 10 hours. */
export function widestDurationMs(passed: { readonly hour: boolean; readonly tenHours: boolean }) {
  const minute = 60_000;
  return (passed.tenHours ? 100 : passed.hour ? 10 : 1) * HOUR_MS - minute;
}

// Widths of the row's own styles, in dp. One rem is 14 dp.
const ICON_GAP = 3.5;
const TRAILING_GAP = 5.25;
const LINE_GAP = 7;
const BADGE_PADDING = 10.5;
const BADGE_ICON = 11;
const ITEM_ICON = 12;
const LARGE_ICON = 16;
const NAME_MAX_WIDTH = 140;

export interface ThreadRowTrailing {
  /** The width between the start of the title and the end of the line. */
  readonly available: number;
  /** The title is on this line. */
  readonly holdsTitle: boolean;
  readonly titleFontSize: number;
  readonly labelFontSize: number;
  readonly status: {
    readonly icon: boolean;
    readonly text: string;
    /** The widest text of the timer after the word, or null for no timer. */
    readonly timer: string | null;
    /** The icon alone tells this status from the others while a time stands beside it. */
    readonly wordCanYield: boolean;
  } | null;
  /** The badges, with the count that stays when the words go. */
  readonly badges: ReadonlyArray<{ readonly label: string; readonly count: string }>;
  readonly pin: boolean;
  /** Icons without a text, such as queued messages. */
  readonly icons: number;
  /** The text of the pull request badge, or null when this line has none. */
  readonly pullRequest: string | null;
  /** The texts of the other items on this line that keep their width, each after an icon. */
  readonly items: ReadonlyArray<string>;
  /** What the shrinking items keep, such as the icon of a branch, with their gaps. */
  readonly shrunkItems: number;
}

/** Estimates the parts of a row's title line from their texts and says what gives way. */
export function fitThreadRowTrailing(row: ThreadRowTrailing): ThreadRowFit {
  const text = (value: string) => estimateTextWidth(value, row.labelFontSize);
  // The badges use the micro text role, 11 to the 13 of a label.
  const badgeText = (value: string) => estimateTextWidth(value, (row.labelFontSize * 11) / 13);
  const { status } = row;
  const statusWidth =
    status === null
      ? 0
      : (status.icon ? LARGE_ICON + ICON_GAP : 0) +
        (status.timer === null ? 0 : text(status.timer));
  const statusWord =
    status === null
      ? 0
      : text(status.text) + (status.timer !== null && status.text !== "" ? ICON_GAP : 0);
  const badges = row.badges.reduce(
    (sum, { count }) =>
      sum + BADGE_ICON + ICON_GAP + BADGE_PADDING + badgeText(count) + TRAILING_GAP,
    0,
  );
  const items = row.items.reduce(
    (sum, item) => sum + LARGE_ICON + ICON_GAP + Math.min(NAME_MAX_WIDTH, text(item)) + LINE_GAP,
    0,
  );
  return fitThreadRow({
    available: row.available,
    // Four letters and more, but not most of the line when the text is large.
    titleMinWidth: row.holdsTitle ? TITLE_MIN_WIDTH : 0,
    titleWidth: row.holdsTitle ? Math.min(4 * row.titleFontSize, 0.4 * row.available) : 0,
    fixed:
      LINE_GAP +
      statusWidth +
      badges +
      items +
      row.shrunkItems +
      row.icons * (ITEM_ICON + TRAILING_GAP),
    pin: row.pin ? BADGE_ICON + TRAILING_GAP : 0,
    badgeWords: row.badges.reduce(
      (sum, { label, count }) => sum + Math.max(0, badgeText(label) - badgeText(count)),
      0,
    ),
    pullRequest:
      row.pullRequest === null ? 0 : ITEM_ICON + ICON_GAP + text(row.pullRequest) + LINE_GAP,
    statusWord,
    statusWordMin:
      status === null || status.timer === null
        ? 0
        : status.wordCanYield
          ? statusWord
          : // A letter and the ellipsis.
            Math.min(statusWord, 2 * row.labelFontSize),
  });
}
