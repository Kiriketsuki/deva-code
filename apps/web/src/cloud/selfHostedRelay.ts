import { setManagedRelaySession } from "@t3tools/client-runtime/relay";
import { decodeRelayJwt } from "@t3tools/shared/relayJwt";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { appAtomRegistry } from "../rpc/atomRegistry";

export const SELF_HOSTED_RELAY_STORAGE_KEY = "deva.selfHostedRelay.v1";

const SelfHostedRelayConfigSchema = Schema.Struct({
  relayUrl: Schema.String,
  token: Schema.String,
});
const SelfHostedRelayConfigJsonSchema = Schema.fromJsonString(SelfHostedRelayConfigSchema);
const decodeStoredConfig = Schema.decodeUnknownOption(SelfHostedRelayConfigJsonSchema);
const encodeStoredConfig = Schema.encodeSync(SelfHostedRelayConfigJsonSchema);

export interface SelfHostedRelayConfig {
  readonly relayUrl: string;
  readonly token: string;
}

function readBuildTimeSelfHostedConfig(): SelfHostedRelayConfig | null {
  const relayUrl = normalizeSecureRelayUrl(
    (import.meta.env.VITE_DEVA_RELAY_URL as string | undefined) ?? "",
  );
  const token = (import.meta.env.VITE_DEVA_RELAY_TOKEN as string | undefined)?.trim() ?? "";
  if (!relayUrl || !token) {
    return null;
  }
  return { relayUrl, token };
}

function normalizeConfig(input: {
  readonly relayUrl: string;
  readonly token: string;
}): SelfHostedRelayConfig | null {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  const token = input.token.trim();
  if (!relayUrl || !token) {
    return null;
  }
  return { relayUrl, token };
}

export function deriveSelfHostedAccountId(token: string): string {
  const claims = Effect.runSync(decodeRelayJwt(token).pipe(Effect.option));
  const sub = Option.isSome(claims) ? claims.value.sub : undefined;
  return typeof sub === "string" && sub.trim().length > 0 ? sub.trim() : "self-hosted";
}

export function readSelfHostedRelayConfig(): SelfHostedRelayConfig | null {
  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(SELF_HOSTED_RELAY_STORAGE_KEY);
      if (raw) {
        const parsed = decodeStoredConfig(raw);
        if (Option.isSome(parsed)) {
          const normalized = normalizeConfig(parsed.value);
          if (normalized) {
            return normalized;
          }
        }
      }
    } catch {
      // Ignore storage access restrictions and fall back to build-time defaults.
    }
  }
  return readBuildTimeSelfHostedConfig();
}

export function saveSelfHostedRelayConfig(input: {
  readonly relayUrl: string;
  readonly token: string;
}): SelfHostedRelayConfig | null {
  const normalized = normalizeConfig(input);
  if (!normalized) {
    return null;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SELF_HOSTED_RELAY_STORAGE_KEY, encodeStoredConfig(normalized));
    } catch {
      // Ignore quota/storage errors cleanly.
    }
  }
  return normalized;
}

export function clearSelfHostedRelayConfig(): void {
  if (typeof window !== "undefined") {
    try {
      window.localStorage.removeItem(SELF_HOSTED_RELAY_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }
}

export function hydrateSelfHostedRelaySession(): SelfHostedRelayConfig | null {
  const config = readSelfHostedRelayConfig();
  if (!config) {
    return null;
  }
  setManagedRelaySession(appAtomRegistry, {
    accountId: deriveSelfHostedAccountId(config.token),
    readClerkToken: async () => readSelfHostedRelayConfig()?.token ?? null,
  });
  return config;
}

export function disconnectSelfHostedRelaySession(): void {
  clearSelfHostedRelayConfig();
  setManagedRelaySession(appAtomRegistry, null);
}
