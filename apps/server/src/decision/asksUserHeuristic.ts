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

/** A `NEEDS YOU:` footer line that names an item, as opposed to "none" or "nothing new". */
const STATUS_FOOTER =
  /^[\s*_>-]*needs you[\s*_]*:[\s*_]*(?!(?:none|nothing|no\b|n\/a|-)|[\s.*_]*$)\S/imu;

/** The agent asks leave to act: these name the user even in a reply to an agent. */
const PERMISSION_QUESTION =
  /\b(?:should|shall|can|may) (?:i|we)\b|\bwant me to\b|\b(?:ok|okay|alright|fine) (?:to|if i|if we)\b|\bready for me to\b|\bgood to\b|\bany objections?\b|\bgo ahead\b|\bproceed\b|\bapprove\b/iu;

/** A question in the second person. In a reply to an agent, "you" may be that agent. */
const USER_QUESTION =
  /\b(?:do|would|could|can|will|did) you\b|\byour (?:call|preference|choice|decision)\b|\bwhich (?:one|option|approach)\b|\bwhat do you\b|^\W*want to\b|\bany (?:feedback|preference|thoughts)\b/iu;

/** A request with no question mark. */
const REQUEST =
  /\b(?:please|kindly) (?:approve|confirm|decide|choose|pick|reply|review|merge|run|sign in|tell me|check|test|provide|send|share|let me know)\b|\blet me know (?:which|whether|what|how|when|if you (?:want|would like|'d like|prefer))\b|\b(?:i|we) need (?:your|you to)\b|\b(?:waiting|waits?) (?:on|for) your\b|\bawaiting your\b|\b(?:ready|standing by) (?:for|on) your\b|\bon your go(?:-ahead)?\b|\buntil you (?:approve|confirm|merge|reply|answer)\b|\byou can (?:merge|approve)\b|\b(?:needs?|requires?) your (?:approval|decision|input|go-ahead|go|word|confirmation|review|answer|sign-off|merge)\b|\byour call\b|^\W*reply with\b|\btell me (?:which|whether|if|what)\b|\byou(?:'ll| will)? need to (?:approve|run|sign|merge|confirm|restart|install|provide|log in|choose|decide)\b|\bover to you\b|\bup to you\b/iu;

/**
 * A sentence that tells the user how they will hear later, points at a question another thread
 * or an existing card holds, states a plan, or reports that someone waits. It names the user
 * without asking anything here.
 */
const NOT_AN_ASK =
  /\b(?:ping|tell|notify|update|alert) you (?:when|once|if|the moment|as soon as)\b|\b(?:to|should|will|must) wait for your\b|\b(?:there|in that thread)\s*[.!]?$|\bcards?\b|\bneeds you\b|^\W*(?:i will|i'll)\b/iu;

/** Code, quoted lines and quoted text show words; they do not ask anything. */
const stripQuoted = (text: string): string =>
  text
    .replace(/```[\s\S]*?(?:```|$)/gu, " ")
    .replace(/`[^`\n]*`/gu, " ")
    .replace(/^\s*>.*$/gmu, " ")
    .replace(/"[^"\n]*"|“[^”\n]*”/gu, " ");

const sentencesOf = (text: string): ReadonlyArray<string> =>
  text
    .split(/(?<=[.!?])\s+|\n+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);

export function asksUser(text: string, trigger: AsksUserTrigger): AsksUserResult {
  const plain = stripQuoted(text);
  if (STATUS_FOOTER.test(plain)) return { asks: true, signal: "status footer" };
  for (const sentence of sentencesOf(plain)) {
    if (NOT_AN_ASK.test(sentence)) continue;
    if (sentence.endsWith("?")) {
      if (PERMISSION_QUESTION.test(sentence)) return { asks: true, signal: "permission question" };
      if (trigger === "human" && USER_QUESTION.test(sentence)) {
        return { asks: true, signal: "user question" };
      }
    }
    if (REQUEST.test(sentence)) return { asks: true, signal: "request" };
  }
  return NO_ASK;
}
