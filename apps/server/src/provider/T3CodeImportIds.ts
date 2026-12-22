import type { ProviderInstanceConfig } from "@deva/contracts";

/**
 * Names that a plain object treats as special. A settings save assigns entries by key, and
 * `__proto__` would set the prototype instead of an entry.
 */
const RESERVED_IDS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** ASCII only, so two distinct ids never encode to one secret file name. */
const SOURCE_ID = /^[A-Za-z0-9._-]{1,128}$/;

export const isReservedId = (id: string): boolean => RESERVED_IDS.has(id);

/** A usage limit source id from the allowlist: ASCII letters, digits, dot, underscore, hyphen. */
export const isAllowedSourceId = (id: string): boolean => SOURCE_ID.test(id) && !isReservedId(id);

/**
 * True when two environment rows share a name. The save gives each name one secret slot, so two
 * rows can schedule a write and a removal of that slot. The import refuses such an instance.
 */
export const hasDuplicateRows = (instance: ProviderInstanceConfig): boolean => {
  const names = (instance.environment ?? []).map((variable) => variable.name);
  return new Set(names).size !== names.length;
};
