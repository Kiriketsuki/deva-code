import { SecretProviderId, SecretProviderKind } from "@deva/contracts";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

import { driver, makeIsRepositoryStarred, makeStarRepository } from "./driver.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

it.effect("shares GitHub account rules and saved credentials with server CLI calls", () => {
  const host = "github.com";
  const calls: string[] = [];
  const layer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    FetchHttpClient.layer,
    FeatureFlags.layerTest(),
    SourceControlRateLimit.layer,
    TestSourceControlHost.layer({
      process: {
        run: ({ args }) => {
          const user = args.includes("--user") ? args.at(-1) : undefined;
          if (user) {
            expect(args).toEqual(["auth", "token", "--hostname", host, "--user", user]);
            calls.push(user);
          }
          return Effect.succeed(TestSourceControlHost.processOutput(user ? `secret-${user}` : ""));
        },
      },
    }),
  );
  return Effect.gen(function* () {
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
    const { serverCliCredentials } = yield* driver.make;
    assert.ok(serverCliCredentials);
    expect(yield* serverCliCredentials(host, "unknown/project")).toBeNull();
    yield* settings.update({
      sourceControlHosts: {
        github: {
          hosts: {
            [host]: {
              enabled: true,
              account: "personal",
              owners: { acme: "work" },
              repositories: { "acme/web": "web" },
            },
          },
        },
      },
    });
    for (const [repo, account] of [
      ["acme/web", "web"],
      ["acme/app", "work"],
      ["else/app", "personal"],
      ["acme/web", "web"],
    ] as const) {
      const credential = yield* serverCliCredentials(host, repo);
      expect(credential).toMatchObject({ account, source: "gh" });
      expect(credential?.accessHint).toContain(`gh account ${account} for github.com`);
      assert.ok(credential?.env.GH_TOKEN);
      expect(Redacted.value(credential.env.GH_TOKEN)).toBe(`secret-${account}`);
    }
    yield* settings.update({
      sourceControlHosts: { github: { tokens: { [host]: "saved-secret" } } },
    });
    const saved = yield* serverCliCredentials(host, "acme/web");
    expect(saved?.source).toBe("settings");
    expect(saved?.accessHint).toContain("token saved in Settings for github.com");
    assert.ok(saved?.env.GH_TOKEN);
    expect(Redacted.value(saved.env.GH_TOKEN)).toBe("saved-secret");
    expect(yield* serverCliCredentials("other.example", "acme/web")).toBeNull();
    const provider = SecretProviderId.make("vault");
    yield* settings.update({
      secretProviders: {
        [provider]: {
          kind: SecretProviderKind.make("one_password"),
          label: "Work vault",
          config: {},
        },
      },
      sourceControlHosts: { github: { tokens: { [host]: { provider, reference: "secret-ref" } } } },
    });
    const unresolved = yield* Effect.flip(serverCliCredentials(host, "acme/web"));
    expect(unresolved.detail).toContain("secret provider");
    expect(unresolved.detail).not.toContain("secret-ref");
    yield* settings.update({
      sourceControlHosts: { github: { hosts: { [host]: { enabled: false } } } },
    });
    expect((yield* Effect.flip(serverCliCredentials(host, "acme/web"))).detail).toContain(
      "turned off",
    );
    expect(calls).toEqual(["web", "work", "personal"]);
  }).pipe(Effect.provide(layer), Effect.provideService(HostProcess.Environment, {}));
});

describe("starred", () => {
  it.effect("checks and stars only a valid repository, true only on 204", () => {
    const paths: Array<string> = [];
    const starred = new Set(["user/starred/pingdotgg/t3code"]);
    const api = Layer.mock(GitHubRest.GitHubRest)({
      rest: (input) => {
        paths.push(`${input.method ?? "GET"} ${input.path}`);
        return starred.has(input.path)
          ? Effect.succeed({
              status: 204,
              headers: {},
              body: "",
              truncated: false,
              invalidUtf8: false,
            })
          : Effect.fail(
              new GitHubRequestPolicy.GitHubApiNotFoundError({
                host: input.host,
                operation: input.operation,
              }),
            );
      },
    });
    return Effect.gen(function* () {
      const isStarred = yield* makeIsRepositoryStarred;
      const star = yield* makeStarRepository;
      assert.isTrue(yield* isStarred("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* isStarred("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* isStarred("github.com", "../repos"));
      assert.isTrue(yield* star("github.com", "pingdotgg/t3code"));
      assert.isFalse(yield* star("github.com", "pingdotgg/uploadthing"));
      assert.isFalse(yield* star("github.com", "pingdotgg/t3code/../../user"));
      assert.isFalse(yield* star("github.com", "../repos"));
      assert.deepStrictEqual(paths, [
        "GET user/starred/pingdotgg/t3code",
        "GET user/starred/pingdotgg/uploadthing",
        "PUT user/starred/pingdotgg/t3code",
        "PUT user/starred/pingdotgg/uploadthing",
      ]);
    }).pipe(Effect.provide(api));
  });
});
