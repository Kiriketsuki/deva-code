import {
  SourceControlCliCredentialError,
  type SourceControlDriverInstance,
} from "@deva/source-control-core/server/driver";
import { fakeSourceControlDriverInstance } from "@deva/source-control-testing/fakeSourceControlDriver";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { ChildProcessSpawner } from "effect/process";

import * as ProcessRunner from "../processRunner.ts";
import * as Drivers from "../sourceControl/builtInDrivers.ts";
import * as Forge from "./GovernanceForgeGateway.ts";
import { formatForgeFailure } from "./mergeBlockCauses.ts";

const prUrl = "https://github.com/Acme/Web/pull/12";
const pull = JSON.stringify({
  node_id: "node",
  title: "Change",
  body: null,
  state: "open",
  merged: false,
  draft: false,
  mergeable_state: "clean",
  additions: 1,
  deletions: 0,
  base: { ref: "main", sha: "base", repo: { default_branch: "main" } },
  head: { ref: "feature", sha: "head" },
});
const reviews = JSON.stringify({
  data: {
    repository: {
      pullRequest: {
        reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
      },
    },
  },
});
const output = (stdout: string, stderr = "", code = 0): ProcessRunner.ProcessRunOutput => ({
  stdout,
  stderr,
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

function gateway(
  run: ProcessRunner.ProcessRunner["Service"]["run"],
  serverCliCredentials?: SourceControlDriverInstance["serverCliCredentials"],
) {
  const layer = Forge.layerGitHubCli.pipe(
    Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, { run })),
  );
  if (!serverCliCredentials) return layer;
  return layer.pipe(
    Layer.provide(
      Layer.succeed(
        Drivers.SourceControlDrivers,
        Drivers.fromInstances([
          { ...fakeSourceControlDriverInstance("github"), serverCliCredentials },
        ]),
      ),
    ),
  );
}

it.effect("scopes every GitHub API call to the repository, including both GraphQL requests", () => {
  const replies = [
    pull,
    reviews,
    "",
    "",
    "",
    "{}",
    "contents",
    "",
    '{"merged":true,"sha":"merge"}',
    '{"data":{"revertPullRequest":{"revertPullRequest":{"url":"reverted"}}}}',
  ];
  const calls: ProcessRunner.ProcessRunInput[] = [];
  const layer = gateway(
    (input) => {
      calls.push(input);
      return Effect.succeed(output(replies.shift() ?? ""));
    },
    (host, repo) => {
      expect(host).toBe("github.com");
      return Effect.succeed({ env: { GH_TOKEN: Redacted.make("secret-" + repo) } });
    },
  );
  return Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const pr = yield* forge.readPullRequest(prUrl);
    yield* forge.listChangedFiles(pr);
    yield* forge.listChecks(pr);
    yield* forge.readBranchProtection("other/api", "main");
    yield* forge.readFileAt(pr.repository, "file", "head");
    yield* forge.readTestMetrics("other/api", "head", []);
    yield* forge.merge(pr, "head");
    yield* forge.revert(prUrl);
    expect(calls).toHaveLength(10);
    for (const [index, call] of calls.entries()) {
      expect(call.command).toBe("gh");
      expect(call.args).toContain("github.com");
      expect(call.env).toMatchObject({
        GH_TOKEN: index === 5 || index === 7 ? "secret-other/api" : "secret-acme/web",
        GH_DEBUG: "",
        GH_PROMPT_DISABLED: "1",
      });
    }
  }).pipe(Effect.provide(layer));
});

it.effect(
  "preserves CLI authentication and distinct 404 outcomes when credentials are unavailable",
  () =>
    Effect.gen(function* () {
      for (const resolve of [undefined, () => Effect.succeed(null)]) {
        const layer = gateway(({ env }) => {
          expect(env).toMatchObject({ GH_DEBUG: "", GH_PROMPT_DISABLED: "1" });
          expect(env).not.toHaveProperty("GH_TOKEN");
          return Effect.succeed(output("", "gh: Not Found (HTTP 404)", 1));
        }, resolve);
        yield* Effect.gen(function* () {
          const forge = yield* Forge.GovernanceForgeGateway;
          expect(yield* forge.readFileAt("acme/web", "file", "sha")).toBeNull();
          expect((yield* forge.readBranchProtection("acme/web", "main")).status).toBe("unknown");
        }).pipe(Effect.provide(layer));
      }
    }),
);

