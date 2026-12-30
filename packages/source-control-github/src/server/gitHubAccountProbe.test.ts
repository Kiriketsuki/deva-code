import { DEFAULT_SERVER_SETTINGS } from "@deva/contracts";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import { makeFakeGitHub, type FakeGitHubRepository } from "@deva/source-control-testing/fakeGitHub";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Tracer from "effect/Tracer";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as GitHubDriver from "./driver.ts";
import { parseGhHostsLogins } from "./gitHubAccountProbe.ts";

const makeHostsYaml = (
  hosts: Readonly<
    Record<string, { readonly active: string; readonly logins: ReadonlyArray<string> }>
  >,
) =>
  Object.entries(hosts)
    .map(
      ([host, { active, logins }]) =>
        `${host}:\n  git_protocol: https\n  users:\n${logins
          .map((login) => `    ${login}:\n      oauth_token: secret-token-in-file-${login}`)
          .join("\n")}\n  user: ${active}\n`,
    )
    .join("");

const withFakeGitHub = <A, E>(
  input: {
    readonly logins?: ReadonlyArray<string>;
    readonly active?: string;
    readonly extraHosts?: Readonly<
      Record<string, { readonly active: string; readonly logins: ReadonlyArray<string> }>
    >;
    readonly repositories: Readonly<Record<string, FakeGitHubRepository>>;
    readonly env?: NodeJS.ProcessEnv;
    readonly settings?: Parameters<typeof TestSourceControlHost.layer>[0];
  },
  run: (ctx: {
    readonly probe: NonNullable<
      Effect.Success<typeof GitHubDriver.driver.make>["probeAccountForRepository"]
    >;
    readonly requests: ReturnType<typeof makeFakeGitHub>["requests"];
    readonly ghCalls: ReadonlyArray<ReadonlyArray<string>>;
  }) => Effect.Effect<A, E>,
) => {
  const logins = input.logins ?? ["personal", "work"];
  const active = input.active ?? "personal";
  const github = makeFakeGitHub({ logins, active, repositories: input.repositories });
  const ghCalls: Array<ReadonlyArray<string>> = [];
  const spans: Tracer.NativeSpan[] = [];
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const configDir = yield* fs.makeTempDirectoryScoped({ prefix: "gh-probe-test-" });
    yield* fs.writeFileString(
      `${configDir}/hosts.yml`,
      makeHostsYaml({
        "github.com": { active, logins },
        ...input.extraHosts,
      }),
    );
    const instance = yield* GitHubDriver.driver.make.pipe(
      Effect.provideService(HostProcess.Environment, {
        GH_CONFIG_DIR: configDir,
        ...input.env,
      }),
    );
    const probe = instance.probeAccountForRepository;
    expect(probe).toBeDefined();
    const value = yield* run({ probe: probe!, requests: github.requests, ghCalls });
    expect(ghCalls.some((args) => args[0] === "auth" && args[1] === "status")).toBe(false);
    for (const { name, attributes, status } of spans) {
      const failure = status._tag === "Ended" ? String(status.exit) : "";
      expect(`${name} ${JSON.stringify([...attributes])} ${failure}`).not.toContain("secret-token");
    }
    return value;
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(HttpClient.HttpClient, github.httpClient),
        FeatureFlags.layerTest(),
        SourceControlRateLimit.layer,
        TestSourceControlHost.layer({
          process: {
            run: (command) => {
              ghCalls.push(command.args);
              return github.process.run(command);
            },
          },
          ...input.settings,
        }),
      ),
    ),
    Effect.withTracer(
      Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);
          return span;
        },
      }),
    ),
    Effect.scoped,
  );
};

describe("parseGhHostsLogins", () => {
  it("reads only logins for the requested host and ignores oauth_token and other hosts", () => {
    const yaml = makeHostsYaml({
      "github.com": { active: "personal", logins: ["personal", "work"] },
      "ghe.example.test": { active: "enterprise", logins: ["enterprise"] },
    });
    expect(parseGhHostsLogins(yaml, "github.com")).toEqual(["personal", "work"]);
    expect(parseGhHostsLogins(yaml, "ghe.example.test")).toEqual(["enterprise"]);
    expect(parseGhHostsLogins(yaml, "other.example.test")).toEqual([]);
  });
});

