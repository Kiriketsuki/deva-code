import { VcsProcessTimeoutError } from "@deva/contracts";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import type { HttpClientRequest } from "effect/http";
import type * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";

import * as TestSourceControlHost from "./TestSourceControlHost.ts";

/** How GitHub answers a login that has no access: 404, unless the test names another refusal. */
export type FakeGitHubRefusal =
  | "not-found"
  | "single-sign-on"
  | "rate-limited"
  | "unavailable"
  | "timeout";

export interface FakeGitHubRepository {
  /** The logins that can read it. `public` stands for every login. */
  readonly readers: ReadonlyArray<string> | "public";
  /** The logins with push permission. Readers when absent. */
  readonly writers?: ReadonlyArray<string>;
  readonly pullRequests?: ReadonlyArray<number>;
  readonly issues?: ReadonlyArray<number>;
  readonly refusals?: Readonly<Record<string, FakeGitHubRefusal>>;
}

export interface FakeGitHubState {
  /** The logins gh holds, in its order. */
  logins: ReadonlyArray<string>;
  active: string;
  /** Logins whose token gh does not hand over in time. */
  unanswered?: ReadonlyArray<string>;
  repositories: Readonly<Record<string, FakeGitHubRepository>>;
}

export interface FakeGitHubRequest {
  readonly login: string;
  /** `GET repos/owner/name`, or the name of the GraphQL operation and its repository. */
  readonly what: string;
}

export const fakeGitHubToken = (login: string) => `secret-token-of-${login}`;

const encodeJson = (value: unknown) => JSON.stringify(value);

const PAGE_END = { hasNextPage: false, endCursor: null };
const NO_NODES = { nodes: [] };

const row = (repository: string, number: number, login: string) => ({
  title: `${repository} ${number}`,
  number,
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: `2026-07-02T00:00:${String(number % 60).padStart(2, "0")}Z`,
  author: { __typename: "User", login, name: null, avatarUrl: "https://avatars.example/1" },
  labels: NO_NODES,
});

const pullRequestRow = (repository: string, number: number, login: string) => ({
  ...row(repository, number, login),
  __typename: "PullRequest",
  id: `PR_${repository}_${number}`,
  url: `https://github.com/${repository}/pull/${number}`,
  headRefName: `feature/${number}`,
  baseRefName: "main",
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  mergeStateStatus: "CLEAN",
  reviewDecision: null,
  latestReviews: NO_NODES,
  additions: 1,
  deletions: 1,
  mergedAt: null,
  repository: { nameWithOwner: repository },
  reviewRequests: NO_NODES,
  commits: NO_NODES,
});

const issueRow = (repository: string, number: number, login: string) => ({
  ...row(repository, number, login),
  __typename: "Issue",
  url: `https://github.com/${repository}/issues/${number}`,
  state: "OPEN",
  stateReason: null,
  closedAt: null,
  status: null,
  assignees: NO_NODES,
  comments: { totalCount: 0 },
});

/**
 * A GitHub with private repositories, and the gh that holds a few logins for it. Both stand at the
 * process and HTTP borders, so a test runs the real driver between them.
 */
