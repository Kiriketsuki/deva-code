import { normalizeHost } from "@deva/source-control-core/server/pullRequestUtils";
import { InRepositoryWrite } from "@deva/source-control-core/server/RepositoryWrite";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { GH_AUTH_STATUS_ARGS, parseGitHubAuthStatus } from "./gitHubAuthStatus.ts";
import { makeGhProcess } from "./gitHubCliProcess.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubLearnedLogins from "./GitHubLearnedLogins.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubRest from "./GitHubRest.ts";

/** How long the server trusts "no login can read it" and "this login reads it". */
const VERDICT_TTL = Duration.minutes(10);
/** A question that a limit, a timeout or the network broke off. */
const UNCLEAR_TTL = Duration.minutes(1);
/** A new sign-in counts after this time, also for a repository that no login could read. */
const LOGINS_TTL = Duration.minutes(1);
const VERDICT_LIMIT = 512;
/** The first login, the login of the owner, and the login of the repository. */
const MAX_LOGIN_CHANGES = 3;

const REPOSITORY = /^[^/\s]+\/[^/\s]+$/;

/** Why no login of the server can read a repository. It names logins, never a token. */
export interface UnreadableRepository {
  readonly reason: "not-found" | "forbidden";
  readonly triedAccounts: ReadonlyArray<string>;
  /** An organization refused a login until that login signs in through its single sign-on. */
  readonly signOnRequired: boolean;
}

type Verdict =
  /** The login in use reads the repository, so the refusal was about something in it. */
  | { readonly _tag: "Readable"; readonly fingerprint: string }
  | {
      readonly _tag: "Unreadable";
      readonly logins: string;
      /** The credentials that GitHub refused. The verdict says nothing about another one. */
      readonly fingerprints: ReadonlyArray<string>;
      readonly why: UnreadableRepository;
    }
  /** `refused` is a credential that GitHub refused, although another login gave no answer. */
  | { readonly _tag: "Unclear"; readonly refused?: string };

type Outcome = Verdict | { readonly _tag: "LoginChanged" };

type Access =
  | { readonly _tag: "Read"; readonly push: boolean | undefined }
  | { readonly _tag: "Refused"; readonly forbidden: boolean; readonly signOnRequired: boolean }
  | { readonly _tag: "Unknown" };

const isNotFound = Schema.is(GitHubRequestPolicy.GitHubApiNotFoundError);
const isResponseError = Schema.is(GitHubRequestPolicy.GitHubApiResponseError);
const decodeAccess = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      permissions: Schema.optional(Schema.Struct({ push: Schema.optional(Schema.Boolean) })),
    }),
  ),
);

/**
 * GitHub answered "not found" or "no access", which can mean that the login cannot see the
 * repository. A `hidden` one names the repository itself, a `possible` one can be about something
 * in it. A rate limit, a timeout and a network fault never count. The readers wrap the GitHub
 * error in their own, so this follows the causes.
 */
function repositoryRefusal(error: unknown, depth = 0): "hidden" | "possible" | undefined {
  if (isNotFound(error)) {
    if (error.accessHint === undefined) return undefined;
    return error.repositoryHidden === true ? "hidden" : "possible";
  }
  if (isResponseError(error)) {
    if (error.signOnRequired === true) return "hidden";
    return GitHubRequestPolicy.isForbiddenResponse(error) ? "possible" : undefined;
  }
  return depth < 4 && typeof error === "object" && error !== null && "cause" in error
    ? repositoryRefusal(error.cause, depth + 1)
    : undefined;
}

export class GitHubRepositoryReads extends Context.Service<
  GitHubRepositoryReads,
  {
    /**
     * Runs a read as the account of `repository`, like `withRepositoryAccount`. If GitHub refuses
     * the repository to a login that no person chose, the server asks its other logins once and
     * runs the read again as the one that can see it. Never give it a write: it may run twice.
     */
    readonly read: <A, E, R>(
      input: { readonly host: string; readonly repository: string | null },
      effect: Effect.Effect<A, E, R>,
      /** Adds to the error what the server found out when no login can read the repository. */
      onUnreadable?: (error: E, why: UnreadableRepository) => E,
    ) => Effect.Effect<A, E, R>;
    /**
     * Fails if the login in use cannot see the repository. GitHub's search leaves such a
     * repository out without an error, so an empty search asks here. Run it inside `read`.
     */
    readonly requireVisible: (
      host: string,
      repository: string,
    ) => Effect.Effect<
      void,
      GitHubRequestPolicy.GitHubApiNotFoundError | GitHubRequestPolicy.GitHubApiResponseError
    >;
    /** The login a read proved for the repository, if that login is the one in use. */
    readonly learnedLogin: (host: string, repository: string) => Effect.Effect<string | undefined>;
  }
