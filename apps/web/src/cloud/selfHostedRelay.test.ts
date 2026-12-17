import { describe, expect, it } from "@effect/vitest";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import { afterEach, vi } from "vite-plus/test";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  clearSelfHostedRelayConfig,
  deriveSelfHostedAccountId,
  disconnectSelfHostedRelaySession,
  hydrateSelfHostedRelaySession,
  readSelfHostedRelayConfig,
  saveSelfHostedRelayConfig,
} from "./selfHostedRelay";

function makeJwtWithSub(sub: string): string {
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub, aud: "deva-relay" })}.sig`;
}

describe("selfHostedRelay", () => {
  afterEach(() => {
    disconnectSelfHostedRelaySession();
    vi.unstubAllGlobals();
  });

  it.effect("saves, reads, hydrates, and clears self-hosted relay config via localStorage", () =>
    Effect.gen(function* () {
      const store = new Map<string, string>();
      vi.stubGlobal("window", {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => {
            store.set(key, value);
          },
          removeItem: (key: string) => {
            store.delete(key);
          },
        },
      });

      expect(
        saveSelfHostedRelayConfig({ relayUrl: "http://insecure.example.com", token: "abc" }),
      ).toBeNull();
      expect(readSelfHostedRelayConfig()).toBeNull();

      const jwt = makeJwtWithSub("user_vps");
      const saved = saveSelfHostedRelayConfig({
        relayUrl: "https://relay.example.com/",
        token: `  ${jwt} `,
      });
      expect(saved).toEqual({
        relayUrl: "https://relay.example.com",
        token: jwt,
      });

      const hydrated = hydrateSelfHostedRelaySession();
      expect(hydrated).toEqual({
        relayUrl: "https://relay.example.com",
        token: jwt,
      });
      const session = appAtomRegistry.get(managedRelaySessionAtom);
      expect(session?.accountId).toBe("user_vps");
      expect(session).not.toBeNull();
      expect(yield* session!.readClerkToken()).toBe(jwt);

      disconnectSelfHostedRelaySession();
      expect(readSelfHostedRelayConfig()).toBeNull();
      expect(appAtomRegistry.get(managedRelaySessionAtom)).toBeNull();
      clearSelfHostedRelayConfig();
    }),
  );

  it("falls back to self-hosted accountId for opaque static tokens", () => {
    expect(deriveSelfHostedAccountId("static-secret-token")).toBe("self-hosted");
    expect(deriveSelfHostedAccountId(makeJwtWithSub("user_alice"))).toBe("user_alice");
  });
});
