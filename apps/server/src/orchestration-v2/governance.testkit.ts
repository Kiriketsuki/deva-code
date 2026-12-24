import { GovernanceOperationError, type MergeBlockCauseCode, ThreadId } from "@deva/contracts";
import * as NodeSqliteClient from "@deva/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { runMigrations } from "../persistence/Migrations.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  GateReviewRunner,
  type GateReviewRunResult,
  type GateReviewVerdictPayload,
  type ModelFamily,
} from "./GateReviewRunner.ts";
import * as GovernanceEventSink from "./GovernanceEventSink.ts";
import {
  classifyProtectionFailure,
  GovernanceForgeGateway,
  type GovernanceBranchProtection,
  type GovernanceChangedFile,
  type GovernanceCheck,
  type GovernancePullRequest,
  type GovernanceTestMetrics,
} from "./GovernanceForgeGateway.ts";
import * as MainMergeGateService from "./MainMergeGateService.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadGovernanceService from "./ThreadGovernanceService.ts";

export const HEAD_SHA = "a".repeat(40);
export const BASE_SHA = "b".repeat(40);
export const PR_URL = "https://github.com/acme/widgets/pull/7";
export const CHECK_APP_ID = 15368;

/** A forge whose state each test edits. Set `fail` to make one operation fail. */
export interface FakeForge {
  pr: GovernancePullRequest;
  files: ReadonlyArray<GovernanceChangedFile>;
  checks: ReadonlyArray<GovernanceCheck>;
  protection: Record<string, GovernanceBranchProtection>;
  /**
   * A raw failed `gh api` reply for the protection read of a branch. The real classifier reads
   * it, and a reply it cannot classify fails the read as the gateway does.
   */
  protectionReplies?: Record<string, { readonly stdout: string; readonly stderr: string }>;
  fileContents: Record<string, string | null>;
  metrics: Record<string, GovernanceTestMetrics | null>;
  fail: ReadonlySet<string>;
  failureDetail?: string;
  failureCauseCode?: MergeBlockCauseCode | undefined;
  merges: Array<{ readonly prUrl: string; readonly headSha: string }>;
  reverts: Array<string>;
  prReads: number;
  /** Runs after each pull request read, to model a change that lands while the gate works. */
  afterRead?: Effect.Effect<void> | undefined;
  /** Optional custom merge handler for deterministic concurrency and failure tests. */
  onMerge?:
    | ((
        pr: GovernancePullRequest,
        headSha: string,
      ) => Effect.Effect<{ readonly mergeCommitSha: string | null }, GovernanceOperationError>)
    | undefined;
}

export interface FakeReviewer {
  family: ModelFamily;
  payload: (prompt: string) => GateReviewVerdictPayload;
  prompts: Array<string>;
  fail: boolean;
}

export const makeFakeForge = (): FakeForge => ({
  pr: {
    prUrl: PR_URL,
    repository: "acme/widgets",
    number: 7,
    title: "Add the widget cache",
    body: "Adds a cache.",
    state: "open",
    baseRef: "main",
    headRef: "feature/7-widget-cache",
    headSha: HEAD_SHA,
    baseSha: BASE_SHA,
    defaultBranch: "main",
    isDraft: false,
    mergeableState: "clean",
    openReviewThreads: 0,
    additions: 40,
    deletions: 10,
  },
  files: [
    { path: "src/cache.ts", status: "modified", patch: "@@ -1 +1 @@\n-old\n+new" },
    { path: "src/cache.test.ts", status: "modified", patch: "@@ -1 +1 @@\n-it('a')\n+it('b')" },
  ],
  checks: [
    {
      kind: "check_run",
      name: "ci",
      appId: CHECK_APP_ID,
      status: "completed",
      conclusion: "success",
      startedAt: "2026-12-19T10:00:00Z",
    },
  ],
  protection: {
    main: {
      status: "protected",
      protected: true,
      requiredCheckNames: ["ci"],
      enforceAdmins: true,
      allowsForcePushes: false,
    },
  },
  fileContents: {},
  metrics: {
    [BASE_SHA]: { testCount: 100, coveragePct: 80, appId: CHECK_APP_ID },
    [HEAD_SHA]: { testCount: 101, coveragePct: 80.5, appId: CHECK_APP_ID },
  },
  fail: new Set(),
  merges: [],
  reverts: [],
  prReads: 0,
});

export const makeFakeReviewer = (): FakeReviewer => ({
  family: "openai",
  payload: () => ({ verdict: "GO", headSha: HEAD_SHA, testQualityOk: true, findings: [] }),
  prompts: [],
  fail: false,
});

