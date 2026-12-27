import type { ServerSettingsPatch } from "@deva/contracts";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import {
  fakeGitHubToken,
  makeFakeGitHub,
  type FakeGitHubRefusal,
  type FakeGitHubRepository,
} from "@deva/source-control-testing/fakeGitHub";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { HttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import { driver } from "./driver.ts";

const HOST = "github.com";
/** The active login of gh, and the one that sees the private repositories of sample-org. */
const DEFAULT = "personal";
const WORK = "work";

type GitHub = ReturnType<typeof makeFakeGitHub>;
type Repositories = Readonly<Record<string, FakeGitHubRepository>>;

const twoOwners: Repositories = {
  "sample-user/notes": { readers: [DEFAULT], pullRequests: [1], issues: [11] },
  "sample-org/app": { readers: [WORK], pullRequests: [2], issues: [12] },
  "sample-org/site": { readers: [WORK], pullRequests: [3], issues: [13] },
};

const run = <A, E, R>(
  repositories: Repositories,
  test: (input: {
    readonly github: GitHub;
    readonly instance: Effect.Success<typeof driver.make>;
    readonly settings: TestSourceControlHost.TestSourceControlHostSettings["Service"];
  }) => Effect.Effect<A, E, R>,
  options: {
    readonly environment?: Record<string, string>;
    readonly settings?: ServerSettingsPatch;
    readonly logins?: ReadonlyArray<string>;
  } = {},
) => {
  const github = makeFakeGitHub({
    logins: options.logins ?? [DEFAULT, WORK],
    active: DEFAULT,
    repositories,
  });
  const layer = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    Layer.succeed(HttpClient.HttpClient, github.httpClient),
    FeatureFlags.layerTest(),
    SourceControlRateLimit.layer,
    TestSourceControlHost.layer({ process: github.process }),
  );
  return Effect.gen(function* () {
    const settings = yield* TestSourceControlHost.TestSourceControlHostSettings;
    if (options.settings) yield* settings.update(options.settings);
    const instance = yield* driver.make;
    return yield* test({ github, instance, settings });
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(HostProcess.Environment, options.environment ?? {}),
  );
};

type Instance = Effect.Success<typeof driver.make>;

const listOf = (instance: Instance, repository: string, viewer = DEFAULT) =>
  instance.pullRequests!.listChangeRequests({
    cwd: "/repo",
    host: HOST,
    repository,
    state: "open",
    involvement: "all",
    viewer,
    limit: 20,
  });
const listInput = (repository: string) => ({
  cwd: "/repo",
  host: HOST,
  repository,
  state: "open" as const,
  involvement: "all" as const,
  viewer: DEFAULT,
  limit: 20,
});
const issueInput = (scope: string) => ({
  cwd: "/repo",
  host: HOST,
  scope,
  involvement: "all" as const,
  state: "open" as const,
  sort: "updated" as const,
  limit: 20,
});
/** One batch of a repository that stays with the default login and one that can leave it. */
const acrossOf = (instance: Instance, credentialScope: string) =>
  instance.pullRequests!.listChangeRequestsAcross!({
    cwd: "/repo",
    host: HOST,
    repositories: ["sample-user/notes", "sample-org/app"],
    state: "open",
    involvement: "all",
    viewer: DEFAULT,
    limit: 20,
    credentialScope,
  });
const numbers = (page: { readonly items: ReadonlyArray<{ readonly number: number }> }) =>
  page.items.map(({ number }) => number);
const scopeOf = (instance: Instance, repository: string) =>
  instance.pullRequests!.credentialScope!({ host: HOST, repository });
const github = (hosts: Record<string, unknown>, tokens: Record<string, string> = {}) =>
  ({ sourceControlHosts: { github: { hosts, tokens } } }) as ServerSettingsPatch;
const savedToken = (login: string) => github({}, { [HOST]: fakeGitHubToken(login) });

describe("the login that can read a repository", () => {
  it.effect("reads private repositories of two owners without any rule", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        expect(numbers(yield* listOf(instance, "sample-user/notes"))).toEqual([1]);
        const learned = yield* listOf(instance, "sample-org/app");
        expect(numbers(learned)).toEqual([2]);
        // The rows belong to the login that read them.
        expect(learned).toMatchObject({ viewer: WORK });
        // The owner is known now, so another repository of it needs no question.
        const asked = github.questions().length;
        expect(numbers(yield* listOf(instance, "sample-org/site"))).toEqual([3]);
        expect(github.questions()).toHaveLength(asked);
        expect(yield* scopeOf(instance, "sample-org/site")).toBe(
          yield* scopeOf(instance, "sample-org/app"),
        );
        expect(yield* scopeOf(instance, "sample-org/app")).not.toBe(
          yield* scopeOf(instance, "sample-user/notes"),
        );
      }),
    ),
  );

  it.effect("reads issues with the login that can see them", () =>
    run(twoOwners, ({ instance }) =>
      Effect.gen(function* () {
        const list = (scope: string) =>
          instance.issues!.listIssues({
            cwd: "/repo",
            host: HOST,
            scope,
            involvement: "all",
            state: "open",
            sort: "updated",
            limit: 20,
          });
        expect((yield* list("sample-user/notes")).items.map(({ key }) => key)).toEqual(["11"]);
        expect((yield* list("sample-org/app")).items.map(({ key }) => key)).toEqual(["12"]);
      }),
    ),
  );

  it.effect("asks one time for thirteen repositories of one owner that load together", () => {
    const names = Array.from({ length: 13 }, (_, index) => `sample-org/app-${index + 1}`);
    return run(
      Object.fromEntries(
        names.map((name, index) => [name, { readers: [WORK], pullRequests: [index + 1] }]),
      ),
      ({ github, instance }) =>
        Effect.gen(function* () {
          const pages = yield* Effect.forEach(names, (name) => listOf(instance, name), {
            concurrency: "unbounded",
          });
          expect(pages.flatMap(numbers)).toHaveLength(13);
          // The login in use and the other one, for the first repository only.
          expect(github.questions()).toHaveLength(2);
        }),
    );
  });

  it.effect("names every login it tried, and a second refresh asks nothing", () => {
    const names = Array.from({ length: 13 }, (_, index) => `sample-org/app-${index + 1}`);
    return run(
      Object.fromEntries(names.map((name) => [name, { readers: [] }])),
      ({ github, instance }) =>
        Effect.gen(function* () {
          const refresh = Effect.forEach(names, (name) => Effect.flip(listOf(instance, name)), {
            concurrency: "unbounded",
          });
          const errors = yield* refresh;
          for (const error of errors) {
            expect(error).toMatchObject({
              reason: "not-found",
              triedAccounts: [DEFAULT, WORK],
            });
          }
          expect(github.questions()).toHaveLength(26);
          const gh = github.ghRuns.length;
          expect(yield* refresh).toHaveLength(13);
          expect(github.questions()).toHaveLength(26);
          expect(github.ghRuns).toHaveLength(gh);
          // After ten minutes the answer is old, so the server asks again.
          yield* TestClock.adjust("11 minutes");
          yield* refresh;
          expect(github.questions()).toHaveLength(52);
        }),
    );
  });

  it.effect("tries a new sign-in within a minute", () =>
    run({ "sample-org/app": { readers: ["third"], pullRequests: [2] } }, ({ github, instance }) =>
      Effect.gen(function* () {
        yield* Effect.flip(listOf(instance, "sample-org/app"));
        github.state.logins = [DEFAULT, WORK, "third"];
        yield* TestClock.adjust("61 seconds");
        expect(numbers(yield* listOf(instance, "sample-org/app"))).toEqual([2]);
      }),
    ),
  );

  it.effect("prefers the login with push permission, then the order of gh", () =>
    run(
      {
        "sample-org/app": { readers: ["first", "second"], writers: ["second"], pullRequests: [1] },
        "other-org/app": { readers: ["first", "second"], writers: [], pullRequests: [2] },
      },
      ({ instance }) =>
        Effect.gen(function* () {
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: "second" });
          expect(yield* listOf(instance, "other-org/app")).toMatchObject({ viewer: "first" });
        }),
      { logins: [DEFAULT, "first", "second"] },
    ),
  );

  it.effect("keeps a second login of one owner for its repository only", () =>
    run(
      {
        "sample-org/app": { readers: [WORK], pullRequests: [1] },
        "sample-org/legacy": { readers: ["third"], pullRequests: [2] },
        "sample-org/site": { readers: [WORK], pullRequests: [3] },
      },
      ({ github, instance }) =>
        Effect.gen(function* () {
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: WORK });
          expect(yield* listOf(instance, "sample-org/legacy")).toMatchObject({ viewer: "third" });
          const asked = github.questions().length;
          expect(yield* listOf(instance, "sample-org/site")).toMatchObject({ viewer: WORK });
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: WORK });
          expect(github.questions()).toHaveLength(asked);
        }),
      { logins: [DEFAULT, WORK, "third"] },
    ),
  );

  it.effect("keeps the default login for a public repository, also when an item is missing", () =>
    run({ "sample-org/open": { readers: "public", pullRequests: [4] } }, ({ github, instance }) =>
      Effect.gen(function* () {
        expect(numbers(yield* listOf(instance, "sample-org/open"))).toEqual([4]);
        expect(github.questions()).toHaveLength(0);
        // "Not found" for something inside the repository is not about the login.
        const missing = instance.issues!.listTemplates!({
          cwd: "/repo",
          host: HOST,
          scope: "sample-org/open",
        });
        yield* Effect.exit(missing);
        expect(new Set(github.requests.map(({ login }) => login))).toEqual(new Set([DEFAULT]));
      }),
    ),
  );

  const refusal = (kind: FakeGitHubRefusal): Repositories => ({
    "sample-org/app": { readers: [WORK], refusals: { [DEFAULT]: kind }, pullRequests: [1] },
  });
  it.effect.each(["rate-limited", "unavailable", "timeout"] as const)(
    "does not ask the other logins after a refusal of kind %s",
    (kind) =>
      run(refusal(kind), ({ github, instance }) =>
        Effect.gen(function* () {
          yield* Effect.flip(listOf(instance, "sample-org/app"));
          expect(github.questions()).toHaveLength(0);
          expect(github.requests.every(({ login }) => login === DEFAULT)).toBe(true);
        }),
      ),
  );

  it.effect("treats a refusal of single sign-on as no access and names it", () =>
    run(
      {
        "sample-org/app": {
          readers: [],
          refusals: { [DEFAULT]: "single-sign-on", [WORK]: "single-sign-on" },
        },
        "other-org/app": {
          readers: [WORK],
          refusals: { [DEFAULT]: "single-sign-on" },
          pullRequests: [5],
        },
      },
      ({ instance }) =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(listOf(instance, "sample-org/app"))).toMatchObject({
            reason: "forbidden",
            signOnRequired: true,
            triedAccounts: [DEFAULT, WORK],
          });
          expect(numbers(yield* listOf(instance, "other-org/app"))).toEqual([5]);
        }),
    ),
  );
});

