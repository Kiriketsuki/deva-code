import type * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as TestSourceControlHost from "./TestSourceControlHost.ts";

export interface FakeGitHubRepository {
  /** The logins that can read it. */
  readonly readers: ReadonlyArray<string>;
  /** The logins that also have push access to it. */
  readonly writers?: ReadonlyArray<string>;
  /** Each issue number with the login that it is assigned to. */
  readonly issues?: Readonly<Record<number, string>>;
  /** How GitHub refuses a login without access. It answers "not found" when absent. */
  readonly refusal?: "forbidden" | "single-sign-on";
}

interface FakeGitHubRequest {
  readonly login: string;
  /** `GET repos/owner/name`, or the GraphQL operation with the repository that it names. */
  readonly what: string;
}

const fakeGitHubToken = (login: string) => `secret-token-of-${login}`;

const PAGE_END = { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null };
const NO_NODES = { totalCount: 0, pageInfo: PAGE_END, nodes: [] };

const issueRow = (repository: string, number: number, assignee: string) => ({
  __typename: "Issue",
  id: `I_${repository}_${number}`,
  number,
  title: `${repository} ${number}`,
  url: `https://github.com/${repository}/issues/${number}`,
  author: null,
  state: "OPEN",
  stateReason: null,
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-02T00:00:00Z",
  closedAt: null,
  status: null,
  comments: NO_NODES,
  labels: NO_NODES,
  assignees: { pageInfo: PAGE_END, nodes: [{ login: assignee, name: null, avatarUrl: "" }] },
});

const issueDetail = (repository: string, number: number, assignee: string) => ({
  ...issueRow(repository, number, assignee),
  body: "",
  viewerCanSetStatus: true,
  viewerCanUpdate: true,
  viewerCanClose: true,
  viewerCanReopen: true,
  reactionGroups: [],
  closedByPullRequestsReferences: NO_NODES,
  timelineItems: NO_NODES,
});

/**
 * A GitHub with private repositories, and the gh that holds a few logins for it. Both stand at the
 * process and HTTP borders, so a test runs the real driver between them.
 */
export function makeFakeGitHub(input: {
  readonly logins: ReadonlyArray<string>;
  readonly active: string;
  readonly repositories: Readonly<Record<string, FakeGitHubRepository>>;
}) {
  const requests: Array<FakeGitHubRequest> = [];

  const run: SourceControlHost.SourceControlHost["Service"]["process"]["run"] = ({ args }) =>
    Effect.sync(() => {
      if (args[0] === "config") {
        const value = args[2] === "user" ? input.active : "";
        return TestSourceControlHost.processOutput(`${value}\n`);
      }
      const at = args.indexOf("--user");
      const login = at === -1 ? input.active : (args[at + 1] ?? "");
      return TestSourceControlHost.processOutput(
        input.logins.includes(login) ? `${fakeGitHubToken(login)}\n` : "",
      );
    });

  const httpClient = HttpClient.make((request, url) => {
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(body), {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        ),
      );
    const authorization = request.headers["authorization"];
    const login = input.logins.find((held) => authorization === `Bearer ${fakeGitHubToken(held)}`);
    if (login === undefined) return json({ message: "Bad credentials" }, 401);
    const canRead = (name: string) => input.repositories[name]?.readers.includes(login) === true;

    if (url.pathname !== "/graphql") {
      const path = url.pathname.slice(1);
      requests.push({ login, what: `${request.method} ${path}` });
      const name = /^repos\/([^/]+\/[^/]+)/.exec(path)?.[1] ?? "";
      if (canRead(name)) {
        const push = input.repositories[name]?.writers?.includes(login);
        return json(
          push === undefined ? {} : { permissions: { push } },
          request.method === "POST" ? 201 : 200,
        );
      }
      switch (input.repositories[name]?.refusal) {
        case "forbidden":
          return json({ message: "Resource not accessible by personal access token" }, 403);
        case "single-sign-on":
          return json({ message: "Resource protected by organization SAML enforcement." }, 403, {
            "x-github-sso": "required; url=https://github.com/orgs/sample-org/sso",
          });
        case undefined:
          return json({ message: "Not Found" }, 404);
      }
    }

    const body = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
    const { query, variables } = JSON.parse(new TextDecoder().decode(body)) as {
      query: string;
      variables: { q?: string; owner?: string; name?: string; number?: number };
    };
    const operation = /^(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "unnamed";
    const name =
      variables.q === undefined
        ? `${variables.owner}/${variables.name}`
        : (/repo:(\S+)/.exec(variables.q)?.[1] ?? "");
    requests.push({
      login,
      what: operation === "IssueViewer" ? operation : `${operation} ${name}`,
    });
    if (operation === "IssueViewer") return json({ data: { viewer: { login } } });

    const issues = canRead(name) ? Object.entries(input.repositories[name]?.issues ?? {}) : [];
    if (variables.q !== undefined) {
      const assignee = /assignee:(\S+)/.exec(variables.q)?.[1];
      const nodes = issues
        .filter(([, assigned]) => assignee === undefined || assigned === assignee)
        .map(([number, assigned]) => issueRow(name, Number(number), assigned));
      return json({ data: { search: { pageInfo: PAGE_END, nodes } } });
    }
    const found = issues.find(([number]) => Number(number) === variables.number);
    if (found === undefined) {
      return json({
        data: { viewer: { login }, repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve." }],
      });
    }
    return json({
      data: {
        viewer: { login },
        repository: {
          viewerPermission: "WRITE",
          planningStatuses: null,
          issue: issueDetail(name, Number(found[0]), found[1]),
        },
      },
    });
  });

  return { requests, process: { run }, httpClient };
}
