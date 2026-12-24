import {
  GovernanceOperationError,
  type MergeBlockCauseCode,
  SourceControlProviderKind,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";
import { SourceControlDrivers } from "../sourceControl/builtInDrivers.ts";
import { sanitizeGovernanceDetail } from "./governanceDetail.ts";

/** The PR state the server reads from the forge. Agent claims never fill these fields. */
export interface GovernancePullRequest {
  readonly prUrl: string;
  readonly repository: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: "open" | "closed" | "merged";
  readonly baseRef: string;
  readonly headRef: string;
  readonly headSha: string;
  readonly baseSha: string;
  readonly defaultBranch: string;
  readonly isDraft: boolean;
  readonly mergeableState: string;
  readonly reviewDecision?: string | null;
  readonly openReviewThreads: number;
  readonly additions: number;
  readonly deletions: number;
}

export interface GovernanceChangedFile {
  readonly path: string;
  readonly previousPath?: string | undefined;
  readonly status: "added" | "modified" | "removed" | "renamed";
  /** Null when the forge omits the patch, as it does for large or binary files. */
  readonly patch: string | null;
}

/** A commit status has no app id, so anyone with write access can post one. */
export interface GovernanceCheck {
  readonly kind: "check_run" | "commit_status";
  readonly name: string;
  readonly appId: number | null;
  readonly status: string;
  readonly conclusion: string | null;
  readonly startedAt: string | null;
}

/**
 * `unknown` covers a bare 404. GitHub also answers 404 when the token lacks admin scope, so only
 * an explicit "Branch not protected" body reads as `unprotected`. `plan_unavailable` means the
 * plan of the repository has no branch protection API, so no branch of it can be protected.
 */
export type GovernanceProtectionStatus =
  | "protected"
  | "unprotected"
  | "unknown"
  | "plan_unavailable";

export interface GovernanceBranchProtection {
  readonly status: GovernanceProtectionStatus;
  readonly protected: boolean;
  readonly requiredCheckNames: ReadonlyArray<string>;
  readonly enforceAdmins: boolean;
  readonly allowsForcePushes: boolean;
}

/** Test totals that an allowlisted CI app publishes for one commit. */
export interface GovernanceTestMetrics {
  readonly testCount: number;
  readonly coveragePct: number;
  readonly appId: number;
}

export class GovernanceForgeGateway extends Context.Service<
  GovernanceForgeGateway,
  {
    readonly readPullRequest: (
      prUrl: string,
    ) => Effect.Effect<GovernancePullRequest, GovernanceOperationError>;
    readonly listChangedFiles: (
      pr: GovernancePullRequest,
    ) => Effect.Effect<ReadonlyArray<GovernanceChangedFile>, GovernanceOperationError>;
    readonly listChecks: (
      pr: GovernancePullRequest,
    ) => Effect.Effect<ReadonlyArray<GovernanceCheck>, GovernanceOperationError>;
    readonly readBranchProtection: (
      repository: string,
      branch: string,
    ) => Effect.Effect<GovernanceBranchProtection, GovernanceOperationError>;
    /** Null when the file does not exist at that commit. */
    readonly readFileAt: (
      repository: string,
      path: string,
      sha: string,
    ) => Effect.Effect<string | null, GovernanceOperationError>;
    /** Null when no allowlisted app published metrics for that commit. */
    readonly readTestMetrics: (
      repository: string,
      sha: string,
      allowedAppIds: ReadonlyArray<number>,
      allowAnyAppId?: boolean,
    ) => Effect.Effect<GovernanceTestMetrics | null, GovernanceOperationError>;
    /** Merges only while the head is still `headSha`. */
    readonly merge: (
      pr: GovernancePullRequest,
      headSha: string,
    ) => Effect.Effect<{ readonly mergeCommitSha: string | null }, GovernanceOperationError>;
    readonly revert: (
      prUrl: string,
    ) => Effect.Effect<{ readonly revertPrUrl: string | null }, GovernanceOperationError>;
  }
>()("deva/orchestration-v2/GovernanceForgeGateway") {}

/** The check name a CI job uses to publish `{"testCount":n,"coveragePct":n}` in its summary. */
const NO_PROTECTION = {
  protected: false,
  requiredCheckNames: [],
  enforceAdmins: false,
  allowsForcePushes: true,
} as const;

const decodeFailure = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      message: Schema.optional(Schema.String),
      status: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
      errors: Schema.optional(
        Schema.Array(Schema.Struct({ message: Schema.optional(Schema.String) })),
      ),
    }),
  ),
);