describe("GitHub account probe", () => {
  it.effect("finds the login with one API read per login and never runs gh auth status", () =>
    withFakeGitHub(
      {
        repositories: { "sample-org/app": { readers: ["work"] } },
        extraHosts: { "ghe.example.test": { active: "enterprise", logins: ["enterprise"] } },
      },
      ({ probe, requests }) =>
        Effect.gen(function* () {
          const result = yield* probe("github.com", "sample-org/app");
          expect(result).toEqual({ status: "found", account: "work" });
          expect(requests).toHaveLength(2);
          expect(requests.map((entry) => `${entry.login} ${entry.what}`).toSorted()).toEqual([
            "personal GET repos/sample-org/app",
            "work GET repos/sample-org/app",
          ]);
        }),
    ),
  );

  it.effect("prefers a login with push access when more than one can read", () =>
    withFakeGitHub(
      { repositories: { "sample-org/app": { readers: ["personal", "work"], writers: ["work"] } } },
      ({ probe, requests }) =>
        Effect.gen(function* () {
          const result = yield* probe("github.com", "sample-org/app");
          expect(result).toEqual({ status: "found", account: "work" });
          expect(requests).toHaveLength(2);
        }),
    ),
  );

  it.effect("reports not-found when no login can read the repository", () =>
    withFakeGitHub({ repositories: { "sample-org/app": { readers: [] } } }, ({ probe, requests }) =>
      Effect.gen(function* () {
        const result = yield* probe("github.com", "sample-org/app");
        expect(result).toEqual({
          status: "not-found",
          signOnRequired: false,
        });
        expect(requests).toHaveLength(2);
      }),
    ),
  );

  it.effect("reports single sign-on when GitHub refuses with an SSO header", () =>
    withFakeGitHub(
      { repositories: { "sample-org/app": { readers: [], refusal: "single-sign-on" } } },
      ({ probe }) =>
        Effect.gen(function* () {
          const result = yield* probe("github.com", "sample-org/app");
          expect(result).toEqual({
            status: "not-found",
            signOnRequired: true,
          });
        }),
    ),
  );

  it.effect("makes no API read when an environment token overrides account rules", () =>
    withFakeGitHub(
      {
        repositories: { "sample-org/app": { readers: ["work"] } },
        env: { GH_TOKEN: "secret-token-env" },
      },
      ({ probe, requests }) =>
        Effect.gen(function* () {
          const result = yield* probe("github.com", "sample-org/app");
          expect(result).toEqual({ status: "token-override" });
          expect(requests).toHaveLength(0);
        }),
    ),
  );

  it.effect("makes no API read when a host is turned off in Settings", () =>
    withFakeGitHub(
      {
        repositories: { "sample-org/app": { readers: ["work"] } },
        settings: {
          settings: {
            ...DEFAULT_SERVER_SETTINGS,
            sourceControlHosts: {
              github: { hosts: { "github.com": { enabled: false } } },
            },
          },
        },
      },
      ({ probe, requests }) =>
        Effect.gen(function* () {
          const result = yield* probe("github.com", "sample-org/app");
          expect(result).toEqual({ status: "host-disabled" });
          expect(requests).toHaveLength(0);
        }),
    ),
  );

  it.effect("never sends a login of one host to another host", () => {
    const requestedHosts: Array<string> = [];
    const httpClient = HttpClient.make((request, url) => {
      requestedHosts.push(url.host);
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify({ message: "Not Found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    });
    return Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const configDir = yield* fs.makeTempDirectoryScoped({ prefix: "gh-probe-host-test-" });
      yield* fs.writeFileString(
        `${configDir}/hosts.yml`,
        makeHostsYaml({ "github.com": { active: "personal", logins: ["personal"] } }),
      );
      const instance = yield* GitHubDriver.driver.make.pipe(
        Effect.provideService(HostProcess.Environment, { GH_CONFIG_DIR: configDir }),
      );
      const result = yield* instance.probeAccountForRepository!(
        "ghe.example.test",
        "sample-org/app",
      );
      expect(result).toEqual({ status: "not-found", signOnRequired: false });
      expect(requestedHosts).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HttpClient.HttpClient, httpClient),
          FeatureFlags.layerTest(),
          SourceControlRateLimit.layer,
          TestSourceControlHost.layer({
            process: { run: () => Effect.succeed(TestSourceControlHost.processOutput("")) },
          }),
        ),
      ),
      Effect.scoped,
    );
  });
});
