import type {
  EnvironmentId,
  PullRequestListProjectError,
  SourceControlAccountRuleUndo,
  SourceControlFindAccountInput,
  SourceControlFindAccountResult,
  SourceControlProviderKind,
  SourceControlRestoreAccountRuleInput,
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
  /** The forge provider when the server named one, or null from older servers. */
  readonly provider: SourceControlProviderKind | null;
  readonly host: string | null;
  /** The owner of every repository in the group, or null when the server named none. */
  readonly owner: string | null;
  readonly reason: RepositoryReadReason;
  /**
   * `owner/name`, or the project title when the server named no repository. Empty when a whole
   * computer gave no list.
   */
  readonly names: ReadonlyArray<string>;
  /** The logins the server used, by name. One rule can name another login for a repository. */
  readonly accounts: ReadonlyArray<string>;
  /** Settings of the web app have a rule that chooses the account of this owner. */
  readonly choosesAccount: boolean;
  /** A saved token or one from the environment answers, which outranks every account rule. */
  readonly usesToken: boolean;
  /** The server's own text without the repository name, for a reason that has no copy here. */
  readonly detail: string;
}

/** Operations injected into `RepositoryReadErrors` so web, mobile and tests share one flow. */
export interface RepositoryAccountFix {
  readonly canFind: (environmentId: EnvironmentId) => boolean;
  readonly findAccount: (
    environmentId: EnvironmentId,
    input: SourceControlFindAccountInput,
  ) => Promise<SourceControlFindAccountResult | null>;
  readonly restoreAccountRule: (
    environmentId: EnvironmentId,
    input: SourceControlRestoreAccountRuleInput,
  ) => Promise<boolean>;
  readonly onChanged?: (environmentId: EnvironmentId) => void;
}

export interface RepositoryAccountFixTarget {
  readonly environmentId: EnvironmentId;
  readonly environment: string;
  readonly provider: SourceControlProviderKind;
  readonly host: string;
  readonly owner: string;
  readonly names: ReadonlyArray<string>;
  /** The exact error group key and accounts at tap time, so only that stale warning is hidden while refreshing. */
  readonly sourceGroupKey: string;
  readonly sourceAccounts: ReadonlyArray<string>;
}

export type ResolvedRepositoryAccountFixState =
  | (RepositoryAccountFixTarget & {
      readonly status: "saved" | "undoing";
      readonly account: string;
      readonly undo: SourceControlAccountRuleUndo;
      readonly undoFailed?: boolean;
      /** Hides only the exact stale warning until the triggered refresh finishes or changes. */
      readonly suppressStale?: "pending" | "refreshing";
    })
  | (RepositoryAccountFixTarget & {
      readonly status: "already-set";
      readonly account: string;
      readonly suppressStale?: "pending" | "refreshing";
    });

export type RepositoryAccountFixState =
  | (RepositoryAccountFixTarget & { readonly status: "finding" })
  | ResolvedRepositoryAccountFixState
  | (RepositoryAccountFixTarget & {
      readonly status: "existing-rule" | "applying";
      readonly account: string;
      readonly existingOwnerAccount: string | null;
      readonly existingRepositoryAccounts: Readonly<Record<string, string>>;
      readonly replaceFailed?: boolean;
    })
  | (RepositoryAccountFixTarget & {
      readonly status: "not-found";
      readonly signOnRequired: boolean;
    })
  | (RepositoryAccountFixTarget & { readonly status: "token-override" })
  | (RepositoryAccountFixTarget & { readonly status: "host-disabled" })
  | (RepositoryAccountFixTarget & { readonly status: "failed" });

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
      provider: held?.provider ?? error.provider ?? null,
      host,
      owner: held?.owner ?? owner,
      reason,
      names: has || name === "" ? names : [...names, name],
      accounts: [
        ...new Set([...(held?.accounts ?? []), ...(error.account ? [error.account] : [])]),
      ],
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

