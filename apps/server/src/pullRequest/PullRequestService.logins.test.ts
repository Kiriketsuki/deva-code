import {
  ProjectId,
  SourceControlProviderKind,
  type OrchestrationProjectShell,
} from "@deva/contracts";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as GitHubDriver from "@deva/source-control-github/server/driver";
import { makeFakeGitHub, type FakeGitHubRepository } from "@deva/source-control-testing/fakeGitHub";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";

import { makePullRequestServiceHarness } from "../../testkit/PullRequestServiceHarness.ts";

const project = (repository: string): OrchestrationProjectShell => ({
  id: ProjectId.make(repository.replace("/", "-")),
  title: repository.split("/")[1]!,
  workspaceRoot: `/${repository}`,
  repositoryIdentity: {
    canonicalKey: `github.com/${repository}`,
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: `https://github.com/${repository}.git`,
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: repository,
  },
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
});

/** The real service over the real GitHub driver, with a fake gh and a fake GitHub behind it. */
const withService = <A, E, R>(
  repositories: Readonly<Record<string, FakeGitHubRepository>>,
  test: (
    service: Effect.Success<ReturnType<typeof makePullRequestServiceHarness>>["service"],
    github: ReturnType<typeof makeFakeGitHub>,
  ) => Effect.Effect<A, E, R>,
) => {
  const github = makeFakeGitHub({ logins: ["personal", "work"], active: "personal", repositories });
  return Effect.gen(function* () {
    const instance = yield* GitHubDriver.driver.make;
    const { service } = yield* makePullRequestServiceHarness({
      projects: Object.keys(repositories).map(project),
      providers: [instance.pullRequests!],
    });
    return yield* test(service, github);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        Layer.succeed(HttpClient.HttpClient, github.httpClient),
        FeatureFlags.layerTest(),
        SourceControlRateLimit.layer,
        TestSourceControlHost.layer({ process: github.process }),
      ),
    ),
    Effect.provideService(HostProcess.Environment, {}),
  );
};

it.effect(
  "lists the pull requests of two private owners without a rule and without a warning",
  () =>
    withService(
      {
        "sample-user/notes": { readers: ["personal"], pullRequests: [1] },
        "sample-org/app": { readers: ["work"], pullRequests: [2] },
        "sample-org/site": { readers: ["work"], pullRequests: [3] },
      },
      (service, github) =>
        Effect.gen(function* () {
          const rows = (result: Effect.Success<ReturnType<typeof service.list>>) =>
            result.entries
              .map((entry) => `${entry.repository}#${entry.number} ${entry.viewer}`)
              .toSorted();
          const wanted = [
            "sample-org/app#2 work",
            "sample-org/site#3 work",
            "sample-user/notes#1 personal",
          ];
          const first = yield* service.list({ state: "open" });
          expect(first.errors).toEqual([]);
          expect(rows(first)).toEqual(wanted);

          github.requests.length = 0;
          const second = yield* service.list({ state: "open" });
          expect(second.errors).toEqual([]);
          expect(rows(second)).toEqual(wanted);
          expect(github.questions()).toEqual([]);
          // Nothing asks for a repository with the login that cannot see it.
          expect(
            github.requests.filter(
              ({ login, what }) => login === "personal" && what.includes("sample-org"),
            ),
          ).toEqual([]);
        }),
    ),
);

it.effect(
  "reports host, repository, reason and tried logins for each unreadable repository",
  () => {
    const names = Array.from({ length: 13 }, (_, index) => `sample-org/app-${index + 1}`);
    return withService(
      {
        "sample-user/notes": { readers: ["personal"], pullRequests: [1] },
        ...Object.fromEntries(names.map((name) => [name, { readers: [] }])),
      },
      (service) =>
        Effect.gen(function* () {
          const result = yield* service.list({ state: "open" });
          expect(result.entries).toHaveLength(1);
          expect(result.errors).toHaveLength(13);
          expect(new Set(result.errors.map(({ repository }) => repository))).toEqual(
            new Set(names),
          );
          for (const error of result.errors) {
            expect(error).toMatchObject({
              provider: "github",
              host: "github.com",
              reason: "not-found",
              triedAccounts: ["personal", "work"],
            });
            expect(error.message).toContain("could not be read");
            expect(JSON.stringify(error)).not.toContain("secret-token");
          }
        }),
    );
  },
);

it.effect("starts a repository from the top when its cursor belongs to another login", () =>
  withService(
    {
      "sample-org/app": { readers: ["work"], pullRequests: [2] },
      "sample-user/notes": { readers: ["personal"], pullRequests: [1] },
    },
    (service) =>
      Effect.gen(function* () {
        yield* service.list({ state: "open" });
        const next = yield* service.list({
          state: "open",
          cursors: { "github.com sample-org/app": `2026-07-02T00:00:02Z|1|2|@personal` },
        });
        // A cursor of its own login hides row 2, because the reader has it.
        expect(next.entries.map(({ number }) => number)).toEqual([2]);
        expect(next.restarted).toEqual(["github.com sample-org/app"]);
        const own = yield* service.list({
          state: "open",
          cursors: { "github.com sample-org/app": `2026-07-02T00:00:02Z|1|2|@work` },
        });
        expect(own.entries).toEqual([]);
        expect(own.restarted).toBeUndefined();
      }),
  ),
);

it.effect("asks no other login for a comment, also not in the permission check before it", () =>
  withService({ "sample-org/app": { readers: ["work"], pullRequests: [2] } }, (service, github) =>
    Effect.gen(function* () {
      const comment = service.comment({
        projectId: ProjectId.make("sample-org-app"),
        repository: "sample-org/app",
        number: 2,
        body: "Looks good.",
      });
      yield* Effect.flip(comment);
      expect(github.questions()).toEqual([]);
      expect(github.requests.every(({ login }) => login === "personal")).toBe(true);
      // A read finds the login. The next comment uses it from the first request.
      const { accounts } = yield* service.list({ state: "open" });
      expect(accounts).toEqual({ "github.com sample-org/app": "work" });
      github.requests.length = 0;
      yield* Effect.exit(comment);
      expect(github.requests.length).toBeGreaterThan(0);
      expect(github.requests.every(({ login }) => login === "work")).toBe(true);
    }),
  ),
);
