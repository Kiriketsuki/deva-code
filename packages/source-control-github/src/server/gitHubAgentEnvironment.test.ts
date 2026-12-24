import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS, ServerSettingsError } from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import { ChildProcessSpawner } from "effect/process";

import * as GitHubAgentEnvironment from "./gitHubAgentEnvironment.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";

const forCheckout = (input: {
  readonly remote: string;
  readonly hosts: Record<
    string,
    { readonly account?: string; readonly owners?: Record<string, string> }
  >;
  readonly credential: Omit<GitHubCredentials.GitHubCredential, "host" | "fingerprint">;
}) =>
  Effect.gen(function* () {
    const make = yield* GitHubAgentEnvironment.make;
    const environment = yield* make("/repo");
    if (environment === "unreadable") return environment;
    return Object.fromEntries(
      Object.entries(environment).map(([name, value]) => [name, Redacted.value(value)]),
    );
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        TestSourceControlHost.layer({
          settings: applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
            sourceControlHosts: {
              github: {
                hosts: Object.fromEntries(
                  Object.entries(input.hosts).map(([host, choice]) => [
                    host,
                    { enabled: true, ...choice },
                  ]),
                ),
              },
            },
          }),
          process: {
            run: (run) =>
              Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: run.args[0] === "remote" ? `origin\t${input.remote} (fetch)\n` : "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              }),
          },
        }),
        Layer.succeed(
          GitHubCredentials.GitHubCredentials,
          GitHubCredentials.GitHubCredentials.of({
            get: (host) => Effect.succeed({ host, fingerprint: "fp", ...input.credential }),
            saved: () => Effect.succeedNone,
            fingerprint: () => Effect.succeed("fp"),
            invalidate: () => Effect.void,
          }),
        ),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {}),
  );

type Read = GitHubCredentials.GitHubCredentials["Service"]["get"];

const credentialOf =
  (token: string, account: string): Read =>
  (host) =>
    Effect.succeed({
      host,
      fingerprint: "fp",
      token: Redacted.make(token),
      source: "gh" as const,
      account,
    });
const timesOut: Read = (host) =>
  Effect.fail(
    new GitHubCredentials.GitHubCliTimeoutError({ host, timeoutMs: 10_000, cause: "slow" }),
  );
const cliFails: Read = (host) =>
  Effect.fail(new GitHubCredentials.GitHubCliFailedError({ host, cause: "broken" }));
const notSignedIn: Read = (host) =>
  Effect.fail(new GitHubCredentials.GitHubNotSignedInError({ host }));

/** One driver over reads that a test can break between two turns. */
const makeDriver = Effect.fnUntraced(function* (owners: Record<string, string>) {
  const state = {
    owners,
    settingsFail: false,
    rawGitHubSettings: undefined as Readonly<Record<string, unknown>> | undefined,
    remotes: "origin\thttps://github.com/acme/web.git (fetch)\n" as string,
    read: credentialOf("work-token", "work"),
    logged: [] as Array<unknown>,
  };
  const layerHost = Layer.effect(
    SourceControlHost.SourceControlHost,
    Effect.map(SourceControlHost.SourceControlHost, (host) => ({
      ...host,
      settings: {
        ...host.settings,
        get: Effect.gen(function* () {
          if (state.settingsFail) {
            return yield* new ServerSettingsError({
              settingsPath: "/test/settings.json",
              operation: "read-file",
              cause: "made-up failure",
            });
          }
          if (state.rawGitHubSettings !== undefined) {
            return {
              ...DEFAULT_SERVER_SETTINGS,
              sourceControlHosts: { github: state.rawGitHubSettings },
            };
          }
          return applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
            sourceControlHosts: {
              github: {
                hosts: { "github.com": { enabled: true, owners: state.owners } },
              },
            },
          });
        }),
      },
      process: {
        run: (run) =>
          Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(
              run.args[0] === "config" ? 1 : state.remotes.startsWith("fatal:") ? 128 : 0,
            ),
            stdout:
              run.args[0] === "remote" && !state.remotes.startsWith("fatal:") ? state.remotes : "",
            stderr: state.remotes.startsWith("fatal:") ? state.remotes : "",
            stdoutTruncated: false,
            stderrTruncated: false,
          }),
      },
    })),
  ).pipe(Layer.provide(TestSourceControlHost.layer()));
  const forTurn = yield* GitHubAgentEnvironment.make.pipe(
    Effect.provide(
      Layer.merge(
        layerHost,
        Layer.succeed(
          GitHubCredentials.GitHubCredentials,
          GitHubCredentials.GitHubCredentials.of({
            get: (host, repository, accounts) => state.read(host, repository, accounts),
            saved: () => Effect.succeedNone,
            fingerprint: () => Effect.succeed("fp"),
            invalidate: () => Effect.void,
          }),
        ),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {}),
  );
  const logger = Logger.make(({ message }) => {
    state.logged.push(message);
  });
  const turnIn = (cwd: string) =>
    forTurn(cwd).pipe(
      Effect.map((environment) =>
        environment === "unreadable"
          ? environment
          : environment.GH_TOKEN === undefined
            ? "no login"
            : Redacted.value(environment.GH_TOKEN),
      ),
      Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
    );
  const turn = turnIn("/repo");
  return { state, turn, turnIn };
});

