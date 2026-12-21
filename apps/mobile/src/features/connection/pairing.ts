import { readPairingAppLink, resolveRemotePairingTarget } from "@deva/shared/remote";
import * as Schema from "effect/Schema";
import { msg } from "gt-react-native";

import { markedTextEnglish, type MarkedText } from "@deva/client-runtime/errors";

function unwrapPairingLink(value: string): string {
  // Old Nitro QR codes use the same route and query as T3 Code.
  return readPairingAppLink(value.replace(/^t3nitro(?:-dev)?:/i, "t3code:")) ?? value;
}

function isIpLiteral(host: string): boolean {
  try {
    const hostname = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "");
    if (hostname.includes(":")) return true;

    const octets = hostname.split(".");
    return (
      octets.length === 4 &&
      octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
    );
  } catch {
    return false;
  }
}

export class PairingQrPayloadEmptyError extends Schema.TaggedError<PairingQrPayloadEmptyError>()(
  "PairingQrPayloadEmptyError",
  {},
) {
  override get message(): string {
    return markedTextEnglish(this.i18nMessage);
  }

  get i18nMessage(): MarkedText {
    return [msg("Scanned QR code did not contain a pairing URL.")];
  }
}

export function buildPairingUrl(host: string, code: string): string {
  const h = host.trim();
  const c = code.trim();
  if (!h) return "";
  if (!c) return h;

  try {
    const url = new URL(h.includes("://") ? h : `${isIpLiteral(h) ? "http" : "https"}://${h}`);
    // The code goes to the address shown, so a query cannot name another destination.
    url.search = "";
    url.hash = new URLSearchParams([["token", c]]).toString();
    return url.toString();
  } catch {
    return `${h}#token=${c}`;
  }
}

export function parsePairingUrl(url: string): { host: string; code: string } {
  const trimmed = url.trim();
  if (!trimmed.includes("?") && !trimmed.includes("#")) return { host: trimmed, code: "" };

  try {
    const target = resolveRemotePairingTarget({ pairingUrl: unwrapPairingLink(trimmed) });
    return { host: target.httpBaseUrl.replace(/\/$/, ""), code: target.credential };
  } catch {
    return { host: trimmed, code: "" };
  }
}

export function extractPairingUrlFromQrPayload(payload: string): string {
  const trimmed = payload.trim();
  if (!trimmed) {
    throw new PairingQrPayloadEmptyError({});
  }

  return unwrapPairingLink(trimmed);
}
