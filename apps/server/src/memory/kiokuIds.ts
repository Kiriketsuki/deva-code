// oxlint-disable effecttsgo/node-builtin-import -- Kioku IDs and timestamps need host identity and CSPRNG bytes.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";

import * as DateTime from "effect/DateTime";

export type KiokuIdPrefix = "E" | "F" | "P" | "A" | "S" | "R";

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const HOST_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
export const ACCOUNT_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const KIOKU_TS_PATTERN = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/;
export const KIOKU_ANY_ID_PATTERN = /^[a-z0-9][a-z0-9-]*\.[EFPASR]-[0-9A-HJKMNP-TV-Z]{16}$/;

let lastTimestampUs = 0n;

export function kiokuIdPattern(prefix: KiokuIdPrefix): RegExp {
  return new RegExp(`^[a-z0-9][a-z0-9-]*\\.${prefix}-[0-9A-HJKMNP-TV-Z]{16}$`);
}

function normalizeHost(raw: string): string {
  const firstLabel = raw.split(".", 1)[0] ?? "";
  const cleaned = firstLabel
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned : "unknown-host";
}

export function kiokuHost(): string {
  const envHost = process.env.KIOKU_HOST || process.env.SIM_HOST;
  return normalizeHost(envHost || NodeOS.hostname());
}

function encodeCrockfordB32(value: bigint, width: number): string {
  let remaining = value < 0n ? 0n : value;
  const chars = new Array<string>(width);
  for (let i = width - 1; i >= 0; i -= 1) {
    chars[i] = CROCKFORD_ALPHABET[Number(remaining & 31n)] ?? "0";
    remaining >>= 5n;
  }
  return chars.join("");
}

export function newKiokuId(prefix: KiokuIdPrefix, hostOverride?: string): string {
  const host = hostOverride ? normalizeHost(hostOverride) : kiokuHost();
  const stamp = encodeCrockfordB32(BigInt(DateTime.nowUnsafe().epochMilliseconds), 10);
  const randBytes = NodeCrypto.randomBytes(4);
  const rand30 = BigInt(randBytes.readUInt32BE(0) & 0x3fffffff);
  return `${host}.${prefix}-${stamp}${encodeCrockfordB32(rand30, 6)}`;
}

function formatUtcMicroseconds(epochUs: bigint): string {
  const ms = Number(epochUs / 1000n);
  const subMsUs = Number(((epochUs % 1000n) + 1000n) % 1000n);
  const isoMs = DateTime.formatIso(DateTime.makeUnsafe(ms));
  return `${isoMs.slice(0, -1)}${String(subMsUs).padStart(3, "0")}Z`;
}

/** Strictly increasing microsecond UTC timestamp matching YYYY-MM-DDTHH:MM:SS.ffffffZ. */
export function nowKiokuTs(): string {
  const currentUs = BigInt(DateTime.nowUnsafe().epochMilliseconds) * 1000n;
  lastTimestampUs = currentUs > lastTimestampUs ? currentUs : lastTimestampUs + 1n;
  return formatUtcMicroseconds(lastTimestampUs);
}

function daysInUtcMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

/** Validate both timestamp shape and real calendar date/time ranges. */
export function isValidKiokuTs(value: string): boolean {
  if (!KIOKU_TS_PATTERN.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInUtcMonth(year, month)) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  return true;
}

/**
 * A number that Python stores as a float. JSON.stringify writes `1` for 1.0, but Python writes
 * `1.0`, so a field that Python converts with `float()` must carry this marker to the encoder.
 */
export class PythonFloat {
  readonly value: number;
  constructor(value: number) {
    this.value = value;
  }
}

/** The text of Python `repr(float)`: a `.0` on whole numbers and a padded exponent. */
function formatPythonFloat(value: number): string {
  if (!Number.isFinite(value)) throw new Error("A kioku float must be finite.");
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 1e-4 || magnitude >= 1e16)) {
    const [mantissa = "", exponent = "0"] = value.toExponential().split("e");
    const sign = exponent.startsWith("-") ? "-" : "+";
    return `${mantissa}e${sign}${exponent.replace(/^[+-]/, "").padStart(2, "0")}`;
  }
  const text = String(value);
  return Number.isInteger(value) ? `${text}.0` : text;
}

/**
 * Canonical sorted-key JSON string. It matches the bytes of Python
 * `json.dumps(value, sort_keys=True, ensure_ascii=False)`, including the `", "` and `": "`
 * separators, so a `kioku.db` text column hashes the same in both writers.
 */
export function encodeSortedJson(value: unknown): string {
  if (value instanceof PythonFloat) return formatPythonFloat(value.value);
  if (Array.isArray(value)) {
    return `[${value.map(encodeSortedJson).join(", ")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members: Array<string> = [];
    for (const key of Object.keys(record).toSorted()) {
      const child = record[key];
      if (child !== undefined) {
        members.push(`${JSON.stringify(key)}: ${encodeSortedJson(child)}`);
      }
    }
    return `{${members.join(", ")}}`;
  }
  return JSON.stringify(value);
}

export function encodeJsonlEvent(event: Record<string, unknown>): string {
  return `${encodeSortedJson(event)}\n`;
}

export function slugifyKiokuName(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug;
}

export function defaultKiokuActor(): string {
  const envAgent = process.env.KIOKU_AGENT || process.env.SIM_AGENT;
  const base = envAgent && envAgent.trim().length > 0 ? envAgent.trim() : "deva";
  return base.includes("@") ? base : `${base}@${kiokuHost()}`;
}

export function normalizeKiokuAccount(account?: string): string {
  const raw = (account ?? process.env.KIOKU_ACCOUNT ?? process.env.SIM_ACCOUNT ?? "personal")
    .trim()
    .toLowerCase();
  return ACCOUNT_PATTERN.test(raw) ? raw : "personal";
}
