import type {
  SwarmBoardMemberState,
  SwarmBoardMessage,
  SwarmBoardSnapshot,
  SwarmBoardStreamEvent,
} from "@deva/contracts";
import { AsyncResult } from "effect/reactivity";

// Mobile cannot import apps/web, so these helpers mirror apps/web/src/components/swarm/swarmBoard.logic.ts.

/** `start` is the token's offset in the post, which also keys it in a list. */
type SwarmMessageToken =
  | { readonly kind: "text"; readonly start: number; readonly value: string }
  | { readonly kind: "mention"; readonly start: number; readonly value: string }
  | { readonly kind: "all"; readonly start: number; readonly value: string };

const TOKEN_PATTERN = /@([A-Za-z0-9_][A-Za-z0-9_.-]*)/g;

/** Splits a post into plain text, `@mention` and `@all` tokens. */
export function tokenizeSwarmMessage(text: string): ReadonlyArray<SwarmMessageToken> {
  const tokens: Array<SwarmMessageToken> = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const start = match.index;
    // A token glued to a word, such as an e-mail address, stays plain text.
    if (start > 0 && /[A-Za-z0-9_]/.test(text.charAt(start - 1))) continue;
    if (start > cursor)
      tokens.push({ kind: "text", start: cursor, value: text.slice(cursor, start) });
    // A trailing dot ends a sentence, not the name.
    const name = (match[1] ?? "").replace(/\.+$/, "");
    const value = `@${name}`;
    tokens.push({ kind: name.toLowerCase() === "all" ? "all" : "mention", start, value });
    cursor = start + value.length;
  }
  if (cursor < text.length) tokens.push({ kind: "text", start: cursor, value: text.slice(cursor) });
  return tokens;
}

/** `@all`, or each named recipient, in the order the post names them. */
export function swarmRecipients(message: SwarmBoardMessage): ReadonlyArray<string> {
  return message.mentionsAll ? ["@all"] : message.mentions.map((name) => `@${name}`);
}

/** Board times are local `YYYY-MM-DD HH:MM:SS`, so a post shows its time of day. */
export function swarmPostTime(time: string): string {
  return time.split(" ")[1] ?? time;
}

export const SWARM_STATE_DOT_CLASS = {
  working: "bg-adaptive-emerald-600-400",
  waiting: "bg-adaptive-amber-700-400",
  killed: "bg-foreground-muted",
} as const satisfies Record<SwarmBoardMemberState, string>;

type SwarmStreamResult = AsyncResult.AsyncResult<SwarmBoardStreamEvent, unknown>;

export const streamSnapshot = (result: SwarmStreamResult): SwarmBoardSnapshot | null =>
  AsyncResult.getOrElse(result, () => null)?.snapshot ?? null;

/** Selectors return primitives, so a new post does not re-render the thread screen. */
export function selectSwarmWorkerCount(result: SwarmStreamResult): number | null {
  const snapshot = streamSnapshot(result);
  return snapshot === null
    ? null
    : snapshot.members.filter((member) => !member.isRoleWorker).length;
}

export function selectSwarmWorkingCount(result: SwarmStreamResult): number {
  return streamSnapshot(result)?.members.filter((member) => member.state === "working").length ?? 0;
}

export function selectSwarmWaitingCount(result: SwarmStreamResult): number {
  return streamSnapshot(result)?.members.filter((member) => member.state === "waiting").length ?? 0;
}

export interface RefreshedSwarmSnapshot {
  readonly baseEtag: string | null;
  readonly snapshot: SwarmBoardSnapshot | null;
}

/**
 * The snapshot to show: a manual refresh result stays on screen until the live stream moves past
 * the etag it had when the refresh started.
 */
export function resolveShownSnapshot(
  live: SwarmBoardSnapshot | null,
  refreshed: RefreshedSwarmSnapshot | null,
): SwarmBoardSnapshot | null {
  if (refreshed === null) return live;
  return refreshed.baseEtag === (live?.etag ?? null) ? refreshed.snapshot : live;
}