>()("@deva/source-control-github/server/GitHubRepositoryReads") {}

/** @public */
export const make = Effect.gen(function* () {
  const api = yield* GitHubRest.GitHubRest;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const learned = yield* GitHubLearnedLogins.GitHubLearnedLogins;
  const process = yield* makeGhProcess;
  const workingDirectory = yield* HostProcess.WorkingDirectory;
  const verdicts = new Map<string, { readonly until: number; readonly verdict: Verdict }>();
  const heldLogins = new Map<
    string,
    { readonly until: number; readonly logins: Option.Option<ReadonlyArray<string>> }
  >();
  const ownerLocks = new Map<string, { gate: Semaphore.Semaphore; users: number }>();

  const verdictKey = (host: string, repository: string) => `${host}/${repository.toLowerCase()}`;
  const record = (host: string, repository: string, verdict: Verdict) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const key = verdictKey(host, repository);
      const ttl = verdict._tag === "Unclear" ? UNCLEAR_TTL : VERDICT_TTL;
      verdicts.delete(key);
      verdicts.set(key, { until: now + Duration.toMillis(ttl), verdict });
      const oldest = verdicts.size > VERDICT_LIMIT ? verdicts.keys().next().value : undefined;
      if (oldest !== undefined) verdicts.delete(oldest);
      return verdict;
    });

  const loginsGate = yield* Semaphore.make(1);
  /** The logins gh holds for the host in its order, or none when gh cannot say. */
  const loginsOf = Effect.fn("GitHubRepositoryReads.loginsOf")(function* (host: string) {
    const now = yield* Clock.currentTimeMillis;
    const held = heldLogins.get(host);
    if (held !== undefined && held.until > now) return held.logins;
    const logins = yield* process
      .run({
        operation: "GitHubRepositoryReads.logins",
        command: "gh",
        args: GH_AUTH_STATUS_ARGS,
        cwd: workingDirectory,
        env: { GH_DEBUG: "", GH_PROMPT_DISABLED: "1" },
        allowNonZeroExit: true,
        timeoutMs: 10_000,
        concurrency: GitHubCredentials.GH_PROCESS_CONCURRENCY,
      })
      .pipe(
        Effect.map((output) => {
          const status = parseGitHubAuthStatus(output.stdout);
          const onHost = status.accounts.filter(
            (account) => account.host === host && account.environmentVariable === null,
          );
          return status.parsed && !onHost.some((account) => account.timedOut === true)
            ? Option.some(
                onHost.filter((account) => account.authenticated).map((account) => account.account),
              )
            : Option.none<ReadonlyArray<string>>();
        }),
        Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>()),
      );
    heldLogins.set(host, { until: now + Duration.toMillis(LOGINS_TTL), logins });
    return logins;
  }, loginsGate.withPermit);

  const recorded = Effect.fnUntraced(function* (
    host: string,
    repository: string,
    fingerprint: string,
  ) {
    const held = verdicts.get(verdictKey(host, repository));
    if (held === undefined || held.until <= (yield* Clock.currentTimeMillis)) return undefined;
    switch (held.verdict._tag) {
      case "Readable":
        return held.verdict.fingerprint === fingerprint ? held.verdict : undefined;
      case "Unreadable": {
        if (!held.verdict.fingerprints.includes(fingerprint)) return undefined;
        const logins = yield* loginsOf(host);
        return Option.isNone(logins) || held.verdict.logins === logins.value.join("\n")
          ? held.verdict
          : undefined;
      }
      case "Unclear":
        return held.verdict;
    }
  });

  const readRepository = (host: string, repository: string) => {
    const [owner = "", name = ""] = repository.split("/");
    return api.rest({
      host,
      operation: "getRepositoryAccess",
      path: `repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
    });
  };

  /** One read of the repository as exactly this credential. */
  const ask = (
    host: string,
    repository: string,
    credential: GitHubCredentials.GitHubCredential,
  ): Effect.Effect<Access> =>
    readRepository(host, repository).pipe(
      Effect.map((response): Access => ({
        _tag: "Read",
        push: Option.getOrUndefined(decodeAccess(response.body))?.permissions?.push,
      })),
      Effect.catch((error): Effect.Effect<Access> =>
        Effect.succeed(
          error._tag === "GitHubApiNotFoundError" || error._tag === "GitHubApiAuthenticationError"
            ? { _tag: "Refused", forbidden: false, signOnRequired: false }
            : error._tag === "GitHubApiResponseError" &&
                GitHubRequestPolicy.isForbiddenResponse(error)
              ? { _tag: "Refused", forbidden: true, signOnRequired: error.signOnRequired === true }
              : { _tag: "Unknown" },
        ),
      ),
      Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
        host,
        token: credential.token,
        credentialFingerprint: credential.fingerprint,
        source: credential.source,
        ...(credential.account === undefined ? {} : { account: credential.account }),
      }),
      Effect.provideService(SourceControlRateLimit.CredentialScope, credential.fingerprint),
    );

  /** Every login gh holds besides the one in use, or `unknown` for a token gh did not hand over. */
  const otherCredentials = Effect.fnUntraced(function* (
    host: string,
    repository: string,
    logins: ReadonlyArray<string>,
    current: GitHubCredentials.GitHubCredential,
  ) {
    const held = yield* Effect.forEach(logins, (login) =>
      credentials.get(host, repository, [login]).pipe(
        Effect.map((credential) =>
          credential.source === "gh" && credential.account === login
            ? { ...credential, account: login }
            : undefined,
        ),
        Effect.catch((error) =>
          Effect.succeed(
            error._tag === "GitHubNotSignedInError" ? undefined : ("unknown" as const),
          ),
        ),
      ),
    );
    return {
      complete: !held.includes("unknown"),
      credentials: held.flatMap((credential) =>
        credential === undefined ||
        credential === "unknown" ||
        credential.fingerprint === current.fingerprint
          ? []
          : [credential],
      ),
    };
  });

  const question = Effect.fn("GitHubRepositoryReads.question")(function* (
    host: string,
    repository: string,
    refusedFingerprint: string,
    refusal: "hidden" | "possible",
  ): Effect.fn.Return<Outcome> {
    const chosen = yield* Effect.option(credentials.get(host, repository));
    if (Option.isNone(chosen) || chosen.value.open !== true) return { _tag: "Unclear" };
    const current = chosen.value;
    // Another repository of the owner taught the login while this read waited.
    if (current.fingerprint !== refusedFingerprint) return { _tag: "LoginChanged" };
    const known = yield* recorded(host, repository, current.fingerprint);
    // GitHub hides the repository now, so an older proof that this login reads it has ended.
    if (known !== undefined && !(known._tag === "Readable" && refusal === "hidden")) return known;
    const logins = yield* loginsOf(host);
    const refused = { _tag: "Unclear", refused: current.fingerprint } as const;
    if (Option.isNone(logins)) {
      return yield* record(host, repository, refusal === "hidden" ? refused : { _tag: "Unclear" });
    }
    const others = yield* otherCredentials(host, repository, logins.value, current);
    const [own, ...answers] = yield* Effect.forEach(
      [current, ...others.credentials],
      (credential) =>
        Effect.map(ask(host, repository, credential), (access) => ({ credential, access })),
      { concurrency: 4 },
    );
    if (own === undefined || own.access._tag === "Unknown") {
      return yield* record(host, repository, { _tag: "Unclear" });
    }
    if (own.access._tag === "Read") {
      return yield* record(host, repository, {
        _tag: "Readable",
        fingerprint: current.fingerprint,
      });
    }
    if (current.learned === true) yield* learned.forget(host, repository);
    const readers = answers.flatMap(({ credential, access }) =>
      access._tag === "Read" ? [{ login: credential.account, push: access.push, credential }] : [],
    );
    const reader = readers.find(({ push }) => push === true) ?? readers[0];
    if (reader?.login !== undefined) {
      yield* learned.remember(host, repository, reader.login);
      yield* record(host, repository, {
        _tag: "Readable",
        fingerprint: reader.credential.fingerprint,
      });
      yield* Effect.logInfo("Learned which GitHub login reads a repository.", {
        host,
        repository,
        account: reader.login,
      });
      return { _tag: "LoginChanged" };
    }
    if (!others.complete || answers.some(({ access }) => access._tag === "Unknown")) {
      return yield* record(host, repository, refused);
    }
    const refusals = [own, ...answers].flatMap(({ access }) =>
      access._tag === "Refused" ? [access] : [],
    );
    return yield* record(host, repository, {
      _tag: "Unreadable",
      logins: logins.value.join("\n"),
      fingerprints: [own, ...answers].map(({ credential }) => credential.fingerprint),
      why: {
        reason: refusals.some(({ forbidden }) => forbidden) ? "forbidden" : "not-found",
        triedAccounts: [own, ...answers].flatMap(({ credential }) => credential.account ?? []),
        signOnRequired: refusals.some(({ signOnRequired }) => signOnRequired),
      },
    });
  });

  /** One question at a time for each owner: the first answer often serves the rest. */
  const askOnce = (
    host: string,
    repository: string,
    refusedFingerprint: string,
    refusal: "hidden" | "possible",
  ) => {
    const key = `${host}/${(repository.split("/")[0] ?? "").toLowerCase()}`;
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const lock = ownerLocks.get(key) ?? { gate: Semaphore.makeUnsafe(1), users: 0 };
        lock.users++;
        ownerLocks.set(key, lock);
        return lock;
      }),
      (lock) => lock.gate.withPermit(question(host, repository, refusedFingerprint, refusal)),
      (lock) =>
        Effect.sync(() => {
          lock.users--;
          if (lock.users === 0) ownerLocks.delete(key);
        }),
    );
  };

  const read: GitHubRepositoryReads["Service"]["read"] = Effect.fnUntraced(function* <A, E, R>(
    input: { readonly host: string; readonly repository: string | null },
    effect: Effect.Effect<A, E, R>,
    onUnreadable?: (error: E, why: UnreadableRepository) => E,
  ) {
    const host = normalizeHost(input.host);
    const repository = input.repository?.trim() ?? "";
    const attempt = api.withRepositoryAccount(input, effect);
    const outer = yield* GitHubRequestPolicy.GitHubCredentialRepository;
    if (!REPOSITORY.test(repository) || outer?.host === host || (yield* InRepositoryWrite)) {
      return yield* attempt;
    }
    const pinned = (yield* GitHubRequestPolicy.PinnedGitHubCredential) !== null;

    for (let changes = 0; ; changes++) {
      const held = yield* Effect.option(credentials.get(host, repository));
      if (Option.isNone(held) || held.value.open !== true) return yield* attempt;
      const answer = yield* Effect.result(attempt);
      if (Result.isSuccess(answer)) return answer.success;
      const error = answer.failure;
      const refusal = repositoryRefusal(error);
      if (refusal === undefined || changes >= MAX_LOGIN_CHANGES) {
        return yield* Effect.fail(error);
      }
      const outcome = yield* askOnce(host, repository, held.value.fingerprint, refusal);
      if (outcome._tag === "Unreadable") {
        return yield* Effect.fail(onUnreadable?.(error, outcome.why) ?? error);
      }
      // A pin keeps its login for the whole operation, so what was learned serves the next one.
      if (outcome._tag !== "LoginChanged" || pinned) return yield* Effect.fail(error);
    }
  });

  const requireVisible: GitHubRepositoryReads["Service"]["requireVisible"] = Effect.fn(
    "GitHubRepositoryReads.requireVisible",
  )(function* (rawHost, repository) {
    const host = normalizeHost(rawHost);
    const held = yield* Effect.option(api.credential(host));
    if (Option.isNone(held)) return;
    const known = yield* recorded(host, repository, held.value.fingerprint);
    if (known?._tag === "Readable") return;
    if (known?._tag === "Unclear" && known.refused !== held.value.fingerprint) return;
    const hidden = new GitHubRequestPolicy.GitHubApiNotFoundError({
      host,
      operation: "getRepositoryAccess",
      repositoryHidden: true,
      ...(held.value.source === undefined ? {} : { credential: held.value.source }),
      ...(held.value.account === undefined ? {} : { account: held.value.account }),
    });
    if (known !== undefined) return yield* hidden;
    const answer = yield* Effect.result(readRepository(host, repository));
    if (Result.isSuccess(answer)) {
      yield* record(host, repository, {
        _tag: "Readable",
        fingerprint: held.value.fingerprint,
      });
      return;
    }
    const error = answer.failure;
    if (error._tag === "GitHubApiNotFoundError") return yield* hidden;
    if (error._tag === "GitHubApiResponseError" && GitHubRequestPolicy.isForbiddenResponse(error)) {
      return yield* error;
    }
  });

  return GitHubRepositoryReads.of({
    read,
    requireVisible,
    learnedLogin: Effect.fn("GitHubRepositoryReads.learnedLogin")((host, repository) =>
      credentials.get(host, repository).pipe(
        Effect.map((held) => (held.learned === true ? held.account : undefined)),
        Effect.orElseSucceed(() => undefined),
      ),
    ),
  });
});

export const layer = Layer.effect(GitHubRepositoryReads, make);
