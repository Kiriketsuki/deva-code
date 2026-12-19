import type {
  SwarmBoardMember,
  SwarmBoardMemberState,
  SwarmBoardMessage,
  SwarmBoardSnapshot,
  SwarmBoardStreamEvent,
} from "@deva/contracts";
import { AsyncResult } from "effect/reactivity";

export type SwarmBoardTab = "overview" | "board" | "roster";

export const SWARM_BOARD_TABS: ReadonlyArray<SwarmBoardTab> = ["overview", "board", "roster"];

/** `start` is the token's offset in the post, which also keys it in a list. */
export type SwarmMessageToken =
  | { readonly kind: "text"; readonly start: number; readonly value: string }
  | {
      readonly kind: "mention";
      readonly start: number;
      readonly value: string;
      readonly name: string;
    }
  | { readonly kind: "all"; readonly start: number; readonly value: string }
  | { readonly kind: "cite"; readonly start: number; readonly value: string; readonly seq: number };

const TOKEN_PATTERN = /@([A-Za-z0-9_][A-Za-z0-9_.-]*)|#(\d+)/g;

/** Splits a post into plain text, `@mention`, `@all` and `#<seq>` citation tokens. */
export function tokenizeSwarmMessage(text: string): ReadonlyArray<SwarmMessageToken> {
  const tokens: Array<SwarmMessageToken> = [];
  let cursor = 0;
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const start = match.index;
    // A token glued to a word, such as an e-mail address, stays plain text.
    if (start > 0 && /[A-Za-z0-9_]/.test(text.charAt(start - 1))) continue;
    if (start > cursor)
      tokens.push({ kind: "text", start: cursor, value: text.slice(cursor, start) });
    const [value, name, seq] = match;
    // A trailing dot ends a sentence, not the name.
    const trimmedName = name?.replace(/\.+$/, "");
    if (trimmedName !== undefined) {
      const token = `@${trimmedName}`;
      tokens.push(
        trimmedName.toLowerCase() === "all"
          ? { kind: "all", start, value: token }
          : { kind: "mention", start, value: token, name: trimmedName },
      );
      cursor = start + token.length;
    } else {
      tokens.push({ kind: "cite", start, value, seq: Number(seq) });
      cursor = start + value.length;
    }
  }
  if (cursor < text.length) tokens.push({ kind: "text", start: cursor, value: text.slice(cursor) });
  return tokens;
}

/** `@all`, or each named recipient, in the order the post names them. */
export function swarmRecipients(message: SwarmBoardMessage): ReadonlyArray<string> {
  return message.mentionsAll ? ["@all"] : message.mentions.map((name) => `@${name}`);
}

export function mentionsMember(message: SwarmBoardMessage, member: string | null): boolean {
  return member !== null && (message.mentionsAll || message.mentions.includes(member));
}

export function swarmStateDotClass(state: SwarmBoardMemberState): string {
  return state === "working"
    ? "bg-success"
    : state === "waiting"
      ? "bg-warning"
      : "bg-muted-foreground/50";
}

export function swarmStateFillClass(state: SwarmBoardMemberState): string {
  return state === "working"
    ? "fill-success"
    : state === "waiting"
      ? "fill-warning"
      : "fill-muted-foreground/50";
}

/** Members that do the swarm's work, without narrator or monitor role workers. */
function swarmWorkers(snapshot: SwarmBoardSnapshot): ReadonlyArray<SwarmBoardMember> {
  return snapshot.members.filter((member) => !member.isRoleWorker);
}

type SwarmStreamResult = AsyncResult.AsyncResult<SwarmBoardStreamEvent, unknown>;

const streamSnapshot = (result: SwarmStreamResult) =>
  AsyncResult.getOrElse(result, () => null)?.snapshot ?? null;

/** Header pill selectors return primitives, so a new post does not re-render the chat. */
export function selectSwarmWorkerCount(result: SwarmStreamResult): number | null {
  const snapshot = streamSnapshot(result);
  return snapshot === null ? null : swarmWorkers(snapshot).length;
}

export function selectSwarmWorkingCount(result: SwarmStreamResult): number {
  return streamSnapshot(result)?.members.filter((member) => member.state === "working").length ?? 0;
}

export function selectSwarmWaitingCount(result: SwarmStreamResult): number {
  return streamSnapshot(result)?.members.filter((member) => member.state === "waiting").length ?? 0;
}

/**
 * The snapshot to show: a manual refresh result stays on screen until the live stream moves past
 * the etag it had when the refresh started.
 */
export function resolveShownSnapshot(
  live: SwarmBoardSnapshot | null,
  refreshed: {
    readonly baseEtag: string | null;
    readonly snapshot: SwarmBoardSnapshot | null;
  } | null,
): SwarmBoardSnapshot | null {
  if (refreshed === null) return live;
  return refreshed.baseEtag === (live?.etag ?? null) ? refreshed.snapshot : live;
}

/** Board times are local `YYYY-MM-DD HH:MM:SS`, so a post shows its time of day. */
export function swarmPostTime(time: string): string {
  return time.split(" ")[1] ?? time;
}