/** The top-level keys of a JSON object body, to reject a body with fields beyond GitHub's three. */
const decodeBodyKeys = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** The only keys that an authority verdict accepts in GitHub's error body. */
const VERDICT_BODY_KEYS: ReadonlySet<string> = new Set(["message", "documentation_url", "status"]);

interface GhFailure {
  /** The first status seen. Use it for display only. */
  readonly status: string | undefined;
  /** Every status seen: each "HTTP nnn" in stderr, then the status of the JSON body. */
  readonly statuses: ReadonlyArray<string>;
  /** The top-level message of the JSON body. It never comes from `errors`. */
  readonly bodyMessage: string | undefined;
  /** True only when the body is a JSON object with no key outside `VERDICT_BODY_KEYS`. */
  readonly bodyHasOnlyVerdictKeys: boolean;
  /** Each stderr line with a "gh: " prefix and one trailing "(HTTP nnn)" removed, if not empty. */
  readonly diagnostics: ReadonlyArray<string>;
  /** The best text for a person to read. Do not use it for an authority verdict. */
  readonly message: string | undefined;
}

const stripDiagnostic = (line: string) =>
  line
    .trim()
    .replace(/^(?:gh:\s*|HTTP \d{3}:\s*)/i, "")
    .replace(/\s*\(HTTP \d{3}\)$/i, "");

/** The status and message of a failed `gh api` call, from GitHub's JSON body or gh's stderr. */
function parseGhFailure(stdout: string, stderr: string): GhFailure {
  const body = Option.getOrUndefined(decodeFailure(stdout));
  const bodyKeys = Option.getOrUndefined(Option.map(decodeBodyKeys(stdout), Object.keys));
  const bodyHasOnlyVerdictKeys =
    bodyKeys !== undefined && bodyKeys.every((key) => VERDICT_BODY_KEYS.has(key));
  const stderrStatuses = Array.from(stderr.matchAll(/\bHTTP\s+(\d{3})\b/gi), (match) => match[1]!);
  const bodyStatus = body?.status === undefined ? undefined : String(body.status).trim();
  const statuses = bodyStatus === undefined ? stderrStatuses : [...stderrStatuses, bodyStatus];
  const status = stderrStatuses[0] ?? /^[45]\d{2}$/.exec(bodyStatus ?? "")?.[0];
  const diagnostics = stderr
    .split(/\r?\n/)
    .map(stripDiagnostic)
    .filter((line) => line !== "");
  const diagnostic = /^(?:gh:\s*|HTTP \d{3}:\s*)(.+)/im.exec(stderr)?.[1];
  const message =
    body?.message ||
    body?.errors?.[0]?.message ||
    diagnostic?.replace(/\s*\(HTTP \d{3}\).*$/i, "") ||
    undefined;
  return {
    status,
    statuses,
    bodyMessage: body?.message,
    bodyHasOnlyVerdictKeys,
    diagnostics,
    message,
  };
}

/**
 * True only when every piece of evidence agrees. Every seen status is `status`, the body message
 * passes `matches`, and each stderr line repeats that body message. The body has no `errors` and
 * no other extra field. A conflict or extra text fails, so an authority verdict never rests on
 * mixed evidence.
 */
function isConsistentFailure(
  failure: GhFailure,
  status: string,
  matches: (message: string) => boolean,
) {
  const message = failure.bodyMessage;
  return (
    message !== undefined &&
    failure.bodyHasOnlyVerdictKeys &&
    matches(message) &&
    failure.statuses.length > 0 &&
    failure.statuses.every((seen) => seen === status) &&
    failure.diagnostics.every((line) => line === message)
  );
}