it.effect("does not run gh under a different account after a settings error", () =>
  Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const error = yield* Effect.flip(forge.readPullRequest(prUrl));
    expect(error.detail).toContain("disabled");
  }).pipe(
    Effect.provide(
      gateway(
        () => Effect.die("unexpected gh"),
        () => Effect.fail(new SourceControlCliCredentialError({ detail: "Host disabled." })),
      ),
    ),
  ),
);

const literal = "opaque-credential";
const sensitive = [
  literal,
  "ghp_private",
  "gho_private",
  "ghu_private",
  "ghs_private",
  "ghr_private",
  "github_pat_private",
  "Authorization: Bearer private-header",
  "Bearer private-bearer",
  "Authorization: token private-token",
  "https://user:private-password@host/path?access_token=private-query",
  "/path?token=private-key",
].join(" ");
const resolve = () =>
  Effect.succeed({
    env: { GH_TOKEN: Redacted.make(literal) },
    account: "work",
    source: "gh" as const,
    accessHint: "Check the gh account work for github.com in Settings.",
  });

it.effect(
  "keeps the HTTP status, GitHub message and account hint without exposing credentials",
  () =>
    Effect.gen(function* () {
      const forge = yield* Forge.GovernanceForgeGateway;
      const error = yield* Effect.flip(forge.readPullRequest(prUrl));
      expect(error.detail).toContain("HTTP 403 Resource not accessible by integration");
      expect(error.detail).toContain("Check the gh account work for github.com in Settings.");
      expect(error.detail?.length).toBeLessThanOrEqual(500);
      expect(error.message).toContain(error.detail);
      expect(error.message).not.toMatch(/private|opaque|user:|[\r\n]/);
      expect(error.cause).toBeUndefined();
    }).pipe(
      Effect.provide(
        gateway(
          () =>
            Effect.succeed(
              output(
                JSON.stringify({
                  message:
                    "Resource not accessible by integration\n" + sensitive + " " + "x".repeat(600),
                }),
                "gh: Forbidden (HTTP 403) " + sensitive,
                1,
              ),
            ),
          resolve,
        ),
      ),
    ),
);

it.effect("preserves scope diagnostics while redacting credential values", () => {
  const message = "Your token has not been granted the required scopes";
  const secrets = [
    "Authorization: token supersecret",
    "Bearer supersecret",
    "token=supersecret",
    "token: supersecret",
    "ghp_supersecret",
    "github_pat_supersecret",
    literal,
  ];
  const stderr = [message, ...secrets].join(" ");
  return Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const error = yield* Effect.flip(forge.readPullRequest(prUrl));
    expect(error.detail).toBe([message, ...secrets.map(() => "[redacted]")].join(" "));
  }).pipe(Effect.provide(gateway(() => Effect.succeed(output("", stderr, 1)), resolve)));
});

it.effect(
  "uses the first non-empty stderr line and adds owner guidance only for auth failures",
  () => {
    const login = "To get started with GitHub CLI, please run: gh auth login";
    const network = "error connecting to api.github.com";
    const replies = [
      output("", `\n  \n${login}\nmore help`, 4),
      output("", `\r\n${network}\r\nmore help`, 1),
      output("", " \n", 1),
    ];
    return Effect.gen(function* () {
      const forge = yield* Forge.GovernanceForgeGateway;
      const auth = yield* Effect.flip(forge.readPullRequest(prUrl));
      expect(auth.detail).toContain(
        `${login} Check the GitHub account override for acme in Settings`,
      );
      expect((yield* Effect.flip(forge.readPullRequest(prUrl))).detail).toBe(network);
      expect((yield* Effect.flip(forge.readPullRequest(prUrl))).detail).toBe(
        "gh exited with code 1.",
      );
    }).pipe(
      Effect.provide(
        gateway(
          () => Effect.succeed(replies.shift() ?? output("")),
          () => Effect.succeed(null),
        ),
      ),
    );
  },
);

