/** The server gives this ID to the answer of a card, and no client can set `creationSource`. */
export const NEEDS_YOU_ANSWER_MESSAGE_PREFIX = "coord:needs-you:";

const MARK_AT_LINE_START = /^\[(?:needs-you|quota):\S+ r\d+\] /gm;

/** Tells the agent which card, and which version of it, an answer belongs to. */
export function needsYouAnswerMark(id: string, revision: number): string {
  return `[${id} r${revision}] `;
}

/** The text of a message as a person sees it. Only an answer that the server wrote loses its marks. */
export function withoutNeedsYouAnswerMarks(message: {
  readonly id?: string | undefined;
  readonly creationSource?: string | undefined;
  readonly text: string;
}): string {
  return message.creationSource === "server" &&
    message.id?.startsWith(NEEDS_YOU_ANSWER_MESSAGE_PREFIX) === true
    ? message.text.replace(MARK_AT_LINE_START, "")
    : message.text;
}