/**
 * GitHub's 403 messages when the plan has no branch protection API, as for a private repository
 * on GitHub Free. Rulesets share that plan gate and give the same 403. Only these exact strings
 * match, so a change of the text fails closed. The Pro text was seen on 2026-12-22 for both
 * endpoints. The Team text is the same reply for an organization.
 */
const PLAN_LIMIT_MESSAGES: ReadonlySet<string> = new Set([
  "Upgrade to GitHub Pro or make this repository public to enable this feature.",
  "Upgrade to GitHub Team or make this repository public to enable this feature.",
]);

/** Matches the plan text alone. A plan verdict also needs `isPlanLimitFailure`. */
export function isPlanLimitResponse(status: string | undefined, message: string | undefined) {
  return status === "403" && message !== undefined && PLAN_LIMIT_MESSAGES.has(message);
}

/** The one place that recognizes the plan limit: only 403s, the plan body, no other text. */
function isPlanLimitFailure(failure: GhFailure) {
  return isConsistentFailure(failure, "403", (message) => isPlanLimitResponse("403", message));
}

/** The cause that governance reports for a repository under the plan limit. */
export const PLAN_LIMIT_NOTE = "The plan of this repository has no branch protection API.";

/**
 * Reads a failed protection request. Only GitHub's explicit 404 "Branch not protected" body means
 * no protection, and only the plan-limit 403 means no protection is possible. A bare 404 also comes
 * back when the token cannot read the rules, so it stays unknown and the caller treats the base as
 * main. Null means a real error, such as a 403 for a missing permission or mixed evidence.
 */
export function classifyProtectionFailure(
  stdout: string,
  stderr: string,
): GovernanceBranchProtection | null {
  const failure = parseGhFailure(stdout, stderr);
  if (isPlanLimitFailure(failure)) return { status: "plan_unavailable", ...NO_PROTECTION };
  if (isConsistentFailure(failure, "404", (message) => message === "Branch not protected")) {
    return { status: "unprotected", ...NO_PROTECTION };
  }
  const only404 = failure.statuses.length > 0 && failure.statuses.every((seen) => seen === "404");
  if (only404) return { status: "unknown", ...NO_PROTECTION };
  return null;
}

const TEST_METRICS_CHECK_NAME = "deva-test-metrics";

const GITHUB_PR_URL = /^https:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/i;

/**
 * Parses a github.com PR URL into its canonical form. GitHub names are case-insensitive, so the
 * repository is lower case and the URL has one shape. Governance keys every record on this form.
 */
export function parseGitHubPullRequestUrl(prUrl: string):
  | {
      readonly repository: string;
      readonly number: number;
      readonly canonicalUrl: string;
    }
  | undefined {
  const match = GITHUB_PR_URL.exec(prUrl.trim());
  if (match === null) return undefined;
  const repository = `${match[1]}/${match[2]}`.toLowerCase();
  const number = Number(match[3]);
  return { repository, number, canonicalUrl: `https://github.com/${repository}/pull/${number}` };
}

/** The canonical PR URL, or the trimmed input when it is not a github.com PR URL. */
export function canonicalPullRequestUrl(prUrl: string): string {
  return parseGitHubPullRequestUrl(prUrl)?.canonicalUrl ?? prUrl.trim();
}

