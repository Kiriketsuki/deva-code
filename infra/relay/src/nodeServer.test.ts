import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";

import * as Crypto from "../testkit/story/Crypto.ts";
import { mintSelfHostedRelayToken } from "./auth/SelfHostedIdentityProvider.ts";
import { parseStaticTokensEnv, startSelfHostedRelay } from "./nodeServer.ts";

describe("self-hosted VPS relay server", () => {
  it("parses RELAY_STATIC_TOKENS entries", () => {
    expect(parseStaticTokensEnv("user_a:tok-1, user_b:b@example.com:tok:with:colon")).toEqual([
      { userId: "user_a", token: "tok-1" },
      { userId: "user_b", email: "b@example.com", token: "tok:with:colon" },
    ]);
  });

  it.effect(
    "serves /health, enforces bearer JWT auth, links publish-only hosts, and persists across restarts",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const http = yield* HttpClient.HttpClient;
        const dataDir = yield* fs.makeTempDirectoryScoped({ prefix: "deva-relay-node-test-" });
        const authSecret = "test-self-hosted-relay-secret-32chars";

        const firstPublicKey = yield* Effect.scoped(
          Effect.gen(function* () {
            const started = yield* startSelfHostedRelay({
              dataDir,
              host: "127.0.0.1",
              port: 0,
              relayIssuer: Crypto.TEST_RELAY_ISSUER,
              authSecret,
              enableCron: false,
            });

            const healthRes = yield* http.get(`${started.url}/health`);
            expect(healthRes.status).toBe(200);
            expect(yield* healthRes.json).toEqual({
              ok: true,
              service: "relay",
            });

            const unauthRes = yield* http.get(`${started.url}/v1/environments`);
            expect(unauthRes.status).toBe(401);

            const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
            const token = mintSelfHostedRelayToken({
              secret: authSecret,
              sub: "user_self_hosted",
              audience: "deva-relay",
              nowSeconds,
            });

            const emptyRes = yield* HttpClientRequest.get(`${started.url}/v1/environments`).pipe(
              HttpClientRequest.bearerToken(token),
              http.execute,
            );
            expect(emptyRes.status).toBe(200);
            expect(yield* emptyRes.json).toEqual({ environments: [] });

            const challengeRes = yield* HttpClientRequest.post(
              `${started.url}/v1/client/environment-link-challenges`,
            ).pipe(
              HttpClientRequest.bearerToken(token),
              HttpClientRequest.bodyJsonUnsafe({
                notificationsEnabled: false,
                liveActivitiesEnabled: false,
                managedTunnelsEnabled: false,
              }),
              http.execute,
            );
            expect(challengeRes.status).toBe(200);
            const { challenge } = (yield* challengeRes.json) as { readonly challenge: string };

            const hostIdentity = Crypto.makeTestHost(EnvironmentId.make("env-self-hosted-1"));
            const proof = yield* Crypto.signLinkProof({
              host: hostIdentity,
              challenge,
              nowSeconds,
              label: "Desktop Workstation",
              notificationsEnabled: false,
              liveActivitiesEnabled: false,
              managedTunnelsEnabled: false,
              endpoint: {
                httpBaseUrl: "https://workstation.tail.ts.net",
                wsBaseUrl: "wss://workstation.tail.ts.net",
                providerKind: "manual",
              },
            });

            const linkRes = yield* HttpClientRequest.post(
              `${started.url}/v1/client/environment-links`,
            ).pipe(
              HttpClientRequest.bearerToken(token),
              HttpClientRequest.bodyJsonUnsafe({
                proof,
                notificationsEnabled: false,
                liveActivitiesEnabled: false,
                managedTunnelsEnabled: false,
              }),
              http.execute,
            );
            expect(linkRes.status).toBe(200);

            const populatedRes = yield* HttpClientRequest.get(
              `${started.url}/v1/environments`,
            ).pipe(HttpClientRequest.bearerToken(token), http.execute);
            expect(populatedRes.status).toBe(200);
            const populatedBody = (yield* populatedRes.json) as {
              readonly environments: ReadonlyArray<{ readonly environmentId: string }>;
            };
            expect(populatedBody.environments.map((item) => item.environmentId)).toEqual([
              "env-self-hosted-1",
            ]);
            return started.cloudMintPublicKey;
          }),
        );

        // Restart against the same dataDir: migrations are idempotent and keys + DB rows survive.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const restarted = yield* startSelfHostedRelay({
              dataDir,
              host: "127.0.0.1",
              port: 0,
              relayIssuer: Crypto.TEST_RELAY_ISSUER,
              authSecret,
              enableCron: false,
            });
            expect(restarted.cloudMintPublicKey).toBe(firstPublicKey);

            const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1_000);
            const token = mintSelfHostedRelayToken({
              secret: authSecret,
              sub: "user_self_hosted",
              audience: "deva-relay",
              nowSeconds,
            });
            const persistedRes = yield* HttpClientRequest.get(
              `${restarted.url}/v1/environments`,
            ).pipe(HttpClientRequest.bearerToken(token), http.execute);
            expect(persistedRes.status).toBe(200);
            const persistedBody = (yield* persistedRes.json) as {
              readonly environments: ReadonlyArray<{ readonly environmentId: string }>;
            };
            expect(persistedBody.environments.map((item) => item.environmentId)).toEqual([
              "env-self-hosted-1",
            ]);
          }),
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer))),
  );
});