/** Stable owner key so a saved-rule answer survives after the list refreshes and clears the error. */
export function repositoryReadErrorOwnerKey(
  group: Pick<RepositoryReadErrorGroup, "environmentId" | "provider" | "host" | "owner">,
): string | null {
  if (group.provider === null || group.host === null || group.owner === null) return null;
  return JSON.stringify([
    group.environmentId,
    group.provider,
    group.host.toLowerCase(),
    group.owner.toLowerCase(),
  ]);
}

/** Whether the one-tap "Find the right account" button can run for this group. */
export function canFindAccountForGroup(
  group: RepositoryReadErrorGroup,
  supported: boolean,
): boolean {
  if (!supported) return false;
  if (!group.choosesAccount || group.usesToken) return false;
  if (group.reason !== "no-access" && group.reason !== "signed-out") return false;
  if (group.provider === null || group.host === null || group.owner === null) return false;
  const first = group.names[0];
  return first !== undefined && first.includes("/");
}

export function isResolvedAccountFixState(
  state: RepositoryAccountFixState | undefined,
): state is ResolvedRepositoryAccountFixState {
  return (
    state !== undefined &&
    (state.status === "saved" || state.status === "undoing" || state.status === "already-set")
  );
}

/** True while an owner still shows an Undo button, blocking a second Find that would overwrite it. */
export function hasActiveAccountUndo(state: RepositoryAccountFixState | undefined): boolean {
  return state !== undefined && (state.status === "saved" || state.status === "undoing");
}

const sameStrings = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const sameRepositorySet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) => {
  if (left.length !== right.length) return false;
  const rightSet = new Set(right.map((name) => name.toLowerCase()));
  return rightSet.size === left.length && left.every((name) => rightSet.has(name.toLowerCase()));
};

const matchesStaleErrorGroup = (
  group: RepositoryReadErrorGroup,
  state: ResolvedRepositoryAccountFixState,
) =>
  group.key === state.sourceGroupKey &&
  sameStrings(group.accounts, state.sourceAccounts) &&
  sameRepositorySet(group.names, state.names) &&
  !group.accounts.includes(state.account);

/**
 * Ends stale-error suppression once the refresh finishes or the exact original failure clears or
 * changes its repository set. Returns the same map when nothing changed.
 */
export function reconcileAccountFixStates(
  fixStates: ReadonlyMap<string, RepositoryAccountFixState>,
  groups: ReadonlyArray<RepositoryReadErrorGroup>,
  refreshing: boolean | undefined,
): ReadonlyMap<string, RepositoryAccountFixState> {
  let updated: Map<string, RepositoryAccountFixState> | null = null;
  for (const [ownerKey, state] of fixStates) {
    if (!isResolvedAccountFixState(state) || state.suppressStale === undefined) continue;
    const stillMatches = groups.some((group) => matchesStaleErrorGroup(group, state));
    const nextSuppress =
      !stillMatches || (refreshing === false && state.suppressStale === "refreshing")
        ? undefined
        : refreshing === true && state.suppressStale === "pending"
          ? ("refreshing" as const)
          : state.suppressStale;
    if (nextSuppress !== state.suppressStale) {
      updated ??= new Map(fixStates);
      const { suppressStale: _prev, ...rest } = state;
      updated.set(
        ownerKey,
        nextSuppress === undefined ? rest : { ...rest, suppressStale: nextSuppress },
      );
    }
  }
  return updated ?? fixStates;
}

/**
 * Keeps resolved answers visible while hiding only the exact original failure until refresh ends.
 * Any changed repository set or remaining failure after refresh stays visible.
 */
export function splitRepositoryReadErrorGroups(
  groups: ReadonlyArray<RepositoryReadErrorGroup>,
  fixStates: ReadonlyMap<string, RepositoryAccountFixState>,
): {
  readonly activeGroups: ReadonlyArray<RepositoryReadErrorGroup>;
  readonly resolvedEntries: ReadonlyArray<readonly [string, ResolvedRepositoryAccountFixState]>;
} {
  const activeGroups = groups.filter((group) => {
    const ownerKey = repositoryReadErrorOwnerKey(group);
    if (ownerKey === null) return true;
    const state = fixStates.get(ownerKey);
    if (!isResolvedAccountFixState(state) || state.suppressStale === undefined) return true;
    return !matchesStaleErrorGroup(group, state);
  });
  const resolvedEntries = [...fixStates.entries()].flatMap(([ownerKey, state]) =>
    isResolvedAccountFixState(state) ? [[ownerKey, state] as const] : [],
  );
  return { activeGroups, resolvedEntries };
}