it.effect.each([
  {
    source: "settings" as const,
    accessHint: "Replace the token saved in Settings for github.com.",
  },
  { source: "env" as const, accessHint: "Change the server's environment token for github.com." },
])("keeps the driver's host-specific $source hint on HTTP 401", ({ source, accessHint }) =>
  Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const error = yield* Effect.flip(forge.readPullRequest(prUrl));
    expect(error.detail).toBe(`HTTP 401 Bad credentials ${accessHint}`);
  }).pipe(
    Effect.provide(
      gateway(
        () => Effect.succeed(output("", "warning\nHTTP 401: Bad credentials", 1)),
        () => Effect.succeed({ env: { GH_TOKEN: Redacted.make(literal) }, source, accessHint }),
      ),
    ),
  ),
);

it.effect("reports merge conflicts and successful requests that did not merge", () => {
  const replies = [
    output(pull),
    output(reviews),
    output("", "gh: Base branch was modified (HTTP 409)", 1),
    output(
      JSON.stringify({
        merged: false,
        message: "Pull Request is not mergeable " + sensitive,
      }),
    ),
  ];
  return Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const pr = yield* forge.readPullRequest(prUrl);
    const conflict = yield* Effect.flip(forge.merge(pr, "head"));
    expect(conflict.detail).toContain("HTTP 409 Base branch was modified");
    const refused = yield* Effect.flip(forge.merge(pr, "head"));
    expect(refused.detail).toContain("Pull Request is not mergeable");
    expect(refused.detail).not.toMatch(/private|opaque/);
    expect(refused.cause).toBeUndefined();
  }).pipe(Effect.provide(gateway(() => Effect.succeed(replies.shift() ?? output("")), resolve)));
});

it.effect("discards process causes, invalid responses and invalid PR URLs", () => {
  const invocation = { command: "gh", argumentCount: 2 };
  const replies = [
    Effect.fail(
      new ProcessRunner.ProcessSpawnError({ ...invocation, cause: new Error(sensitive) }),
    ),
    Effect.fail(new ProcessRunner.ProcessTimeoutError({ ...invocation, timeoutMs: 60000 })),
    Effect.succeed({ ...output("", "HTTP 404", 1), timedOut: true }),
    Effect.succeed(output(sensitive)),
  ];
  return Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const errors = [
      yield* Effect.flip(forge.readPullRequest(prUrl)),
      yield* Effect.flip(forge.readPullRequest(prUrl)),
      yield* Effect.flip(forge.readFileAt("acme/web", "file", "sha")),
      yield* Effect.flip(forge.readPullRequest(prUrl)),
      yield* Effect.flip(forge.revert(sensitive)),
    ];
    expect(errors.map((e) => e.detail)).toEqual(
      ["start", "timed out", "timed out", "JSON", "github.com"].map((s) =>
        expect.stringContaining(s),
      ),
    );
    for (const error of errors) {
      expect(error.message).not.toMatch(/opaque|private/);
      expect(error.cause).toBeUndefined();
    }
  }).pipe(Effect.provide(gateway(() => replies.shift() ?? Effect.die("unexpected gh"), resolve)));
});

// Issue 146. GitHub's answers below were read on 2026-12-22 from a private repository on GitHub Free.
const planText = "Upgrade to GitHub Pro or make this repository public to enable this feature.";
const ghFailure = (message: string, status: number) =>
  output(
    JSON.stringify({
      message,
      documentation_url: "https://docs.github.com/rest",
      status: `${status}`,
    }),
    `gh: ${message} (HTTP ${status})`,
    1,
  );

