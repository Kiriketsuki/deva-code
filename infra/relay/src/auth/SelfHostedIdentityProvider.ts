import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import {
  IdentityProvider,
  IdentityProviderError,
  type IdentityUserEmails,
} from "./IdentityProvider.ts";

const HS256_HEADER = Base64Url.encode(
  new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })),
);

const SelfHostedJwtHeaderSchema = Schema.Struct({
  alg: Schema.Literal("HS256"),
});

const SelfHostedJwtPayloadSchema = Schema.Struct({
  sub: Schema.NonEmptyString,
  aud: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  iat: Schema.optionalKey(Schema.Number),
  exp: Schema.optionalKey(Schema.Number),
});

const decodeSelfHostedHeader = Schema.decodeUnknownOption(
  Schema.fromJsonString(SelfHostedJwtHeaderSchema),
);
const decodeSelfHostedPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(SelfHostedJwtPayloadSchema),
);
const isIdentityProviderError = Schema.is(IdentityProviderError);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface SelfHostedStaticTokenEntry {
  readonly token: string;
  readonly userId: string;
  readonly email?: string | null;
}

export interface SelfHostedIdentityOptions {
  readonly hmacSecret: Redacted.Redacted<string>;
  readonly audience: string;
  readonly staticTokens?: ReadonlyArray<SelfHostedStaticTokenEntry>;
}

export interface MintSelfHostedRelayTokenInput {
  readonly secret: string | Redacted.Redacted<string>;
  readonly sub: string;
  readonly audience: string;
  readonly email?: string | null;
  readonly ttlSeconds?: number;
  readonly nowSeconds?: number;
}

export interface VerifiedSelfHostedToken {
  readonly sub: string;
  readonly aud: unknown;
  readonly email: string | null;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  // Compare fixed-length SHA-256 digests so string length differences never leak timing.
  const digestA = sha256(textEncoder.encode(a));
  const digestB = sha256(textEncoder.encode(b));
  return timingSafeEqualBytes(digestA, digestB);
}

function hasAudience(aud: string | ReadonlyArray<string> | undefined, expected: string): boolean {
  if (aud === undefined) {
    return true;
  }
  return typeof aud === "string" ? aud === expected : aud.includes(expected);
}

/** Mint an HS256 JWT accepted by `layerSelfHosted` on a self-hosted relay. */
export function mintSelfHostedRelayToken(input: MintSelfHostedRelayTokenInput): string {
  const rawSecret = Redacted.isRedacted(input.secret) ? Redacted.value(input.secret) : input.secret;
  const nowSeconds =
    input.nowSeconds ?? Math.floor(Effect.runSync(Clock.currentTimeMillis) / 1_000);
  const ttlSeconds = input.ttlSeconds ?? 30 * 24 * 60 * 60;
  const payload = {
    sub: input.sub,
    aud: input.audience,
    ...(input.email ? { email: input.email } : {}),
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };
  const encodedPayload = Base64Url.encode(textEncoder.encode(JSON.stringify(payload)));
  const signingInput = `${HS256_HEADER}.${encodedPayload}`;
  const signature = hmac(sha256, textEncoder.encode(rawSecret), textEncoder.encode(signingInput));
  return `${signingInput}.${Base64Url.encode(signature)}`;
}