const fakeForgeLayer = (forge: FakeForge) => {
  const forgeError = (operation: string) =>
    Effect.fail(
      new GovernanceOperationError({
        operation,
        detail: forge.failureDetail,
        ...(forge.failureCauseCode === undefined ? {} : { causeCode: forge.failureCauseCode }),
        cause: new Error("forge down"),
      }),
    );
  const readProtection = (branch: string) =>
    forge.fail.has("readBranchProtection")
      ? forgeError("readBranchProtection")
      : Effect.succeed<GovernanceBranchProtection>(
          forge.protection[branch] ?? {
            status: "unprotected",
            protected: false,
            requiredCheckNames: [],
            enforceAdmins: false,
            allowsForcePushes: true,
          },
        );
  return Layer.succeed(
    GovernanceForgeGateway,
    GovernanceForgeGateway.of({
      readPullRequest: (prUrl) =>
        Effect.suspend(() => {
          if (forge.fail.has("readPullRequest")) return forgeError("readPullRequest");
          forge.prReads += 1;
          const read = { ...forge.pr, prUrl };
          return (forge.afterRead ?? Effect.void).pipe(Effect.as(read));
        }),
      listChangedFiles: () =>
        forge.fail.has("listChangedFiles")
          ? forgeError("listChangedFiles")
          : Effect.succeed(forge.files),
      listChecks: () =>
        forge.fail.has("listChecks") ? forgeError("listChecks") : Effect.succeed(forge.checks),
      readBranchProtection: (_repository, branch) => {
        const reply = forge.protectionReplies?.[branch];
        if (reply === undefined) return readProtection(branch);
        const classified = classifyProtectionFailure(reply.stdout, reply.stderr);
        if (classified !== null) return Effect.succeed(classified);
        const status = /HTTP (\d{3})/.exec(reply.stderr)?.[1] ?? "";
        const message = /^gh: (.+?) \(HTTP/m.exec(reply.stderr)?.[1] ?? reply.stderr;
        const rateLimited = status === "429" || (status === "403" && /rate limit/i.test(message));
        const causeCode: MergeBlockCauseCode = rateLimited
          ? "github_rate_limited"
          : status === "401" || status === "403"
            ? "github_auth_failed"
            : "github_request_failed";
        return Effect.fail(
          new GovernanceOperationError({
            operation: "forge.readBranchProtection",
            detail: `HTTP ${status} ${message}`,
            causeCode,
          }),
        );
      },
      readFileAt: (_repository, path, sha) =>
        Effect.succeed(forge.fileContents[`${sha}:${path}`] ?? null),
      readTestMetrics: (_repository, sha) =>
        forge.fail.has("readTestMetrics")
          ? forgeError("readTestMetrics")
          : Effect.succeed(forge.metrics[sha] ?? null),
      // The merge yields first, so parallel merges interleave the way slow forge calls do.
      merge: (pr, headSha) =>
        Effect.gen(function* () {
          if (forge.onMerge !== undefined) {
            return yield* forge.onMerge(pr, headSha);
          }
          for (let turn = 0; turn < 5; turn += 1) yield* Effect.yieldNow;
          if (forge.fail.has("merge")) return yield* forgeError("merge");
          forge.merges.push({ prUrl: pr.prUrl, headSha });
          return { mergeCommitSha: "c".repeat(40) };
        }),
      revert: (prUrl) => {
        if (forge.fail.has("revert")) return forgeError("revert");
        forge.reverts.push(prUrl);
        return Effect.succeed({ revertPrUrl: "https://github.com/acme/widgets/pull/8" });
      },
    }),
  );
};

const fakeReviewerLayer = (reviewer: FakeReviewer) =>
  Layer.succeed(
    GateReviewRunner,
    GateReviewRunner.of({
      run: ({ prompt }) => {
        reviewer.prompts.push(prompt);
        if (reviewer.fail) {
          return Effect.fail(
            new GovernanceOperationError({ operation: "gateReview.run", cause: new Error("down") }),
          );
        }
        return Effect.succeed({
          reviewerFamily: reviewer.family,
          reviewerProvider: "test-reviewer",
          reviewerModel: "test-model",
          payload: reviewer.payload(prompt),
        } satisfies GateReviewRunResult);
      },
    }),
  );

/** The run models each thread used. A test edits it to model a mid-thread model switch. */
export interface FakeDirectory {
  activeTurnHumanMergeOverride?: boolean;
  model: string;
  runModels: Array<{ readonly instanceId: string; readonly model: string }>;
}

export const makeFakeDirectory = (): FakeDirectory => ({ model: "claude-opus-5-5", runModels: [] });

const fakeDirectoryLayer = (directory: FakeDirectory) =>
  Layer.succeed(
    ThreadGovernanceService.GovernanceThreadDirectory,
    ThreadGovernanceService.GovernanceThreadDirectory.of({
      read: () =>
        Effect.succeed({
          modelSelection: {
            instanceId: "claude-default" as never,
            model: directory.model as never,
          },
          activeTurnHumanMergeOverride: directory.activeTurnHumanMergeOverride ?? false,
          runModels: directory.runModels,
          pullRequestUrls: [PR_URL],
        }),
    }),
  );

/** A migrated in-memory database with the full governance stack over fakes. */
export const makeGovernanceLayer = (input: {
  readonly forge: FakeForge;
  readonly reviewer: FakeReviewer;
  readonly reviewerLayer?: Layer.Layer<GateReviewRunner>;
  readonly directory?: FakeDirectory;
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
}) => {
  const database = Layer.effectDiscard(runMigrations()).pipe(
    Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
  );
  const base = Layer.mergeAll(
    database,
    ServerSettings.layerTest(input.settings ?? {}),
    fakeForgeLayer(input.forge),
    input.reviewerLayer ?? fakeReviewerLayer(input.reviewer),
    fakeDirectoryLayer(input.directory ?? makeFakeDirectory()),
    GovernanceEventSink.layer,
  );
  const constitutions = ThreadConstitutionService.layer.pipe(Layer.provideMerge(base));
  const gate = MainMergeGateService.layer.pipe(Layer.provideMerge(constitutions));
  return ThreadGovernanceService.layer.pipe(Layer.provideMerge(gate));
};

export const OWNER = ThreadId.make("thread-owner");
export const OWNER_B = ThreadId.make("thread-owner-b");
export const ORCH = ThreadId.make("thread-orch");
export const WORKER = ThreadId.make("thread-worker");
export const USER = { kind: "user" } as const;
export const agent = (threadId: ThreadId) => ({ kind: "agent", threadId }) as const;