it("recognizes the plan limit only by its status and GitHub's exact message", () => {
  expect(Forge.isPlanLimitResponse("403", planText)).toBe(true);
  expect(Forge.isPlanLimitResponse("403", planText.replace("GitHub Pro", "GitHub Team"))).toBe(
    true,
  );
  expect(Forge.isPlanLimitResponse("404", planText)).toBe(false);
  expect(Forge.isPlanLimitResponse(undefined, planText)).toBe(false);
  expect(Forge.isPlanLimitResponse("403", "Resource not accessible by integration")).toBe(false);
  expect(Forge.isPlanLimitResponse("403", `${planText} Or ask an admin.`)).toBe(false);
  expect(Forge.isPlanLimitResponse("403", `Note: ${planText}`)).toBe(false);
  expect(Forge.isPlanLimitResponse("403", "Upgrade to GitHub Pro to enable this feature.")).toBe(
    false,
  );
  expect(
    Forge.isPlanLimitResponse("403", planText.replace("Pro", "Pro for advanced security")),
  ).toBe(false);
  expect(Forge.isPlanLimitResponse("403", planText.replace("Pro", ""))).toBe(false);
  expect(Forge.isPlanLimitResponse("403", undefined)).toBe(false);
});

it("classifies each protection failure GitHub gives", () => {
  const classify = (reply: ProcessRunner.ProcessRunOutput) =>
    Forge.classifyProtectionFailure(reply.stdout, reply.stderr)?.status ?? null;
  expect(classify(ghFailure(planText, 403))).toBe("plan_unavailable");
  // A plan verdict needs GitHub's JSON body. The stderr text alone stays an error.
  expect(classify(output("", `gh: ${planText} (HTTP 403)`, 1))).toBeNull();
  expect(classify(ghFailure("Resource not accessible by integration", 403))).toBeNull();
  expect(classify(ghFailure("Must have admin rights to Repository.", 403))).toBeNull();
  expect(classify(ghFailure(planText, 404))).toBe("unknown");
  expect(classify(ghFailure("Not Found", 404))).toBe("unknown");
  expect(classify(ghFailure("Branch not protected", 404))).toBe("unprotected");
  expect(classify(ghFailure("Server Error", 502))).toBeNull();
});

