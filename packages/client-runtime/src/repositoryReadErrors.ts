import type {
  EnvironmentId,
  PullRequestListProjectError,
  SourceControlProviderKind,
} from "@deva/contracts";
import { mSource, msg, part, plural, type M } from "gt-i18n";

import { sourceControlClients } from "./sourceControlClients.ts";

/** What the lists of pull requests and of issues report about a project they could not read. */
export interface RepositoryReadError extends Omit<
  Partial<PullRequestListProjectError>,
  "projectTitle" | "message"
> {
  readonly environmentId: EnvironmentId;
  readonly projectTitle: string;
  readonly message: string;
}

export type RepositoryReadReason =
  | "no-access"
  | "single-sign-on"
  | "signed-out"
  | "rate-limited"
  | "other";

export interface RepositoryReadErrorGroup {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly host: string | null;
  /** The owner of every repository in the group, or null when the server named none. */
  readonly owner: string | null;
  readonly reason: RepositoryReadReason;
  /**
   * `owner/name`, or the project title when the server named no repository. Empty when a whole
   * computer gave no list.
   */
  readonly names: ReadonlyArray<string>;
  readonly triedAccounts: ReadonlyArray<string>;
  /** Settings of the web app have a rule that chooses the account of this owner. */
  readonly choosesAccount: boolean;
  /** A saved token or one from the environment answers, which outranks every account rule. */
  readonly usesToken: boolean;
  /** The server's own text without the repository name, for a reason that has no copy here. */
  readonly detail: string;
}

/** Lines a list shows before "Show all", so that errors never fill a screen. */
export const VISIBLE_REPOSITORY_READ_ERRORS = 3;

// Servers before the structured fields send English text only. The server never translates it.
const LEGACY_UNREADABLE = /^(\S+\/\S+) could not be read\.\s*(.*)$/s;
const LEGACY_PAUSED = /^Reads of (\S+\/\S+) are paused due to a rate limit\.\s*(.*)$/s;
const LEGACY_ACCESS_HINT = /another (?:GitHub )?account can see it|reaches only repositories/i;
const LEGACY_ACCOUNT_CHOICE = /pick that account in/i;
const TOKEN_HINT = /used the (?:token saved in Settings|server's environment token)/i;

const reasonOf = (error: RepositoryReadError, detail: string): RepositoryReadReason => {
  if (error.signOnRequired === true) return "single-sign-on";
  switch (error.reason) {
    case "not-found":
    case "forbidden":
      return "no-access";
    case "missing-tool":
    case "unauthenticated":
      return "signed-out";
    case "rate-limited":
      return "rate-limited";
    default:
      return LEGACY_PAUSED.test(error.message)
        ? "rate-limited"
        : LEGACY_ACCESS_HINT.test(detail)
          ? "no-access"
          : "other";
  }
};

const ownerOf = (repository: string) => repository.slice(0, repository.lastIndexOf("/"));

/**
 * One group for each computer, owner and reason. The server reports each repository on its own,
 * so an owner that one login cannot see otherwise fills the screen.
 */
export function groupRepositoryReadErrors(
  errors: ReadonlyArray<RepositoryReadError>,
): ReadonlyArray<RepositoryReadErrorGroup> {
  const groups = new Map<string, RepositoryReadErrorGroup>();
  for (const error of errors) {
    const legacy = LEGACY_UNREADABLE.exec(error.message) ?? LEGACY_PAUSED.exec(error.message);
    const repository = error.repository ?? legacy?.[1];
    const detail = legacy?.[2] ?? error.message;
    const reason = reasonOf(error, detail);
    const host = error.host?.toLowerCase() ?? null;
    const owner = repository === undefined ? null : ownerOf(repository);
    const key = JSON.stringify([
      error.environmentId,
      host,
      owner?.toLowerCase() ?? null,
      reason,
      // Only an unknown reason needs its text to stay apart from another one.
      reason === "other" ? detail : null,
    ]);
    const held = groups.get(key);
    const name = repository ?? error.projectTitle;
    const names = held?.names ?? [];
    const usesToken = error.usesToken === true || TOKEN_HINT.test(detail);
    const has = names.some((other) => other.toLowerCase() === name.toLowerCase());
    groups.set(key, {
      key,
      environmentId: error.environmentId,
      host,
      owner: held?.owner ?? owner,
      reason,
      names: has || name === "" ? names : [...names, name],
      triedAccounts: [...new Set([...(held?.triedAccounts ?? []), ...(error.triedAccounts ?? [])])],
      choosesAccount:
        held?.choosesAccount === true ||
        (!usesToken &&
          (LEGACY_ACCOUNT_CHOICE.test(detail) ||
            (error.provider !== undefined && hasAccountRules(error.provider)))),
      usesToken: held?.usesToken === true || usesToken,
      detail: held?.detail ?? detail,
    });
  }
  return [...groups.values()];
}

const hasAccountRules = (kind: SourceControlProviderKind) =>
  sourceControlClients.find(kind)?.credentials?.accountRules === true;

/** "13 repositories of sample-org are not readable on Office" */
export function repositoryReadErrorTitle(
  group: Pick<RepositoryReadErrorGroup, "names" | "owner">,
  environment: string,
  resolve: M = mSource,
): string {
  const count = group.names.length;
  const { owner } = group;
  if (count === 0) return resolve(msg`${{ environment }} could not load the list`);
  return owner === null
    ? resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} project is not readable on ${{ environment }}`,
            other: part`${{ count }} projects are not readable on ${{ environment }}`,
          },
        )}`,
      )
    : resolve(
        msg`${plural(
          { count },
          {
            one: part`${{ count }} repository of ${{ owner }} is not readable on ${{ environment }}`,
            other: part`${{ count }} repositories of ${{ owner }} are not readable on ${{ environment }}`,
          },
        )}`,
      );
}

