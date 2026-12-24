/** The parts of a row's title line that can give way, each as the width in dp that it frees. */
export interface ThreadRowFitInput {
  /** The width between the start of the title and the end of the line. */
  readonly available: number;
  /** The width the title gets before another part gives way. */
  readonly titleWidth: number;
  /** The parts that always stay: the status, the badge icons with their counts, and the gaps. */
  readonly fixed: number;
  readonly pin: number;
  /** The words of the badges. Their icons and counts are in `fixed`. */
  readonly badgeWords: number;
  readonly pullRequest: number;
  /** The word beside a running time, or 0 when the status needs its word. */
  readonly statusWord: number;
}

export interface ThreadRowFit {
  readonly pin: boolean;
  readonly badgeWords: boolean;
  readonly pullRequest: boolean;
  readonly statusWord: boolean;
  /** The width the title keeps, so a wrong estimate shrinks a badge before it cuts the status. */
  readonly titleMinWidth: number;
}

/** Three rem, the smallest title a row shows while anything else can still give way. */
export const THREAD_ROW_TITLE_MIN_WIDTH = 42;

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
  // The status is the most useful part, so its word stays until the title meets its hard minimum.
  const statusWord = fits(shown, THREAD_ROW_TITLE_MIN_WIDTH);
  const left = input.available - input.fixed - shown - (statusWord ? input.statusWord : 0);
  return {
    // A part that this line does not hold cannot give way, wherever else the row shows it.
    pin: pin || input.pin === 0,
    badgeWords: badgeWords || input.badgeWords === 0,
    pullRequest: pullRequest || input.pullRequest === 0,
    statusWord: statusWord || input.statusWord === 0,
    titleMinWidth: Math.max(0, Math.min(THREAD_ROW_TITLE_MIN_WIDTH, left)),
  };
}

const WIDE_SCRIPT = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;

function characterWidth(character: string): number {
  if (WIDE_SCRIPT.test(character)) return 1;
  if (character === " ") return 0.28;
  if (/[.,:;'’|·!iljI]/.test(character)) return 0.36;
  if (/[mwMWЖШЩЮжшщюмМ@%]/.test(character)) return 0.92;
  if (/\p{Lu}/u.test(character)) return 0.74;
  return 0.61;
}

/** The width of bold text, a little too large so that a wrong estimate does not cut a word. */
export function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const character of text) width += characterWidth(character);
  return width * fontSize;
}

const HOUR_MS = 3_600_000;

/**
 * The longest time a running timer shows in its present range. The row reserves its width, so it
 * draws again when the range changes and not on each tick.
 */
export function widestDurationMs(elapsedMs: number): number {
  const minute = 60_000;
  if (elapsedMs < HOUR_MS) return HOUR_MS - minute;
  if (elapsedMs < 10 * HOUR_MS) return 10 * HOUR_MS - minute;
  if (elapsedMs < 100 * HOUR_MS) return 100 * HOUR_MS - minute;
  return 1000 * HOUR_MS - minute;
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
  /** The texts of the other items on this line, each after an icon. */
  readonly items: ReadonlyArray<string>;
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
        (status.timer === null ? 0 : text(status.timer)) +
        (status.wordCanYield ? 0 : text(status.text));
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
    titleWidth: row.holdsTitle ? Math.min(4 * row.titleFontSize, 0.4 * row.available) : 0,
    fixed: LINE_GAP + statusWidth + badges + items + row.icons * (ITEM_ICON + TRAILING_GAP),
    pin: row.pin ? BADGE_ICON + TRAILING_GAP : 0,
    badgeWords: row.badges.reduce(
      (sum, { label, count }) => sum + Math.max(0, badgeText(label) - badgeText(count)),
      0,
    ),
    pullRequest:
      row.pullRequest === null ? 0 : ITEM_ICON + ICON_GAP + text(row.pullRequest) + LINE_GAP,
    statusWord: status?.wordCanYield ? text(`${status.text} `) : 0,
  });
}