export function findAccountInputForTarget(
  target: Pick<RepositoryAccountFixTarget, "provider" | "host" | "names">,
  replaceExisting?: SourceControlFindAccountInput["replaceExisting"],
): SourceControlFindAccountInput | null {
  const repository = target.names.find((name) => name.includes("/"));
  if (repository === undefined) return null;
  const repositories = target.names.filter((name) => name.includes("/"));
  return {
    provider: target.provider,
    host: target.host,
    repository,
    ...(repositories.length > 1 ? { repositories } : {}),
    ...(replaceExisting === undefined ? {} : { replaceExisting }),
  };
}

export function nextAccountFixState(
  target: RepositoryAccountFixTarget,
  result: SourceControlFindAccountResult | null,
): RepositoryAccountFixState {
  if (result === null) return { ...target, status: "failed" };
  switch (result.status) {
    case "saved":
      return {
        ...target,
        status: "saved",
        account: result.account,
        undo: result.undo,
        suppressStale: "pending",
      };
    case "already-set":
      return {
        ...target,
        status: "already-set",
        account: result.account,
        suppressStale: "pending",
      };
    case "existing-rule":
      return {
        ...target,
        status: "existing-rule",
        account: result.account,
        existingOwnerAccount: result.existingOwnerAccount,
        existingRepositoryAccounts: result.existingRepositoryAccounts,
      };
    case "not-found":
      return { ...target, status: "not-found", signOnRequired: result.signOnRequired === true };
    case "token-override":
      return { ...target, status: "token-override" };
    case "host-disabled":
      return { ...target, status: "host-disabled" };
    case "incomplete":
      return { ...target, status: "failed" };
  }
}

/** Shared async actions for web and mobile `RepositoryReadErrors` so neither duplicates the flow. */
export function createRepositoryAccountFixActions(options: {
  readonly accountFix: RepositoryAccountFix | undefined;
  readonly getFixState: (ownerKey: string) => RepositoryAccountFixState | undefined;
  readonly setFixState: (ownerKey: string, next: RepositoryAccountFixState | null) => void;
}) {
  return {
    runFind: async (group: RepositoryReadErrorGroup, environment: string) => {
      if (options.accountFix === undefined) return;
      const ownerKey = repositoryReadErrorOwnerKey(group);
      if (
        ownerKey === null ||
        group.provider === null ||
        group.host === null ||
        group.owner === null ||
        hasActiveAccountUndo(options.getFixState(ownerKey))
      ) {
        return;
      }
      const target: RepositoryAccountFixTarget = {
        environmentId: group.environmentId,
        environment,
        provider: group.provider,
        host: group.host,
        owner: group.owner,
        names: group.names,
        sourceGroupKey: group.key,
        sourceAccounts: group.accounts,
      };
      const input = findAccountInputForTarget(target);
      if (input === null) return;
      options.setFixState(ownerKey, { ...target, status: "finding" });
      const result = await options.accountFix.findAccount(group.environmentId, input);
      const next = nextAccountFixState(target, result);
      options.setFixState(ownerKey, next);
      if (next.status === "saved" || next.status === "already-set") {
        options.accountFix.onChanged?.(group.environmentId);
      }
    },
    runConfirmReplace: async (ownerKey: string) => {
      if (options.accountFix === undefined) return;
      const current = options.getFixState(ownerKey);
      if (current?.status !== "existing-rule") return;
      const input = findAccountInputForTarget(current, {
        account: current.account,
        expectedOwnerAccount: current.existingOwnerAccount,
        expectedRepositoryAccounts: current.existingRepositoryAccounts,
      });
      if (input === null) return;
      options.setFixState(ownerKey, { ...current, status: "applying", replaceFailed: false });
      const result = await options.accountFix.findAccount(current.environmentId, input);
      if (result === null) {
        options.setFixState(ownerKey, { ...current, status: "existing-rule", replaceFailed: true });
        return;
      }
      const next = nextAccountFixState(current, result);
      options.setFixState(ownerKey, next);
      if (next.status === "saved" || next.status === "already-set") {
        options.accountFix.onChanged?.(current.environmentId);
      }
    },
    runUndo: async (ownerKey: string) => {
      if (options.accountFix === undefined) return;
      const current = options.getFixState(ownerKey);
      if (current?.status !== "saved") return;
      options.setFixState(ownerKey, { ...current, status: "undoing", undoFailed: false });
      const restored = await options.accountFix.restoreAccountRule(current.environmentId, {
        provider: current.provider,
        host: current.host,
        undo: current.undo,
      });
      if (!restored) {
        options.setFixState(ownerKey, { ...current, status: "saved", undoFailed: true });
        return;
      }
      options.setFixState(ownerKey, null);
      options.accountFix.onChanged?.(current.environmentId);
    },
  };
}

