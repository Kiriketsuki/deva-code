import { decodeRelayJwt } from "@t3tools/shared/relayJwt";
import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SecureStore from "expo-secure-store";

const SELF_HOSTED_RELAY_STORE_KEY = "deva.cloud.self-hosted-relay.v1";

const SelfHostedRelayConfigSchema = Schema.Struct({
  relayUrl: Schema.String,
  token: Schema.String,
});
const SelfHostedRelayConfigJsonSchema = Schema.fromJsonString(SelfHostedRelayConfigSchema);
const decodeStoredConfig = Schema.decodeUnknownOption(SelfHostedRelayConfigJsonSchema);
const encodeStoredConfig = Schema.encodeSync(SelfHostedRelayConfigJsonSchema);

export interface MobileSelfHostedRelayConfig {
  readonly relayUrl: string;
  readonly token: string;
}

function normalizeConfig(input: {
  readonly relayUrl: string;
  readonly token: string;
}): MobileSelfHostedRelayConfig | null {
  const relayUrl = normalizeSecureRelayUrl(input.relayUrl);
  const token = input.token.trim();
  if (!relayUrl || !token) {
    return null;
  }
  return { relayUrl, token };
}

function readEnvDefaultConfig(): MobileSelfHostedRelayConfig | null {
  return normalizeConfig({
    relayUrl: process.env.EXPO_PUBLIC_DEVA_RELAY_URL ?? "",
    token: process.env.EXPO_PUBLIC_DEVA_RELAY_TOKEN ?? "",
  });
}

let currentSelfHostedConfig: MobileSelfHostedRelayConfig | null = readEnvDefaultConfig();

export function deriveSelfHostedAccountId(token: string): string {
  const claims = Effect.runSync(decodeRelayJwt(token).pipe(Effect.option));
  const sub = Option.isSome(claims) ? claims.value.sub : undefined;
  return typeof sub === "string" && sub.trim().length > 0 ? sub.trim() : "self-hosted";
}

export function getSelfHostedRelayConfigSync(): MobileSelfHostedRelayConfig | null {
  return currentSelfHostedConfig;
}

export function getSelfHostedRelayUrlSync(): string | null {
  return currentSelfHostedConfig?.relayUrl ?? null;
}

export async function loadSelfHostedRelayConfig(): Promise<MobileSelfHostedRelayConfig | null> {
  try {
    const raw = await SecureStore.getItemAsync(SELF_HOSTED_RELAY_STORE_KEY);
    if (raw) {
      const parsed = decodeStoredConfig(raw);
      if (Option.isSome(parsed)) {
        const normalized = normalizeConfig(parsed.value);
        if (normalized) {
          currentSelfHostedConfig = normalized;
          return normalized;
        }
      }
    }
  } catch {
    // Ignore SecureStore availability errors and fall back to env defaults.
  }
  const envDefault = readEnvDefaultConfig();
  currentSelfHostedConfig = envDefault;
  return envDefault;
}

export async function saveSelfHostedRelayConfig(input: {
  readonly relayUrl: string;
  readonly token: string;
}): Promise<MobileSelfHostedRelayConfig | null> {
  const normalized = normalizeConfig(input);
  if (!normalized) {
    return null;
  }
  currentSelfHostedConfig = normalized;
  await SecureStore.setItemAsync(SELF_HOSTED_RELAY_STORE_KEY, encodeStoredConfig(normalized));
  return normalized;
}

export async function clearSelfHostedRelayConfig(): Promise<void> {
  currentSelfHostedConfig = readEnvDefaultConfig();
  try {
    await SecureStore.deleteItemAsync(SELF_HOSTED_RELAY_STORE_KEY);
  } catch {
    // Ignore deletion errors.
  }
}
