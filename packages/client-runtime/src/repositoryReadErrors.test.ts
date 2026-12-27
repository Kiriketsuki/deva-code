import { EnvironmentId, ProjectId, SourceControlProviderKind } from "@deva/contracts";
import { expect, it } from "vite-plus/test";

import {
  groupRepositoryReadErrors,
  repositoryReadErrorReason,
  repositoryReadErrorTitle,
  tokenStep,
  withoutRestarted,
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
  triedAccounts: ["personal", "work"],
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
    "github.com shows them to none of the accounts there: personal, work.",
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
      triedAccounts: undefined,
    }),
  ]);
  expect(group).toMatchObject({ choosesAccount: false, usesToken: true, reason: "no-access" });
  expect(tokenStep("Office")).toContain("A token on Office answers before any account.");
});

it("drops the earlier rows of a repository that started again", () => {
  const rows = ["sample-org/app", "sample-user/notes"];
  const keyOf = (repository: string) => `github.com ${repository}`;
  expect(withoutRestarted(rows, undefined, keyOf)).toBe(rows);
  expect(withoutRestarted(rows, ["github.com sample-org/app"], keyOf)).toEqual([
    "sample-user/notes",
  ]);
});
