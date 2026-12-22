/**
 * The deterministic tier for one question: does a final reply ask the user to decide, confirm,
 * approve or act? It runs on every completed Owner and Orch turn, so it calls no model. It is
 * tuned for few false positives: a miss costs nothing new, and a false hit costs one short turn.
 */

/** Who started the turn. An agent or a server event never reads the reply, so a bare "you" there is not the user. */
export type AsksUserTrigger = "human" | "agent" | "system";

export type AsksUserSignal = "status footer" | "permission question" | "user question" | "request";

export interface AsksUserResult {
  readonly asks: boolean;
  readonly signal: AsksUserSignal | null;
}

const NO_ASK: AsksUserResult = { asks: false, signal: null };

// Each pattern reads one line or one sentence with no nested, overlapping or line-crossing
// quantifier, so the server event loop spends linear time on a long reply.

/** Markdown marks that can wrap a footer label or its value. */
const FOOTER_LEAD = /^[ \t*_>#-]*/u;
const FOOTER_PAD = /^[ \t*_]*/u;
/** A footer value that names nothing, such as "none" or a bare "..." placeholder. */
const FOOTER_EMPTY_VALUE = /^(?:none\b|nothing\b|no\b|n\/a\b|-|(?:\.{2,}|…)$|$)/iu;

/** The agent asks leave to act: these name the user even in a reply to an agent. */
const PERMISSION_QUESTION =
  /\b(?:should|shall|can|may) (?:i|we)\b|\bwant me to\b|\b(?:ok|okay|alright|fine) (?:to|if i|if we)\b|\bready for me to\b|\bgood to\b|\bany objections?\b|\bgo ahead\b|\bproceed\b|\bapprove\b/iu;

/** A question in the second person. In a reply to an agent, "you" may be that agent. */
const USER_QUESTION =
  /\b(?:do|would|could|can|will|did) you\b|\byour (?:call|preference|choice|decision)\b|\bwhich (?:one|option|approach)\b|\bwhat do you\b|^\W*want to\b|\bany (?:feedback|preference|thoughts)\b/iu;

/**
 * A request for an act only a person can do: approve, merge, sign in or decide. It names the user
 * even in a reply to an agent, because no agent holds that authority. An agent can confirm a
 * result, so "please confirm" is a request in the second person.
 */
const AUTHORITY_REQUEST =
  /\b(?:please|kindly) (?:approve|decide|merge|sign in)\b|\b(?:waiting|waits?) (?:on|for) your\b|\bawaiting your\b|\b(?:ready|standing by) (?:for|on) your\b|\bon your go(?:-ahead)?\b|\buntil you (?:approve|confirm|merge|reply|answer)\b|\byou can (?:merge|approve)\b|\b(?:needs?|requires?) your (?:approval|decision|input|go-ahead|go|word|confirmation|review|answer|sign-off|merge)\b|\byou(?:'ll| will)? need to (?:approve|sign|merge|confirm|log in|choose|decide)\b|\bover to you\b/iu;

/** A request in the second person with no question mark. In a reply to an agent, "you" may be that agent. */
const USER_REQUEST =
  /\b(?:please|kindly) (?:choose|confirm|pick|reply|review|run|tell me|check|test|provide|send|share|let me know)\b|\blet me know (?:which|whether|what|how|when|if you (?:want|would like|'d like|prefer))\b|\b(?:i|we) need (?:your|you to)\b|\byour call\b|^\W*reply with\b|\btell me (?:which|whether|if|what)\b|\byou(?:'ll| will)? need to (?:run|restart|install|provide)\b|\bup to you\b/iu;

/**
 * A sentence that tells the user how they will hear later, points at a question another thread
 * or an existing card holds, states a plan, says that nothing waits, or reports that someone
 * waits. It names the user without asking anything here.
 */
const NOT_AN_ASK =
  /\b(?:ping|tell|notify|update|alert) you (?:when|once|if|the moment|as soon as)\b|\b(?:to|should|will|must) wait for your\b|\b(?:there|in that thread)\s*[.!]?$|\bneeds you card\b|\bcard (?:names|holds|asks|says|has)\b|\b(?:answer|answered|answers|in|on|via|that|this) (?:the )?card\b|\bneeds you\b|^\W*(?:i will|i'll)\b|\b(?:no longer|not|never) (?:need|needs|require|requires|wait|waits|waiting)\b|n't (?:need|require|wait|waiting)\b/iu;

/** Code fences, inline code, quoted lines and quoted text show words. They do not ask anything. */
const FENCED_BLOCK = /(?:```|~~~)[^]*?(?:```|~~~|$)/gu;
const INLINE_CODE = /`[^`\n]*`/gu;
const QUOTED_LINE = /^[ \t]*>.*$/gmu;
// Each quote form stops at its own opening mark too, so an unmatched mark scans only to the next one.
const DOUBLE_QUOTED = /"[^"\n]*"|“[^“”\n]*”/gu;
// A single quote opens only after a non-letter and closes only before one, so apostrophes stay.
const SINGLE_QUOTED = /(?<![\p{L}\p{N}])'[^'\n]+'(?![\p{L}\p{N}])|‘[^‘’\n]*’/gu;

/** Every pattern of this module, for the linear-time test. */
export const ASKS_USER_PATTERNS: ReadonlyArray<RegExp> = [
  FOOTER_LEAD,
  FOOTER_PAD,
  FOOTER_EMPTY_VALUE,
  PERMISSION_QUESTION,
  USER_QUESTION,
  AUTHORITY_REQUEST,
  USER_REQUEST,
  NOT_AN_ASK,
  FENCED_BLOCK,
  INLINE_CODE,
  QUOTED_LINE,
  DOUBLE_QUOTED,
  SINGLE_QUOTED,
];

const stripQuoted = (text: string): string =>
  text
    .replace(FENCED_BLOCK, " ")
    .replace(INLINE_CODE, " ")
    .replace(QUOTED_LINE, " ")
    .replace(DOUBLE_QUOTED, " ")
    .replace(SINGLE_QUOTED, " ");

const FOOTER_LABEL = "needs you";

/** A `NEEDS YOU:` footer line that names an item, as opposed to "none" or "nothing new". */
const isStatusFooter = (line: string): boolean => {
  const label = line.replace(FOOTER_LEAD, "");
  if (label.slice(0, FOOTER_LABEL.length).toLowerCase() !== FOOTER_LABEL) return false;
  const colon = label.slice(FOOTER_LABEL.length).replace(FOOTER_PAD, "");
  if (!colon.startsWith(":")) return false;
  const value = colon.slice(1).replace(FOOTER_PAD, "").trimEnd();
  return !FOOTER_EMPTY_VALUE.test(value);
};

const sentencesOf = (text: string): ReadonlyArray<string> =>
  text
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);

export function asksUser(text: string, trigger: AsksUserTrigger): AsksUserResult {
  const plain = stripQuoted(text);
  if (plain.split("\n").some(isStatusFooter)) return { asks: true, signal: "status footer" };
  const human = trigger === "human";
  for (const sentence of sentencesOf(plain)) {
    if (NOT_AN_ASK.test(sentence)) continue;
    if (sentence.endsWith("?")) {
      if (PERMISSION_QUESTION.test(sentence)) return { asks: true, signal: "permission question" };
      if (human && USER_QUESTION.test(sentence)) return { asks: true, signal: "user question" };
    }
    if (AUTHORITY_REQUEST.test(sentence) || (human && USER_REQUEST.test(sentence))) {
      return { asks: true, signal: "request" };
    }
  }
  return NO_ASK;
}
