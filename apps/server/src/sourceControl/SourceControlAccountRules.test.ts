import { SourceControlProviderKind } from "@deva/contracts";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as GitHubDriver from "@deva/source-control-github/server/driver";
import { makeFakeGitHub, type FakeGitHubRepository } from "@deva/source-control-testing/fakeGitHub";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import { NodeCrypto, NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "./builtInDrivers.ts";
import * as SourceControlAccountRules from "./SourceControlAccountRules.ts";

const GITHUB = SourceControlProviderKind.make("github");
const OTHER = SourceControlProviderKind.make("gitlab");

const runWithAccountRules = <A, E>(
  input: {
    readonly repositories: Readonly<Record<string, FakeGitHubRepository>>;
    readonly initialHosts?: Record<string, unknown>;
    readonly onProbe?: () => Effect.Effect<void>;
  },
  run: (ctx: {
    readonly service: SourceControlAccountRules.SourceControlAccountRules["Service"];
    readonly settings: ServerSettings.ServerSettingsService["Service"];
    readonly requests: ReturnType<typeof makeFakeGitHub>["requests"];
  }) => Effect.Effect<A, E>,
) => {
  const github = makeFakeGitHub({
    logins: ["personal", "work"],
    active: "personal",
    repositories: input.repositories,
  });
  const settingsLayer = ServerSettings.ServerSettingsService.layerTest(
    input.initialHosts === undefined ? {} : { sourceControlHosts: input.initialHosts as never },
  );

  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const configDir = yield* fs.makeTempDirectoryScoped({ prefix: "gh-rules-test-" });
    yield* fs.writeFileString(
      `${configDir}/hosts.yml`,
      "github.com:\n  users:\n    personal:\n    work:\n  user: personal\n",
    );
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const baseHost = yield* SourceControlHost.SourceControlHost.pipe(
      Effect.provide(TestSourceControlHost.layer({ process: github.process })),
    );
    const liveHost = SourceControlHost.SourceControlHost.of({
      ...baseHost,
      settings: {
        get: serverSettings.getSettings,
        getWithSecrets: () => serverSettings.getSettings,
        update: serverSettings.updateSettings,
      },
    });
    const driverInstance = yield* GitHubDriver.driver.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HttpClient.HttpClient, github.httpClient),
          FeatureFlags.layerTest(),
          SourceControlRateLimit.layer,
          Layer.succeed(SourceControlHost.SourceControlHost, liveHost),
        ),
      ),
      Effect.provideService(HostProcess.Environment, { GH_CONFIG_DIR: configDir }),
    );
    const wrappedDriver =
      input.onProbe === undefined || driverInstance.probeAccountForRepository === undefined
        ? driverInstance
        : {
            ...driverInstance,
            probeAccountForRepository: (host: string, repository: string) =>
              input.onProbe!().pipe(
                Effect.andThen(() => driverInstance.probeAccountForRepository!(host, repository)),
              ),
          };
    const service = yield* SourceControlAccountRules.SourceControlAccountRules.pipe(
      Effect.provide(
        SourceControlAccountRules.layer.pipe(
          Layer.provide(
            Layer.succeed(
              SourceControlBuiltInDrivers.SourceControlDrivers,
              SourceControlBuiltInDrivers.fromInstances([wrappedDriver]),
            ),
          ),
          Layer.provide(Layer.succeed(ServerSettings.ServerSettingsService, serverSettings)),
        ),
      ),
    );
    return yield* run({ service, settings: serverSettings, requests: github.requests });
  }).pipe(Effect.provide(Layer.mergeAll(settingsLayer, NodeServices.layer)), Effect.scoped);
};

