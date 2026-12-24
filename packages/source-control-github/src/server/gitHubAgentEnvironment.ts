import type { ServerSettings } from "@deva/contracts";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import { hostAccountsFor } from "@deva/source-control-core/shared/definition";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as GitHubClient from "../shared/definition.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import {
  type GitHubRepositoryLocator,
  parseGitHubRepositorySelector,
  resolveGitHubRepository,
} from "./gitHubRepositoryResolution.ts";

const NONE: Readonly<Record<string, Redacted.Redacted<string>>> = {};

const MEMORY_LIMIT = 256;

// Git names these cases in English, because the server runs it with LANGUAGE=C.
const NOT_A_REPOSITORY = /^fatal: not (?:a git repository|in a git directory)/im;

const decodeGitHubSettings = Schema.decodeUnknownOption(GitHubClient.settings);

const parseGitHubSettings = (settings: ServerSettings) =>
  decodeGitHubSettings(settings.sourceControlHosts[GitHubClient.definition.kind] ?? {});

/** Keeps the newest entries, so a server that sees many checkouts does not grow without end. */
const remember = <Value>(memory: Map<string, Value>, key: string, value: Value) => {
  memory.delete(key);
  memory.set(key, value);
  const oldest = memory.size > MEMORY_LIMIT ? memory.keys().next().value : undefined;
  if (oldest !== undefined) memory.delete(oldest);
};

/** Whether a person chose a login for any repository that `GH_TOKEN` reaches. */
const choosesAnyLogin = (github: GitHubClient.GitHubSettings): boolean =>
  Object.entries(github.hosts).some(
    ([host, choice]) =>
      GitHubCredentials.isGitHubDotCom(host) &&
      choice.enabled &&
      (choice.account !== undefined ||
        Object.keys(choice.owners ?? {}).length > 0 ||
        Object.keys(choice.repositories ?? {}).length > 0),
  );