describe("GitHubAgentEnvironment", () => {
  it.effect.each([
    { reason: "times out", read: timesOut },
    { reason: "fails", read: cliFails },
  ])("keeps the last good token when the read of the login $reason", ({ read }) =>
    Effect.gen(function* () {
      const { state, turn } = yield* makeDriver({ acme: "work" });
      state.read = read;
      // Nothing is known yet, and the active login of the machine must not take its place.
      expect(yield* turn).toBe("unreadable");
      state.read = credentialOf("work-token", "work");
      expect(yield* turn).toBe("work-token");
      state.read = read;
      expect(yield* turn).toBe("work-token");
      const text = JSON.stringify(state.logged);
      expect(state.logged).toHaveLength(2);
      expect(text).toContain("usesLastToken");
      expect(text).not.toContain("work-token");

      // The token of one login never stands in for another login.
      state.owners = { acme: "other" };
      expect(yield* turn).toBe("unreadable");
    }),
  );

  it.effect.each([
    { reason: "gh answers with another login", read: credentialOf("personal-token", "personal") },
    { reason: "gh holds no login", read: notSignedIn },
  ])("forgets the token of a login that ended ($reason)", ({ read }) =>
    Effect.gen(function* () {
      const { state, turn } = yield* makeDriver({ acme: "work" });
      expect(yield* turn).toBe("work-token");
      state.read = read;
      expect(yield* turn).toBe("unreadable");
      state.read = timesOut;
      expect(yield* turn).toBe("unreadable");
    }),
  );

  it.effect("does not read a failed look at the checkout as no login chosen", () =>
    Effect.gen(function* () {
      const { state, turn } = yield* makeDriver({ acme: "work" });
      const { remotes } = state;
      state.remotes = "fatal: unable to read the config file";
      // As after a restart: no earlier turn knows this checkout, but a person chose a login.
      expect(yield* turn).toBe("unreadable");
      state.owners = {};
      expect(yield* turn).toBe("no login");
      state.owners = { acme: "work" };
      state.remotes = "fatal: not a git repository (or any of the parent directories): .git";
      expect(yield* turn).toBe("no login");
      state.remotes = remotes;
      expect(yield* turn).toBe("work-token");
      state.remotes = "fatal: unable to read the config file";
      expect(yield* turn).toBe("work-token");
      state.read = notSignedIn;
      expect(yield* turn).toBe("unreadable");
      // An answer without a remote is certain, and so is a choice that a person removed.
      state.read = credentialOf("work-token", "work");
      state.remotes = "";
      expect(yield* turn).toBe("no login");
      state.remotes = remotes;
      state.owners = {};
      expect(yield* turn).toBe("no login");
    }),
  );

  it.effect("reports unreadable settings for a new checkout when a login was chosen", () =>
    Effect.gen(function* () {
      const { state, turnIn } = yield* makeDriver({ acme: "work" });
      expect(yield* turnIn("/repo-a")).toBe("work-token");
      state.settingsFail = true;
      expect(yield* turnIn("/repo-b")).toBe("unreadable");
      expect(yield* turnIn("/repo-a")).toBe("unreadable");
      state.remotes = "fatal: unable to read the config file";
      expect(yield* turnIn("/repo-c")).toBe("unreadable");
      const text = JSON.stringify(state.logged);
      expect(state.logged).toHaveLength(3);
      expect(text).not.toContain("work-token");
    }),
  );

  it.effect(
    "keeps no login when settings are unreadable and the last good settings chose none",
    () =>
      Effect.gen(function* () {
        const { state, turnIn } = yield* makeDriver({});
        expect(yield* turnIn("/repo-a")).toBe("no login");
        state.settingsFail = true;
        expect(yield* turnIn("/repo-a")).toBe("no login");
        expect(yield* turnIn("/repo-b")).toBe("no login");
        state.remotes = "fatal: unable to read the config file";
        expect(yield* turnIn("/repo-c")).toBe("no login");

        const cleared = yield* makeDriver({ acme: "work" });
        expect(yield* cleared.turnIn("/repo-a")).toBe("work-token");
        cleared.state.owners = {};
        expect(yield* cleared.turnIn("/repo-a")).toBe("no login");
        cleared.state.settingsFail = true;
        expect(yield* cleared.turnIn("/repo-b")).toBe("no login");
      }),
  );

  it.effect("reports unreadable settings when no good read happened since the start", () =>
    Effect.gen(function* () {
      const { state, turnIn } = yield* makeDriver({});
      state.settingsFail = true;
      expect(yield* turnIn("/repo")).toBe("unreadable");
      state.remotes = "fatal: unable to read the config file";
      expect(yield* turnIn("/repo-unknown")).toBe("unreadable");
      state.remotes = "fatal: not a git repository (or any of the parent directories): .git";
      expect(yield* turnIn("/plain")).toBe("no login");
    }),
  );

  it.effect("does not return the old token after a changed choice and a failed settings read", () =>
    Effect.gen(function* () {
      const { state, turn } = yield* makeDriver({ acme: "work" });
      expect(yield* turn).toBe("work-token");
      state.owners = { acme: "other" };
      state.read = credentialOf("other-token", "other");
      state.settingsFail = true;
      expect(yield* turn).toBe("unreadable");
      state.settingsFail = false;
      expect(yield* turn).toBe("other-token");
    }),
  );

  it.effect(
    "treats an invalid github settings entry as unreadable without clearing the last good read",
    () =>
      Effect.gen(function* () {
        const fresh = yield* makeDriver({});
        fresh.state.rawGitHubSettings = { hosts: "broken" };
        expect(yield* fresh.turnIn("/repo")).toBe("unreadable");

        const { state, turnIn } = yield* makeDriver({ acme: "work" });
        expect(yield* turnIn("/repo-a")).toBe("work-token");
        state.rawGitHubSettings = { hosts: { "github.com": { enabled: "yes" } } };
        expect(yield* turnIn("/repo-a")).toBe("unreadable");
        expect(yield* turnIn("/repo-b")).toBe("unreadable");
        state.remotes = "fatal: unable to read the config file";
        expect(yield* turnIn("/repo-c")).toBe("unreadable");
        // The invalid entry must not overwrite the remembered choice with "no login chosen".
        state.rawGitHubSettings = undefined;
        state.settingsFail = true;
        expect(yield* turnIn("/repo-b")).toBe("unreadable");
      }),
  );

  it.effect("never accepts the host default login for a repository with an owner rule", () =>
    Effect.gen(function* () {
      const state = {
        failAfterRead: null as number | null,
        reads: 0,
        workSignedOut: false,
      };
      const readSettings = Effect.gen(function* () {
        state.reads++;
        if (state.failAfterRead !== null && state.reads > state.failAfterRead) {
          return yield* new ServerSettingsError({
            settingsPath: "/test/settings.json",
            operation: "read-file",
            cause: "made-up failure",
          });
        }
        return applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
          sourceControlHosts: {
            github: {
              hosts: {
                "github.com": {
                  enabled: true,
                  account: "personal",
                  owners: { acme: "work" },
                },
              },
            },
          },
        });
      });
      const layerHost = Layer.effect(
        SourceControlHost.SourceControlHost,
        Effect.map(SourceControlHost.SourceControlHost, (host) =>
          SourceControlHost.SourceControlHost.of({
            ...host,
            settings: {
              ...host.settings,
              get: readSettings,
              getWithSecrets: () => readSettings,
            },
          }),
        ),
      ).pipe(
        Layer.provide(
          TestSourceControlHost.layer({
            process: {
              run: (run) => {
                if (run.command === "git") {
                  return Effect.succeed(
                    TestSourceControlHost.processOutput(
                      run.args[0] === "remote"
                        ? "origin\thttps://github.com/acme/web.git (fetch)\n"
                        : "",
                      { exitCode: ChildProcessSpawner.ExitCode(run.args[0] === "config" ? 1 : 0) },
                    ),
                  );
                }
                if (run.args[0] === "config") {
                  return Effect.succeed(TestSourceControlHost.processOutput("personal\n"));
                }
                const userIndex = run.args.indexOf("--user");
                const user = userIndex >= 0 ? run.args[userIndex + 1] : undefined;
                if (user === "work") {
                  return Effect.succeed(
                    TestSourceControlHost.processOutput(state.workSignedOut ? "" : "work-token\n"),
                  );
                }
                return Effect.succeed(TestSourceControlHost.processOutput("personal-token\n"));
              },
            },
          }),
        ),
      );
      const services = GitHubCredentials.layer.pipe(
        Layer.provideMerge(layerHost),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(FileSystem.layerNoop({})),
      );
      yield* Effect.gen(function* () {
        const credentials = yield* GitHubCredentials.GitHubCredentials;
        const forTurn = yield* GitHubAgentEnvironment.make;
        const turn = forTurn("/repo").pipe(
          Effect.map((environment) =>
            environment === "unreadable"
              ? environment
              : environment.GH_TOKEN === undefined
                ? "no login"
                : Redacted.value(environment.GH_TOKEN),
          ),
        );

        // Even if settings reads inside GitHubCredentials fail after the driver read, the host
        // default (also active in gh) must never stand in for the owner rule.
        state.reads = 0;
        state.failAfterRead = 1;
        expect(yield* turn).toBe("work-token");

        // If gh loses the ruled login, the driver must reject the active host default too.
        state.failAfterRead = null;
        state.workSignedOut = true;
        yield* credentials.invalidate("github.com");
        expect(yield* turn).toBe("unreadable");
      }).pipe(Effect.provide(services), Effect.provideService(HostProcess.Environment, {}));
    }),
  );

  it.effect("hands an agent the login Settings chose for the checkout's repository", () =>
    Effect.gen(function* () {
      const work = { token: Redacted.make("work-token"), source: "gh" as const, account: "work" };
      const owners = { "github.com": { owners: { acme: "work" } } };
      expect(
        yield* forCheckout({
          remote: "https://github.com/acme/web.git",
          hosts: owners,
          credential: work,
        }),
      ).toEqual({ GH_TOKEN: "work-token" });
      // Nothing chosen leaves the agent's own gh login alone.
      expect(
        yield* forCheckout({
          remote: "https://github.com/acme/web.git",
          hosts: {},
          credential: work,
        }),
      ).toEqual({});
      // gh no longer holds the chosen login and answered with the active one. The agent must not
      // act as that account.
      expect(
        yield* forCheckout({
          remote: "https://github.com/acme/web.git",
          hosts: owners,
          credential: { ...work, account: "personal" },
        }),
      ).toBe("unreadable");
      // A saved token outranks the choice for T3 Code and is never handed to an agent.
      expect(
        yield* forCheckout({
          remote: "https://github.com/acme/web.git",
          hosts: owners,
          credential: { token: Redacted.make("saved"), source: "settings" },
        }),
      ).toEqual({});
      // gh would send GH_TOKEN to any github.com-like host; an Enterprise Server keeps its own.
      expect(
        yield* forCheckout({
          remote: "https://ghe.example.test/acme/web.git",
          hosts: { "ghe.example.test": { owners: { acme: "work" } } },
          credential: work,
        }),
      ).toEqual({});
    }),
  );
});
