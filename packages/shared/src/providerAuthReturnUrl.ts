import { isLoopbackHost } from "./preview.ts";

function readConfiguredHostedOrigin(): string | null {
  const processEnv =
    typeof process !== "undefined"
      ? (process.env as Record<string, string | undefined>)
      : undefined;
  const metaEnv = (import.meta as { readonly env?: Readonly<Record<string, string | undefined>> })
    .env;
  const raw =
    processEnv?.DEVA_HOSTED_APP_URL?.trim() ||
    processEnv?.T3CODE_HOSTED_APP_URL?.trim() ||
    metaEnv?.VITE_HOSTED_APP_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function providerAuthReturnUrl(
  value: string | undefined,
  allowedHostedOrigin: string | null = readConfiguredHostedOrigin(),
): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const desktop =
      ["devacode:", "devacode-dev:", "t3code:", "t3code-dev:"].includes(url.protocol) &&
      url.host === "app";
    const web =
      ["http:", "https:"].includes(url.protocol) &&
      (isLoopbackHost(url.hostname) ||
        (allowedHostedOrigin !== null && url.origin === allowedHostedOrigin));
    if (
      url.username ||
      url.password ||
      (!desktop && !web) ||
      (url.pathname !== "/welcome" &&
        url.pathname !== "/settings" &&
        !url.pathname.startsWith("/settings/"))
    )
      return undefined;
    for (const key of Array.from(url.searchParams.keys())) {
      if (
        url.pathname === "/welcome" ||
        !["machine", "project", "checkout", "environmentId", "instanceId"].includes(key)
      ) {
        url.searchParams.delete(key);
      }
    }
    if (url.pathname !== "/welcome" || !/^#agents:[\w-]+$/u.test(url.hash)) url.hash = "";
    return url.toString();
  } catch {
    return undefined;
  }
}