/** One calm answer line for each state of the one-tap account finder. */
export function repositoryAccountFixMessage(
  state: RepositoryAccountFixState,
  resolve: M = mSource,
): string | null {
  const { environment, host, owner } = state;
  switch (state.status) {
    case "finding":
      return null;
    case "saved":
    case "undoing":
      if (state.undoFailed) {
        return resolve(msg`Could not undo on ${{ environment }}. Try again.`);
      }
      return resolve(
        msg`Using ${{ account: state.account }} for ${{ owner }} on ${{ environment }}.`,
      );
    case "already-set":
      return resolve(
        msg`Using ${{ account: state.account }} for ${{ owner }} on ${{ environment }}.`,
      );
    case "existing-rule":
    case "applying": {
      if (state.replaceFailed) {
        return resolve(msg`Could not save the rule on ${{ environment }}. Try again.`);
      }
      const repoAccounts = [...new Set(Object.values(state.existingRepositoryAccounts))];
      if (state.existingOwnerAccount !== null && repoAccounts.length === 0) {
        return resolve(
          msg`Use ${{ account: state.account }} instead of ${{ existing: state.existingOwnerAccount }} for ${{ owner }}?`,
        );
      }
      if (state.existingOwnerAccount === null && repoAccounts.length === 1) {
        return resolve(
          msg`Use ${{ account: state.account }} instead of the saved rule (${{ existing: repoAccounts[0]! }}) for ${{ owner }}?`,
        );
      }
      return resolve(
        msg`Use ${{ account: state.account }} instead of the saved rules for ${{ owner }}?`,
      );
    }
    case "not-found":
      return state.signOnRequired
        ? resolve(
            msg`No signed-in account on ${{ environment }} can read ${{ owner }}. Authorize single sign-on or sign in on ${{ environment }}.`,
          )
        : resolve(
            msg`No signed-in account on ${{ environment }} can read ${{ owner }}. Sign in on ${{ environment }}.`,
          );
    case "token-override":
      return tokenStep(environment, resolve);
    case "host-disabled":
      return resolve(msg`${{ host }} is turned off in Settings on ${{ environment }}.`);
    case "failed":
      return resolve(msg`Could not check every account on ${{ environment }}. Try again.`);
  }
}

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
  group: Pick<RepositoryReadErrorGroup, "reason" | "accounts" | "host" | "owner" | "detail">,
  resolve: M = mSource,
): string {
  const host = group.host ?? resolve(msg("The host"));
  // Rules can give the repositories of one owner different logins. Then no single name fits.
  const account = group.accounts.length === 1 ? group.accounts[0] : undefined;
  switch (group.reason) {
    case "single-sign-on":
      return group.owner === null
        ? resolve(msg("The organization requires its single sign-on for this account."))
        : resolve(msg`${{ owner: group.owner }} requires its single sign-on for this account.`);
    case "no-access":
      return account === undefined
        ? resolve(msg`${{ host }} does not show them to the account that the computer uses.`)
        : resolve(msg`${{ host }} does not show them to the account ${{ account }}.`);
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