describe("choices of a person", () => {
  const unread = (
    settings: ServerSettingsPatch,
    environment: Record<string, string> = {},
    login = DEFAULT,
  ) =>
    run(
      twoOwners,
      ({ github, instance }) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(listOf(instance, "sample-org/app"));
          expect(error).toMatchObject({ reason: "not-found" });
          expect(error).not.toHaveProperty("triedAccounts", [DEFAULT, WORK]);
          expect(github.questions()).toHaveLength(0);
          expect(new Set(github.requests.map((request) => request.login))).toEqual(
            new Set([login]),
          );
        }),
      { settings, environment },
    );

  it.effect("keeps an owner rule that cannot read", () =>
    unread(github({ [HOST]: { enabled: true, owners: { "sample-org": DEFAULT } } })),
  );
  it.effect("keeps a repository rule that cannot read", () =>
    unread(github({ [HOST]: { enabled: true, repositories: { "sample-org/app": DEFAULT } } })),
  );
  it.effect("keeps a saved token", () =>
    unread(github({}, { [HOST]: fakeGitHubToken(DEFAULT) }), {}),
  );
  it.effect("keeps an environment token", () => unread({}, { GH_TOKEN: fakeGitHubToken(DEFAULT) }));

  it.effect("names a refused token, which no account rule can replace", () =>
    run(
      twoOwners,
      ({ instance }) =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(listOf(instance, "sample-org/app"))).toMatchObject({
            usesToken: true,
          });
          const issues = instance.issues!.listIssues(issueInput("sample-org/app"));
          expect(yield* Effect.flip(issues)).toMatchObject({ usesToken: true });
        }),
      { settings: savedToken(DEFAULT) },
    ),
  );

  it.effect("gives way to a new rule and forgets the learned login", () =>
    run(twoOwners, ({ instance, settings }) =>
      Effect.gen(function* () {
        yield* listOf(instance, "sample-org/app");
        yield* settings.update(
          github({ [HOST]: { enabled: true, owners: { "sample-org": DEFAULT } } }),
        );
        yield* Effect.flip(listOf(instance, "sample-org/app"));
      }),
    ),
  );
});

