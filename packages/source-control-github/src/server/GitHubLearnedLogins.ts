import { normalizeHost } from "@deva/source-control-core/server/pullRequestUtils";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

/** Owners and repositories kept for one host, so a server that sees many does not grow without end. */
const MEMORY_LIMIT = 512;

interface OwnerLogin {
  readonly login: string;
  /** The repository whose read taught it. A refusal there is what makes the server forget it. */
  readonly repository: string;
}

interface HostLogins {
  /** The settings of the host while the server learned. Other settings start an empty memory. */
  readonly settings: string;
  readonly owners: ReadonlyMap<string, OwnerLogin>;
  readonly repositories: ReadonlyMap<string, string>;
}

const EMPTY: Omit<HostLogins, "settings"> = { owners: new Map(), repositories: new Map() };

const ownerOf = (repository: string) => repository.split("/")[0] ?? "";
const keyOf = (repository: string) => repository.trim().toLowerCase();

const withEntry = <Value>(map: ReadonlyMap<string, Value>, key: string, value: Value) =>
  new Map(
    [...[...map].filter(([held]) => held !== key), [key, value] as const].slice(-MEMORY_LIMIT),
  );

const without = <Value>(
  map: ReadonlyMap<string, Value>,
  drop: (key: string, value: Value) => boolean,
) => new Map([...map].filter(([key, value]) => !drop(key, value)));

/**
 * The gh login that a read proved for an owner or a repository. It lives in memory only: the
 * settings file holds what a person chose, and the server never writes a guess there.
 */
export class GitHubLearnedLogins extends Context.Service<
  GitHubLearnedLogins,
  {
    /** `repository` is `owner/name`, or an owner alone. `settings` are the host's present ones. */
    readonly get: (
      host: string,
      repository: string,
      settings: string,
    ) => Effect.Effect<string | undefined>;
    /** The first login of an owner serves the owner. Another one serves its repository only. */
    readonly remember: (host: string, repository: string, login: string) => Effect.Effect<void>;
    /** GitHub refused the learned login in this repository. */
    readonly forget: (host: string, repository: string) => Effect.Effect<void>;
    /** A saved token now answers for the host. */
    readonly forgetHost: (host: string) => Effect.Effect<void>;
    /** gh no longer holds the login. */
    readonly forgetLogin: (host: string, login: string) => Effect.Effect<void>;
  }
>()("@deva/source-control-github/server/GitHubLearnedLogins") {}

export const layer = Layer.effect(
  GitHubLearnedLogins,
  Effect.gen(function* () {
    const memory = yield* Ref.make<ReadonlyMap<string, HostLogins>>(new Map());

    const change = (rawHost: string, next: (held: HostLogins) => HostLogins) =>
      Ref.update(memory, (hosts) => {
        const host = normalizeHost(rawHost);
        const held = hosts.get(host);
        // `get` runs before each read, so a host without an entry has nothing to change.
        return held === undefined ? hosts : new Map(hosts).set(host, next(held));
      });

    return GitHubLearnedLogins.of({
      get: Effect.fn("GitHubLearnedLogins.get")((rawHost, rawRepository, settings) =>
        Ref.modify(memory, (hosts) => {
          const host = normalizeHost(rawHost);
          const held = hosts.get(host);
          if (held?.settings !== settings) {
            return [undefined, new Map(hosts).set(host, { ...EMPTY, settings })];
          }
          const repository = keyOf(rawRepository);
          return [
            held.repositories.get(repository) ?? held.owners.get(ownerOf(repository))?.login,
            hosts,
          ];
        }),
      ),
      remember: Effect.fn("GitHubLearnedLogins.remember")((host, rawRepository, login) =>
        change(host, (held) => {
          const repository = keyOf(rawRepository);
          const owner = ownerOf(repository);
          return held.owners.has(owner)
            ? { ...held, repositories: withEntry(held.repositories, repository, login) }
            : { ...held, owners: withEntry(held.owners, owner, { login, repository }) };
        }),
      ),
      forget: Effect.fn("GitHubLearnedLogins.forget")((host, rawRepository) =>
        change(host, (held) => {
          const repository = keyOf(rawRepository);
          return {
            ...held,
            repositories: without(held.repositories, (key) => key === repository),
            owners: without(held.owners, (_, owner) => owner.repository === repository),
          };
        }),
      ),
      forgetHost: Effect.fn("GitHubLearnedLogins.forgetHost")((host) =>
        Ref.update(memory, (hosts) => without(hosts, (key) => key === normalizeHost(host))),
      ),
      forgetLogin: Effect.fn("GitHubLearnedLogins.forgetLogin")((host, login) =>
        change(host, (held) => ({
          ...held,
          repositories: without(held.repositories, (_, value) => value === login),
          owners: without(held.owners, (_, owner) => owner.login === login),
        })),
      ),
    });
  }),
);
