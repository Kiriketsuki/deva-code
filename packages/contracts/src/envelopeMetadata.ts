// Antigravity scans the whole prompt for `/command`, so word-joiners neutralize commands in metadata.
const QUOTED_SLASH_COMMAND = /(?<=^|\s)\/(?=[^\s/]+(?:\s|$))/gu;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]+/g;

export function sanitizeEnvelopeMetadata(value: string, maxLength = 160): string {
  const collapsed = value
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(QUOTED_SLASH_COMMAND, "/\u2060");
  return collapsed.length > maxLength
    ? `${collapsed.slice(0, maxLength).toWellFormed()}...`
    : collapsed;
}