/** Why the group is not readable. It names no step, because the steps differ between the apps. */
export function repositoryReadErrorReason(
  group: Pick<RepositoryReadErrorGroup, "reason" | "triedAccounts" | "host" | "owner" | "detail">,
  resolve: M = mSource,
): string {
  const host = group.host ?? resolve(msg("The host"));
  const accounts = group.triedAccounts.join(", ");
  switch (group.reason) {
    case "single-sign-on":
      return group.owner === null
        ? resolve(msg("The organization requires its single sign-on for this account."))
        : resolve(msg`${{ owner: group.owner }} requires its single sign-on for this account.`);
    case "no-access":
      return accounts === ""
        ? resolve(msg`${{ host }} does not show them to the account that the computer uses.`)
        : resolve(msg`${{ host }} shows them to none of the accounts there: ${{ accounts }}.`);
    case "signed-out":
      return resolve(msg`The computer has no working account for ${{ host }}.`);
    case "rate-limited":
      return resolve(
        msg`${{ host }} limits the requests for now. The list reads them again later.`,
      );
    case "other":
      return group.detail || resolve(msg("The server gave no reason."));
  }
}

/** The step for a token, which the web app and the phone share. */
export const tokenStep = (environment: string, resolve: M = mSource): string =>
  resolve(
    msg`A token on ${{ environment }} answers before any account. Replace that token with one that can see them, or remove it.`,
  );

/**
 * Drops the rows a restarted repository had from its earlier login. `keyOf` gives the cursor key
 * of a row, which is the host and the repository.
 */
export function withoutRestarted<Row>(
  rows: ReadonlyArray<Row>,
  restarted: ReadonlyArray<string> | undefined,
  keyOf: (row: Row) => string,
): ReadonlyArray<Row> {
  if (restarted === undefined || restarted.length === 0) return rows;
  const keys = new Set(restarted.map((key) => key.toLowerCase()));
  return rows.filter((row) => !keys.has(keyOf(row).toLowerCase()));
}
