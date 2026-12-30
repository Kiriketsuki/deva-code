import {
  type ServerSettings,
  type ServerSettingsError,
  type SourceControlFindAccountInput,
  type SourceControlFindAccountResult,
  type SourceControlRestoreAccountRuleInput,
  type SourceControlRestoreAccountRuleResult,
} from "@deva/contracts";
import { normalizeHost } from "@deva/source-control-core/server/pullRequestUtils";
import {
  HostCredentialSettings,
  type HostAccountChoice,
} from "@deva/source-control-core/shared/definition";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSettingsService from "../serverSettings.ts";
import * as SourceControlBuiltInDrivers from "./builtInDrivers.ts";

const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
const decodeHostSettingsStrict = Schema.decodeUnknownOption(HostCredentialSettings);

function parseRepository(
  raw: string,
): { readonly owner: string; readonly repository: string } | null {
  const repository = raw.trim();
  if (!REPOSITORY.test(repository) || repository.endsWith("/.") || repository.endsWith("/..")) {
    return null;
  }
  return { owner: repository.slice(0, repository.indexOf("/")).toLowerCase(), repository };
}

function sameRecord(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
) {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && left[key] === right[key])
  );
}

function rebuildHostChoice(
  currentHosts: Readonly<Record<string, HostAccountChoice>>,
  host: string,
  nextOwners: Readonly<Record<string, string>>,
  nextRepositories: Readonly<Record<string, string>>,
): Record<string, HostAccountChoice> {
  const previous = currentHosts[host];
  const enabled = previous?.enabled ?? true;
  const account = previous?.account;
  const hasOwners = Object.keys(nextOwners).length > 0;
  const hasRepositories = Object.keys(nextRepositories).length > 0;
  const { [host]: _replaced, ...rest } = currentHosts;
  if (enabled && account === undefined && !hasOwners && !hasRepositories) return { ...rest };
  return {
    ...rest,
    [host]: {
      enabled,
      ...(account === undefined ? {} : { account }),
      ...(hasOwners ? { owners: nextOwners } : {}),
      ...(hasRepositories ? { repositories: nextRepositories } : {}),
    },
  };
}

/** Updates only `provider`'s `hosts` map and removes empty containers created by this feature. */
function withUpdatedProviderHosts(
  current: ServerSettings["sourceControlHosts"],
  provider: string,
  nextHosts: Readonly<Record<string, HostAccountChoice>>,
): ServerSettings["sourceControlHosts"] {
  const rawProvider = current[provider];
  const providerFields: Record<string, unknown> =
    typeof rawProvider === "object" && rawProvider !== null && !Array.isArray(rawProvider)
      ? { ...rawProvider }
      : {};
  if (Object.keys(nextHosts).length > 0) {
    providerFields.hosts = nextHosts;
  } else {
    delete providerFields.hosts;
  }
  const next: Record<string, Record<string, unknown>> = { ...current };
  if (Object.keys(providerFields).length > 0) {
    next[provider] = providerFields;
  } else {
    delete next[provider];
  }
  return next;
}

/**
 * Finds the CLI login that can read an owner's repository on one tap, saves the normal owner rule
 * without silently replacing an existing user rule, and restores only changed keys on Undo.
 */
export class SourceControlAccountRules extends Context.Service<
  SourceControlAccountRules,
  {
    readonly findAccount: (
      input: SourceControlFindAccountInput,
    ) => Effect.Effect<SourceControlFindAccountResult, ServerSettingsError>;
    readonly restoreAccountRule: (
      input: SourceControlRestoreAccountRuleInput,
    ) => Effect.Effect<SourceControlRestoreAccountRuleResult, ServerSettingsError>;
  }
>()("deva/sourceControl/SourceControlAccountRules") {}

