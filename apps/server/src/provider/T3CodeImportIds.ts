import type { ProviderInstanceConfig } from "@deva/contracts";

/**
 * True when `value` holds no lone surrogate. Two ill-formed ids can encode to the same UTF-8 bytes,
 * and so to the same secret slot name.
 */
const isWellFormed = (value: string): boolean =>
  Buffer.from(value, "utf8").toString("utf8") === value;

/** A usage limit source id that names exactly one slot: well formed, not empty, not padded. */
export const isCanonicalSourceId = (id: string): boolean =>
  id !== "" && id.trim() === id && isWellFormed(id);

/**
 * True when two rows of one variable name disagree on whether they hold a secret. The save writes
 * the slot for the secret row and removes it for the plain row, so the import would lose the secret.
 */
export const hasMixedRows = (instance: ProviderInstanceConfig): boolean => {
  const secretByName = new Map<string, boolean>();
  for (const variable of instance.environment ?? []) {
    const secret = variable.sensitive === true;
    const seen = secretByName.get(variable.name);
    if (seen !== undefined && seen !== secret) return true;
    secretByName.set(variable.name, secret);
  }
  return false;
};
