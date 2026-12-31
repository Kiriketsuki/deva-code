import { utf8ByteLength } from "@deva/contracts";

// Measure the complete JSON page, including escapes and the cursor of the last retained row.
export function botPage<A>(
  sequence: number,
  rows: readonly A[],
  more: boolean,
  cursor: (count: number) => string,
  memory = false,
  metadata: { saveFailed?: boolean } = {},
) {
  const limit = memory ? 20 : 25;
  const bytes = memory ? 12 * 1024 : 16 * 1024;
  const items: A[] = [];
  let nextCursor: string | undefined;
  for (const row of rows.slice(0, limit)) {
    items.push(row);
    const next = more || items.length < rows.length ? cursor(items.length) : undefined;
    if (
      utf8ByteLength(JSON.stringify({ ...metadata, sequence, items, nextCursor: next })) > bytes
    ) {
      items.pop();
      break;
    }
    nextCursor = next;
  }
  return { ...metadata, sequence, items, ...(nextCursor ? { nextCursor } : {}) };
}