const make = Effect.gen(function* () {
  const drivers = yield* SourceControlBuiltInDrivers.SourceControlDrivers;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;

  return SourceControlAccountRules.of({
    findAccount: Effect.fn("SourceControlAccountRules.findAccount")(function* (input) {
      const host = normalizeHost(input.host);
      const parsed = parseRepository(input.repository);
      if (parsed === null) return { status: "incomplete" };

      const driver = yield* drivers.get(input.provider);
      const probe = driver?.probeAccountForRepository;
      if (probe === undefined) return { status: "incomplete" };

      const { owner, repository } = parsed;
      const candidateRepos = [
        ...new Set(
          [repository, ...(input.repositories ?? [])]
            .map(parseRepository)
            .filter(
              (entry): entry is NonNullable<typeof entry> =>
                entry !== null && entry.owner === owner,
            )
            .map((entry) => entry.repository.toLowerCase()),
        ),
      ];

      let foundAccount: string;
      if (input.replaceExisting !== undefined) {
        const confirmed = input.replaceExisting.account.trim();
        if (!LOGIN.test(confirmed)) return { status: "incomplete" };
        foundAccount = confirmed;
      } else {
        const probed = yield* probe(host, repository);
        if (probed.status !== "found") {
          return probed.status === "not-found"
            ? { status: "not-found", ...(probed.signOnRequired ? { signOnRequired: true } : {}) }
            : probed;
        }
        foundAccount = probed.account;
      }

      return yield* serverSettings.updateSourceControlHosts<SourceControlFindAccountResult>(
        (currentSourceControlHosts) => {
          const decoded = decodeHostSettingsStrict(currentSourceControlHosts[input.provider] ?? {});
          if (Option.isNone(decoded)) return { result: { status: "incomplete" } };
          const choice = decoded.value.hosts[host];
          if (choice?.enabled === false) return { result: { status: "host-disabled" } };

          const existingOwners = choice?.owners ?? {};
          const existingRepos = choice?.repositories ?? {};
          const existingOwner = Object.hasOwn(existingOwners, owner)
            ? existingOwners[owner]!
            : null;
          const conflictingRepos: Record<string, string> = {};
          for (const repo of candidateRepos) {
            if (Object.hasOwn(existingRepos, repo) && existingRepos[repo] !== foundAccount) {
              conflictingRepos[repo] = existingRepos[repo]!;
            }
          }

          const hasConflict =
            (existingOwner !== null && existingOwner !== foundAccount) ||
            Object.keys(conflictingRepos).length > 0;

          if (input.replaceExisting !== undefined) {
            const expectedRepos = Object.fromEntries(
              Object.entries(input.replaceExisting.expectedRepositoryAccounts).map(
                ([repo, login]) => [repo.trim().toLowerCase(), login],
              ),
            );
            const matchesExpected =
              input.replaceExisting.expectedOwnerAccount === existingOwner &&
              sameRecord(expectedRepos, conflictingRepos);
            if (!matchesExpected) {
              return {
                result: hasConflict
                  ? {
                      status: "existing-rule",
                      account: foundAccount,
                      existingOwnerAccount: existingOwner,
                      existingRepositoryAccounts: conflictingRepos,
                    }
                  : { status: "incomplete" },
              };
            }
          } else if (hasConflict) {
            return {
              result: {
                status: "existing-rule",
                account: foundAccount,
                existingOwnerAccount: existingOwner,
                existingRepositoryAccounts: conflictingRepos,
              },
            };
          }

          const ownerChanged = existingOwner !== foundAccount;
          if (!ownerChanged && Object.keys(conflictingRepos).length === 0) {
            return { result: { status: "already-set", account: foundAccount } };
          }

          const nextOwners: Record<string, string> = ownerChanged
            ? { ...existingOwners, [owner]: foundAccount }
            : { ...existingOwners };
          const nextRepositories: Record<string, string> = { ...existingRepos };
          for (const repo of Object.keys(conflictingRepos)) delete nextRepositories[repo];
          const nextHosts = rebuildHostChoice(
            decoded.value.hosts,
            host,
            nextOwners,
            nextRepositories,
          );

          return {
            next: withUpdatedProviderHosts(currentSourceControlHosts, input.provider, nextHosts),
            result: {
              status: "saved",
              account: foundAccount,
              undo: {
                owner,
                ...(ownerChanged
                  ? { ownerRule: { previous: existingOwner, applied: foundAccount } }
                  : {}),
                removedRepositoryAccounts: conflictingRepos,
              },
            },
          };
        },
      );
    }),

    restoreAccountRule: Effect.fn("SourceControlAccountRules.restoreAccountRule")(
      function* (input) {
        const host = normalizeHost(input.host);
        const owner = input.undo.owner.trim().toLowerCase();
        if (owner.length === 0 || owner.includes("/")) return { restored: false };

        const prefix = `${owner}/`;
        const previousRepos = Object.entries(input.undo.removedRepositoryAccounts).flatMap(
          ([rawRepo, login]) => {
            const repo = rawRepo.trim().toLowerCase();
            return repo.startsWith(prefix) ? [[repo, login] as const] : [];
          },
        );

        return yield* serverSettings.updateSourceControlHosts<SourceControlRestoreAccountRuleResult>(
          (currentSourceControlHosts) => {
            const decoded = decodeHostSettingsStrict(
              currentSourceControlHosts[input.provider] ?? {},
            );
            if (Option.isNone(decoded)) return { result: { restored: false } };
            const choice = decoded.value.hosts[host];
            const currentOwners = choice?.owners ?? {};
            const currentRepos = choice?.repositories ?? {};

            // Never clobber a later manual edit to the keys this action changed.
            if (
              input.undo.ownerRule !== undefined &&
              currentOwners[owner] !== input.undo.ownerRule.applied
            ) {
              return { result: { restored: false } };
            }
            if (previousRepos.some(([repo]) => Object.hasOwn(currentRepos, repo))) {
              return { result: { restored: false } };
            }

            const nextOwners: Record<string, string> = { ...currentOwners };
            if (input.undo.ownerRule !== undefined) {
              if (input.undo.ownerRule.previous === null) delete nextOwners[owner];
              else nextOwners[owner] = input.undo.ownerRule.previous;
            }
            const nextRepositories: Record<string, string> = { ...currentRepos };
            for (const [repo, login] of previousRepos) nextRepositories[repo] = login;

            const nextHosts = rebuildHostChoice(
              decoded.value.hosts,
              host,
              nextOwners,
              nextRepositories,
            );
            return {
              next: withUpdatedProviderHosts(currentSourceControlHosts, input.provider, nextHosts),
              result: { restored: true },
            };
          },
        );
      },
    ),
  });
});

export const layer = Layer.effect(SourceControlAccountRules, make);
