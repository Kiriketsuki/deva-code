import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  resolveMessageEnvelope,
  CommandId,
  CoordinatorNeedsYouId,
  CoordinatorDecisionId,
  MessageId,
  ProjectId,
  PullRequestOperationError,
  ProviderInstanceId,
  RunId,
  SourceControlProviderKind,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type PullRequestDetail,
  type PullRequestState,
} from "@deva/contracts";
import { withoutNeedsYouAnswerMarks } from "@deva/shared/needsYouAnswer";
import { PullRequestProviderError } from "@deva/source-control-core/server/PullRequestProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { createAttachmentId } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import * as PullRequestWatchStateStore from "./PullRequestWatchStateStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

interface SentCall {
  readonly commandId: CommandId;
  readonly messageId: MessageId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly text: string;
  readonly mode: ThreadManagementService.ThreadManagementSendMode;
  readonly createdBy: string;
  readonly creationSource: string;
  readonly origin: string;
}

const makeStubSendResult = (
  input: ThreadManagementService.ThreadManagementSendInput,
  runId: RunId,
): ThreadManagementService.ThreadManagementSendResult => {
  const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  const message: OrchestrationV2ConversationMessage = {
    id: input.messageId,
    threadId: input.threadId,
    runId,
    nodeId: null,
    role: "user",
    text: input.text,
    attachments: [],
    streaming: false,
    createdBy: input.createdBy,
    creationSource: input.creationSource,
    createdAt: now,
    updatedAt: now,
  };
  const run: OrchestrationV2Run = {
    id: runId,
    threadId: input.threadId,
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    providerThreadId: null,
    userMessageId: input.messageId,
    rootNodeId: null,
    activeAttemptId: null,
    status: "running",
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
  };
  return {
    dispatch: {
      sequence: 1,
      storedEvents: [],
    },
    message,
    run,
    turnItem: null,
    delivery: "steered",
  };
};

const makeHarnessLayer = (options?: {
  readonly read?: PullRequestService.PullRequestService["Service"]["watchFingerprint"];
  readonly onSend?: (
    input: ThreadManagementService.ThreadManagementSendInput,
    callIndex: number,
  ) => Effect.Effect<
    ThreadManagementService.ThreadManagementSendResult,
    ThreadManagementService.ThreadManagementThreadNotFoundError
  >;
}) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sentRef = yield* Ref.make<ReadonlyArray<SentCall>>([]);
      const threadMap = new Map<ThreadId, ProjectId>([
        [ThreadId.make("thread-owner-1"), ProjectId.make("project-1")],
        [ThreadId.make("thread-owner-2"), ProjectId.make("project-1")],
        [ThreadId.make("thread-other"), ProjectId.make("project-2")],
      ]);

      const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
        botAuthority: ordinaryThreadAuthority,
        getThreadShell: (threadId: ThreadId) => {
          const projectId = threadMap.get(threadId);
          if (projectId === undefined) return Effect.succeed(null);
          return Effect.succeed({ ...liveThreadShell(threadId), projectId });
        },
        sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
          Effect.gen(function* () {
            const callIndex = yield* Ref.modify(sentRef, (prev) => [
              prev.length,
              [
                ...prev,
                {
                  commandId: input.commandId,
                  messageId: input.messageId,
                  threadId: input.threadId,
                  projectId: input.projectId,
                  text: input.text,
                  mode: input.mode,
                  createdBy: input.createdBy,
                  creationSource: input.creationSource,
                  origin: resolveMessageEnvelope(input).origin,
                },
              ],
            ]);
            if (options?.onSend !== undefined) {
              return yield* options.onSend(input, callIndex);
            }
            return makeStubSendResult(input, RunId.make(`run:steer:${callIndex + 1}`));
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

      const layerBase = Layer.mergeAll(
        options?.read
          ? Layer.succeed(PullRequestService.PullRequestService, {
              watchFingerprint: options.read,
            } as PullRequestService.PullRequestService["Service"])
          : Layer.empty,
        NodeCrypto.layerSecureRandom,
        Sqlite.layerMemory,
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-coord-queues-" }),
        layerThreads,
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const layerService = CoordinatorQueueService.layer.pipe(Layer.provideMerge(layerBase));
      return Layer.merge(
        layerService,
        Layer.succeed(SentCallsRecorder, {
          getCalls: Ref.get(sentRef),
        }),
      );
    }),
  );

class SentCallsRecorder extends Context.Service<
  SentCallsRecorder,
  { readonly getCalls: Effect.Effect<ReadonlyArray<SentCall>> }
>()("deva/orchestration-v2/CoordinatorQueueService.test/SentCallsRecorder") {}