// gh sends `GH_TOKEN` to github.com and GHE.com only, so an Enterprise Server keeps gh's own login.
// A saved or environment token outranks the choice and is never handed over. A failed read is not
// "no login chosen": the agent would then act as the active login of the machine.
/** `GH_TOKEN` for the login a person chose for the repository of a checkout. */
export const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const environment = yield* HostProcess.Environment;
  const repositories = new Map<string, GitHubRepositoryLocator>();
  const tokens = new Map<string, Redacted.Redacted<string>>();
  /** Undefined until a settings read succeeds after the driver starts. */
  let lastSettingsChoseLogin: boolean | undefined;

  /** Undefined is a failed read. A folder without a repository gives a certain, empty answer. */
  const gitRead = (cwd: string, args: ReadonlyArray<string>, noMatchExit?: number) =>
    sourceControlHost.process
      .run({
        operation: "GitHubAgentEnvironment.resolveRepository",
        command: "git",
        args,
        cwd,
        allowNonZeroExit: true,
        timeoutMs: 5_000,
      })
      .pipe(
        Effect.map((result) =>
          result.exitCode === 0
            ? result.stdout
            : Number(result.exitCode) === noMatchExit || NOT_A_REPOSITORY.test(result.stderr)
              ? ""
              : undefined,
        ),
        Effect.orElseSucceed(() => undefined),
      );

  /** The repository `gh` would act on in `cwd`: GH_REPO, then the remotes. */
  const repositoryOf = Effect.fnUntraced(function* (cwd: string) {
    const defaultHost = (environment.GH_HOST ?? "github.com").toLowerCase();
    const override = environment.GH_REPO?.trim();
    const fromEnvironment = override ? parseGitHubRepositorySelector(override, defaultHost) : null;
    if (fromEnvironment !== null) return fromEnvironment;
    const [remotes, resolved] = yield* Effect.all([
      gitRead(cwd, ["remote", "-v"]),
      gitRead(cwd, ["config", "--get-regexp", "^remote\\..*\\.gh-resolved$"], 1),
    ]);
    if (remotes === undefined || resolved === undefined) {
      return repositories.get(cwd) ?? ("unknown" as const);
    }
    const { locator } = resolveGitHubRepository({
      remotes,
      resolved,
      hostHint: undefined,
      defaultHost,
    });
    if (locator === null) repositories.delete(cwd);
    else remember(repositories, cwd, locator);
    return locator;
  });

  /** Reads and decodes GitHub settings fresh; an invalid entry counts as unreadable. */
  const readGitHubSettings = sourceControlHost.settings.get.pipe(
    Effect.option,
    Effect.map(Option.flatMap(parseGitHubSettings)),
    Effect.tap((github) =>
      Option.isSome(github)
        ? Effect.sync(() => {
            lastSettingsChoseLogin = choosesAnyLogin(github.value);
          })
        : Effect.void,
    ),
  );

  /** The last good token of a choice, for a read that failed for `reason`. */
  const lastGood = Effect.fnUntraced(function* (host: string, choice: string, reason: string) {
    const token = tokens.get(choice);
    yield* Effect.logWarning("Could not read the GitHub login chosen for a checkout.", {
      host,
      reason,
      usesLastToken: token !== undefined,
    });
    return token === undefined ? ("unreadable" as const) : { GH_TOKEN: token };
  });

  return Effect.fn("GitHubAgentEnvironment.forCheckout")(function* (cwd: string) {
    const locator = yield* repositoryOf(cwd);
    if (locator === "unknown") {
      const github = yield* readGitHubSettings;
      if (Option.isNone(github)) {
        if (lastSettingsChoseLogin === false) return NONE;
        yield* Effect.logWarning(
          "Could not read the settings or repository of a checkout for its GitHub login.",
          { hasGoodRead: lastSettingsChoseLogin !== undefined },
        );
        return "unreadable" as const;
      }
      if (!choosesAnyLogin(github.value)) return NONE;
      yield* Effect.logWarning("Could not read the repository of a checkout for its GitHub login.");
      return "unreadable" as const;
    }
    if (locator === null || !GitHubCredentials.isGitHubDotCom(locator.host)) {
      return NONE;
    }
    const { host } = locator;
    const repository = `${locator.owner}/${locator.name}`;
    const github = yield* readGitHubSettings;
    if (Option.isNone(github)) {
      if (lastSettingsChoseLogin === false) return NONE;
      yield* Effect.logWarning("Could not read the settings for the GitHub login of a checkout.", {
        host,
        hasGoodRead: lastSettingsChoseLogin !== undefined,
      });
      return "unreadable" as const;
    }
    const hostSettings = github.value.hosts[locator.host];
    if (hostSettings?.enabled === false) return NONE;
    const savedSetting = github.value.tokens[locator.host];
    if (typeof savedSetting === "string" && savedSetting.trim() !== "") return NONE;
    // Only the most specific rule decides; a ruled repository never falls back to the host default.
    const expected = hostAccountsFor(hostSettings, repository)[0];
    if (expected === undefined) return NONE;
    const choice = `${host}\u0000${expected}`;
    const read = yield* credentials.get(host, repository, [expected]).pipe(Effect.result);
    if (Result.isFailure(read)) {
      switch (read.failure._tag) {
        // A person turned the host off, or saved a token that outranks the choice.
        case "GitHubHostDisabledError":
        case "SettingsSecretUnresolvedError":
          return NONE;
        case "GitHubNotSignedInError":
          tokens.delete(choice);
      }
      return yield* lastGood(host, choice, read.failure._tag);
    }
    const { account, source, token } = read.success;
    if (source !== "gh") return NONE;
    if (account !== expected) {
      // gh answered with another login, because it no longer holds the chosen one.
      tokens.delete(choice);
      return yield* lastGood(host, choice, "ChosenLoginNotHeld");
    }
    remember(tokens, choice, token);
    return { GH_TOKEN: token };
  });
});
