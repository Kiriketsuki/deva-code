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
