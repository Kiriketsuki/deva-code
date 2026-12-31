// oxlint-disable effecttsgo/node-builtin-import -- Keep the lookup index free of manual fact text.
import * as NodeCrypto from "node:crypto";

// Normalize only for duplicate detection. The extractor still verifies the entire original turn.
export function botPreferenceKey(text: string) {
  const subject = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s.,-]+/g, " ")
    .trim()
    .replace(/^please /, "")
    .replace(/^(?:(?:i )?(?:prefer|like|use)|(?:my )?preference(?: is)?) /, "")
    .replace(/ please$/, "")
    .replace(/ themes$/, " theme");
  return NodeCrypto.createHash("sha256").update(subject).digest("hex");
}
