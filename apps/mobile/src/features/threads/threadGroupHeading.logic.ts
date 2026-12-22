import type { GroupQueueCounts } from "@deva/client-runtime/state/group-queues";
import type { ThreadListGroupHeading } from "@deva/client-runtime/state/thread-list";

export const QUEUE_COUNT_TARGET_SIZE = 44;

const MIN_NAME_WIDTH = 64;
const GAP = 8;
const SMALL_ICON_WIDTH = 11;
// The row padding, the pressable's end padding and the actions button on Android, the widest.
const FIXED_WIDTH = 20 + 4 + 4 + 48;
const GROUP_ICON_WIDTH = 18;
const DOT_WIDTH = 6;
/** One character of the 13 point labels at the end of the heading. */
const CHARACTER_WIDTH = 7.5;

export interface GroupHeadingParts {
  readonly dot: boolean;
  readonly pullRequests: boolean;
  readonly wakeLabel: boolean;
  readonly pin: boolean;
  readonly threadCount: boolean;
}

/**
 * What a heading shows beside its name. With a queue count, the parts leave in the order pull
 * requests, wake label, pin, thread count, until the name has a readable width. The accessibility
 * label keeps them. The red count replaces the attention dot, which says the same thing.
 */
export function resolveGroupHeadingParts(input: {
  readonly heading: Pick<
    ThreadListGroupHeading,
    "group" | "depth" | "dot" | "pullRequestCount" | "count" | "partial"
  >;
  readonly wakeLabel: string | undefined;
  readonly counts: GroupQueueCounts;
  /** The width of the whole heading row. */
  readonly width: number;
  readonly chevronWidth: number;
  readonly fontScale: number;
}): GroupHeadingParts {
  const { heading, wakeLabel, counts } = input;
  const targets = Number(counts.openNeedsYou > 0) + Number(counts.openWaits > 0);
  const labelWidth = (length: number) => length * CHARACTER_WIDTH * input.fontScale;
  const partial = heading.partial ? 1 : 0;
  const dot = heading.dot !== null && !(heading.dot === "attention" && counts.openNeedsYou > 0);
  // Least useful first.
  const optional = [
    {
      part: "pullRequests",
      shown: heading.pullRequestCount > 0,
      width: SMALL_ICON_WIDTH + 2 + labelWidth(String(heading.pullRequestCount).length + partial),
    },
    {
      part: "wakeLabel",
      shown: wakeLabel !== undefined,
      width: SMALL_ICON_WIDTH + 4 + labelWidth(wakeLabel?.length ?? 0),
    },
    {
      part: "pin",
      shown: heading.depth > 0 && heading.group.pinned === true,
      width: SMALL_ICON_WIDTH,
    },
    {
      part: "threadCount",
      shown: true,
      width: Math.max(12, labelWidth(String(heading.count).length + partial)),
    },
  ] as const;
  let nameWidth =
    input.width -
    FIXED_WIDTH -
    targets * QUEUE_COUNT_TARGET_SIZE -
    input.chevronWidth -
    GAP -
    (heading.group.icon ? GROUP_ICON_WIDTH + GAP : 0) -
    (dot ? DOT_WIDTH + GAP : 0) -
    optional.reduce((sum, entry) => sum + (entry.shown ? entry.width + GAP : 0), 0);
  const dropped = new Set<(typeof optional)[number]["part"]>();
  for (const entry of targets > 0 ? optional : []) {
    if (nameWidth >= MIN_NAME_WIDTH) break;
    if (!entry.shown) continue;
    dropped.add(entry.part);
    nameWidth += entry.width + GAP;
  }
  const shows = (part: (typeof optional)[number]["part"]) =>
    !dropped.has(part) && optional.some((entry) => entry.part === part && entry.shown);
  return {
    dot,
    pullRequests: shows("pullRequests"),
    wakeLabel: shows("wakeLabel"),
    pin: shows("pin"),
    threadCount: shows("threadCount"),
  };
}