describe("SourceControlAccountRules", () => {
  it.effect(
    "saves the owner rule on one tap and restores exact state on Undo even after other rule edits",
    () =>
      runWithAccountRules(
        {
          repositories: { "sample-org/app": { readers: ["work"] } },
          initialHosts: {
            github: {
              hosts: { "github.com": { enabled: true, owners: { "other-org": "personal" } } },
            },
          },
        },
        ({ service, settings, requests }) =>
          Effect.gen(function* () {
            const found = yield* service.findAccount({
              provider: GITHUB,
              host: "github.com",
              repository: "sample-org/app",
            });
            expect(found).toEqual({
              status: "saved",
              account: "work",
              undo: {
                owner: "sample-org",
                ownerRule: { previous: null, applied: "work" },
                removedRepositoryAccounts: {},
              },
            });
            expect(requests).toHaveLength(2);

            yield* settings.updateSettings({
              sourceControlHosts: {
                github: {
                  hosts: {
                    "github.com": {
                      enabled: true,
                      account: "personal",
                      owners: {
                        "other-org": "personal",
                        "sample-org": "work",
                        "third-org": "work",
                      },
                    },
                  },
                },
              },
            });

            if (found.status !== "saved") throw new Error("expected saved");
            expect(
              yield* service.restoreAccountRule({
                provider: GITHUB,
                host: "github.com",
                undo: found.undo,
              }),
            ).toEqual({ restored: true });

            expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
              "github.com": {
                enabled: true,
                account: "personal",
                owners: { "other-org": "personal", "third-org": "work" },
              },
            });
          }),
      ),
  );

  it.effect(
    "never replaces an existing owner rule without confirmation and does not re-probe",
    () =>
      runWithAccountRules(
        {
          repositories: { "sample-org/app": { readers: ["work"] } },
          initialHosts: {
            github: {
              hosts: { "github.com": { enabled: true, owners: { "sample-org": "personal" } } },
            },
          },
        },
        ({ service, settings, requests }) =>
          Effect.gen(function* () {
            const first = yield* service.findAccount({
              provider: GITHUB,
              host: "github.com",
              repository: "sample-org/app",
            });
            expect(first).toEqual({
              status: "existing-rule",
              account: "work",
              existingOwnerAccount: "personal",
              existingRepositoryAccounts: {},
            });
            expect(requests).toHaveLength(2);

            const confirmed = yield* service.findAccount({
              provider: GITHUB,
              host: "github.com",
              repository: "sample-org/app",
              replaceExisting: {
                account: "work",
                expectedOwnerAccount: "personal",
                expectedRepositoryAccounts: {},
              },
            });
            expect(confirmed).toEqual({
              status: "saved",
              account: "work",
              undo: {
                owner: "sample-org",
                ownerRule: { previous: "personal", applied: "work" },
                removedRepositoryAccounts: {},
              },
            });
            expect(requests).toHaveLength(2);

            if (confirmed.status !== "saved") throw new Error("expected saved");
            yield* service.restoreAccountRule({
              provider: GITHUB,
              host: "github.com",
              undo: confirmed.undo,
            });
            expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
              "github.com": { enabled: true, owners: { "sample-org": "personal" } },
            });
          }),
      ),
  );

  it.effect("refuses a stale confirmation when the conflicting rule was deleted in between", () =>
    runWithAccountRules(
      { repositories: { "sample-org/app": { readers: ["work"] } } },
      ({ service, settings }) =>
        Effect.gen(function* () {
          const result = yield* service.findAccount({
            provider: GITHUB,
            host: "github.com",
            repository: "sample-org/app",
            replaceExisting: {
              account: "work",
              expectedOwnerAccount: "personal",
              expectedRepositoryAccounts: {},
            },
          });
          expect(result).toEqual({ status: "incomplete" });
          expect((yield* settings.getSettings).sourceControlHosts).toEqual({});
        }),
    ),
  );

  it.effect(
    "does not overwrite a later owner edit on Undo when the repair only cleared a repository rule",
    () =>
      runWithAccountRules(
        {
          repositories: { "sample-org/app-1": { readers: ["work"] } },
          initialHosts: {
            github: {
              hosts: {
                "github.com": {
                  enabled: true,
                  owners: { "sample-org": "work" },
                  repositories: {
                    "sample-org/app-1": "personal",
                    "sample-org/other-app": "personal",
                  },
                },
              },
            },
          },
        },
        ({ service, settings }) =>
          Effect.gen(function* () {
            const first = yield* service.findAccount({
              provider: GITHUB,
              host: "github.com",
              repository: "sample-org/app-1",
              repositories: ["sample-org/app-1", "sample-org/app-2"],
            });
            expect(first).toEqual({
              status: "existing-rule",
              account: "work",
              existingOwnerAccount: "work",
              existingRepositoryAccounts: { "sample-org/app-1": "personal" },
            });

            const confirmed = yield* service.findAccount({
              provider: GITHUB,
              host: "github.com",
              repository: "sample-org/app-1",
              repositories: ["sample-org/app-1", "sample-org/app-2"],
              replaceExisting: {
                account: "work",
                expectedOwnerAccount: "work",
                expectedRepositoryAccounts: { "sample-org/app-1": "personal" },
              },
            });
            expect(confirmed).toEqual({
              status: "saved",
              account: "work",
              undo: {
                owner: "sample-org",
                removedRepositoryAccounts: { "sample-org/app-1": "personal" },
              },
            });

            // Someone changes the owner rule later; Undo must leave that later owner edit intact.
            yield* settings.updateSettings({
              sourceControlHosts: {
                github: {
                  hosts: {
                    "github.com": {
                      enabled: true,
                      owners: { "sample-org": "other-login" },
                      repositories: { "sample-org/other-app": "personal" },
                    },
                  },
                },
              },
            });

            if (confirmed.status !== "saved") throw new Error("expected saved");
            yield* service.restoreAccountRule({
              provider: GITHUB,
              host: "github.com",
              undo: confirmed.undo,
            });
            expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
              "github.com": {
                enabled: true,
                owners: { "sample-org": "other-login" },
                repositories: {
                  "sample-org/app-1": "personal",
                  "sample-org/other-app": "personal",
                },
              },
            });
          }),
      ),
  );

  it.effect("refuses to write when saved host settings are malformed", () =>
    runWithAccountRules(
      {
        repositories: { "sample-org/app": { readers: ["work"] } },
        initialHosts: {
          github: { hosts: "not-a-record" },
        },
      },
      ({ service, settings }) =>
        Effect.gen(function* () {
          const result = yield* service.findAccount({
            provider: GITHUB,
            host: "github.com",
            repository: "sample-org/app",
          });
          expect(result).toEqual({ status: "incomplete" });
          expect((yield* settings.getSettings).sourceControlHosts.github).toEqual({
            hosts: "not-a-record",
          });
        }),
    ),
  );

  it.effect("refuses Undo without clobbering when the changed owner rule was edited later", () =>
    runWithAccountRules(
      { repositories: { "sample-org/app": { readers: ["work"] } } },
      ({ service, settings }) =>
        Effect.gen(function* () {
          const saved = yield* service.findAccount({
            provider: GITHUB,
            host: "github.com",
            repository: "sample-org/app",
          });
          if (saved.status !== "saved") throw new Error("expected saved");
          yield* settings.updateSettings({
            sourceControlHosts: {
              github: {
                hosts: { "github.com": { enabled: true, owners: { "sample-org": "bot" } } },
              },
            },
          });
          expect(
            yield* service.restoreAccountRule({
              provider: GITHUB,
              host: "github.com",
              undo: saved.undo,
            }),
          ).toEqual({ restored: false });
          expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
            "github.com": { enabled: true, owners: { "sample-org": "bot" } },
          });
        }),
    ),
  );

  it.effect(
    "restores empty sourceControlHosts exactly on Undo while preserving unrelated provider fields",
    () =>
      Effect.gen(function* () {
        yield* runWithAccountRules(
          { repositories: { "sample-org/app": { readers: ["work"] } } },
          ({ service, settings }) =>
            Effect.gen(function* () {
              const saved = yield* service.findAccount({
                provider: GITHUB,
                host: "github.com",
                repository: "sample-org/app",
              });
              if (saved.status !== "saved") throw new Error("expected saved");
              expect(
                yield* service.restoreAccountRule({
                  provider: GITHUB,
                  host: "github.com",
                  undo: saved.undo,
                }),
              ).toEqual({ restored: true });
              expect((yield* settings.getSettings).sourceControlHosts).toEqual({});
            }),
        );

        yield* runWithAccountRules(
          {
            repositories: { "sample-org/app": { readers: ["work"] } },
            initialHosts: {
              github: { customFlag: true },
            },
          },
          ({ service, settings }) =>
            Effect.gen(function* () {
              const saved = yield* service.findAccount({
                provider: GITHUB,
                host: "github.com",
                repository: "sample-org/app",
              });
              if (saved.status !== "saved") throw new Error("expected saved");
              expect(
                yield* service.restoreAccountRule({
                  provider: GITHUB,
                  host: "github.com",
                  undo: saved.undo,
                }),
              ).toEqual({ restored: true });
              expect((yield* settings.getSettings).sourceControlHosts).toEqual({
                github: { customFlag: true },
              });
            }),
        );
      }),
  );

  it.effect(
    "preserves an interleaved manual Settings save and sees a concurrent rule conflict",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        yield* runWithAccountRules(
          {
            repositories: { "sample-org/app": { readers: ["work"] } },
            onProbe: () =>
              Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
          },
          ({ service, settings }) =>
            Effect.gen(function* () {
              const fiber = yield* Effect.forkChild(
                service.findAccount({
                  provider: GITHUB,
                  host: "github.com",
                  repository: "sample-org/app",
                }),
              );
              yield* Deferred.await(entered);
              yield* settings.updateSettings({
                sourceControlHosts: {
                  github: {
                    hosts: { "github.com": { enabled: true, owners: { "other-org": "personal" } } },
                  },
                },
              });
              yield* Deferred.succeed(release, undefined);
              const result = yield* Fiber.join(fiber);
              expect(result.status).toBe("saved");
              expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
                "github.com": {
                  enabled: true,
                  owners: { "other-org": "personal", "sample-org": "work" },
                },
              });
            }),
        );

        const entered2 = yield* Deferred.make<void>();
        const release2 = yield* Deferred.make<void>();
        yield* runWithAccountRules(
          {
            repositories: { "sample-org/app": { readers: ["work"] } },
            onProbe: () =>
              Deferred.succeed(entered2, undefined).pipe(Effect.andThen(Deferred.await(release2))),
          },
          ({ service, settings }) =>
            Effect.gen(function* () {
              const fiber = yield* Effect.forkChild(
                service.findAccount({
                  provider: GITHUB,
                  host: "github.com",
                  repository: "sample-org/app",
                }),
              );
              yield* Deferred.await(entered2);
              yield* settings.updateSettings({
                sourceControlHosts: {
                  github: {
                    hosts: { "github.com": { enabled: true, owners: { "sample-org": "manual" } } },
                  },
                },
              });
              yield* Deferred.succeed(release2, undefined);
              const result = yield* Fiber.join(fiber);
              expect(result).toEqual({
                status: "existing-rule",
                account: "work",
                existingOwnerAccount: "manual",
                existingRepositoryAccounts: {},
              });
              expect((yield* settings.getSettings).sourceControlHosts.github?.hosts).toEqual({
                "github.com": { enabled: true, owners: { "sample-org": "manual" } },
              });
            }),
        );
      }),
  );

  it.effect("returns incomplete for providers without an account probe", () =>
    runWithAccountRules({ repositories: {} }, ({ service }) =>
      Effect.gen(function* () {
        const result = yield* service.findAccount({
          provider: OTHER,
          host: "gitlab.example.test",
          repository: "sample-org/app",
        });
        expect(result).toEqual({ status: "incomplete" });
      }),
    ),
  );
});