describe("the learned login", () => {
  it.effect("serves writes, and a failed write never runs again with another login", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        const create = instance.issues!.create!({
          cwd: "/repo",
          host: HOST,
          scope: "sample-org/app",
          title: "Sample",
          body: "",
          labels: [],
          assignees: [],
        });
        const writers = () =>
          github.requests
            .filter(({ what }) => what === "POST repos/sample-org/app/issues")
            .map(({ login }) => login);
        yield* Effect.flip(create);
        expect(writers()).toEqual([DEFAULT]);
        expect(github.questions()).toHaveLength(0);
        yield* listOf(instance, "sample-org/app");
        // The fake GitHub refuses this write too. It still runs one time, as the learned login.
        yield* Effect.flip(create);
        expect(writers()).toEqual([DEFAULT, WORK]);
      }),
    ),
  );

  it.effect("gives way when gh no longer holds it", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        yield* listOf(instance, "sample-org/app");
        github.state.logins = [DEFAULT];
        // The token cache of five minutes ends.
        yield* TestClock.adjust("6 minutes");
        const error = yield* Effect.flip(listOf(instance, "sample-org/app"));
        expect(error).toMatchObject({ reason: "not-found", triedAccounts: [DEFAULT] });
        expect(yield* scopeOf(instance, "sample-org/app")).toBe(
          yield* scopeOf(instance, "sample-user/notes"),
        );
      }),
    ),
  );

  it.effect("is asked for again after GitHub refuses it", () =>
    run(
      twoOwners,
      ({ github, instance }) =>
        Effect.gen(function* () {
          yield* listOf(instance, "sample-org/app");
          github.state.repositories = {
            "sample-org/app": { readers: ["third"], pullRequests: [2] },
          };
          yield* TestClock.adjust("11 minutes");
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: "third" });
        }),
      { logins: [DEFAULT, WORK, "third"] },
    ),
  );

  it.effect("starts a page of another login from the top", () =>
    run(twoOwners, ({ instance }) =>
      Effect.gen(function* () {
        const page = yield* instance.pullRequests!.listChangeRequests({
          cwd: "/repo",
          host: HOST,
          repository: "sample-org/app",
          state: "open",
          involvement: "authored",
          viewer: DEFAULT,
          limit: 20,
          cursor: { updatedBefore: "2020-01-01T00:00:00Z", delivered: 20, seenAt: [2] },
        });
        expect(page).toMatchObject({ viewer: WORK });
        expect(numbers(page)).toEqual([2]);
      }),
    ),
  );

  it.effect("reads a repository on its own when its login moved out of a batch", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        const credentialScope = yield* scopeOf(instance, "sample-org/app");
        yield* listOf(instance, "sample-org/app");
        github.requests.length = 0;
        const page = yield* acrossOf(instance, credentialScope);
        expect(numbers(page)).toEqual([1]);
        expect(page.unresolved).toEqual(["sample-org/app"]);
        expect(github.requests.every(({ login }) => login === DEFAULT)).toBe(true);
      }),
    ),
  );

  it.effect("follows a rule that a person adds between the grouping and the read", () =>
    run(twoOwners, ({ instance, settings }) =>
      Effect.gen(function* () {
        const credentialScope = yield* scopeOf(instance, "sample-org/app");
        yield* settings.update(
          github({ [HOST]: { enabled: true, owners: { "sample-org": WORK } } }),
        );
        expect((yield* acrossOf(instance, credentialScope)).unresolved).toEqual(["sample-org/app"]);
        const page = yield* instance.pullRequests!.listChangeRequests({
          ...listInput("sample-org/app"),
          credentialScope,
          cursor: { updatedBefore: "2020-01-01T00:00:00Z", delivered: 20 },
        });
        expect(page).toMatchObject({ viewer: WORK });
        expect(numbers(page)).toEqual([2]);
      }),
    ),
  );

  it.effect("does not trust the search of another login about a repository", () =>
    run(twoOwners, ({ instance, settings }) =>
      Effect.gen(function* () {
        const across = (viewer: string) =>
          Effect.flatMap(scopeOf(instance, "sample-user/notes"), (credentialScope) =>
            instance.pullRequests!.listChangeRequestsAcross!({
              cwd: "/repo",
              host: HOST,
              repositories: ["sample-user/notes"],
              state: "open",
              involvement: "all",
              viewer,
              limit: 20,
              credentialScope,
            }),
          );
        expect(numbers(yield* across(DEFAULT))).toEqual([1]);
        yield* settings.update(
          github({ [HOST]: { enabled: true, owners: { "sample-user": WORK } } }),
        );
        // An empty search of a login that cannot see the repository is not an empty repository.
        expect((yield* across(WORK)).unresolved).toEqual(["sample-user/notes"]);
      }),
    ),
  );

  it.effect("ends at once when GitHub hides the repository from it", () =>
    run(
      twoOwners,
      ({ github, instance }) =>
        Effect.gen(function* () {
          yield* listOf(instance, "sample-org/app");
          github.state.repositories = {
            "sample-org/app": { readers: ["third"], pullRequests: [2] },
          };
          yield* TestClock.adjust("1 minute");
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: "third" });
        }),
      { logins: [DEFAULT, WORK, "third"] },
    ),
  );

  it.effect("ends when a direct read of the repository is refused", () =>
    run(
      twoOwners,
      ({ github, instance }) =>
        Effect.gen(function* () {
          yield* listOf(instance, "sample-org/app");
          github.state.repositories = { "sample-org/app": { readers: ["third"] } };
          github.requests.length = 0;
          yield* Effect.exit(
            instance.sourceControl.getRepositoryCloneUrls({
              cwd: "/repo",
              repository: "sample-org/app",
            }),
          );
          expect(github.requests.at(-1)).toMatchObject({ login: "third" });
        }),
      { logins: [DEFAULT, WORK, "third"] },
    ),
  );

  it.effect("serves the artifacts of a pull request too", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        yield* listOf(instance, "sample-org/app");
        github.requests.length = 0;
        yield* Effect.exit(
          instance.pullRequests!.getChangeRequestArtifacts!({
            cwd: "/repo",
            host: HOST,
            repository: "sample-org/app",
            number: 2,
            page: 1,
            headSha: "a".repeat(40),
          }),
        );
        expect(github.requests.length).toBeGreaterThan(0);
        expect(github.requests.every(({ login }) => login === WORK)).toBe(true);
      }),
    ),
  );

  it.effect("starts the issues of a repository from the top after its login changed", () =>
    run(twoOwners, ({ instance }) =>
      Effect.gen(function* () {
        const list = (cursor: string) =>
          instance.issues!.listIssues({ ...issueInput("sample-org/app"), cursor });
        expect(yield* list(`login:${DEFAULT};next`)).toMatchObject({ restarted: true });
        expect(yield* list(`login:${WORK};next`)).not.toHaveProperty("restarted");
      }),
    ),
  );

  it.effect("does not change the login that an agent gets in a shell", () =>
    run(
      twoOwners,
      ({ instance }) =>
        Effect.gen(function* () {
          const login = Effect.map(instance.agentEnvironment!("/repo"), (environment) =>
            typeof environment === "string" || environment.GH_TOKEN === undefined
              ? environment
              : Redacted.value(environment.GH_TOKEN),
          );
          expect(yield* login).toBe(fakeGitHubToken(DEFAULT));
          expect(yield* listOf(instance, "sample-org/app")).toMatchObject({ viewer: WORK });
          expect(yield* login).toBe(fakeGitHubToken(DEFAULT));
        }),
      {
        environment: { GH_REPO: "sample-org/app" },
        settings: github({ [HOST]: { enabled: true, account: DEFAULT } }),
      },
    ),
  );
});