const PullJson = Schema.Struct({
  node_id: Schema.String,
  title: Schema.String,
  body: Schema.NullOr(Schema.String),
  state: Schema.String,
  merged: Schema.Boolean,
  draft: Schema.Boolean,
  mergeable_state: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
  base: Schema.Struct({
    ref: Schema.String,
    sha: Schema.String,
    repo: Schema.Struct({ default_branch: Schema.String }),
  }),
  head: Schema.Struct({ ref: Schema.String, sha: Schema.String }),
});
const ReviewThreadsJson = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.Struct({
      pullRequest: Schema.Struct({
        reviewDecision: Schema.optional(Schema.NullOr(Schema.String)),
        reviewThreads: Schema.Struct({
          pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
          nodes: Schema.Array(Schema.Struct({ isResolved: Schema.Boolean })),
        }),
      }),
    }),
  }),
});
const FileJson = Schema.Struct({
  filename: Schema.String,
  previous_filename: Schema.optional(Schema.NullOr(Schema.String)),
  status: Schema.String,
  patch: Schema.optional(Schema.NullOr(Schema.String)),
});
const CheckRunJson = Schema.Struct({
  name: Schema.String,
  app_id: Schema.NullOr(Schema.Number),
  status: Schema.String,
  conclusion: Schema.NullOr(Schema.String),
  started_at: Schema.NullOr(Schema.String),
});
const StatusJson = Schema.Struct({
  context: Schema.String,
  state: Schema.String,
  created_at: Schema.NullOr(Schema.String),
});
const ProtectionJson = Schema.Struct({
  required_status_checks: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ checks: Schema.Array(Schema.Struct({ context: Schema.String })) }),
    ),
  ),
  enforce_admins: Schema.optional(Schema.Struct({ enabled: Schema.Boolean })),
  allow_force_pushes: Schema.optional(Schema.Struct({ enabled: Schema.Boolean })),
});
const MetricsRunJson = Schema.Struct({
  app_id: Schema.NullOr(Schema.Number),
  conclusion: Schema.NullOr(Schema.String),
  summary: Schema.NullOr(Schema.String),
});
const MetricsSummary = Schema.Struct({ testCount: Schema.Number, coveragePct: Schema.Number });
const MergeJson = Schema.Union([
  Schema.Struct({ merged: Schema.Literal(true), sha: Schema.NullOr(Schema.String) }),
  Schema.Struct({ merged: Schema.Literal(false) }),
]);
const RevertJson = Schema.Struct({
  data: Schema.Struct({
    revertPullRequest: Schema.Struct({
      revertPullRequest: Schema.NullOr(Schema.Struct({ url: Schema.String })),
    }),
  }),
});

const REVIEW_THREADS_QUERY =
  "query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewDecision reviewThreads(first:100){pageInfo{hasNextPage} nodes{isResolved}}}}}";
const REVERT_MUTATION =
  "mutation($id:ID!){revertPullRequest(input:{pullRequestId:$id}){revertPullRequest{url}}}";

const fileStatus = (status: string): GovernanceChangedFile["status"] =>
  status === "added" || status === "removed" || status === "renamed" ? status : "modified";

const jsonLines = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  text: string,
): ReadonlyArray<S["Type"]> | undefined => {
  const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
  const rows: Array<S["Type"]> = [];
  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    const row = decode(line);
    if (Option.isNone(row)) return undefined;
    rows.push(row.value);
  }
  return rows;
};

const forgeError = (
  operation: string,
  detail: string,
  token?: string,
  causeCode?: MergeBlockCauseCode,
) =>
  new GovernanceOperationError({
    operation,
    detail: sanitizeGovernanceDetail(detail, token),
    ...(causeCode === undefined ? {} : { causeCode }),
  });

const GH_TIMEOUT_SECONDS = 60;
const timeoutDetail = `The GitHub CLI timed out after ${GH_TIMEOUT_SECONDS} seconds.`;