/** Parse and verify a self-hosted HS256 JWT or configured static bearer token. */
export function verifySelfHostedRelayToken(
  token: string,
  options: {
    readonly secret: string | Redacted.Redacted<string>;
    readonly audience: string;
    readonly staticTokens?: ReadonlyArray<SelfHostedStaticTokenEntry>;
    readonly nowSeconds?: number;
  },
): VerifiedSelfHostedToken {
  const trimmed = token.trim();
  if (trimmed.length === 0) {
    throw new IdentityProviderError({ operation: "verify_session_token", cause: "empty token" });
  }

  let matchedStatic: SelfHostedStaticTokenEntry | undefined;
  for (const entry of options.staticTokens ?? []) {
    if (timingSafeEqualStrings(trimmed, entry.token)) {
      matchedStatic = entry;
    }
  }
  if (matchedStatic !== undefined) {
    return {
      sub: matchedStatic.userId,
      aud: options.audience,
      email: matchedStatic.email ?? null,
    };
  }

  const parts = trimmed.split(".");
  if (parts.length !== 3) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "invalid token format",
    });
  }
  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "malformed JWT segments",
    });
  }

  const decodedHeaderResult = Base64Url.decode(headerSegment);
  if (
    Result.isFailure(decodedHeaderResult) ||
    Option.isNone(decodeSelfHostedHeader(textDecoder.decode(decodedHeaderResult.success)))
  ) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "unsupported JWT algorithm",
    });
  }

  const rawSecret = Redacted.isRedacted(options.secret)
    ? Redacted.value(options.secret)
    : options.secret;
  const expectedSig = hmac(
    sha256,
    textEncoder.encode(rawSecret),
    textEncoder.encode(`${headerSegment}.${payloadSegment}`),
  );
  const decodedSigResult = Base64Url.decode(signatureSegment);
  if (
    Result.isFailure(decodedSigResult) ||
    !timingSafeEqualBytes(decodedSigResult.success, expectedSig)
  ) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "invalid signature",
    });
  }

  const decodedPayloadResult = Base64Url.decode(payloadSegment);
  if (Result.isFailure(decodedPayloadResult)) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "invalid payload encoding",
    });
  }
  const payload = decodeSelfHostedPayload(textDecoder.decode(decodedPayloadResult.success));
  if (Option.isNone(payload)) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "invalid token claims",
    });
  }

  const claims = payload.value;
  if (!hasAudience(claims.aud, options.audience)) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "token audience mismatch",
    });
  }
  const nowSeconds =
    options.nowSeconds ?? Math.floor(Effect.runSync(Clock.currentTimeMillis) / 1_000);
  if (claims.exp !== undefined && nowSeconds >= claims.exp) {
    throw new IdentityProviderError({
      operation: "verify_session_token",
      cause: "token expired",
    });
  }

  return {
    sub: claims.sub,
    aud: claims.aud ?? options.audience,
    email: claims.email ?? null,
  };
}

/**
 * Self-hosted zero-Clerk IdentityProvider verifying HS256 JWTs and optional
 * configured static bearer tokens.
 */
export const layerSelfHosted = (options: SelfHostedIdentityOptions) =>
  Layer.sync(IdentityProvider, () => {
    const emailByUserId = new Map<string, string>();
    for (const entry of options.staticTokens ?? []) {
      if (entry.email) {
        emailByUserId.set(entry.userId, entry.email);
      }
    }

    const verify = Effect.fn("IdentityProvider.selfHosted.verify")(function* (
      token: string,
      operation: "verify_session_token" | "verify_oauth_token",
    ) {
      const nowMillis = yield* Clock.currentTimeMillis;
      return yield* Effect.try({
        try: () =>
          verifySelfHostedRelayToken(token, {
            secret: options.hmacSecret,
            audience: options.audience,
            ...(options.staticTokens ? { staticTokens: options.staticTokens } : {}),
            nowSeconds: Math.floor(nowMillis / 1_000),
          }),
        catch: (cause) =>
          isIdentityProviderError(cause) ? cause : new IdentityProviderError({ operation, cause }),
      });
    });

    return IdentityProvider.of({
      verifySessionToken: Effect.fn("IdentityProvider.selfHosted.verifySessionToken")(
        function* (token) {
          const verified = yield* verify(token, "verify_session_token");
          if (verified.email) {
            emailByUserId.set(verified.sub, verified.email);
          }
          return { sub: verified.sub, aud: verified.aud };
        },
      ),
      verifyOAuthToken: Effect.fn("IdentityProvider.selfHosted.verifyOAuthToken")(
        function* (token) {
          const verified = yield* verify(token, "verify_oauth_token");
          if (verified.email) {
            emailByUserId.set(verified.sub, verified.email);
          }
          return { sub: verified.sub };
        },
      ),
      getUserEmails: Effect.fn("IdentityProvider.selfHosted.getUserEmails")((userId) => {
        const email = emailByUserId.get(userId) ?? null;
        return Effect.succeed({
          primaryEmail: email,
          verifiedEmails: email ? [email] : [],
        } satisfies IdentityUserEmails);
      }),
    });
  });
