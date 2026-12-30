import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@deva/contracts";
import { expect, it } from "vite-plus/test";

import {
  canFindAccountForGroup,
  createRepositoryAccountFixActions,
  findAccountInputForTarget,
  groupRepositoryReadErrors,
  hasActiveAccountUndo,
  nextAccountFixState,
  reconcileAccountFixStates,
  repositoryAccountFixMessage,
  repositoryReadErrorOwnerKey,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  splitRepositoryReadErrorGroups,
  tokenStep,
  type RepositoryAccountFix,
  type RepositoryAccountFixState,
  type RepositoryAccountFixTarget,
  type RepositoryReadError,
} from "./repositoryReadErrors.ts";

const office = EnvironmentId.make("office");
const GITHUB = SourceControlProviderKind.make("github");

const unreadable = (
  repository: string,
  overrides: Partial<RepositoryReadError> = {},
): RepositoryReadError => ({
  environmentId: office,
  projectId: ProjectId.make(repository),
  projectTitle: repository.split("/").at(-1)!,
  message: `${repository} could not be read.`,
  provider: GITHUB,
  host: "github.com",
  repository,
  reason: "not-found",
  account: "personal",
  ...overrides,
});
const thirteen = Array.from({ length: 13 }, (_, index) => `sample-org/app-${index + 1}`);

it("gives one line for thirteen unreadable repositories of one owner", () => {
  const groups = groupRepositoryReadErrors(thirteen.map((name) => unreadable(name)));
  expect(groups).toHaveLength(1);
  const [group] = groups;
  expect(group).toMatchObject({
    owner: "sample-org",
    reason: "no-access",
    names: thirteen,
    choosesAccount: true,
  });
  expect(repositoryReadErrorTitle(group!, "Office")).toBe(
    "13 repositories of sample-org are not readable on Office",
  );
  expect(repositoryReadErrorReason(group!)).toBe(
    "github.com does not show them to the account personal.",
  );
});

it("names no login when the repositories of one owner use different ones", () => {
  const [group] = groupRepositoryReadErrors([
    unreadable("sample-org/app"),
    unreadable("sample-org/site", { account: "work" }),
  ]);
  expect(repositoryReadErrorReason(group!)).toBe(
    "github.com does not show them to the account that the computer uses.",
  );
});

it("keeps computers, owners and reasons apart", () => {
  const groups = groupRepositoryReadErrors([
    unreadable("sample-org/app"),
    unreadable("Sample-Org/site", { reason: "forbidden" }),
    unreadable("sample-org/app", { environmentId: EnvironmentId.make("laptop") }),
    unreadable("other-org/app"),
    unreadable("sample-org/slow", { reason: "rate-limited" }),
    unreadable("sample-org/locked", { reason: "forbidden", signOnRequired: true }),
  ]);
  expect(
    groups.map(({ environmentId, owner, reason, names }) => [
      environmentId,
      owner,
      reason,
      names.length,
    ]),
  ).toEqual([
    ["office", "sample-org", "no-access", 2],
    ["laptop", "sample-org", "no-access", 1],
    ["office", "other-org", "no-access", 1],
    ["office", "sample-org", "rate-limited", 1],
    ["office", "sample-org", "single-sign-on", 1],
  ]);
  expect(repositoryReadErrorTitle(groups[1]!, "Laptop")).toBe(
    "1 repository of sample-org is not readable on Laptop",
  );
});

it("groups the texts of a server without the new fields", () => {
  const old = (repository: string, rest: string): RepositoryReadError => ({
    environmentId: office,
    projectId: ProjectId.make(repository),
    projectTitle: repository.split("/")[1]!,
    message: `${repository} could not be read.${rest}`,
  });
  const hint =
    " The app used the gh account personal for github.com. If another account can see it, pick that account in Settings.";
  const groups = groupRepositoryReadErrors([
    ...thirteen.map((name) => old(name, hint)),
    old("other-org/app", hint),
    {
      environmentId: office,
      projectTitle: "slow",
      message: "Reads of sample-org/slow are paused due to a rate limit. Try again at 10:00.",
    },
  ]);
  expect(groups.map(({ owner, reason, names }) => [owner, reason, names.length])).toEqual([
    ["sample-org", "no-access", 13],
    ["other-org", "no-access", 1],
    ["sample-org", "rate-limited", 1],
  ]);
  expect(groups[0]!.choosesAccount).toBe(true);
});