describe("a verdict that no login can read a repository", () => {
  it.effect("does not stand while gh withholds the token of a login", () =>
    run(twoOwners, ({ github, instance }) =>
      Effect.gen(function* () {
        github.state.unanswered = [WORK];
        const error = yield* Effect.flip(listOf(instance, "sample-org/app"));
        expect(error.triedAccounts).toBeUndefined();
        const issues = instance.issues!.listIssues(issueInput("sample-org/app"));
        const asked = github.questions().length;
        // The search stays empty, so the refusal must not turn into an empty list.
        expect(yield* Effect.flip(issues)).toMatchObject({ reason: "not-found" });
        expect(yield* Effect.flip(issues)).toMatchObject({ reason: "not-found" });
        expect(github.questions()).toHaveLength(asked);
        github.state.unanswered = [];
        yield* TestClock.adjust("61 seconds");
        expect(numbers(yield* listOf(instance, "sample-org/app"))).toEqual([2]);
      }),
    ),
  );

  it.effect("says nothing about a token that a person saves later", () =>
    run({ "sample-org/empty": { readers: ["owner"] } }, ({ github, instance, settings }) =>
      Effect.gen(function* () {
        const list = instance.issues!.listIssues(issueInput("sample-org/empty"));
        expect(yield* Effect.flip(list)).toMatchObject({ reason: "not-found" });
        // The fake GitHub knows the token now. gh still does not list its login.
        github.state.logins = [DEFAULT, WORK, "owner"];
        yield* settings.update(savedToken("owner"));
        expect((yield* list).items).toEqual([]);
      }),
    ),
  );

  it.effect("keeps the reason of single sign-on under a rule", () =>
    run(
      { "sample-org/app": { readers: [], refusals: { [WORK]: "single-sign-on" } } },
      ({ github, instance }) =>
        Effect.gen(function* () {
          expect(yield* Effect.flip(listOf(instance, "sample-org/app"))).toMatchObject({
            reason: "forbidden",
            signOnRequired: true,
          });
          const issues = instance.issues!.listIssues(issueInput("sample-org/app"));
          expect((yield* Effect.flip(issues)).unreadable).toMatchObject({ signOnRequired: true });
          expect(github.requests.every(({ login }) => login === WORK)).toBe(true);
        }),
      { settings: github({ [HOST]: { enabled: true, owners: { "sample-org": WORK } } }) },
    ),
  );
});

