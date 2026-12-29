import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { describe, expect, it } from "vite-plus/test";

import {
  THREAD_FEED_MAINTAIN_SCROLL_AT_END,
  THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD,
} from "./threadFeedEndFollow";

const require = NodeModule.createRequire(import.meta.url);

interface ListInternals {
  readonly doMaintainScrollAtEnd: (
    ctx: unknown,
    options: { readonly immediate: boolean },
  ) => boolean;
  readonly checkAtBottom: (ctx: unknown) => void;
  readonly getContentSize: (ctx: unknown) => number;
  readonly settleUserScroll: (ctx: unknown) => void;
  readonly prepareMVCP: (
    ctx: unknown,
    dataChanged: boolean,
    source?: "item-size",
  ) => (() => void) | undefined;
}

// The end checks are internal to the patched bundle; expose them from the native build as seen on iOS.
function loadPatchedListInternals(): ListInternals {
  const webBundlePath = require.resolve("@legendapp/list/react-native");
  const bundlePath = NodePath.join(NodePath.dirname(webBundlePath), "react-native.js");
  const source = `${NodeFS.readFileSync(bundlePath, "utf8")}\nmodule.exports.internals = { checkAtBottom, settleUserScroll, prepareMVCP, doMaintainScrollAtEnd, getContentSize };`;
  const inert: object = new Proxy(function () {}, {
    get: (_target, key) => (key === Symbol.toPrimitive ? () => "" : inert),
    apply: () => inert,
    construct: () => inert,
  });
  const withInertFallback = (target: object) =>
    new Proxy(target, {
      get: (object, key) => (key in object ? Reflect.get(object, key) : inert),
    });
  const reactNative = withInertFallback({ Platform: withInertFallback({ OS: "ios" }) });
  const module = { exports: {} as { internals?: ListInternals } };
  NodeVM.compileFunction(source, ["exports", "require", "module"], { filename: bundlePath })(
    module.exports,
    (id: string) => (id === "react-native" ? reactNative : inert),
    module,
  );
  const internals = module.exports.internals;
  if (!internals) throw new Error(`list internals not found in ${bundlePath}`);
  return internals;
}

const { checkAtBottom, doMaintainScrollAtEnd, getContentSize, prepareMVCP } =
  loadPatchedListInternals();

// iPhone 17 Pro thread feed: header inset 116, composer inset 142.5, rows 693.29,
// so the end rests at -38.21 and the start at -116.
const scrollLength = 874;
const insetTop = 116;
const insetBottom = 142.5;
const contentSize = 835.79;

function createFeedList(scroll: number, rowsLength = contentSize - insetBottom) {
  const values = new Map<string, unknown>([["totalSize", rowsLength]]);
  const ctx = {
    values,
    listeners: new Map(),
    scrollAxisGap: 0,
    state: {
      queuedInitialLayout: true,
      didFinishInitialScroll: true,
      scroll,
      scrollLength,
      scheduledWork: { cancel: () => {}, has: () => false },
      props: {
        data: [{}],
        contentInset: { top: insetTop, bottom: insetBottom },
        maintainScrollAtEnd: THREAD_FEED_MAINTAIN_SCROLL_AT_END,
        maintainScrollAtEndThreshold: THREAD_FEED_MAINTAIN_SCROLL_AT_END_THRESHOLD,
        onEndReachedThreshold: 0.5,
      },
    },
  };
  return { ctx, values };
}

function isAtEnd(scroll: number, rowsLength?: number) {
  const { ctx, values } = createFeedList(scroll, rowsLength);
  checkAtBottom(ctx);
  return values.get("isAtEnd");
}

describe("patched LegendList end detection in the thread feed", () => {
  it("does not report the start edge as the end when content overflows below the header inset", () => {
    expect(isAtEnd(contentSize - scrollLength)).toBe(true);
    expect(isAtEnd(-insetTop, 758 - insetBottom), "content that exactly fits").toBe(true);

    expect(
      isAtEnd(-insetTop),
      "a feed pulled to its start edge (scroll -116) is 77.8pt from its end",
    ).toBe(false);
    expect(isAtEnd(-114), "a feed just below its start edge is 75.8pt from its end").toBe(false);
  });
});

interface FirstTurnRow {
  readonly id: string;
  readonly size: number;
  /** The list counts a guessed size until it has measured the row. */
  readonly guessed?: true;
}

// A first turn on Android: the sent message reserves the space that its rows leave free.
const viewport = 700;
const composer = 60;
const sentRows: ReadonlyArray<FirstTurnRow> = [
  { id: "message", size: 72 },
  { id: "fold", size: 42 },
];
const thinking: FirstTurnRow = { id: "thinking", size: 28 };
const guessedReply: FirstTurnRow = { id: "reply", size: 180, guessed: true };

const totalOf = (rows: ReadonlyArray<FirstTurnRow>) =>
  rows.reduce((total, row) => total + row.size, 0);