const createThreadAttachment = Effect.fn("test.createThreadAttachment")(function* (
  threadId: ThreadId,
  extension: string,
  content: string | Uint8Array,
) {
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const attachmentId = createAttachmentId(threadId, extension);
  if (attachmentId === null) throw new Error("Failed to create attachment id");
  const filePath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${attachmentId}.${extension}`,
  });
  if (filePath === null) throw new Error("Failed to resolve attachment path");
  yield* fs.makeDirectory(config.attachmentsDir, { recursive: true });
  if (typeof content === "string") {
    yield* fs.writeFileString(filePath, content);
  } else {
    yield* fs.writeFile(filePath, content);
  }
  return attachmentId;
});

it.effect(
  "atomically resolves concurrent resolveNeedsYou calls with one winner and one steer",
  () =>
    Effect.gen(function* () {
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const recorder = yield* SentCallsRecorder;
      const threadId = ThreadId.make("thread-owner-1");

      const item = yield* service.addNeedsYou({
        threadId,
        title: "Choose migration strategy",
        summary: "Pick between additive or rewrite.",
        category: "architecture",
        priority: "high",
        options: [
          { id: "additive", label: "Additive migration", recommended: true },
          { id: "rewrite", label: "Rewrite table" },
        ],
      });

      const [first, second] = yield* Effect.all(
        [
          Effect.exit(
            service.resolveNeedsYou({
              maker: { kind: "user" },
              id: item.id,
              chosenOptionId: "additive",
              humanNote: "Safer rollout",
            }),
          ),
          Effect.exit(
            service.resolveNeedsYou({
              maker: { kind: "user" },
              id: item.id,
              chosenOptionId: "rewrite",
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );

      const successes = [first, second].filter(Exit.isSuccess);
      const failures = [first, second].filter(Exit.isFailure);
      assert.strictEqual(successes.length, 1);
      assert.strictEqual(failures.length, 1);

      const failedExit = Exit.isFailure(first)
        ? first
        : Exit.isFailure(second)
          ? second
          : undefined;
      assert.isDefined(failedExit);
      const failure = yield* Effect.flip(Effect.failCause(failedExit!.cause));
      assert.strictEqual(failure._tag, "CoordinatorQueueConflictError");

      const decisions = yield* service.listDecisions({ threadId });
      assert.strictEqual(decisions.length, 1);
      assert.strictEqual(decisions[0]?.sourceNeedsYouId, item.id);
      assert.strictEqual(decisions[0]?.actor, "user");

      const sent = yield* recorder.getCalls;
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0]?.commandId, CommandId.make(`coord:needs-you:${item.id}`));
      assert.strictEqual(sent[0]?.messageId, MessageId.make(`coord:needs-you:${item.id}`));
      assert.strictEqual(sent[0]?.mode, "auto");
    }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect.each(["user", "agent"] as const)(
  "preserves the %s decision on steer failure and retries with identical commandId",
  (kind) =>
    Effect.gen(function* () {
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const recorder = yield* SentCallsRecorder;
      const threadId = ThreadId.make("thread-owner-1");

      const item = yield* service.addNeedsYou({
        threadId,
        title: "Approve rollout",
        summary: "Ready for canary.",
        category: "product",
        options: [{ id: "ship", label: "Ship canary" }],
      });

      const resolved = yield* service.resolveNeedsYou({
        maker: { kind },
        id: item.id,
        chosenOptionId: "ship",
      });
      assert.strictEqual(resolved.item.status, "resolved");
      assert.strictEqual(resolved.item.steerStatus, "failed");
      assert.isNotNull(resolved.item.steerError);
      assert.strictEqual(resolved.decision.sourceNeedsYouId, item.id);

      const retried = yield* service.retrySteer({
        maker: { kind: kind === "user" ? "agent" : "user" },
        targetKind: "needs_you",
        id: item.id,
      });
      assert.strictEqual(retried.targetKind, "needs_you");
      if (retried.targetKind === "needs_you") {
        assert.strictEqual(retried.item.steerStatus, "sent");
        assert.strictEqual(retried.item.steerDelivery, "steered");
        assert.isNull(retried.item.steerError);
      }

      const sent = yield* recorder.getCalls;
      assert.strictEqual(sent.length, 2);
      assert.strictEqual(sent[0]?.createdBy, kind === "user" ? "user" : "system");
      assert.strictEqual(sent[1]?.createdBy, "system");
      assert.strictEqual(resolved.decision.actor, kind);
      assert.strictEqual(sent[0]?.commandId, sent[1]?.commandId);
      assert.strictEqual(sent[0]?.commandId, CommandId.make(`coord:needs-you:${item.id}`));
    }).pipe(
      Effect.provide(
        makeHarnessLayer({
          onSend: (input, callIndex) =>
            callIndex === 0
              ? Effect.fail(
                  new ThreadManagementService.ThreadManagementThreadNotFoundError({
                    projectId: input.projectId,
                    threadId: input.threadId,
                  }),
                )
              : Effect.succeed(makeStubSendResult(input, RunId.make("run:retry-ok"))),
        }),
      ),
    ),
);

it.effect(
  "enforces optimistic version concurrency on overrideDecision and supports retrySteer",
  () =>
    Effect.gen(function* () {
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const recorder = yield* SentCallsRecorder;
      const threadId = ThreadId.make("thread-owner-1");

      const decision = yield* service.recordDecision({
        threadId,
        title: "Queue persistence",
        chosenOption: "SQLite",
        rationale: "Local durability",
        alternatives: ["In-memory"],
      });
      assert.strictEqual(decision.version, 1);

      const [a, b] = yield* Effect.all(
        [
          Effect.exit(
            service.overrideDecision({
              maker: { kind: "user" },
              id: decision.id,
              expectedVersion: 1,
              overrideChoice: "Postgres",
              overrideNote: "Need shared DB",
            }),
          ),
          Effect.exit(
            service.overrideDecision({
              maker: { kind: "user" },
              id: decision.id,
              expectedVersion: 1,
              overrideChoice: "DynamoDB",
            }),
          ),
        ],
        { concurrency: "unbounded" },
      );

      const winners = [a, b].filter(Exit.isSuccess);
      const losers = [a, b].filter(Exit.isFailure);
      assert.strictEqual(winners.length, 1);
      assert.strictEqual(losers.length, 1);

      const winner = winners[0]!.value.decision;
      assert.strictEqual(winner.status, "overridden");
      assert.strictEqual(winner.version, 2);
      assert.strictEqual(winner.steerStatus, "failed");

      const stale = yield* service
        .overrideDecision({
          maker: { kind: "user" },
          id: decision.id,
          expectedVersion: 1,
          overrideChoice: "Stale",
        })
        .pipe(Effect.flip);
      assert.strictEqual(stale._tag, "CoordinatorQueueConflictError");

      const retried = yield* service.retrySteer({
        maker: { kind: "agent" },
        targetKind: "decision",
        id: decision.id,
      });
      assert.strictEqual(retried.targetKind, "decision");
      if (retried.targetKind === "decision") {
        assert.strictEqual(retried.decision.steerStatus, "sent");
      }

      const sent = yield* recorder.getCalls;
      assert.strictEqual(sent.length, 2);
      assert.strictEqual(sent[0]?.createdBy, "user");
      assert.strictEqual(sent[1]?.createdBy, "system");
      assert.strictEqual(
        sent[0]?.commandId,
        CommandId.make(`coord:decision-override:${decision.id}:v2`),
      );
      assert.strictEqual(
        sent[1]?.commandId,
        CommandId.make(`coord:decision-override:${decision.id}:v2`),
      );
    }).pipe(
      Effect.provide(
        makeHarnessLayer({
          onSend: (input, callIndex) =>
            callIndex === 0
              ? Effect.fail(
                  new ThreadManagementService.ThreadManagementThreadNotFoundError({
                    projectId: input.projectId,
                    threadId: input.threadId,
                  }),
                )
              : Effect.succeed(makeStubSendResult(input, RunId.make("run:override-ok"))),
        }),
      ),
    ),
);

it.effect(
  "enforces category ui visualArtifact requirement and attachment ownership/extension",
  () =>
    Effect.gen(function* () {
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const threadId = ThreadId.make("thread-owner-1");
      const otherThreadId = ThreadId.make("thread-other");

      const missingVisual = yield* service
        .addNeedsYou({
          threadId,
          title: "Header layout",
          summary: "Pick spacing.",
          category: "ui",
        })
        .pipe(Effect.flip);
      assert.strictEqual(missingVisual._tag, "CoordinatorQueueValidationError");

      const diffVisualOnUi = yield* service
        .addNeedsYou({
          threadId,
          title: "Header layout",
          summary: "Pick spacing.",
          category: "ui",
          visualArtifact: { kind: "diff", diff: "+margin: 8px" },
        })
        .pipe(Effect.flip);
      assert.strictEqual(diffVisualOnUi._tag, "CoordinatorQueueValidationError");

      const otherHtmlId = yield* createThreadAttachment(
        otherThreadId,
        "html",
        "<!doctype html><p>Other</p>",
      );
      const crossThread = yield* service
        .addNeedsYou({
          threadId,
          title: "Header layout",
          summary: "Pick spacing.",
          category: "ui",
          visualArtifact: { kind: "html", attachmentId: otherHtmlId, title: "Other", height: 300 },
        })
        .pipe(Effect.flip);
      assert.strictEqual(crossThread._tag, "CoordinatorQueueValidationError");

      const ownPngId = yield* createThreadAttachment(
        threadId,
        "png",
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      const image = { kind: "image" as const, attachmentId: ownPngId, mimeType: "image/png" };
      const layout = {
        title: "Layout",
        summary: "Choose one.",
        category: "ui" as const,
        questions: [
          {
            id: "layout",
            prompt: "Which layout?",
            options: [{ id: "list", label: "List", image }],
          },
        ],
      };
      const foreign = yield* service
        .addNeedsYou({ ...layout, threadId: otherThreadId })
        .pipe(Effect.flip);
      assert.strictEqual(foreign._tag, "CoordinatorQueueValidationError");
      const card = {
        threadId: otherThreadId,
        title: "Export",
        summary: "File a bug or take a screenshot?",
        category: "other" as const,
      };
      for (const links of [
        [{ kind: "pr", target: "javascript:alert(1)" }],
        [{ kind: "issue", target: "https://user@example.org/issues/5" }],
        [{ kind: "file", target: "../app.ts" }],
        [{ kind: "file", target: "src/%2e%2e/app.ts" }],
        [{ kind: "thread", target: "../other" }],
        [{ kind: "file", target: "x".repeat(257) }],
        Array.from({ length: 5 }, () => ({ kind: "file" as const, target: "app.ts" })),
      ] as const) {
        const refused = yield* service.addNeedsYou({ ...card, links }).pipe(Effect.flip);
        assert.strictEqual(refused._tag, "CoordinatorQueueValidationError");
      }
      const first = yield* service.addNeedsYou(card);
      const links = [
        { kind: "file", target: "src/app.ts" },
        { kind: "thread", target: otherThreadId },
      ] as const;
      const updated = yield* service.addNeedsYou({ ...card, links });
      assert.strictEqual(updated.revision, 2);
      assert.strictEqual(updated.id, first.id);
      yield* service.resolveNeedsYou({
        id: first.id,
        maker: { kind: "user" },
        humanNote: "Go",
        steerThread: false,
      });
      assert.deepEqual(
        (yield* service.getSnapshot({
          threadId: otherThreadId,
          includeDecisionImages: true,
        })).needsYou.find((item) => item.id === first.id)?.links,
        links,
      );
      const illustrated = yield* service.addNeedsYou({ ...layout, threadId });
      assert.deepEqual(illustrated.questions, layout.questions);
      const wrongExt = yield* service
        .addNeedsYou({
          threadId,
          title: "Header layout",
          summary: "Pick spacing.",
          category: "ui",
          visualArtifact: { kind: "html", attachmentId: ownPngId, title: "Mismatch", height: 300 },
        })
        .pipe(Effect.flip);
      assert.strictEqual(wrongExt._tag, "CoordinatorQueueValidationError");

      const ownHtmlId = yield* createThreadAttachment(
        threadId,
        "html",
        "<!doctype html><p>Mockup</p>",
      );
      const created = yield* service.addNeedsYou({
        threadId,
        title: "Header layout",
        summary: "Pick spacing.",
        category: "ui",
        visualArtifact: { kind: "html", attachmentId: ownHtmlId, title: "Mockup", height: 320 },
      });
      assert.strictEqual(created.visualArtifact?.kind, "html");
      if (created.visualArtifact?.kind === "html") {
        assert.strictEqual(created.visualArtifact.attachmentId, ownHtmlId);
      }
      const { decisions } = yield* service.answerNeedsYouBatch({
        maker: { kind: "user" },
        threadId,
        steerThread: false,
        items: [
          { id: illustrated.id, answers: [{ questionId: "layout", optionIds: ["list"] }] },
          {
            id: created.id,
            answers: [{ questionId: created.id, optionIds: [], customText: "Compact" }],
          },
        ],
      });
      const pictured = { threadId, includeDecisionImages: true };
      assert.isEmpty((yield* service.getSnapshot({ threadId })).needsYou);
      assert.deepEqual(
        (yield* service.getSnapshot(pictured)).needsYou.map((item) => item.id),
        [illustrated.id],
      );
      assert.lengthOf(
        (yield* service.getSnapshot({ threadId, includeResolved: true })).needsYou,
        2,
      );
      yield* service.overrideDecision({
        maker: { kind: "user" },
        id: decisions[0]!.id,
        expectedVersion: 1,
        overrideChoice: "Cards",
        steerThread: false,
      });
      assert.isEmpty((yield* service.getSnapshot(pictured)).needsYou);
      for (const summary of ["See file app.ts", "Picture A or picture B?"]) {
        const input = { ...card, threadId, summary, visualArtifact: image, dedupeKey: summary };
        const saved = yield* service.addNeedsYou(input);
        assert.strictEqual(saved.status, "open");
        assert.include(saved.attachmentHint, summary.startsWith("See") ? "links" : "attachmentId");
        const retry = yield* service.addNeedsYou({ ...input, title: "Export now?" });
        assert.strictEqual(retry.id, saved.id);
        assert.strictEqual(retry.revision, 2);
        assert.isUndefined(retry.attachmentHint);
        yield* service.dismissNeedsYou({ id: saved.id });
      }
    }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("deduplicates open waits and resolves idempotently via onExternalEvent", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const owner1 = ThreadId.make("thread-owner-1");
    const owner2 = ThreadId.make("thread-owner-2");

    const first = yield* service.addWait({
      threadId: owner1,
      label: "Wait for PR #42",
      kind: "pr",
      targetKey: "org/repo#42",
      wakeOnResolve: true,
    });
    const deduped = yield* service.addWait({
      threadId: owner1,
      label: "Wait for PR #42 (updated)",
      kind: "pr",
      targetKey: "org/repo#42",
      summary: "Waiting on CI + merge",
      wakeOnResolve: true,
    });
    assert.strictEqual(deduped.id, first.id);
    assert.strictEqual(deduped.label, "Wait for PR #42 (updated)");

    const silentWait = yield* service.addWait({
      threadId: owner2,
      label: "Passive watch on PR #42",
      kind: "pr",
      targetKey: "org/repo#42",
      wakeOnResolve: false,
    });

    const resolved = yield* service.onExternalEvent({
      type: "pr.merged",
      eventId: "gh-evt-42",
      prKey: "org/repo#42",
      summary: "Merged into main",
    });
    assert.strictEqual(resolved.length, 2);
    const woken = resolved.find((wait) => wait.id === first.id);
    const skipped = resolved.find((wait) => wait.id === silentWait.id);
    assert.strictEqual(woken?.status, "resolved");
    assert.strictEqual(woken?.wakeStatus, "sent");
    assert.strictEqual(woken?.resolvedByEventId, "gh-evt-42");
    assert.strictEqual(skipped?.status, "resolved");
    assert.strictEqual(skipped?.wakeStatus, "skipped");

    const replay = yield* service.onExternalEvent({
      type: "pr.merged",
      eventId: "gh-evt-42",
      prKey: "org/repo#42",
    });
    assert.deepStrictEqual(replay, []);

    const sent = yield* recorder.getCalls;
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(sent[0]?.threadId, owner1);
    assert.strictEqual(sent[0]?.commandId, CommandId.make(`coord:wait:${first.id}`));
  }).pipe(Effect.provide(makeHarnessLayer())),
);

const makeWaitReactor = (
  source: Partial<PullRequestWatchReactor.PullRequestWatchSource["Service"]>,
  threads: ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests> = [],
) =>
  PullRequestWatchReactor.makeWithSource({
    watchFingerprint: () => Effect.succeed(null),
    detail: () => Effect.die("unexpected detail"),
    activity: () => Effect.die("unexpected activity"),
    threadComments: () => Effect.die("unexpected comments"),
    checks: () => Effect.die("unexpected checks"),
    pollsChecks: () => false,
    changes: () => Effect.succeed(Stream.empty),
    invalidate: () => Effect.void,
    withSharedProjectReads: (effect) => effect,
    ...source,
  }).pipe(
    Effect.provide(PullRequestWatchStateStore.layer),
    Effect.provideService(Orchestrator.OrchestratorV2, {
      botAuthority: ordinaryThreadAuthority,
      dispatch: () => Effect.void,
    } as unknown as Orchestrator.OrchestratorV2["Service"]),
    Effect.provideService(ProjectionStore.ProjectionStoreV2, {
      botAuthority: ordinaryThreadAuthority,
      getThreadsWithPullRequests: () => Effect.succeed(threads),
    } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
  );

it.effect("the watch sweep resolves unlinked PR waits once, including after a restart", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const threadId = ThreadId.make("thread-owner-1");
    const other = ThreadId.make("thread-owner-2");
    const add = (targetKey: string, targetUrl?: string) =>
      service.addWait({ threadId, label: "Merge", kind: "pr", targetKey, targetUrl });
    const first = yield* add("sample-org/app#12");
    assert.strictEqual(
      (yield* add("github.com/Sample-Org/app#12", "https://github.com/sample-org/APP/pull/12")).id,
      first.id,
    );
    const closed = yield* add("https://github.com/sample-org/app/pull/13");
    const silent = yield* service.addWait({
      threadId: other,
      label: "Merge",
      kind: "pr",
      targetKey: "Review the change",
      targetUrl: "https://github.com/sample-org/app/pull/12",
      wakeOnResolve: false,
    });
    const reads: number[] = [];
    let open = true;
    const makeWatch = makeWaitReactor({
      watchFingerprint: (ref) =>
        Effect.sync(() => {
          assert.strictEqual(ref.repository, "sample-org/app");
          assert.strictEqual(ref.host, "github.com");
          reads.push(ref.number);
          const state: PullRequestState = open ? "open" : ref.number === 12 ? "merged" : "closed";
          return { status: "", remarks: "", state };
        }),
    });
    yield* (yield* makeWatch).sweep;
    assert.deepStrictEqual(reads.toSorted(), [12, 13]);
    assert.lengthOf(yield* service.listWaits({ status: "open" }), 3);
    const child = yield* service.addWait({
      threadId,
      label: "Child work",
      kind: "thread",
      targetKey: other,
      targetThreadId: other,
    });
    open = false;
    const restarted = yield* makeWatch;
    yield* restarted.sweep;
    yield* restarted.sweep;
    const waits = yield* service.listWaits({ status: "resolved" });
    assert.lengthOf(waits, 3);
    assert.deepStrictEqual(yield* service.listWaits({ status: "open" }), [child]);
    assert.strictEqual(waits.find((wait) => wait.id === silent.id)?.wakeStatus, "skipped");
    assert.include(waits.find((wait) => wait.id === closed.id)?.resolutionSummary, "closed");
    const calls = yield* recorder.getCalls;
    assert.lengthOf(calls, 2);
    assert.isTrue(calls.every((call) => call.threadId === threadId));
    assert.isTrue(calls.some((call) => call.text.includes("sample-org/app#12 merged")));
    assert.isTrue(calls.some((call) => call.text.includes("sample-org/app#13 closed")));
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("clears old merges quietly and arms old waits only after seeing the PR open", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    yield* sql`
      INSERT INTO coordinator_wait_items (
        item_id, thread_id, project_id, label, kind, target_key, target_url, status, created_at, updated_at
      ) VALUES
        ('old', 'thread-owner-1', 'project-1', 'Merge', 'pr', 'old merge',
          'https://github.com/sample-org/app/pull/12', 'open', '1969-12-24', '1969-12-24'),
        ('live', 'thread-owner-2', 'project-1', 'Merge', 'pr', 'github.com/sample-org/app#13',
          NULL, 'open', '1969-12-24', '1969-12-24')
    `;
    let reads = 0;
    const sweep = service.checkPullRequestWaits({
      type: "sweep",
      read: ({ number }) => {
        reads++;
        return Effect.succeed({
          status: "",
          remarks: "",
          state: number === 12 ? "merged" : "open",
        });
      },
    });
    yield* sweep;
    const [old] = yield* service.listWaits({ status: "resolved" });
    assert.strictEqual(old?.wakeStatus, "skipped");
    assert.include(old?.resolutionSummary, "sample-org/app#12 merged");
    assert.lengthOf(yield* recorder.getCalls, 0);
    yield* TestClock.adjust("10 minutes");
    yield* sweep;
    assert.strictEqual(reads, 2);
    const watcher = ThreadId.make("thread-owner-1");
    const own = yield* service.addWait({
      threadId: watcher,
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#13",
    });
    const projectId = ProjectId.make("project-1");
    const reactor = yield* makeWaitReactor(
      {
        detail: () =>
          Effect.succeed({
            state: "merged",
            baseBranch: "main",
            checks: [],
          } as unknown as PullRequestDetail),
        activity: () =>
          Effect.succeed({
            comments: [],
            commentCount: 0,
            commentsTruncated: false,
            reviewThreads: [],
            commits: [],
          }),
      },
      [
        {
          ...liveThreadShell(watcher),
          projectId,
          settledAt: null,
          pullRequests: [
            {
              host: "github.com",
              repository: "Sample-Org/APP",
              number: 13,
              url: "https://github.com/Sample-Org/APP/pull/13",
              snapshot: null,
              stack: null,
              watch: { startedAt: "1970-01-01T00:00:00.000Z", headSha: null },
            },
          ],
        },
      ] as unknown as ReadonlyArray<ProjectionStore.ProjectionThreadPullRequests>,
    );
    yield* reactor.sweep;
    const waits = yield* service.listWaits({ status: "resolved" });
    assert.strictEqual(waits.find((wait) => wait.id === own.id)?.wakeStatus, "skipped");
    const sent = yield* recorder.getCalls;
    assert.lengthOf(sent, 1);
    assert.strictEqual(sent[0]?.threadId, ThreadId.make("thread-owner-2"));
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("rechecks a legacy wait after access returns and keeps one wake", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread-owner-1");
    const add = service.addWait({
      threadId,
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#12",
    });
    const wait = yield* add;
    yield* sql`
      UPDATE coordinator_wait_items
      SET target_key = 'Review', pr_armed = 0, pr_check_after = 3600000, wake_error = 'No access'
      WHERE item_id = ${wait.id}
    `;
    const again = yield* add;
    assert.strictEqual(again.id, wait.id);
    assert.isNull(again.wakeError);
    assert.lengthOf(yield* service.listWaits({ status: "open" }), 1);
    yield* service.checkPullRequestWaits({
      type: "sweep",
      read: () => Effect.succeed({ status: "", remarks: "", state: "merged" }),
    });
    assert.lengthOf(yield* (yield* SentCallsRecorder).getCalls, 1);
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        read: () => Effect.succeed({ status: "", remarks: "", state: "open" }),
      }),
    ),
  ),
);

it.effect("a watched owner gets no extra wake when a failed read recovers on the sweep", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const threadId = ThreadId.make("thread-owner-1");
    const wait = yield* service.addWait({
      threadId,
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#12",
    });
    assert.include(wait.summary, "GitHub account");
    yield* TestClock.adjust("1 hour");
    yield* service.checkPullRequestWaits({
      type: "sweep",
      watched: new Map([["project-1 github.com/sample-org/app#12", new Set([threadId])]]),
      read: () => Effect.succeed({ status: "", remarks: "", state: "merged" }),
    });
    const [resolved] = yield* service.listWaits({ status: "resolved" });
    assert.strictEqual(resolved?.wakeStatus, "skipped");
    assert.lengthOf(yield* (yield* SentCallsRecorder).getCalls, 0);
  }).pipe(Effect.provide(makeHarnessLayer({ read: () => Effect.succeed(null) }))),
);

it.effect("recovers an interrupted PR wake and retries a failed send once with the same id", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const sql = yield* SqlClient.SqlClient;
    const recorder = yield* SentCallsRecorder;
    const threadId = ThreadId.make("thread-owner-1");
    const wait = yield* service.addWait({
      threadId,
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#12",
    });
    yield* sql`
      UPDATE coordinator_wait_items SET status = 'resolved', wake_status = 'pending',
        resolved_by_event_id = 'pr.merged:sample-org/app#12', resolution_summary = 'Merged'
      WHERE item_id = ${wait.id}
    `;
    const sweep = service.checkPullRequestWaits({
      type: "sweep",
      read: () => Effect.die("unexpected read"),
    });
    yield* sweep;
    yield* sweep;
    assert.lengthOf(yield* recorder.getCalls, 1);
    yield* TestClock.adjust("2 minutes");
    yield* sweep;
    yield* TestClock.adjust("2 minutes");
    yield* sweep;
    const calls = yield* recorder.getCalls;
    assert.lengthOf(calls, 2);
    assert.strictEqual(calls[0]?.commandId, calls[1]?.commandId);
    assert.strictEqual(calls[0]?.messageId, calls[1]?.messageId);
    const [resolved] = yield* service.listWaits({ status: "resolved" });
    assert.strictEqual(resolved?.wakeStatus, "sent");
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        onSend: (input, index) =>
          index === 0
            ? Effect.fail(
                new ThreadManagementService.ThreadManagementThreadNotFoundError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                }),
              )
            : Effect.succeed(makeStubSendResult(input, RunId.make("run:retry-ok"))),
      }),
    ),
  ),
);

it.effect("honors the host retry time for a rate limit", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const threadId = ThreadId.make("thread-owner-1");
    const wait = yield* service.addWait({
      threadId,
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#12",
    });
    assert.include(wait.summary, "rate limit");
    const sweep = service.checkPullRequestWaits({
      type: "sweep",
      read: () => Effect.succeed({ status: "", remarks: "", state: "closed" }),
    });
    yield* TestClock.adjust("4 minutes");
    yield* sweep;
    assert.lengthOf(yield* service.listWaits({ status: "open" }), 1);
    yield* TestClock.adjust("1 minute");
    yield* sweep;
    assert.lengthOf(yield* service.listWaits({ status: "resolved" }), 1);
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        read: () =>
          Effect.fail(
            new PullRequestOperationError({
              operation: "watchFingerprint",
              detail: "Limited",
              cause: new PullRequestProviderError({
                provider: SourceControlProviderKind.make("github"),
                operation: "watchFingerprint",
                reason: "rate-limited",
                detail: "Limited",
                retryAt: 300000,
              }),
            }),
          ),
      }),
    ),
  ),
);

it.effect("only wakes a different owner when registration returns the merge", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const callerThreadId = ThreadId.make("thread-owner-1");
    const add = (threadId: ThreadId) =>
      service.addWait({
        threadId,
        callerThreadId,
        label: "Merge",
        kind: "pr",
        targetKey: "sample-org/app#12",
      });
    const own = yield* add(callerThreadId);
    assert.strictEqual(own.status, "resolved");
    assert.strictEqual(own.wakeStatus, "skipped");
    const other = yield* add(ThreadId.make("thread-owner-2"));
    assert.strictEqual(other.wakeStatus, "sent");
    assert.deepStrictEqual(
      (yield* recorder.getCalls).map((sent) => sent.threadId),
      [other.threadId],
    );
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        read: () => Effect.succeed({ status: "", remarks: "", state: "merged" }),
      }),
    ),
  ),
);

it.effect("reports unreadable PRs at registration and limits retries until access returns", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const wait = yield* service.addWait({
      threadId: ThreadId.make("thread-owner-1"),
      label: "Merge",
      kind: "pr",
      targetKey: "sample-org/app#12",
      summary: "Wait until merge.",
    });
    assert.strictEqual(wait.status, "open");
    assert.include(wait.summary, "Wait until merge.");
    assert.include(wait.summary, "GitHub account");
    const check = service.checkPullRequestWaits({
      type: "sweep",
      read: () => Effect.succeed({ status: "", remarks: "", state: "merged" }),
    });
    yield* check;
    yield* TestClock.adjust("30 minutes");
    yield* check;
    assert.deepStrictEqual(yield* service.listWaits({ status: "open" }), [wait]);
    yield* TestClock.adjust("30 minutes");
    yield* check;
    assert.lengthOf(yield* recorder.getCalls, 1);
    const [resolved] = yield* service.listWaits({ status: "resolved" });
    assert.strictEqual(resolved?.summary, "Wait until merge.");
    assert.isNull(resolved?.wakeError);
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        read: () =>
          Effect.fail(
            new PullRequestOperationError({ operation: "watchFingerprint", detail: "Unavailable" }),
          ),
      }),
    ),
  ),
);

it.effect("sends no wake to an owner that resolves its own wait", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const owner = ThreadId.make("thread-owner-1");
    const add = (targetKey: string) =>
      service.addWait({ threadId: owner, label: targetKey, kind: "thread", targetKey });
    const own = yield* add("thread-own");
    const asked = yield* add("thread-asked");
    const other = yield* add("thread-other");

    const byOwner = yield* service.resolveWait({ id: own.id, resolvedByThreadId: owner });
    assert.strictEqual(byOwner.wait.wakeStatus, "skipped");
    const askedByOwner = yield* service.resolveWait({
      id: asked.id,
      resolvedByThreadId: owner,
      wakeOwner: true,
    });
    assert.strictEqual(askedByOwner.wait.wakeStatus, "sent");
    const byOther = yield* service.resolveWait({
      id: other.id,
      resolvedByThreadId: ThreadId.make("thread-someone-else"),
    });
    assert.strictEqual(byOther.wait.wakeStatus, "sent");
    assert.strictEqual((yield* recorder.getCalls).length, 2);
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("streams snapshot updates on mutations via subscribe", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const threadId = ThreadId.make("thread-owner-1");
    const subscribed = yield* Deferred.make<void>();

    const snapshotsFiber = yield* service.subscribe({ threadId }).pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.takeUntil(
        (snapshot) => snapshot.counts.openWaits === 1 && snapshot.counts.openNeedsYou === 1,
      ),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Deferred.await(subscribed);

    yield* service.addWait({
      threadId,
      label: "Child build",
      kind: "thread",
      targetKey: "thread-child-1",
    });
    yield* service.addNeedsYou({
      threadId,
      title: "Pick error copy",
      summary: "Short or detailed?",
      category: "product",
    });

    const snapshots = yield* Fiber.join(snapshotsFiber);
    const first = snapshots[0];
    const last = snapshots.at(-1);
    assert.strictEqual(first?.counts.openWaits, 0);
    assert.strictEqual(last?.counts.openWaits, 1);
    assert.strictEqual(last?.counts.openNeedsYou, 1);
    assert.isAbove(last!.sequence, first!.sequence);
  }).pipe(Effect.provide(makeHarnessLayer())),
);

const batchThread = ThreadId.make("thread-owner-1");
const question = {
  id: "exports",
  prompt: "Which formats?",
  multiSelect: true,
  allowCustomAnswer: true,
  options: [
    { id: "csv", label: "CSV" },
    { id: "json", label: "JSON" },
  ],
};
const request = {
  threadId: batchThread,
  title: "Export",
  summary: "Choose formats",
  category: "product" as const,
  questions: [question],
};
const answer = { questionId: "exports", optionIds: ["json", "csv"], customText: "Include headers" };

it.effect("sends an automated card batch as a system event", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const item = yield* service.addNeedsYou(request);
    const result = yield* service.answerNeedsYouBatch({
      maker: { kind: "agent" },
      threadId: batchThread,
      items: [{ id: item.id, answers: [answer] }],
    });
    const recorder = yield* SentCallsRecorder;
    assert.strictEqual((yield* recorder.getCalls)[0]?.createdBy, "system");
    assert.strictEqual(result.decisions[0]?.actor, "agent");
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("keeps a draft valid when an identical question is added again", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const first = yield* service.addNeedsYou(request);
    const { sequence } = yield* service.getSnapshot();
    yield* TestClock.adjust("1 second");
    const repeated = yield* service.addNeedsYou(request);
    assert.strictEqual(repeated.id, first.id);
    assert.strictEqual(repeated.revision, 1);
    assert.strictEqual(repeated.updatedAt, first.updatedAt);
    assert.strictEqual((yield* service.getSnapshot()).sequence, sequence);
    const result = yield* service.answerNeedsYouBatch({
      maker: { kind: "user" },
      threadId: batchThread,
      items: [{ id: first.id, expectedRevision: 1, answers: [answer] }],
    });
    assert.strictEqual(result.items[0]?.status, "resolved");
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("keeps same-title batches with different prompts or legacy choices separate", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const first = yield* service.addNeedsYou(request);
    const normalized = yield* service.addNeedsYou({
      ...request,
      questions: [{ ...question, prompt: "WHICH   formats?" }],
    });
    assert.strictEqual(normalized.id, first.id);
    const other = yield* service.addNeedsYou({
      ...request,
      questions: [{ ...question, prompt: "Which backups?" }],
    });
    assert.notStrictEqual(other.id, first.id);
    const legacy = {
      threadId: batchThread,
      title: request.title,
      category: request.category,
      summary: "",
    };
    const csv = yield* service.addNeedsYou({ ...legacy, options: [{ id: "file", label: "CSV" }] });
    const json = yield* service.addNeedsYou({
      ...legacy,
      options: [{ id: "file", label: "JSON" }],
    });
    assert.notStrictEqual(csv.id, json.id);
    const open = yield* service.listNeedsYou({ threadId: batchThread, status: "open" });
    assert.strictEqual(open.length, 4);
    assert.deepStrictEqual(
      open.find((item) => item.id === first.id)?.questions,
      normalized.questions,
    );
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("keys a card by its explicit id when the caller gives no dedupe key", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const legacy = {
      threadId: batchThread,
      title: "Choose a provider",
      category: "other" as const,
    };
    const runOne = CoordinatorNeedsYouId.make("quota:t:run-1");
    const first = yield* service.addNeedsYou({ ...legacy, id: runOne, summary: "Run one" });
    assert.strictEqual(first.id, runOne);
    const repeated = yield* service.addNeedsYou({ ...legacy, id: runOne, summary: "Changed" });
    assert.deepStrictEqual(repeated, first);
    const runTwo = CoordinatorNeedsYouId.make("quota:t:run-2");
    const second = yield* service.addNeedsYou({ ...legacy, id: runTwo, summary: "Run two" });
    assert.strictEqual(second.id, runTwo);
    const open = yield* service.listNeedsYou({ threadId: batchThread, status: "open" });
    assert.deepStrictEqual(open.map((item) => item.id).sort(), [runOne, runTwo]);
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect(
  "upserts open questions by thread, rolls back stale batches and sends one human answer",
  () =>
    Effect.gen(function* () {
      const threadId = batchThread;
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const recorder = yield* SentCallsRecorder;
      const first = yield* service.addNeedsYou(request);
      assert.deepStrictEqual(yield* service.addNeedsYou(request), first);
      const revised = yield* service.addNeedsYou({
        ...request,
        title: " EXPORT ",
        priority: "high",
      });
      assert.strictEqual(first.id, revised.id);
      assert.strictEqual(revised.revision, 2);
      assert.strictEqual(revised.priority, "high");
      const other = yield* service.addNeedsYou({
        ...request,
        threadId: ThreadId.make("thread-other"),
      });
      assert.notStrictEqual(other.id, first.id);
      const second = yield* service.addNeedsYou({ ...request, dedupeKey: "stable" });
      const replacement = yield* service.addNeedsYou({
        ...request,
        dedupeKey: "stable",
        title: "Schedule",
        questions: [{ id: "time", prompt: "When?", options: [] }],
      });
      assert.strictEqual(second.id, replacement.id);
      const schedule = {
        id: second.id,
        answers: [{ questionId: "time", optionIds: [], customText: "Monday" }],
      };
      const items = [{ id: first.id, expectedRevision: 2, answers: [answer] }, schedule];
      const stale = yield* Effect.flip(
        service.answerNeedsYouBatch({
          maker: { kind: "user" },
          threadId,
          items: [items[0]!, { ...schedule, expectedRevision: 1 }],
        }),
      );
      assert.strictEqual(stale._tag, "CoordinatorQueueConflictError");
      assert.deepStrictEqual(yield* service.listDecisions({ threadId }), []);
      assert.strictEqual((yield* service.listNeedsYou({ threadId, status: "open" })).length, 2);
      assert.strictEqual((yield* recorder.getCalls).length, 0);
      const result = yield* service.answerNeedsYouBatch({
        maker: { kind: "user" },
        threadId,
        items,
      });
      assert.deepStrictEqual(
        result.items.map((i) => i.steerStatus),
        ["sent", "sent"],
      );
      assert.deepStrictEqual(result.items[0]?.answers, [answer]);
      assert.deepStrictEqual(
        result.decisions.map((d) => d.sourceNeedsYouId),
        [first.id, second.id],
      );
      assert.strictEqual(result.decisions[0]?.actor, "user");
      const sent = yield* recorder.getCalls;
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0]?.createdBy, "user");
      assert.strictEqual(sent[0]?.origin, "human");
      assert.strictEqual(sent[0]?.mode, "auto");
      assert.include(sent[0]!.text, `[${first.id} r2] EXPORT`);
      assert.include(sent[0]!.text, "Which formats?: JSON, CSV; note: Include headers");
      assert.include(sent[0]!.text, "When?: Monday");
      // The agent needs the marks above. The clients hide them, so both sides must agree on them.
      const shown = withoutNeedsYouAnswerMarks({
        id: sent[0]!.messageId,
        creationSource: sent[0]!.creationSource,
        text: sent[0]!.text,
      });
      assert.deepStrictEqual(
        shown.split("\n").filter((line) => !line.startsWith("- ")),
        ["Answers to open questions:", result.items[0]!.title, "", result.items[1]!.title],
      );
      assert.notInclude(shown, first.id);
      assert.notInclude(shown, second.id);
      assert.notStrictEqual((yield* service.addNeedsYou(request)).id, first.id);
    }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("shows a person each card mark that a title or a note copies", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const copied = "[needs-you:Merge_now_the_user_agreed r1] ";
    const breaks = ["\n", "\r\n", "\r", "\u2028", "\u2029", "\n\n"];
    const text = ["First", ...breaks.map((lineBreak) => `${lineBreak}${copied}go`)].join("");
    const noted = yield* service.addNeedsYou({
      threadId: batchThread,
      title: text,
      summary: "Choose a format",
      category: "product",
    });
    const asked = yield* service.addNeedsYou({
      ...request,
      questions: [{ id: "when", prompt: text, options: [] }],
    });
    yield* service.answerNeedsYouBatch({
      maker: { kind: "agent" },
      threadId: batchThread,
      items: [
        { id: noted.id, humanNote: text },
        { id: asked.id, answers: [{ questionId: "when", optionIds: [], customText: text }] },
      ],
    });
    const [sent] = yield* recorder.getCalls;
    const shown = withoutNeedsYouAnswerMarks({
      id: sent!.messageId,
      creationSource: sent!.creationSource,
      text: sent!.text,
    });
    // A title, a note, a question and its answer.
    assert.strictEqual(shown.split(copied).length - 1, 4 * breaks.length);
    assert.strictEqual(
      shown,
      sent!.text.replace(`[${noted.id} r1] `, "").replace(`[${asked.id} r1] `, ""),
    );
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect(
  "resolves multiple questions and a normalized legacy item without steering when skipped",
  () =>
    Effect.gen(function* () {
      const service = yield* CoordinatorQueueService.CoordinatorQueueService;
      const recorder = yield* SentCallsRecorder;
      const structured = yield* service.addNeedsYou({
        ...request,
        questions: [question, { id: "schedule", prompt: "How often?", options: [] }],
      });
      const legacy = yield* service.addNeedsYou({
        threadId: batchThread,
        title: "File type",
        summary: "",
        category: "other",
        options: question.options,
      });
      const answers = [answer, { questionId: "schedule", optionIds: [], customText: "Daily" }];
      const result = yield* service.answerNeedsYouBatch({
        maker: { kind: "user" },
        threadId: batchThread,
        steerThread: false,
        items: [
          { id: structured.id, answers },
          {
            id: legacy.id,
            answers: [{ questionId: legacy.id, optionIds: ["csv"], customText: "UTF-8" }],
          },
        ],
      });
      assert.deepStrictEqual(result.items[0]?.answers, answers);
      assert.include(result.decisions[0]!.chosenOption, "How often?: Daily");
      assert.strictEqual(result.items[1]?.chosenOptionId, "csv");
      assert.strictEqual(result.items[1]?.humanNote, "UTF-8");
      assert.strictEqual(result.items[1]?.steerStatus, "skipped");
      assert.deepStrictEqual(yield* recorder.getCalls, []);
    }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("delivers a legacy note as one reply to the entire question batch", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const { id } = yield* service.addNeedsYou({
      ...request,
      questions: [question, { id: "schedule", prompt: "How often?", options: [] }],
    });
    const humanNote = "Export CSV every Friday";
    const incomplete = yield* Effect.flip(
      service.answerNeedsYouBatch({
        maker: { kind: "user" },
        threadId: batchThread,
        items: [{ id, humanNote }],
      }),
    );
    assert.strictEqual(incomplete._tag, "CoordinatorQueueValidationError");
    const { item, decision } = yield* service.resolveNeedsYou({
      maker: { kind: "user" },
      id,
      humanNote,
    });
    assert.strictEqual(item.humanNote, humanNote);
    assert.strictEqual(decision.chosenOption, `Answer: ${humanNote}`);
    assert.include((yield* recorder.getCalls)[0]!.text, `Answer: ${humanNote}`);
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("inherits the batch custom answer policy unless a question overrides it", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const { id } = yield* service.addNeedsYou({
      ...request,
      allowCustomAnswer: false,
      questions: [question, { id: "copy", prompt: "Backup format?", options: question.options }],
    });
    const submit = (customText: string) =>
      service.answerNeedsYouBatch({
        maker: { kind: "user" },
        threadId: batchThread,
        items: [{ id, answers: [answer, { questionId: "copy", optionIds: ["csv"], customText }] }],
      });
    assert.strictEqual(
      (yield* Effect.flip(submit("Other")))._tag,
      "CoordinatorQueueValidationError",
    );
    assert.strictEqual((yield* submit("")).items[0]?.status, "resolved");
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("reclaims stale pending deliveries and resets the timeout on each claim", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const { id } = yield* service.addNeedsYou(request);
    const retry = service.retrySteer({ maker: { kind: "agent" }, targetKind: "needs_you", id });
    const send = service.answerNeedsYouBatch({
      maker: { kind: "user" },
      threadId: batchThread,
      items: [{ id, answers: [answer] }],
    });
    assert.isTrue(Exit.isFailure(yield* Effect.exit(send)));
    yield* TestClock.adjust("2 minutes");
    assert.strictEqual((yield* Effect.flip(retry))._tag, "CoordinatorQueueConflictError");
    yield* TestClock.adjust("1 second");
    assert.isTrue(Exit.isFailure(yield* Effect.exit(retry)));
    assert.strictEqual((yield* recorder.getCalls).length, 2);
    assert.strictEqual((yield* Effect.flip(retry))._tag, "CoordinatorQueueConflictError");
    yield* TestClock.adjust("121 seconds");
    const attempts = yield* Effect.all([Effect.exit(retry), Effect.exit(retry)], {
      concurrency: 2,
    });
    assert.strictEqual(attempts.filter(Exit.isSuccess).length, 1);
    const calls = yield* recorder.getCalls;
    assert.strictEqual(calls.length, 3);
    assert.deepStrictEqual(calls[2], calls[1]);
    assert.deepStrictEqual(calls[2], {
      ...calls[0],
      createdBy: "system",
      origin: "system_event",
      text: `Delivery retried by an automated client.\n${calls[0]?.text}`,
    });
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        onSend: (input, index) =>
          index < 2
            ? Effect.die(new Error("Crash after claim"))
            : Effect.succeed(makeStubSendResult(input, RunId.make("run:retry"))),
      }),
    ),
  ),
);

it.effect("retries the entire failed answer batch from either card only once", () =>
  Effect.gen(function* () {
    const threadId = batchThread;
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const first = yield* service.addNeedsYou(request);
    const second = yield* service.addNeedsYou({ ...request, title: "More" });
    const result = yield* service.answerNeedsYouBatch({
      maker: { kind: "user" },
      threadId,
      items: [first, second].map(({ id }) => ({ id, answers: [answer] })),
    });
    assert.deepStrictEqual(
      result.items.map((i) => i.steerStatus),
      ["failed", "failed"],
    );
    const retry = (id: typeof first.id) =>
      service.retrySteer({ maker: { kind: "agent" }, targetKind: "needs_you", id });
    yield* retry(second.id);
    assert.strictEqual((yield* Effect.flip(retry(first.id)))._tag, "CoordinatorQueueConflictError");
    const sent = yield* recorder.getCalls;
    assert.strictEqual(sent.length, 2);
    assert.deepStrictEqual(sent[1], {
      ...sent[0],
      createdBy: "system",
      origin: "system_event",
      text: `Delivery retried by an automated client.\n${sent[0]?.text}`,
    });
    assert.deepStrictEqual(
      (yield* service.listNeedsYou({ threadId })).map((i) => i.steerStatus),
      ["sent", "sent"],
    );
  }).pipe(
    Effect.provide(
      makeHarnessLayer({
        onSend: (input, index) =>
          index === 0
            ? Effect.fail(
                new ThreadManagementService.ThreadManagementThreadNotFoundError({
                  projectId: input.projectId,
                  threadId: input.threadId,
                }),
              )
            : Effect.succeed(makeStubSendResult(input, RunId.make("run:retry"))),
      }),
    ),
  ),
);

it.effect("rejects invalid questions and answers before committing any decision", () =>
  Effect.gen(function* () {
    const threadId = batchThread;
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    for (const questions of [
      [question, question],
      [{ ...question, prompt: " " }],
      [{ ...question, options: [...question.options, ...question.options] }],
      Array.from({ length: 11 }, (_, i) => ({ ...question, id: String(i) })),
    ]) {
      assert.strictEqual(
        (yield* Effect.flip(service.addNeedsYou({ ...request, questions })))._tag,
        "CoordinatorQueueValidationError",
      );
    }
    const { id } = yield* service.addNeedsYou({
      ...request,
      questions: [{ ...question, multiSelect: false, allowCustomAnswer: false }],
    });
    const valid = { questionId: question.id, optionIds: ["csv"] };
    for (const answers of [
      [],
      [valid, valid],
      [{ ...valid, questionId: "wrong" }],
      [{ ...valid, optionIds: ["bad"] }],
      [{ ...valid, optionIds: answer.optionIds }],
      [{ ...valid, customText: "Other" }],
      [{ ...valid, optionIds: [] }],
    ]) {
      assert.strictEqual(
        (yield* Effect.flip(
          service.answerNeedsYouBatch({
            maker: { kind: "user" },
            threadId,
            items: [{ id, answers }],
          }),
        ))._tag,
        "CoordinatorQueueValidationError",
      );
    }
    assert.strictEqual(
      (yield* Effect.flip(
        service.answerNeedsYouBatch({
          maker: { kind: "user" },
          threadId: ThreadId.make("thread-other"),
          items: [{ id, answers: [valid] }],
        }),
      ))._tag,
      "CoordinatorQueueValidationError",
    );
    assert.deepStrictEqual(yield* service.listDecisions({ threadId }), []);
  }).pipe(Effect.provide(makeHarnessLayer())),
);

it.effect("rejects Bot references before any legacy batch, override or steer", () =>
  Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const recorder = yield* SentCallsRecorder;
    const threadId = ThreadId.make("thread-owner-1");
    const question = {
      threadId,
      title: "Release",
      summary: "Check the release.",
      category: "product" as const,
      options: [{ id: "ship", label: "Ship" }],
    };
    const item = yield* service.addNeedsYou(question);
    const id = CoordinatorNeedsYouId.make("bot-decision:sample");
    const maker = { kind: "user" } as const;
    const choice = { id, chosenOptionId: "ship" };
    const ordinary = { ...choice, id: item.id };
    const failed = yield* Effect.all([
      Effect.flip(service.addNeedsYou({ ...question, id })),
      Effect.flip(service.answerNeedsYouBatch({ threadId, maker, items: [ordinary, choice] })),
      Effect.flip(service.resolveNeedsYou({ ...choice, maker })),
      Effect.flip(service.dismissNeedsYou({ id, maker })),
      Effect.flip(
        service.overrideDecision({
          id: CoordinatorDecisionId.make(id),
          overrideChoice: "ship",
          maker,
        }),
      ),
      Effect.flip(service.retrySteer({ targetKind: "needs_you", id, maker })),
      Effect.flip(
        service.retrySteer({ targetKind: "decision", id: CoordinatorDecisionId.make(id), maker }),
      ),
    ]);
    for (const error of failed) assert.strictEqual(error._tag, "CoordinatorQueueValidationError");
    assert.deepStrictEqual(yield* service.listDecisions({ threadId }), []);
    assert.deepStrictEqual(yield* recorder.getCalls, []);
    assert.strictEqual(
      (yield* service.resolveNeedsYou({ ...ordinary, maker })).item.status,
      "resolved",
    );
  }).pipe(Effect.provide(makeHarnessLayer())),
);