it("gives no authority verdict on mixed or extra evidence", () => {
  const classify = (stdout: string, stderr: string) =>
    Forge.classifyProtectionFailure(stdout, stderr)?.status ?? null;
  const body = (fields: Record<string, unknown>) => JSON.stringify(fields);
  // (a) The body says 502 and the stderr says 403 for another cause.
  expect(
    classify(
      body({ message: planText, status: "502" }),
      "gh: Resource not accessible by integration (HTTP 403)",
    ),
  ).toBeNull();
  // (b) The plan text appears only in errors[0].
  expect(
    classify(
      body({ message: "Forbidden", errors: [{ message: planText }], status: "403" }),
      "gh: Forbidden (HTTP 403)",
    ),
  ).toBeNull();
  expect(classify(body({ errors: [{ message: planText }], status: "403" }), "")).toBeNull();
  // (c) The stderr alone, with a second status.
  expect(classify("", `gh: ${planText} (HTTP 403) (HTTP 502)`)).toBeNull();
  // (d) "Branch not protected" only in errors[0] of a 403 permission body.
  expect(
    classify(
      body({
        message: "Resource not accessible by integration",
        errors: [{ message: "Branch not protected" }],
        status: "403",
      }),
      "gh: Resource not accessible by integration (HTTP 403)",
    ),
  ).toBeNull();
  // A stderr line that differs from the body, or extra text, also fails.
  expect(
    classify(body({ message: planText, status: "403" }), "gh: Forbidden (HTTP 403)"),
  ).toBeNull();
  expect(
    classify(body({ message: planText, status: "403" }), `gh: ${planText} (HTTP 403)\nwarning`),
  ).toBeNull();
  expect(
    classify(
      body({ message: "Branch not protected", status: "403" }),
      "gh: Branch not protected (HTTP 403)",
    ),
  ).toBeNull();
  // A body with an errors field or any other extra key fails, even when the message matches.
  const detail = [{ message: "Resource not accessible by integration" }];
  expect(
    classify(
      body({ message: planText, status: "403", errors: detail }),
      `gh: ${planText} (HTTP 403)`,
    ),
  ).toBeNull();
  expect(
    classify(body({ message: planText, status: "403", errors: [] }), `gh: ${planText} (HTTP 403)`),
  ).toBeNull();
  expect(
    classify(body({ message: planText, status: "403", scope: "x" }), `gh: ${planText} (HTTP 403)`),
  ).toBeNull();
  expect(
    classify(
      body({ message: "Branch not protected", status: "404", errors: detail }),
      "gh: Branch not protected (HTTP 404)",
    ),
  ).toBe("unknown");
  // Only the two exact plan strings match. A longer or blank plan name fails.
  for (const message of [
    "Upgrade to GitHub Pro for advanced security or make this repository public to enable this feature.",
    "Upgrade to GitHub  or make this repository public to enable this feature.",
    "Upgrade to GitHub Enterprise or make this repository public to enable this feature.",
    planText.slice(0, -1),
  ]) {
    expect(classify(body({ message, status: "403" }), `gh: ${message} (HTTP 403)`)).toBeNull();
  }
  const team = ghFailure(planText.replace("Pro", "Team"), 403);
  expect(classify(team.stdout, team.stderr)).toBe("plan_unavailable");
  // (e) The real replies still classify.
  expect(
    classify(
      body({
        message: planText,
        documentation_url:
          "https://docs.github.com/rest/branches/branch-protection#get-branch-protection",
        status: "403",
      }),
      `gh: ${planText} (HTTP 403)`,
    ),
  ).toBe("plan_unavailable");
  expect(
    classify(
      body({ message: "Branch not protected", status: "404" }),
      "gh: Branch not protected (HTTP 404)",
    ),
  ).toBe("unprotected");
});

it.effect("reads the plan limit as plan_unavailable and keeps other failures as errors", () => {
  const replies = [
    ghFailure(planText, 403),
    ghFailure("Resource not accessible by integration", 403),
    ghFailure("Server Error", 502),
    { ...output("", "", 1), timedOut: true },
  ];
  return Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const plan = yield* forge.readBranchProtection("acme/web", "main");
    expect(plan).toMatchObject({ status: "plan_unavailable", protected: false });
    expect(plan.requiredCheckNames).toEqual([]);
    const permission = yield* Effect.flip(forge.readBranchProtection("acme/web", "main"));
    expect(permission.detail).toContain("HTTP 403 Resource not accessible by integration");
    expect(permission.detail).toContain("Check the gh account work");
    const server = yield* Effect.flip(forge.readBranchProtection("acme/web", "main"));
    expect(server.detail).toContain("HTTP 502 Server Error");
    const timeout = yield* Effect.flip(forge.readBranchProtection("acme/web", "main"));
    expect(timeout.detail).toContain("timed out");
  }).pipe(Effect.provide(gateway(() => Effect.succeed(replies.shift() ?? output("")), resolve)));
});

it.effect("gives no account advice for a plan limit on another endpoint", () =>
  Effect.gen(function* () {
    const forge = yield* Forge.GovernanceForgeGateway;
    const error = yield* Effect.flip(forge.readPullRequest(prUrl));
    expect(error.detail).toBe(`HTTP 403 ${planText}`);
  }).pipe(Effect.provide(gateway(() => Effect.succeed(ghFailure(planText, 403)), resolve))),
);