const indexById = (rows: ReadonlyArray<FirstTurnRow>) =>
  new Map(rows.map((row, index) => [row.id, index]));

interface FirstTurnOptions {
  readonly anchored?: boolean;
  /** What the keyboard scroll view says covers the list. Null means that it did not say. */
  readonly coveredEnd?: number | null;
  readonly followsEnd?: boolean;
  /** The rows that the reserved space was last updated for. */
  readonly reservedFor?: ReadonlyArray<FirstTurnRow>;
  readonly scroll?: number;
  /** The animated scroll to the end that a send starts is still running. */
  readonly scrollingToEnd?: boolean;
}

/** The list while it holds `before`, with the data and the sizes of `after` already set. */
function createFirstTurnList(
  before: ReadonlyArray<FirstTurnRow>,
  after: ReadonlyArray<FirstTurnRow>,
  options: FirstTurnOptions = {},
) {
  const {
    anchored = true,
    coveredEnd = composer,
    followsEnd = true,
    scrollingToEnd = false,
  } = options;
  const endSpace = anchored ? Math.max(0, viewport - totalOf(options.reservedFor ?? before)) : 0;
  const moves: number[] = [];
  const values = new Map<string, unknown>([
    ["totalSize", totalOf(before)],
    ["anchoredEndSpaceSize", endSpace],
    ["isFollowingEnd", followsEnd],
    ["readyToRender", true],
  ]);
  const state = {
    didContainersLayout: true,
    didFinishInitialScroll: true,
    idCache: after.map((row) => row.id),
    idsInView: [before[0]!.id],
    indexByKey: indexById(before),
    positions: before.map((_, index) => totalOf(before.slice(0, index))),
    previousIndexByKey: indexById(before),
    refScroller: { current: undefined },
    scroll: options.scroll ?? Math.max(0, totalOf(before) + endSpace - viewport),
    // The keyboard scroll view reports the reserved space back, some frames after it changed.
    contentInsetOverride: { bottom: endSpace },
    ...(coveredEnd === null ? {} : { viewabilityInsetEnd: coveredEnd }),
    ...(scrollingToEnd
      ? {
          scrollingTo: {
            index: before.length - 1,
            isScrollToEnd: true,
            itemSize: before.at(-1)!.size,
            viewPosition: 1,
          },
        }
      : {}),
    scrollAdjustHandler: {
      getAdjust: () => 0,
      requestAdjust: (move: number) => moves.push(move),
    },
    scrollHistory: [],
    scrollLength: viewport,
    scheduledWork: {
      cancel: () => {},
      frame: (run: () => void) => run(),
      has: () => false,
      microtask: () => {},
      timeout: () => {},
    },
    sizes: new Map(after.map((row) => [row.id, row.size])),
    sizesKnown: new Map(after.flatMap((row) => (row.guessed ? [] : [[row.id, row.size]]))),
    totalSize: totalOf(before),
    props: {
      ...(anchored ? { anchoredEndSpace: { anchorIndex: 0, anchorOffset: 0 } } : {}),
      anchoredEndSpaceOwner: "scroll",
      data: after,
      keyExtractor: (row: FirstTurnRow) => row.id,
      maintainScrollAtEnd: { animated: false, onDataChange: true, onItemLayout: true },
      maintainVisibleContentPosition: { data: true, size: true },
    },
  };
  const ctx = {
    listeners: new Map(),
    positionListeners: new Map(),
    scrollAxisGap: 0,
    scrollToEnd: () => Promise.resolve(),
    state,
    values,
  };
  const showNewRows = () => {
    state.indexByKey = indexById(after);
    state.totalSize = totalOf(after);
  };
  return { ctx, moves, showNewRows };
}

/** Every scroll the list writes when `before` becomes `after` while it holds its end. */
function scrollMoves(
  before: ReadonlyArray<FirstTurnRow>,
  after: ReadonlyArray<FirstTurnRow>,
  options: FirstTurnOptions & { readonly change?: "item-size" } = {},
) {
  const { ctx, moves, showNewRows } = createFirstTurnList(before, after, options);
  const applyMove = prepareMVCP(ctx, options.change === undefined, options.change);
  showNewRows();
  applyMove?.();
  return moves;
}

/** Where the end is when the list goes to it, with `after` measured before or after the request. */
function endsFollowed(
  before: ReadonlyArray<FirstTurnRow>,
  after: ReadonlyArray<FirstTurnRow>,
  options: FirstTurnOptions & { readonly rowsComeLater?: boolean } = {},
) {
  const { ctx, showNewRows } = createFirstTurnList(before, after, options);
  const ends: number[] = [];
  ctx.scrollToEnd = () => {
    ends.push(getContentSize(ctx) - viewport);
    return Promise.resolve();
  };
  if (options.rowsComeLater) {
    const { state } = ctx;
    const steps: Array<() => void> = [];
    state.scheduledWork.frame = (run) => steps.push(run);
    state.props.data = before;
    state.idCache = before.map((row) => row.id);
    state.sizesKnown = new Map(before.map((row) => [row.id, row.size]));
    doMaintainScrollAtEnd(ctx, { immediate: false });
    state.props.data = after;
    state.idCache = after.map((row) => row.id);
    state.sizesKnown = new Map(after.flatMap((row) => (row.guessed ? [] : [[row.id, row.size]])));
    showNewRows();
    for (const run of steps) run();
    return ends;
  }
  showNewRows();
  doMaintainScrollAtEnd(ctx, { immediate: true });
  return ends;
}