it("groups equal texts of projects whose repository no server named", () => {
  const groups = groupRepositoryReadErrors(
    ["app", "site", "docs"].map((projectTitle) => ({
      environmentId: office,
      projectTitle,
      message: "GitHub could not find the requested issue.",
    })),
  );
  expect(groups).toHaveLength(1);
  expect(repositoryReadErrorTitle(groups[0]!, "Office")).toBe(
    "3 projects are not readable on Office",
  );
  expect(repositoryReadErrorReason(groups[0]!)).toBe("GitHub could not find the requested issue.");
});

it("says that a whole computer gave no list", () => {
  const [group] = groupRepositoryReadErrors([
    { environmentId: office, projectTitle: "", message: "Environment is not connected." },
  ]);
  expect(repositoryReadErrorTitle(group!, "Office")).toBe("Office could not load the list");
  expect(repositoryReadErrorReason(group!)).toBe("Environment is not connected.");
});

it("offers no account rule while a token answers", () => {
  const [group] = groupRepositoryReadErrors([
    unreadable("sample-org/app", {
      message:
        "sample-org/app could not be read. The app used the token saved in Settings for github.com. If another account can see it, replace the token in Settings.",
    }),
  ]);
  expect(group).toMatchObject({ choosesAccount: false, usesToken: true, reason: "no-access" });
  expect(tokenStep("Office")).toContain("A token on Office answers before any account.");
  expect(canFindAccountForGroup(group!, true)).toBe(false);
});

it("allows finding the account only when the server supports it and account rules apply", () => {
  const [noAccess] = groupRepositoryReadErrors([unreadable("sample-org/app")]);
  const [rateLimited] = groupRepositoryReadErrors([
    unreadable("sample-org/app", { reason: "rate-limited" }),
  ]);
  const [sso] = groupRepositoryReadErrors([
    unreadable("sample-org/app", { reason: "forbidden", signOnRequired: true }),
  ]);
  expect(noAccess!.provider).toBe(GITHUB);
  expect(canFindAccountForGroup(noAccess!, true)).toBe(true);
  expect(canFindAccountForGroup(noAccess!, false)).toBe(false);
  expect(canFindAccountForGroup(rateLimited!, true)).toBe(false);
  expect(canFindAccountForGroup(sso!, true)).toBe(false);
});

it("builds calm messages for every account finder outcome", () => {
  const target: RepositoryAccountFixTarget = {
    environmentId: office,
    environment: "Office",
    provider: GITHUB,
    host: "github.com",
    owner: "sample-org",
    names: ["sample-org/app-1", "sample-org/app-2"],
    sourceGroupKey: "stale-key",
    sourceAccounts: ["personal"],
  };
  expect(findAccountInputForTarget(target)).toEqual({
    provider: GITHUB,
    host: "github.com",
    repository: "sample-org/app-1",
    repositories: ["sample-org/app-1", "sample-org/app-2"],
  });
  expect(
    repositoryAccountFixMessage(
      nextAccountFixState(target, {
        status: "saved",
        account: "work",
        undo: {
          owner: "sample-org",
          ownerRule: { previous: null, applied: "work" },
          removedRepositoryAccounts: {},
        },
      }),
    ),
  ).toBe("Using work for sample-org on Office.");
  expect(
    repositoryAccountFixMessage(
      nextAccountFixState(target, {
        status: "existing-rule",
        account: "work",
        existingOwnerAccount: "personal",
        existingRepositoryAccounts: {},
      }),
    ),
  ).toBe("Use work instead of personal for sample-org?");
  expect(
    repositoryAccountFixMessage(
      nextAccountFixState(target, {
        status: "not-found",
      }),
    ),
  ).toBe("No signed-in account on Office can read sample-org. Sign in on Office.");
  expect(
    repositoryAccountFixMessage(
      nextAccountFixState(target, {
        status: "not-found",
        signOnRequired: true,
      }),
    ),
  ).toBe(
    "No signed-in account on Office can read sample-org. Authorize single sign-on or sign in on Office.",
  );
});