/** Reads GitHub through the `gh` CLI. Any spawn, exit, or parse failure fails closed. */
const makeGitHubCli = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const drivers = yield* Effect.serviceOption(SourceControlDrivers);

  const runGh = Effect.fn("GovernanceForgeGateway.runGh")(function* (
    operation: string,
    repository: string,
    args: ReadonlyArray<string>,
  ) {
    const driver = Option.isSome(drivers)
      ? yield* drivers.value.get(SourceControlProviderKind.make("github"))
      : null;
    const credentials = driver?.serverCliCredentials
      ? yield* driver
          .serverCliCredentials("github.com", repository)
          .pipe(
            Effect.mapError((error) =>
              forgeError(operation, error.detail, undefined, "github_auth_failed"),
            ),
          )
      : null;
    const token = credentials?.env.GH_TOKEN;
    const env = {
      GH_PROMPT_DISABLED: "1",
      GH_DEBUG: "",
      ...(token === undefined ? {} : { GH_TOKEN: Redacted.value(token) }),
    };
    const output = yield* runner
      .run({
        command: "gh",
        args: [...args, "--hostname", "github.com"],
        timeout: `${GH_TIMEOUT_SECONDS} seconds`,
        env,
      })
      .pipe(
        Effect.mapError((error) =>
          forgeError(
            operation,
            error._tag === "ProcessTimeoutError"
              ? timeoutDetail
              : error._tag === "ProcessSpawnError"
                ? "Could not start the GitHub CLI. Check that gh is installed on the server."
                : "Could not read the GitHub CLI response.",
            undefined,
            error._tag === "ProcessTimeoutError"
              ? "github_timeout"
              : error._tag === "ProcessSpawnError"
                ? "github_cli_missing"
                : "github_invalid_response",
          ),
        ),
      );
    if (output.timedOut) {
      return yield* forgeError(operation, timeoutDetail, undefined, "github_timeout");
    }

    const failure = (fallback = `gh exited with code ${output.code}.`) => {
      const parsed = parseGhFailure(output.stdout, output.stderr);
      const status = parsed.status;
      const message = parsed.message || output.stderr.trim().split(/\r?\n/, 1)[0] || fallback;
      let hint = "";
      const rateLimited =
        status === "429" || (status === "403" && /rate limit/i.test(parsed.message ?? ""));
      // Another account cannot lift a plan limit or rate limit, so neither gets account advice.
      const accountProblem =
        !rateLimited &&
        (status === "401" || status === "403" || output.code === 4) &&
        !isPlanLimitFailure(parsed);
      if (accountProblem) {
        const owner = repository.split("/")[0];
        hint =
          credentials?.accessHint ??
          `Check the GitHub account override for ${owner} in Settings → Source control & issues.`;
      }
      const detail = `${status ? `HTTP ${status} ` : ""}${message}`;
      const summary = sanitizeGovernanceDetail(detail, env.GH_TOKEN).slice(0, 300);
      const isMergeRefusal =
        operation === "forge.merge" && status !== undefined && /^4(?!29)\d\d$/.test(status);
      const causeCode: MergeBlockCauseCode = rateLimited
        ? "github_rate_limited"
        : accountProblem
          ? "github_auth_failed"
          : isMergeRefusal
            ? "github_merge_refused"
            : "github_request_failed";
      return forgeError(operation, `${summary} ${hint}`, env.GH_TOKEN, causeCode);
    };
    return { ...output, failure };
  });

  const gh = Effect.fn("GovernanceForgeGateway.gh")(function* (
    operation: string,
    repository: string,
    args: ReadonlyArray<string>,
  ) {
    const output = yield* runGh(operation, repository, args);
    if (output.code !== 0) return yield* output.failure();
    return output.stdout;
  });

  const decodeJson =
    <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, schema: S) =>
    (text: string) =>
      Schema.decodeEffect(Schema.fromJsonString(schema))(text).pipe(
        Effect.mapError(() =>
          forgeError(
            operation,
            "GitHub returned an invalid JSON response.",
            undefined,
            "github_invalid_response",
          ),
        ),
      );

  const decodeLines =
    <S extends Schema.Top & { readonly DecodingServices: never }>(operation: string, schema: S) =>
    (text: string) => {
      const rows = jsonLines(schema, text);
      return rows === undefined
        ? Effect.fail(
            forgeError(
              operation,
              "GitHub returned invalid JSON lines.",
              undefined,
              "github_invalid_response",
            ),
          )
        : Effect.succeed(rows);
    };

  const locate = (operation: string, prUrl: string) => {
    const located = parseGitHubPullRequestUrl(prUrl);
    return located === undefined
      ? Effect.fail(
          forgeError(
            operation,
            "Merge rules support only github.com pull request URLs.",
            undefined,
            "unsupported_pr_url",
          ),
        )
      : Effect.succeed(located);
  };

  const nodeIds = new Map<string, string>();

  const readPullRequest = Effect.fn("GovernanceForgeGateway.readPullRequest")(function* (
    prUrl: string,
  ) {
    const operation = "forge.readPullRequest";
    const { repository, number, canonicalUrl } = yield* locate(operation, prUrl);
    const pull = yield* gh(operation, repository, [
      "api",
      `repos/${repository}/pulls/${number}`,
    ]).pipe(Effect.flatMap(decodeJson(operation, PullJson)));
    const [owner, name] = repository.split("/");
    const threads = yield* gh(operation, repository, [
      "api",
      "graphql",
      "-f",
      `query=${REVIEW_THREADS_QUERY}`,
      "-F",
      `owner=${owner}`,
      "-F",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ]).pipe(Effect.flatMap(decodeJson(operation, ReviewThreadsJson)));
    const reviewThreads = threads.data.repository.pullRequest.reviewThreads;
    const unresolved = reviewThreads.nodes.filter((thread) => !thread.isResolved).length;
    nodeIds.set(canonicalUrl, pull.node_id);
    return {
      prUrl: canonicalUrl,
      repository,
      number,
      title: pull.title,
      body: pull.body ?? "",
      state: pull.merged ? "merged" : pull.state === "open" ? "open" : "closed",
      baseRef: pull.base.ref,
      headRef: pull.head.ref,
      headSha: pull.head.sha,
      baseSha: pull.base.sha,
      defaultBranch: pull.base.repo.default_branch,
      isDraft: pull.draft,
      mergeableState: pull.mergeable_state,
      reviewDecision: threads.data.repository.pullRequest.reviewDecision ?? null,
      // A page past the first 100 threads may hide open ones, so it counts as one more open.
      openReviewThreads: unresolved + (reviewThreads.pageInfo.hasNextPage ? 1 : 0),
      additions: pull.additions,
      deletions: pull.deletions,
    } satisfies GovernancePullRequest;
  });

  const listChangedFiles = Effect.fn("GovernanceForgeGateway.listChangedFiles")(function* (
    pr: GovernancePullRequest,
  ) {
    const operation = "forge.listChangedFiles";
    const rows = yield* gh(operation, pr.repository, [
      "api",
      "--paginate",
      `repos/${pr.repository}/pulls/${pr.number}/files?per_page=100`,
      "--jq",
      ".[] | {filename, previous_filename, status, patch}",
    ]).pipe(Effect.flatMap(decodeLines(operation, FileJson)));
    return rows.map((row): GovernanceChangedFile => ({
      path: row.filename,
      ...(row.previous_filename ? { previousPath: row.previous_filename } : {}),
      status: fileStatus(row.status),
      patch: row.patch ?? null,
    }));
  });

  const listChecks = Effect.fn("GovernanceForgeGateway.listChecks")(function* (
    pr: GovernancePullRequest,
  ) {
    const operation = "forge.listChecks";
    const runs = yield* gh(operation, pr.repository, [
      "api",
      "--paginate",
      `repos/${pr.repository}/commits/${pr.headSha}/check-runs?filter=all&per_page=100`,
      "--jq",
      ".check_runs[] | {name, app_id: .app.id, status, conclusion, started_at}",
    ]).pipe(Effect.flatMap(decodeLines(operation, CheckRunJson)));
    const statuses = yield* gh(operation, pr.repository, [
      "api",
      "--paginate",
      `repos/${pr.repository}/commits/${pr.headSha}/statuses?per_page=100`,
      "--jq",
      ".[] | {context, state, created_at}",
    ]).pipe(Effect.flatMap(decodeLines(operation, StatusJson)));
    return [
      ...runs.map((run): GovernanceCheck => ({
        kind: "check_run",
        name: run.name,
        appId: run.app_id,
        status: run.status,
        conclusion: run.conclusion,
        startedAt: run.started_at,
      })),
      ...statuses.map((status): GovernanceCheck => ({
        kind: "commit_status",
        name: status.context,
        appId: null,
        status: "completed",
        conclusion: status.state,
        startedAt: status.created_at,
      })),
    ];
  });

  const readBranchProtection = Effect.fn("GovernanceForgeGateway.readBranchProtection")(function* (
    repository: string,
    branch: string,
  ) {
    const operation = "forge.readBranchProtection";
    const output = yield* runGh(operation, repository, [
      "api",
      `repos/${repository}/branches/${encodeURIComponent(branch)}/protection`,
    ]);
    if (output.code !== 0) {
      const classified = classifyProtectionFailure(output.stdout, output.stderr);
      if (classified !== null) return classified;
      return yield* output.failure();
    }
    const protection = yield* decodeJson(operation, ProtectionJson)(output.stdout);
    return {
      status: "protected",
      protected: true,
      requiredCheckNames:
        protection.required_status_checks?.checks.map((check) => check.context) ?? [],
      enforceAdmins: protection.enforce_admins?.enabled ?? false,
      allowsForcePushes: protection.allow_force_pushes?.enabled ?? false,
    } satisfies GovernanceBranchProtection;
  });

  const readFileAt = Effect.fn("GovernanceForgeGateway.readFileAt")(function* (
    repository: string,
    path: string,
    sha: string,
  ) {
    const operation = "forge.readFileAt";
    const output = yield* runGh(operation, repository, [
      "api",
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/${repository}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${sha}`,
    ]);
    if (output.code === 0) return output.stdout;
    if (/HTTP 404/i.test(output.stderr)) return null;
    return yield* output.failure();
  });

  const readTestMetrics = Effect.fn("GovernanceForgeGateway.readTestMetrics")(function* (
    repository: string,
    sha: string,
    allowedAppIds: ReadonlyArray<number>,
    allowAnyAppId?: boolean,
  ) {
    const operation = "forge.readTestMetrics";
    const runs = yield* gh(operation, repository, [
      "api",
      `repos/${repository}/commits/${sha}/check-runs?check_name=${TEST_METRICS_CHECK_NAME}&filter=latest`,
      "--jq",
      ".check_runs[] | {app_id: .app.id, conclusion, summary: .output.summary}",
    ]).pipe(Effect.flatMap(decodeLines(operation, MetricsRunJson)));
    const decodeSummary = Schema.decodeUnknownOption(Schema.fromJsonString(MetricsSummary));
    for (const run of runs) {
      if (
        run.app_id === null ||
        (!(allowAnyAppId && allowedAppIds.length === 0) && !allowedAppIds.includes(run.app_id))
      )
        continue;
      if (run.conclusion !== "success" || run.summary === null) continue;
      const summary = decodeSummary(run.summary.trim());
      if (Option.isSome(summary)) return { ...summary.value, appId: run.app_id };
    }
    return null;
  });

  const merge = Effect.fn("GovernanceForgeGateway.merge")(function* (
    pr: GovernancePullRequest,
    headSha: string,
  ) {
    const operation = "forge.merge";
    const output = yield* runGh(operation, pr.repository, [
      "api",
      "-X",
      "PUT",
      `repos/${pr.repository}/pulls/${pr.number}/merge`,
      "-f",
      `sha=${headSha}`,
      "-f",
      "merge_method=squash",
    ]);
    if (output.code !== 0) return yield* output.failure();
    const merged = yield* decodeJson(operation, MergeJson)(output.stdout);
    if (!merged.merged) {
      return yield* output.failure("GitHub did not merge the pull request.");
    }
    return { mergeCommitSha: merged.sha };
  });

  const revert = Effect.fn("GovernanceForgeGateway.revert")(function* (prUrl: string) {
    const operation = "forge.revert";
    const { repository, canonicalUrl: key } = yield* locate(operation, prUrl);
    const nodeId = nodeIds.get(key) ?? (yield* readPullRequest(prUrl), nodeIds.get(key));
    if (!nodeId) {
      return yield* forgeError(operation, "The pull request node id is unknown.");
    }
    const reverted = yield* gh(operation, repository, [
      "api",
      "graphql",
      "-f",
      `query=${REVERT_MUTATION}`,
      "-F",
      `id=${nodeId}`,
    ]).pipe(Effect.flatMap(decodeJson(operation, RevertJson)));
    return { revertPrUrl: reverted.data.revertPullRequest.revertPullRequest?.url ?? null };
  });

  return GovernanceForgeGateway.of({
    readPullRequest,
    listChangedFiles,
    listChecks,
    readBranchProtection,
    readFileAt,
    readTestMetrics,
    merge,
    revert,
  });
});

export const layerGitHubCli = Layer.effect(GovernanceForgeGateway, makeGitHubCli);