it.effect(
  "classifies forge.merge 4xx refusals separately from 429, 5xx, and statusless failures",
  () => {
    const cases = [
      {
        reply: output("", "gh: Base branch was modified (HTTP 409)", 1),
        expectedCode: "github_merge_refused",
        expectedStep: "Open this pull request on GitHub and fix what blocks the merge.",
      },
      {
        reply: output("", "gh: Pull Request is not mergeable (HTTP 405)", 1),
        expectedCode: "github_merge_refused",
        expectedStep: "Open this pull request on GitHub and fix what blocks the merge.",
      },
      {
        reply: output("", "gh: API rate limit exceeded (HTTP 429)", 1),
        expectedCode: "github_rate_limited",
        expectedStep: "Wait a few minutes, then try the merge again.",
      },
      {
        reply: output("", "gh: Server Error (HTTP 502)", 1),
        expectedCode: "github_request_failed",
        expectedStep: "Try the merge again.",
      },
      {
        reply: output("", "error connecting to api.github.com", 1),
        expectedCode: "github_request_failed",
        expectedStep: "Try the merge again.",
      },
    ] as const;
    const replies = [output(pull), output(reviews), ...cases.map((entry) => entry.reply)];
    return Effect.gen(function* () {
      const forge = yield* Forge.GovernanceForgeGateway;
      const pr = yield* forge.readPullRequest(prUrl);
      for (const entry of cases) {
        const error = yield* Effect.flip(forge.merge(pr, "head"));
        expect(error.causeCode).toBe(entry.expectedCode);
        const rendered = formatForgeFailure("github_merge_refused", { kind: "merge" }, error);
        expect(rendered.cause.code).toBe(entry.expectedCode);
        expect(rendered.nextStep).toBe(entry.expectedStep);
      }
    }).pipe(Effect.provide(gateway(() => Effect.succeed(replies.shift() ?? output("")), resolve)));
  },
);

it.effect(
  "classifies 403 and 429 rate limits as github_rate_limited without account hints on reads and merges",
  () => {
    const cases = [
      {
        reply: ghFailure("API rate limit exceeded for user", 403),
        expectedCode: "github_rate_limited",
        expectHint: false,
      },
      {
        reply: ghFailure("You have exceeded a secondary rate limit", 403),
        expectedCode: "github_rate_limited",
        expectHint: false,
      },
      {
        reply: ghFailure("API rate limit exceeded", 429),
        expectedCode: "github_rate_limited",
        expectHint: false,
      },
      {
        reply: ghFailure("Resource not accessible by integration", 403),
        expectedCode: "github_auth_failed",
        expectHint: true,
      },
    ] as const;
    const replies = [
      output(pull),
      output(reviews),
      ...cases.flatMap((entry) => [entry.reply, entry.reply]),
    ];
    return Effect.gen(function* () {
      const forge = yield* Forge.GovernanceForgeGateway;
      const pr = yield* forge.readPullRequest(prUrl);
      for (const entry of cases) {
        const readError = yield* Effect.flip(forge.readPullRequest(prUrl));
        expect(readError.causeCode).toBe(entry.expectedCode);
        if (entry.expectHint) {
          expect(readError.detail).toContain("Check the gh account work");
        } else {
          expect(readError.detail).not.toContain("Check the gh account");
          const renderedRead = formatForgeFailure(
            "pr_unreadable",
            { kind: "read", fact: "this pull request" },
            readError,
          );
          expect(renderedRead.message).toBe(
            "Deva Code could not read this pull request because this GitHub login reached its rate limit.",
          );
          expect(renderedRead.nextStep).toBe("Wait a few minutes, then try the merge again.");
        }

        const mergeError = yield* Effect.flip(forge.merge(pr, "head"));
        expect(mergeError.causeCode).toBe(entry.expectedCode);
        if (entry.expectHint) {
          expect(mergeError.detail).toContain("Check the gh account work");
        } else {
          expect(mergeError.detail).not.toContain("Check the gh account");
          const renderedMerge = formatForgeFailure(
            "github_merge_refused",
            { kind: "merge" },
            mergeError,
          );
          expect(renderedMerge.message).toBe(
            "Deva Code could not merge this pull request because this GitHub login reached its rate limit.",
          );
          expect(renderedMerge.nextStep).toBe("Wait a few minutes, then try the merge again.");
        }
      }
    }).pipe(Effect.provide(gateway(() => Effect.succeed(replies.shift() ?? output("")), resolve)));
  },
);