export function makeFakeGitHub(initial: FakeGitHubState) {
  const state: FakeGitHubState = { ...initial };
  const requests: Array<FakeGitHubRequest> = [];
  const ghRuns: Array<string> = [];

  const run: SourceControlHost.SourceControlHost["Service"]["process"]["run"] = (input) => {
    const user = input.args[input.args.indexOf("--user") + 1];
    if (input.args.includes("--user") && user && state.unanswered?.includes(user)) {
      return new VcsProcessTimeoutError({
        operation: input.operation,
        command: "gh",
        cwd: "/",
        timeoutMs: 10_000,
      });
    }
    return Effect.sync(() => {
      const args = input.args.join(" ");
      ghRuns.push(args);
      if (args.startsWith("config get user")) {
        return TestSourceControlHost.processOutput(`${state.active}\n`);
      }
      if (args.startsWith("auth status")) {
        const accounts = state.logins.map((login) => ({
          state: "success",
          active: login === state.active,
          host: "github.com",
          login,
          tokenSource: "keyring",
        }));
        return TestSourceControlHost.processOutput(
          encodeJson({ hosts: { "github.com": accounts } }),
        );
      }
      if (args.startsWith("auth token")) {
        const at = input.args.indexOf("--user");
        const login = at === -1 ? state.active : input.args[at + 1]!;
        return TestSourceControlHost.processOutput(
          state.logins.includes(login) ? `${fakeGitHubToken(login)}\n` : "",
        );
      }
      return TestSourceControlHost.processOutput("");
    });
  };

  const find = (name: string) =>
    Object.entries(state.repositories).find(
      ([repository]) => repository.toLowerCase() === name.toLowerCase(),
    );
  const canRead = (name: string, login: string) => {
    const readers = find(name)?.[1].readers;
    return readers === "public" || readers?.includes(login) === true;
  };

  const answer = Effect.fn("FakeGitHub.answer")(function (
    request: HttpClientRequest.HttpClientRequest,
    url: URL,
  ): Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError> {
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(encodeJson(body), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        ),
      );
    const authorization = request.headers["authorization"] ?? "";
    const login = state.logins.find((held) => authorization === `Bearer ${fakeGitHubToken(held)}`);
    if (login === undefined) return json({ message: "Bad credentials" }, 401);

    const refused = (repository: string) => {
      switch (find(repository)?.[1].refusals?.[login] ?? "not-found") {
        case "not-found":
          return undefined;
        case "single-sign-on":
          return json({ message: "Resource protected by organization SAML enforcement." }, 403, {
            "x-github-sso": "required; url=https://github.com/orgs/sample-org/sso",
          });
        case "rate-limited":
          return json({ message: "API rate limit exceeded" }, 429, { "retry-after": "60" });
        case "unavailable":
          return json({ message: "Service unavailable" }, 503);
        case "timeout":
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, description: "timed out" }),
            }),
          );
      }
    };

    if (url.pathname !== "/graphql") {
      const path = url.pathname.slice(1);
      requests.push({ login, what: `${request.method} ${path}` });
      if (path === "user") return json({ id: state.logins.indexOf(login) + 1, login });
      const repository = /^repos\/([^/]+\/[^/]+)/.exec(path)?.[1] ?? "";
      if (!canRead(repository, login)) {
        return refused(repository) ?? json({ message: "Not Found" }, 404);
      }
      const held = find(repository)![1];
      const push = held.writers?.includes(login) ?? held.readers !== "public";
      if (path === `repos/${repository}` && request.method === "GET") {
        return json({ full_name: repository, permissions: { pull: true, push } });
      }
      return json({ message: "Not Found" }, 404);
    }

    const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
    const { query, variables } = JSON.parse(new TextDecoder().decode(body)) as {
      query: string;
      variables: Record<string, string>;
    };
    const operation = /^(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "unnamed";
    const { q } = variables;
    const named = `${variables.owner}/${variables.name}`;
    requests.push({
      login,
      what:
        q === undefined
          ? `${operation} ${variables.owner === undefined ? "" : named}`.trim()
          : `${operation} ${[...q.matchAll(/repo:(\S+)/g)].map((match) => match[1]).join(",")}`,
    });
    if (q !== undefined) {
      const wanted = [...q.matchAll(/repo:(\S+)/g)].map((match) => match[1]!);
      const nodes = wanted
        .filter((repository) => canRead(repository, login))
        .flatMap((repository): ReadonlyArray<unknown> => {
          const [name, held] = find(repository)!;
          return operation.startsWith("Issue")
            ? (held.issues ?? []).map((number) => issueRow(name, number, login))
            : (held.pullRequests ?? []).map((number) => pullRequestRow(name, number, login));
        });
      return json({ data: { search: { pageInfo: PAGE_END, nodes } } });
    }
    if (operation === "IssueViewer") return json({ data: { viewer: { login } } });
    if (variables.owner !== undefined && !canRead(named, login)) {
      return (
        refused(named) ??
        json({
          data: { repository: null },
          errors: [
            {
              type: "NOT_FOUND",
              path: ["repository"],
              message: `Could not resolve to a Repository with the name '${named}'.`,
            },
          ],
        })
      );
    }
    if (operation === "PullRequestList") {
      const nodes = (find(named)?.[1].pullRequests ?? []).map((number) =>
        pullRequestRow(named, number, login),
      );
      return json({ data: { repository: { pullRequests: { pageInfo: PAGE_END, nodes } } } });
    }
    return json({ data: {}, errors: [{ message: `No answer for ${operation}.` }] });
  });

  return {
    state,
    requests,
    ghRuns,
    process: { run },
    httpClient: HttpClient.make((request, url) => answer(request, url)),
    /** Requests that ask whether a login can read a repository. */
    questions: () => requests.filter(({ what }) => /^GET repos\/[^/]+\/[^/]+$/.test(what)),
  };
}
