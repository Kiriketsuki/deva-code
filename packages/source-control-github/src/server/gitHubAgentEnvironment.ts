import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import {
  hostAccountsFor,
  readSourceControlHostSettings,
} from "@deva/source-control-core/shared/definition";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";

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

/** Keeps the newest entries, so a server that sees many checkouts does not grow without end. */
const remember = <Value>(memory: Map<string, Value>, key: string, value: Value) => {
  memory.delete(key);
  memory.set(key, value);
  const oldest = memory.size > MEMORY_LIMIT ? memory.keys().next().value : undefined;
  if (oldest !== undefined) memory.delete(oldest);
};

/**
 * `GH_TOKEN` for an agent in a checkout whose repository Settings read as a chosen `gh` login,
 * so the agent's own `gh` acts as that account too. Only on github.com and GHE.com: gh sends
 * `GH_TOKEN` to whatever such host a command names, while an Enterprise Server keeps gh's own
 * per-host login. A saved or environment token outranks the choice and is never handed over.
 *
 * A read can fail or time out on a busy machine. That is not the same as "no login chosen", which
 * leaves the agent with the active login of the machine. So a failed read falls back to what the
 * last good read of the checkout and of the login gave, and else reports the login as unreadable.
 * Many reads fail just after a restart, with nothing to fall back to. A choice for any repository
 * then counts as a choice for this one.
 */
export const make = Effect.gen(function* () {
  const sourceControlHost = yield* SourceControlHost.SourceControlHost;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const environment = yield* HostProcess.Environment;
  const repositories = new Map<string, GitHubRepositoryLocator>();
  /** The login choice each checkout had, for a turn that cannot read the settings. */
  const choices = new Map<string, string>();
  const tokens = new Map<string, Redacted.Redacted<string>>();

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

  /** Whether a person chose a login for any repository that `GH_TOKEN` reaches. */
  const choosesAnyLogin = sourceControlHost.settings.get.pipe(
    Effect.map((settings) =>
      Object.entries(
        readSourceControlHostSettings(
          GitHubClient.settings,
          settings.sourceControlHosts[GitHubClient.definition.kind],
        ).hosts,
      ).some(
        ([host, choice]) =>
          GitHubCredentials.isGitHubDotCom(host) &&
          choice.enabled &&
          (choice.account !== undefined ||
            Object.keys(choice.owners ?? {}).length > 0 ||
            Object.keys(choice.repositories ?? {}).length > 0),
      ),
    ),
    Effect.orElseSucceed(() => false),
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
      if (!(yield* choosesAnyLogin)) return NONE;
      yield* Effect.logWarning("Could not read the repository of a checkout for its GitHub login.");
      return "unreadable" as const;
    }
    if (locator === null || !GitHubCredentials.isGitHubDotCom(locator.host)) {
      choices.delete(cwd);
      return NONE;
    }
    const { host } = locator;
    const repository = `${locator.owner}/${locator.name}`;
    const settings = yield* sourceControlHost.settings.get.pipe(Effect.option);
    if (Option.isNone(settings)) {
      const choice = choices.get(cwd);
      return choice === undefined ? NONE : yield* lastGood(host, choice, "SettingsUnreadable");
    }
    const chosen = hostAccountsFor(
      readSourceControlHostSettings(
        GitHubClient.settings,
        settings.value.sourceControlHosts[GitHubClient.definition.kind],
      ).hosts[locator.host],
      repository,
    );
    if (chosen.length === 0) {
      choices.delete(cwd);
      return NONE;
    }
    const choice = [host, ...chosen].join("\u0000");
    remember(choices, cwd, choice);
    const read = yield* credentials.get(host, repository).pipe(Effect.result);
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
    if (account === undefined || !chosen.includes(account)) {
      // gh answered with another login, because it no longer holds the chosen one.
      tokens.delete(choice);
      return yield* lastGood(host, choice, "ChosenLoginNotHeld");
    }
    remember(tokens, choice, token);
    return { GH_TOKEN: token };
  });
});
