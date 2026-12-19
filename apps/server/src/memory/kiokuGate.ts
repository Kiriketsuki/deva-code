/**
 * Observation gate: exact TypeScript port of Kioku's `gate.py`.
 *
 * Drops every Unicode category `Cf` character and every Default_Ignorable_Code_Point,
 * applies NFKC normalization, drops invisible characters a second time (NFKC can
 * produce new invisibles such as U+3164 from U+FFA0), and trims whitespace.
 */

const DEFAULT_IGNORABLE: ReadonlyArray<readonly [number, number]> = [
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfff8],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

const FORMAT_CATEGORY_RE = /^\p{Cf}$/u;

export function isInvisibleChar(char: string): boolean {
  const code = char.codePointAt(0);
  if (code === undefined) return false;
  if (FORMAT_CATEGORY_RE.test(char)) return true;
  for (const [low, high] of DEFAULT_IGNORABLE) {
    if (code >= low && code <= high) return true;
  }
  return false;
}

function stripInvisible(text: string): string {
  let out = "";
  for (const char of text) {
    if (!isInvisibleChar(char)) {
      out += char;
    }
  }
  return out;
}

/** Drop invisible characters, NFKC-normalize, drop invisibles again, and trim. */
export function cleanText(text: string): string {
  if (typeof text !== "string") return "";
  const kept = stripInvisible(text);
  const normal = kept.normalize("NFKC");
  return stripInvisible(normal).trim();
}

/** Return the comparable agent name: clean, lowercase, the part before '@'. */
export function agentName(text: string): string {
  const cleaned = cleanText(text).toLowerCase();
  const atIndex = cleaned.indexOf("@");
  return (atIndex === -1 ? cleaned : cleaned.slice(0, atIndex)).trim();
}

/** Return why an observation must be refused, or null when it may pass. */
export function observationRefusal(author: string, judge: string, evidence: string): string | null {
  if (!agentName(judge)) {
    return "the judge is blank";
  }
  if (!cleanText(evidence)) {
    return "the evidence is blank";
  }
  if (agentName(judge) === agentName(author)) {
    return `judge '${judge}' is the author '${author}'`;
  }
  return null;
}

/** Return true when every evidence entry is non-blank after invisible stripping. */
export function hasValidEvidenceList(evidence: ReadonlyArray<string>): boolean {
  return evidence.length > 0 && evidence.every((entry) => cleanText(entry).length > 0);
}
