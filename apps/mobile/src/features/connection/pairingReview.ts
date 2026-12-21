import { readPairingAppLink, resolveRemotePairingTarget } from "@deva/shared/remote";

import { buildPairingUrl, extractPairingUrlFromQrPayload } from "./pairing";

export type PairingDraft = { readonly host: string; readonly code: string };

function resolveDestination(url: URL) {
  if (url.username || url.password) return null;
  const target = resolveRemotePairingTarget({ pairingUrl: url.href });
  const computer = new URL(target.httpBaseUrl);
  if (computer.username || computer.password) return null;
  return { host: computer.origin, code: target.credential };
}

export function readPairingLink(value: string): PairingDraft | null {
  try {
    const raw = value.trim();
    const link = readPairingAppLink(raw) ?? extractPairingUrlFromQrPayload(raw);
    if (link !== raw) {
      const wrapper = new URL(raw);
      if (
        wrapper.host !== "pair" ||
        !["", "/"].includes(wrapper.pathname) ||
        wrapper.searchParams.getAll("pairingUrl").length !== 1 ||
        wrapper.username ||
        wrapper.password
      )
        return null;
    }
    // The shared resolver also accepts plain addresses. Check the pairing route before it discards the path.
    const url = new URL(link);
    if (url.pathname !== "/pair" && url.pathname !== "/pair/") return null;
    const hosts = url.searchParams.getAll("host");
    if (hosts.length > 1 || (hosts.length === 1 && !hosts[0]?.trim())) return null;
    const tokens =
      url.searchParams.getAll("token").length +
      new URLSearchParams(url.hash.slice(1)).getAll("token").length;
    if (tokens !== 1) return null;
    return resolveDestination(url);
  } catch {
    return null;
  }
}

export function changeAddress(value: string, previousCode: string): PairingDraft | null {
  const trimmed = value.trim();
  if (
    /[?#@]/.test(trimmed) ||
    /\/pair\/?$/.test(trimmed) ||
    /^(?:devacode|t3code|t3nitro)(?:-[a-z]+)?:/i.test(trimmed)
  ) {
    return readPairingLink(value);
  }
  return { host: value, code: previousCode };
}

export function reviewPairing({ host, code }: PairingDraft) {
  if (!host.trim() || !code.trim() || /[?#@]/.test(host)) return null;
  try {
    const url = new URL(buildPairingUrl(host, code));
    if (url.pathname !== "/") return null;
    const target = resolveDestination(url);
    if (!target) return null;
    return { host: target.host, pairingUrl: buildPairingUrl(target.host, target.code) };
  } catch {
    return null;
  }
}