it.effect("keeps every token out of errors, log lines and spans", () => {
  const logged: Array<string> = [];
  const spans: Array<Tracer.Span> = [];
  const show = (value: unknown) =>
    JSON.stringify(value, (_, held: unknown) =>
      typeof held === "bigint"
        ? String(held)
        : held instanceof Map
          ? [...held]
          : held instanceof Error
            ? { ...held, message: held.message, stack: held.stack, cause: held.cause }
            : held,
    );
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  return run({ ...twoOwners, "sample-org/gone": { readers: [] } }, ({ instance }) =>
    Effect.gen(function* () {
      yield* listOf(instance, "sample-org/app");
      const failed = yield* Effect.exit(listOf(instance, "sample-org/gone"));
      expect(Exit.isFailure(failed)).toBe(true);
      const cli = yield* instance.serverCliCredentials!(HOST, "sample-org/app");
      expect(Redacted.value(cli!.env.GH_TOKEN!)).toBe(fakeGitHubToken(WORK));
      const everything = [
        Exit.isFailure(failed) ? Cause.pretty(failed.cause) : "",
        show(Exit.isFailure(failed) ? Cause.squash(failed.cause) : null),
        ...logged,
        ...spans.map((span) =>
          show({ name: span.name, attributes: span.attributes, status: span.status }),
        ),
      ].join("\n");
      expect(spans.length).toBeGreaterThan(0);
      expect(logged.join("\n")).toContain(WORK);
      expect(everything).not.toContain("secret-token");
      expect(everything).not.toContain("token-of");
    }),
  ).pipe(
    Effect.withTracer(tracer),
    Effect.provide(
      Logger.layer([
        Logger.make((options) => {
          logged.push(show({ message: options.message }));
        }),
      ]),
    ),
  );
});
