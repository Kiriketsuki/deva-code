import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Redacted from "effect/Redacted";

import { IdentityProvider } from "./IdentityProvider.ts";
import {
  layerSelfHosted,
  mintSelfHostedRelayToken,
  verifySelfHostedRelayToken,
} from "./SelfHostedIdentityProvider.ts";

const SECRET = "super-secret-self-hosted-relay-hmac-key";
const AUDIENCE = "deva-relay";

describe("SelfHostedIdentityProvider", () => {
  it("mints and verifies HS256 JWTs cleanly", () => {
    const token = mintSelfHostedRelayToken({
      secret: SECRET,
      sub: "user_alice",
      audience: AUDIENCE,
      email: "alice@example.com",
      nowSeconds: 1_700_000_000,
      ttlSeconds: 3_600,
    });

    const verified = verifySelfHostedRelayToken(token, {
      secret: SECRET,
      audience: AUDIENCE,
      nowSeconds: 1_700_000_100,
    });

    expect(verified).toEqual({
      sub: "user_alice",
      aud: AUDIENCE,
      email: "alice@example.com",
    });
  });

  it("rejects wrong secret, tampered payload, expired tokens, alg=none, and wrong audience", () => {
    const valid = mintSelfHostedRelayToken({
      secret: SECRET,
      sub: "user_alice",
      audience: AUDIENCE,
      nowSeconds: 1_700_000_000,
      ttlSeconds: 60,
    });

    expect(() =>
      verifySelfHostedRelayToken(valid, {
        secret: "wrong-secret",
        audience: AUDIENCE,
        nowSeconds: 1_700_000_010,
      }),
    ).toThrow();

    const [header, payload, sig] = valid.split(".");
    const tamperedPayload = Base64Url.encode(
      new TextEncoder().encode(
        JSON.stringify({ sub: "user_admin", aud: AUDIENCE, exp: 1_700_000_060 }),
      ),
    );
    expect(() =>
      verifySelfHostedRelayToken(`${header}.${tamperedPayload}.${sig}`, {
        secret: SECRET,
        audience: AUDIENCE,
        nowSeconds: 1_700_000_010,
      }),
    ).toThrow();

    expect(() =>
      verifySelfHostedRelayToken(valid, {
        secret: SECRET,
        audience: AUDIENCE,
        nowSeconds: 1_700_000_060,
      }),
    ).toThrow();

    const algNoneHeader = Base64Url.encode(
      new TextEncoder().encode(JSON.stringify({ alg: "none", typ: "JWT" })),
    );
    expect(() =>
      verifySelfHostedRelayToken(`${algNoneHeader}.${payload}.${sig}`, {
        secret: SECRET,
        audience: AUDIENCE,
        nowSeconds: 1_700_000_010,
      }),
    ).toThrow();

    expect(() =>
      verifySelfHostedRelayToken(valid, {
        secret: SECRET,
        audience: "other-audience",
        nowSeconds: 1_700_000_010,
      }),
    ).toThrow();
  });

  it.effect(
    "verifies configured static tokens and resolves user emails via Effect service layer",
    () =>
      Effect.gen(function* () {
        const provider = yield* IdentityProvider;
        const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
        const jwt = mintSelfHostedRelayToken({
          secret: SECRET,
          sub: "user_jwt",
          audience: AUDIENCE,
          email: "jwt@example.com",
          nowSeconds,
        });

        const sessionFromJwt = yield* provider.verifySessionToken(jwt);
        expect(sessionFromJwt).toEqual({ sub: "user_jwt", aud: AUDIENCE });

        const sessionFromStatic = yield* provider.verifySessionToken("static-tok-123");
        expect(sessionFromStatic).toEqual({ sub: "user_static", aud: AUDIENCE });

        const oauthFromStatic = yield* provider.verifyOAuthToken("static-tok-123");
        expect(oauthFromStatic).toEqual({ sub: "user_static" });

        expect(yield* provider.getUserEmails("user_static")).toEqual({
          primaryEmail: "static@example.com",
          verifiedEmails: ["static@example.com"],
        });
        expect(yield* provider.getUserEmails("user_jwt")).toEqual({
          primaryEmail: "jwt@example.com",
          verifiedEmails: ["jwt@example.com"],
        });
      }).pipe(
        Effect.provide(
          layerSelfHosted({
            hmacSecret: Redacted.make(SECRET),
            audience: AUDIENCE,
            staticTokens: [
              {
                userId: "user_static",
                email: "static@example.com",
                token: "static-tok-123",
              },
            ],
          }),
        ),
      ),
  );
});
