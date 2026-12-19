/** UTF-8 byte helpers that keep each rendered thread constitution section within a provider cap. */
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export function sliceUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) return "";
  if (utf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < text.length;) {
    const codePoint = text.codePointAt(i)!;
    const charLength = codePoint > 0xffff ? 2 : 1;
    const charBytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    i += charLength;
    end = i;
  }
  return text.slice(0, end);
}

function splitChunkWithinMaxBytes(chunk: string, maxBytes: number): ReadonlyArray<string> {
  if (utf8ByteLength(chunk) <= maxBytes) return [chunk];
  const parts: Array<string> = [];
  let remaining = chunk;
  while (remaining.length > 0) {
    if (utf8ByteLength(remaining) <= maxBytes) {
      parts.push(remaining);
      break;
    }
    const candidate = sliceUtf8Bytes(remaining, maxBytes);
    // Prefer breaking on a newline or whitespace inside the second half of the window.
    const minBreakIndex = Math.floor(candidate.length / 2);
    let cut = candidate.lastIndexOf("\n");
    if (cut < minBreakIndex) {
      cut = candidate.lastIndexOf(" ");
    }
    const splitAt = cut >= minBreakIndex ? cut : candidate.length;
    const piece = remaining.slice(0, splitAt).trimEnd();
    if (piece.length > 0) {
      parts.push(piece);
    }
    remaining = remaining.slice(splitAt).trimStart();
    if (splitAt === 0) {
      const forced = sliceUtf8Bytes(remaining, maxBytes);
      parts.push(forced);
      remaining = remaining.slice(forced.length);
    }
  }
  return parts;
}

export function splitThreadConstitutionSections(
  text: string,
  maxBytes: number,
): ReadonlyArray<string> {
  if (text.length === 0) return [];
  if (utf8ByteLength(text) <= maxBytes) return [text];

  const paragraphs = text.split(/\n{2,}/);
  const sections: Array<string> = [];
  let current = "";

  const flush = () => {
    if (current.length > 0) {
      sections.push(current);
      current = "";
    }
  };

  for (const rawParagraph of paragraphs) {
    const paragraph = rawParagraph.trim();
    if (paragraph.length === 0) continue;

    if (utf8ByteLength(paragraph) > maxBytes) {
      flush();
      for (const piece of splitChunkWithinMaxBytes(paragraph, maxBytes)) {
        sections.push(piece);
      }
      continue;
    }

    const joined = current.length === 0 ? paragraph : `${current}\n\n${paragraph}`;
    if (utf8ByteLength(joined) <= maxBytes) {
      current = joined;
    } else {
      flush();
      current = paragraph;
    }
  }
  flush();
  return sections;
}