describe("patched LegendList end following in the first turn", () => {
  const started = [...sentRows, thinking];
  const replied = [...sentRows, guessedReply];
  const atMeasurement = { change: "item-size", reservedFor: started, scroll: 0 } as const;
  const overflowing = [...sentRows, { id: "history", size: 900 }];

  // regression: #477 the guessed size of the first reply row scrolled every row off the screen
  it("does not scroll by the guessed size of a row that fits in the reserved space", () => {
    expect(scrollMoves(started, replied)).toEqual([]);
  });

  it("does not scroll by the measured size before the reserved space shrinks", () => {
    const measured = [...sentRows, { id: "reply", size: 165 }];
    expect(scrollMoves(replied, measured, atMeasurement)).toEqual([]);
  });

  it("follows the end of the current rows when the reserved space is not updated yet", () => {
    const measured = [...sentRows, { id: "reply", size: 165 }];
    const tall = [...sentRows, { id: "reply", size: 1500 }];
    expect(endsFollowed(started, measured)).toEqual([0]);
    expect(endsFollowed(started, tall)).toEqual([totalOf(tall) - viewport + composer]);
  });

  it("follows the end of the current rows when a row comes before a planned scroll", () => {
    const later = { rowsComeLater: true };
    const measured = [...sentRows, { id: "reply", size: 165 }];
    expect(endsFollowed(started, measured, later)).toEqual([0]);
    expect(endsFollowed(started, replied, later), "it waits for the size of the row").toEqual([]);
  });

  it("ignores an old reserved space that the keyboard scroll view reports late", () => {
    const code = [...sentRows, { id: "reply", size: 544 }];
    expect(endsFollowed(started, code)).toEqual([totalOf(code) - viewport + composer]);
    expect(endsFollowed(started, code, { coveredEnd: 300 }), "with the keyboard open").toEqual([
      totalOf(code) - viewport + 300,
    ]);
  });

  it("uses the reported inset when the scroll view does not say what covers the list", () => {
    const code = [...sentRows, { id: "reply", size: 544 }];
    expect(endsFollowed(started, code, { coveredEnd: null })).toEqual([
      totalOf(code) - viewport + (viewport - totalOf(started)),
    ]);
  });

  it("follows the end of the current rows while an instant scroll to the end still runs", () => {
    const measured = [...sentRows, { id: "reply", size: 165 }];
    expect(endsFollowed(started, measured, { scrollingToEnd: true })).toEqual([0]);
  });

  it("does not scroll by the guessed size while the send still scrolls to the end", () => {
    expect(scrollMoves(started, replied, { scrollingToEnd: true })).toEqual([]);
  });

  it("goes to the end once when a reply taller than the screen is measured", () => {
    const tall = [...sentRows, { id: "reply", size: 1500 }];
    expect(scrollMoves(started, replied)).toEqual([]);
    expect(scrollMoves(replied, tall, atMeasurement)).toEqual([
      totalOf(tall) - viewport + composer,
    ]);
  });

  it("gives the same end to a row change and to the step that follows the end", () => {
    // A reply of 560 leaves less reserved space than the composer covers.
    for (const size of [165, 560, 1500]) {
      const measured = [...sentRows, { id: "reply", size }];
      const [move = 0] = scrollMoves(replied, measured, atMeasurement);
      expect(endsFollowed(started, measured), `a reply of ${size}`).toEqual([move]);
    }
  });

  it("follows a row it never measures once the reserved space is used up", () => {
    expect(scrollMoves(overflowing, [...overflowing, guessedReply])).toEqual([180]);
    const stuck = [...sentRows, { id: "empty", size: 180, guessed: true } as const];
    const next = [...stuck, { id: "next", size: 900 }];
    const [move] = scrollMoves(stuck, next);
    expect(move).toBeGreaterThanOrEqual(totalOf(sentRows) + 900 - viewport);
  });

  it("follows a measured row past the end of the screen", () => {
    expect(scrollMoves(overflowing, [...overflowing, { id: "tool", size: 28 }])).toEqual([28]);
  });

  it("leaves a person who scrolled up where they are", () => {
    const away = { followsEnd: false, scroll: 40 };
    expect(scrollMoves(overflowing, [...overflowing, guessedReply], away)).toEqual([]);
  });

  it("still follows the guessed size in a list without a reserved space", () => {
    const rows = [...overflowing, guessedReply];
    expect(scrollMoves(overflowing, rows, { anchored: false })).toEqual([180]);
  });
});