it("suppresses only the exact stale repository set until refresh finishes and keeps new failures visible", () => {
  const [stale] = groupRepositoryReadErrors([unreadable("sample-org/app-1")]);
  const [otherRepo] = groupRepositoryReadErrors([unreadable("sample-org/app-2")]);
  const [rateLimited] = groupRepositoryReadErrors([
    unreadable("sample-org/app-1", { reason: "rate-limited", account: undefined }),
  ]);
  const ownerKey = repositoryReadErrorOwnerKey(stale!)!;
  const saved: RepositoryAccountFixState = {
    status: "saved",
    environmentId: office,
    environment: "Office",
    provider: GITHUB,
    host: "github.com",
    owner: "sample-org",
    names: ["sample-org/app-1"],
    sourceGroupKey: stale!.key,
    sourceAccounts: stale!.accounts,
    account: "work",
    undo: {
      owner: "sample-org",
      ownerRule: { previous: null, applied: "work" },
      removedRepositoryAccounts: {},
    },
    suppressStale: "pending",
  };
  const states = new Map([[ownerKey, saved]]);

  // Hidden while refresh is pending or running for the exact same repo set.
  const whileRefreshing = reconcileAccountFixStates(states, [stale!], true);
  expect(splitRepositoryReadErrorGroups([stale!], whileRefreshing).activeGroups).toHaveLength(0);
  expect(
    splitRepositoryReadErrorGroups([stale!, rateLimited!], whileRefreshing).activeGroups,
  ).toEqual([rateLimited!]);

  // Changing the failed repository set under the same owner/reason/account without an intermediate
  // empty list must show the new failure immediately.
  const changedRepoState = reconcileAccountFixStates(whileRefreshing, [otherRepo!], true);
  expect(splitRepositoryReadErrorGroups([otherRepo!], changedRepoState).activeGroups).toEqual([
    otherRepo!,
  ]);

  // Once the refresh finishes, any repository still unreadable shows beside Undo.
  const afterRefresh = reconcileAccountFixStates(whileRefreshing, [stale!], false);
  expect(splitRepositoryReadErrorGroups([stale!], afterRefresh).activeGroups).toEqual([stale!]);
});

it("blocks a second Find while Undo is active for the same owner", async () => {
  const [group] = groupRepositoryReadErrors([unreadable("sample-org/app-1")]);
  const ownerKey = repositoryReadErrorOwnerKey(group!)!;
  let calls = 0;
  const savedUndo = {
    owner: "sample-org",
    ownerRule: { previous: null, applied: "work" },
    removedRepositoryAccounts: {},
  };
  const states = new Map<string, RepositoryAccountFixState>([
    [
      ownerKey,
      {
        status: "saved",
        environmentId: office,
        environment: "Office",
        provider: GITHUB,
        host: "github.com",
        owner: "sample-org",
        names: ["sample-org/app-1"],
        sourceGroupKey: group!.key,
        sourceAccounts: group!.accounts,
        account: "work",
        undo: savedUndo,
      },
    ],
  ]);
  expect(hasActiveAccountUndo(states.get(ownerKey))).toBe(true);
  const accountFix: RepositoryAccountFix = {
    canFind: () => true,
    findAccount: async () => {
      calls++;
      return { status: "not-found" };
    },
    restoreAccountRule: async () => true,
  };
  const actions = createRepositoryAccountFixActions({
    accountFix,
    getFixState: (key) => states.get(key),
    setFixState: (key, next) => {
      if (next === null) states.delete(key);
      else states.set(key, next);
    },
  });

  await actions.runFind(group!, "Office");
  expect(calls).toBe(0);
  expect(states.get(ownerKey)).toMatchObject({ status: "saved", account: "work", undo: savedUndo });
});
