import { redactCredentialTokens } from "@deva/shared/credentials";

const ACP_STDERR_TAIL_MAX_CHARS = 4_096;
// Sentinels for an overflowing line: "\0" drops chunks until "\n"; "\0\n" marks nothing kept after it.
const DROPPING_PARTIAL_LINE = "\0";
const OMITTED_LINE_ONLY = "\0\n";
const OMITTED_LINE_NOTICE = "[stderr line omitted: exceeded 4096 chars]";

const PAIRING_URL_PATTERN = /https?:\/\/[^\s]*\/pair#[^\s]*/gi;
const SIGN_IN_URL_PATTERN = /https?:\/\/accounts\.google\.com[^\s]*/gi;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._\-+=/]+/gi;
const BASIC_AUTH_PATTERN = /\bAuthorization:\s*Basic\s+\S+/gi;
const API_KEY_HEADER_PATTERN = /\bx-api-key:\s*\S+/gi;

export function appendAcpStderrTail(current: string, chunk: string): string {
  const cleanChunk = chunk.replaceAll("\0", "");
  let next: string;
  if (current === DROPPING_PARTIAL_LINE) {
    const newline = cleanChunk.indexOf("\n");
    if (newline === -1) return DROPPING_PARTIAL_LINE;
    next = cleanChunk.slice(newline + 1);
    if (next.trim().length === 0) return OMITTED_LINE_ONLY;
  } else if (current === OMITTED_LINE_ONLY) {
    if (cleanChunk.trim().length === 0) return OMITTED_LINE_ONLY;
    next = cleanChunk;
  } else {
    next = `${current}${cleanChunk}`;
  }
  if (next.length <= ACP_STDERR_TAIL_MAX_CHARS) {
    return next;
  }
  const cut = next.length - ACP_STDERR_TAIL_MAX_CHARS;
  const sliced = next.slice(cut);
  if (next[cut - 1] === "\n") {
    return sliced.trim().length === 0 ? OMITTED_LINE_ONLY : sliced;
  }
  // Keep only whole lines after a cut so no dropped prefix can leave a secret's tail behind.
  const newline = sliced.indexOf("\n");
  if (newline === -1) return DROPPING_PARTIAL_LINE;
  const rest = sliced.slice(newline + 1);
  return rest.trim().length === 0 ? OMITTED_LINE_ONLY : rest;
}

export function sanitizeAcpStderrExcerpt(
  text: string,
  homeDirectory: string,
  environment: NodeJS.ProcessEnv = process.env,
): string {
  if (text === DROPPING_PARTIAL_LINE || text === OMITTED_LINE_ONLY) {
    return OMITTED_LINE_NOTICE;
  }
  let result = text.replaceAll("\0", "");
  const homes = [environment.HOME, environment.USERPROFILE, homeDirectory].filter(
    (value): value is string => typeof value === "string" && value.length > 1,
  );
  for (const home of new Set(homes)) {
    result = result.split(home).join("~");
  }
  result = result
    .replace(PAIRING_URL_PATTERN, "[pairing-url]")
    .replace(SIGN_IN_URL_PATTERN, "[sign-in-url]")
    .replace(BEARER_TOKEN_PATTERN, "Bearer [redacted]")
    .replace(BASIC_AUTH_PATTERN, "Authorization: Basic [redacted]")
    .replace(API_KEY_HEADER_PATTERN, "x-api-key: [redacted]");
  return redactCredentialTokens(result).trim();
}
