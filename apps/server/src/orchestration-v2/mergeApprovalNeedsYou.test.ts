import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CoordinatorDecisionItem,
  CoordinatorNeedsYouAnswer,
  CoordinatorNeedsYouCategory,
  CoordinatorNeedsYouId,
  CoordinatorNeedsYouOption,
  CoordinatorNeedsYouPriority,
  CoordinatorNeedsYouQuestion,
  CoordinatorNeedsYouStatus,
  CoordinatorQueueCounts,
  CoordinatorSteerDelivery,
  CoordinatorSteerStatus,
  CoordinatorVisualArtifact,
  CoordinatorWaitItem,
  ForwardCompatibleArray,
  type GovernanceApprovalRequiredError,
  type GovernanceError,
  GovernanceOperationError,
  IsoDateTime,
  MessageId,
  PositiveInt,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  resolveMessageEnvelope,
  type AwayAlertBatch,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type PullRequestDetail,
  type ThreadConstitutionUpdateInput,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ordinaryThreadAuthority } from "../../testkit/OrdinaryThreadAuthority.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as AlertEventIds from "../notifications/AlertEventIds.ts";
import * as AwayAlertOverlay from "../notifications/AwayAlertOverlay.ts";
import * as AwayAlertService from "../notifications/AwayAlertService.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as EventSink from "./EventSink.ts";
import {
  CHECK_APP_ID,
  HEAD_SHA,
  ORCH,
  OWNER,
  OWNER_B,
  PR_URL,
  USER,
  agent,
  makeFakeForge,
  makeFakeReviewer,
  makeGovernanceLayer,
  type FakeForge,
} from "./governance.testkit.ts";
import * as HumanPresenceService from "./HumanPresenceService.ts";
import { MainMergeGateService } from "./MainMergeGateService.ts";
import {
  MERGE_APPROVAL_APPROVE_OPTION_ID,
  MERGE_APPROVAL_DECLINE_OPTION_ID,
  mergeApprovalNeedsYouId,
} from "./mergeApprovalNeedsYou.ts";
import * as NeedsYouGateService from "./NeedsYouGateService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import * as PullRequestWatchStateStore from "./PullRequestWatchStateStore.ts";
import { ThreadConstitutionService } from "./ThreadConstitutionService.ts";
import { ThreadGovernanceService } from "./ThreadGovernanceService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const PROJECT_ID = ProjectId.make("project-widgets");
const PR_URL_2 = "https://github.com/acme/widgets/pull/8";

interface SentMessage {
  readonly threadId: ThreadId;
  readonly text: string;
  readonly createdBy: string;
  readonly origin: string;
  readonly mergeOverride: string | undefined;
}

const makeStubSendResult = (
  input: ThreadManagementService.ThreadManagementSendInput,
  index: number,
): ThreadManagementService.ThreadManagementSendResult => {
  const now = DateTime.makeUnsafe("2026-12-24T00:00:00.000Z");
  const runId = RunId.make(`run:merge-ny:${index}`);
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
    ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
    createdAt: now,
    updatedAt: now,
  };
  const run: OrchestrationV2Run = {
    id: runId,
    threadId: input.threadId,
    ordinal: index,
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
    dispatch: { sequence: index, storedEvents: [] },
    message,
    run,
    turnItem: null,
    delivery: "steered",
  };
};

const makeStack = (forge: FakeForge, sentRef?: Ref.Ref<ReadonlyArray<SentMessage>>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sent = sentRef ?? (yield* Ref.make<ReadonlyArray<SentMessage>>([]));
      const governance = makeGovernanceLayer({ forge, reviewer: makeFakeReviewer() });
      const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
        botAuthority: ordinaryThreadAuthority,
        getThreadShell: (threadId: ThreadId) =>
          Effect.succeed({ ...liveThreadShell(threadId), projectId: PROJECT_ID }),
        sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
          Effect.gen(function* () {
            const index = (yield* Ref.get(sent)).length + 1;
            const envelope = resolveMessageEnvelope({
              createdBy: input.createdBy,
              creationSource: input.creationSource,
              ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
            });
            yield* Ref.update(sent, (all) => [
              ...all,
              {
                threadId: input.threadId,
                text: input.text,
                createdBy: input.createdBy,
                origin: envelope.origin,
                mergeOverride: envelope.origin === "human" ? envelope.mergeOverride : undefined,
              },
            ]);
            return makeStubSendResult(input, index);
          }),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

      const base = Layer.mergeAll(
        governance,
        layerThreads,
        NodeCrypto.layerSecureRandom,
        ServerConfig.layerTest(process.cwd(), { prefix: "deva-merge-ny-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      return CoordinatorQueueService.layer.pipe(Layer.provideMerge(base));
    }),
  );

const updateRole = (input: ThreadConstitutionUpdateInput) =>
  Effect.flatMap(ThreadConstitutionService, (service) => service.update(input, USER));

const expectApprovalRequired = (error: GovernanceError): GovernanceApprovalRequiredError => {
  if (error._tag !== "GovernanceApprovalRequiredError") {
    return assert.fail(`Expected GovernanceApprovalRequiredError, got ${error._tag}`);
  }
  return error;
};

const LegacyNeedsYouItem = Schema.Struct({
  id: CoordinatorNeedsYouId,
  threadId: ThreadId,
  projectId: Schema.NullOr(ProjectId),
  title: TrimmedNonEmptyString,
  summary: Schema.String,
  category: CoordinatorNeedsYouCategory,
  priority: CoordinatorNeedsYouPriority,
  options: Schema.Array(CoordinatorNeedsYouOption),
  questions: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouQuestion)),
  dedupeKey: Schema.optionalKey(Schema.NullOr(TrimmedNonEmptyString)),
  revision: Schema.optionalKey(PositiveInt),
  answers: Schema.optionalKey(Schema.Array(CoordinatorNeedsYouAnswer)),
  allowCustomAnswer: Schema.Boolean,
  defaultTaken: Schema.NullOr(Schema.String),
  visualArtifact: Schema.NullOr(CoordinatorVisualArtifact),
  status: CoordinatorNeedsYouStatus,
  chosenOptionId: Schema.NullOr(TrimmedNonEmptyString),
  humanNote: Schema.NullOr(Schema.String),
  steerStatus: CoordinatorSteerStatus,
  steerDelivery: Schema.NullOr(CoordinatorSteerDelivery),
  steerRunId: Schema.NullOr(RunId),
  steerError: Schema.NullOr(Schema.String),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  resolvedAt: Schema.NullOr(IsoDateTime),
});
const LegacySnapshot = Schema.Struct({
  sequence: Schema.Int,
  counts: CoordinatorQueueCounts,
  waits: ForwardCompatibleArray(CoordinatorWaitItem),
  needsYou: ForwardCompatibleArray(LegacyNeedsYouItem),
  decisions: ForwardCompatibleArray(CoordinatorDecisionItem),
});
const decodeLegacySnapshot = Schema.decodeUnknownEffect(LegacySnapshot);

const openMainApproval = (prUrl = PR_URL, headSha = HEAD_SHA) =>
  Effect.gen(function* () {
    const governance = yield* ThreadGovernanceService;
    yield* updateRole({ threadId: OWNER, threadRole: "owner" });
    const error = expectApprovalRequired(
      yield* Effect.flip(
        governance.executeMerge(agent(OWNER), { threadId: OWNER, prUrl, headSha }),
      ),
    );
    return error.approvalId;
  });

describe("merge approval in Needs You", () => {
  it.effect(
    "surfaces a main approval in list, snapshot, counts, and live stream while keeping the chat card",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;
          const streamQueue = yield* Queue.unbounded<number>();
          const subFiber = yield* queues.subscribe().pipe(
            Stream.runForEach((snap) => Queue.offer(streamQueue, snap.counts.openNeedsYou)),
            Effect.forkChild({ startImmediately: true }),
          );
          assert.strictEqual(yield* Queue.take(streamQueue), 0);

          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);
          assert.strictEqual(yield* Queue.take(streamQueue), 1);

          const listed = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(listed.length, 1);
          const item = listed[0]!;
          assert.strictEqual(item.id, itemId);
          assert.strictEqual(item.title, "Merge #7 into main, widgets");
          assert.include(item.summary, "acme/widgets: Add the widget cache");
          assert.include(item.summary, "50 lines, 1 of 1 checks");
          assert.include(item.summary, "Why you:");
          assert.strictEqual(item.allowCustomAnswer, false);
          assert.isUndefined(item.questions);
          assert.strictEqual(item.revision, 1);
          assert.deepStrictEqual(
            item.options.map((option) => ({ id: option.id, label: option.label })),
            [
              { id: MERGE_APPROVAL_APPROVE_OPTION_ID, label: "Approve once" },
              { id: MERGE_APPROVAL_DECLINE_OPTION_ID, label: "Decline" },
            ],
          );
          assert.strictEqual(item.mergeApproval?.approvalId, approvalId);
          assert.strictEqual(item.mergeApproval?.repository, "acme/widgets");
          assert.strictEqual(item.mergeApproval?.headSha, HEAD_SHA);
          assert.strictEqual(item.mergeApproval?.lastError, null);

          const snap = yield* queues.getSnapshot();
          assert.strictEqual(snap.counts.openNeedsYou, 1);
          assert.strictEqual(snap.needsYou[0]?.id, itemId);

          // The chat card still receives its pending mainRequest details.
          const approvals = yield* governance.listApprovals({ threadId: OWNER, status: "pending" });
          assert.strictEqual(approvals.length, 1);
          assert.strictEqual(approvals[0]?.mainRequest?.prTitle, "Add the widget cache");

          yield* Fiber.interrupt(subFiber);
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "approves and merges in one call through resolveNeedsYou and answerNeedsYouBatch and sends a non-human notice",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        const sent = yield* Ref.make<ReadonlyArray<SentMessage>>([]);
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);

          const batchResult = yield* queues.answerNeedsYouBatch({
            maker: USER,
            threadId: OWNER,
            items: [
              {
                id: itemId,
                expectedRevision: 1,
                answers: [{ questionId: itemId, optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID] }],
              },
            ],
          });
          assert.strictEqual(batchResult.items[0]?.status, "resolved");
          assert.strictEqual(batchResult.decisions[0]?.actor, "user");
          assert.strictEqual(forge.merges.length, 1);
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
          assert.strictEqual((yield* queues.getSnapshot()).counts.openNeedsYou, 0);

          const messages = yield* Ref.get(sent);
          assert.strictEqual(messages.length, 1);
          assert.strictEqual(messages[0]?.createdBy, "system");
          assert.strictEqual(messages[0]?.origin, "system_event");
          assert.isUndefined(messages[0]?.mergeOverride);
          assert.include(messages[0]!.text, "Merged PR #7");
        }).pipe(Effect.provide(makeStack(forge, sent)));
      }),
  );

  it.effect("declines via resolveNeedsYou and dismissNeedsYou without merging", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      const sent = yield* Ref.make<ReadonlyArray<SentMessage>>([]);
      return yield* Effect.gen(function* () {
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const firstId = yield* openMainApproval();
        const resolved = yield* queues.resolveNeedsYou({
          maker: USER,
          id: mergeApprovalNeedsYouId(firstId),
          chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
        });
        assert.strictEqual(resolved.item.status, "dismissed");
        assert.strictEqual(forge.merges.length, 0);
        assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);

        const secondId = yield* openMainApproval(PR_URL_2);
        const dismissed = yield* queues.dismissNeedsYou({
          maker: USER,
          id: mergeApprovalNeedsYouId(secondId),
        });
        assert.strictEqual(dismissed.item.status, "dismissed");
        assert.strictEqual(forge.merges.length, 0);
        assert.strictEqual((yield* Ref.get(sent)).length, 2);
        assert.isTrue((yield* Ref.get(sent)).every((msg) => msg.origin === "system_event"));
      }).pipe(Effect.provide(makeStack(forge, sent)));
    }),
  );

  it.effect(
    "refuses agents, missing maker, custom text, notes, and unknown options while keeping the approval open",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);

          const assertFailed = <A, E>(effect: Effect.Effect<A, E>) =>
            Effect.map(Effect.exit(effect), (exit) => assert.isTrue(Exit.isFailure(exit)));

          yield* assertFailed(
            queues.resolveNeedsYou({
              maker: agent(OWNER),
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          yield* assertFailed(
            queues.answerNeedsYouBatch({
              maker: agent(OWNER),
              threadId: OWNER,
              items: [
                {
                  id: itemId,
                  answers: [{ questionId: itemId, optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID] }],
                },
              ],
            }),
          );
          yield* assertFailed(queues.dismissNeedsYou({ maker: agent(OWNER), id: itemId }));
          yield* assertFailed(queues.dismissNeedsYou({ id: itemId }));
          yield* assertFailed(
            queues.resolveNeedsYou({
              maker: undefined as never,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          yield* assertFailed(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
              humanNote: "merge fast",
            }),
          );
          yield* assertFailed(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              humanNote: "approve",
            }),
          );
          yield* assertFailed(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: "something_else",
            }),
          );
          yield* assertFailed(
            queues.answerNeedsYouBatch({
              maker: USER,
              threadId: OWNER,
              items: [
                {
                  id: itemId,
                  answers: [
                    {
                      questionId: itemId,
                      optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID],
                      customText: "extra note",
                    },
                  ],
                },
              ],
            }),
          );
          yield* assertFailed(
            queues.dismissNeedsYou({ maker: USER, id: itemId, humanNote: "not now" }),
          );
          assert.strictEqual(forge.merges.length, 0);
          const open = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(open.length, 1);
          assert.strictEqual(open[0]?.id, itemId);
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect("refuses approval after a new commit and expires the old item", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      const sent = yield* Ref.make<ReadonlyArray<SentMessage>>([]);
      return yield* Effect.gen(function* () {
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const approvalId = yield* openMainApproval();
        const itemId = mergeApprovalNeedsYouId(approvalId);

        forge.pr = { ...forge.pr, headSha: "d".repeat(40) };
        const error = yield* Effect.flip(
          queues.resolveNeedsYou({
            maker: USER,
            id: itemId,
            chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
          }),
        );
        assert.strictEqual(error._tag, "CoordinatorQueueConflictError");
        assert.include(error.message, "Request the merge again for commit");
        assert.strictEqual(forge.merges.length, 0);
        assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
        const messages = yield* Ref.get(sent);
        assert.strictEqual(messages.length, 1);
        assert.include(messages[0]!.text, "Request the merge again for commit");
      }).pipe(Effect.provide(makeStack(forge, sent)));
    }),
  );

  it.effect("runs one merge when two approvals arrive at the same time", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      forge.onMerge = (pr, headSha) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          forge.merges.push({ prUrl: pr.prUrl, headSha });
          return { mergeCommitSha: "c".repeat(40) };
        });

      return yield* Effect.gen(function* () {
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const approvalId = yield* openMainApproval();
        const itemId = mergeApprovalNeedsYouId(approvalId);

        const first = yield* Effect.forkChild(
          Effect.exit(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          ),
        );
        yield* Deferred.await(entered);
        const second = yield* Effect.exit(
          queues.resolveNeedsYou({
            maker: USER,
            id: itemId,
            chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
          }),
        );
        yield* Deferred.succeed(release, undefined);
        const firstExit = yield* Fiber.join(first);

        assert.isTrue(Exit.isSuccess(firstExit));
        assert.isTrue(Exit.isFailure(second));
        assert.strictEqual(forge.merges.length, 1);
      }).pipe(Effect.provide(makeStack(forge)));
    }),
  );

  it.effect("chat card and Needs You approving at the same time produce one merge", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      forge.onMerge = (pr, headSha) =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(release);
          forge.merges.push({ prUrl: pr.prUrl, headSha });
          return { mergeCommitSha: "c".repeat(40) };
        });

      return yield* Effect.gen(function* () {
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const governance = yield* ThreadGovernanceService;
        const approvalId = yield* openMainApproval();
        const itemId = mergeApprovalNeedsYouId(approvalId);

        const needsYouFiber = yield* Effect.forkChild(
          Effect.exit(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          ),
        );
        yield* Deferred.await(entered);

        const chatCardExit = yield* Effect.exit(
          governance.decideApproval(USER, { approvalId, decision: "approved" }).pipe(
            Effect.andThen(
              governance.executeMerge(USER, {
                threadId: OWNER,
                prUrl: PR_URL,
                headSha: HEAD_SHA,
                approvalId,
              }),
            ),
          ),
        );
        yield* Deferred.succeed(release, undefined);
        const needsYouExit = yield* Fiber.join(needsYouFiber);

        assert.isTrue(Exit.isSuccess(needsYouExit));
        assert.isTrue(Exit.isFailure(chatCardExit));
        assert.strictEqual(forge.merges.length, 1);
      }).pipe(Effect.provide(makeStack(forge)));
    }),
  );

  it.effect(
    "refuses decline and dismiss while a merge is running and completes if interrupted",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        forge.onMerge = (pr, headSha) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            forge.merges.push({ prUrl: pr.prUrl, headSha });
            return { mergeCommitSha: "c".repeat(40) };
          });

        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;
          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);

          const mergeFiber = yield* Effect.forkChild(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          yield* Deferred.await(entered);

          assert.isTrue(
            Exit.isFailure(yield* Effect.exit(queues.dismissNeedsYou({ maker: USER, id: itemId }))),
          );
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                queues.resolveNeedsYou({
                  maker: USER,
                  id: itemId,
                  chosenOptionId: MERGE_APPROVAL_DECLINE_OPTION_ID,
                }),
              ),
            ),
          );
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                governance.decideApproval(USER, { approvalId, decision: "rejected" }),
              ),
            ),
          );

          // Interruption simulates a dropped phone connection after the merge was claimed.
          const interruptFiber = yield* Effect.forkChild(Fiber.interrupt(mergeFiber));
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(interruptFiber);

          assert.strictEqual(forge.merges.length, 1);
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "decline committing before merge prevents the merge and two capping Owners voting at once still both count",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;

          // Order B: decline commits first, then a merge attempt sees rejected and merges nothing.
          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);
          yield* governance.decideApproval(USER, { approvalId, decision: "rejected" });
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                queues.resolveNeedsYou({
                  maker: USER,
                  id: itemId,
                  chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
                }),
              ),
            ),
          );
          assert.strictEqual(forge.merges.length, 0);

          // Two capping Owners voting concurrently on an Orch approval both count.
          forge.pr = { ...forge.pr, baseRef: "integration", prUrl: PR_URL_2, number: 8 };
          yield* updateRole({ threadId: OWNER, threadRole: "owner" });
          yield* updateRole({ threadId: OWNER_B, threadRole: "owner" });
          yield* updateRole({
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [
              { ownerThreadId: OWNER, orchMergeMode: "report_to_owner" },
              { ownerThreadId: OWNER_B, orchMergeMode: "report_to_owner" },
            ],
          });
          const orchErr = expectApprovalRequired(
            yield* Effect.flip(
              governance.executeMerge(agent(ORCH), {
                threadId: ORCH,
                prUrl: PR_URL_2,
                headSha: HEAD_SHA,
              }),
            ),
          );
          const orchApprovalId = orchErr.approvalId;

          const [voteA, voteB] = yield* Effect.all(
            [
              governance.decideApproval(agent(OWNER), {
                approvalId: orchApprovalId,
                decision: "approved",
              }),
              governance.decideApproval(agent(OWNER_B), {
                approvalId: orchApprovalId,
                decision: "approved",
              }),
            ],
            { concurrency: "unbounded" },
          );
          assert.isTrue(voteA.status === "approved" || voteB.status === "approved");
          const [stored] = yield* governance.listApprovals({ threadId: ORCH, status: "approved" });
          assert.strictEqual(stored?.id, orchApprovalId);
          assert.deepStrictEqual(stored?.ownerDecisions, {
            [OWNER]: "approved",
            [OWNER_B]: "approved",
          });
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "keeps the item open with sanitized cause on paused gate or merge failure and merges on retry",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        const sent = yield* Ref.make<ReadonlyArray<SentMessage>>([]);
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;
          const approvalId = yield* openMainApproval();
          const itemId = mergeApprovalNeedsYouId(approvalId);

          yield* governance.setKillSwitch(USER, { paused: true });
          const pausedErr = yield* Effect.flip(
            queues.resolveNeedsYou({
              maker: USER,
              id: itemId,
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          assert.strictEqual(pausedErr._tag, "CoordinatorQueueConflictError");
          const [openAfterPause] = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(openAfterPause?.revision, 1);
          assert.include(openAfterPause?.summary ?? "", "NOT MERGED:");
          assert.include(openAfterPause?.summary ?? "", "Pause main merges is on");
          assert.strictEqual(openAfterPause?.mergeApproval?.lastErrorCode, "main_merges_paused");
          assert.strictEqual((yield* Ref.get(sent)).length, 1);

          // A second failure with the same cause sends no duplicate thread notice.
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                queues.resolveNeedsYou({
                  maker: USER,
                  id: itemId,
                  chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
                }),
              ),
            ),
          );
          assert.strictEqual((yield* Ref.get(sent)).length, 1);

          // A new cause with a secret and CLI command is sanitized and notifies once.
          yield* governance.setKillSwitch(USER, { paused: false });
          forge.fail = new Set(["merge"]);
          forge.failureDetail =
            "HTTP 405 gh api PUT repos/acme/widgets/pulls/7/merge failed with ghp_secret1234567890abcde";
          forge.failureCauseCode = "github_merge_refused";
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                queues.resolveNeedsYou({
                  maker: USER,
                  id: itemId,
                  chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
                }),
              ),
            ),
          );
          const [openAfterForgeErr] = yield* queues.listNeedsYou({ status: "open" });
          assert.isNotNull(openAfterForgeErr?.mergeApproval?.lastError);
          assert.notInclude(openAfterForgeErr!.mergeApproval!.lastError!, "ghp_secret");
          assert.notInclude(openAfterForgeErr!.mergeApproval!.lastError!, "gh api");
          assert.isAtMost(openAfterForgeErr!.mergeApproval!.lastError!.length, 200);
          assert.strictEqual((yield* Ref.get(sent)).length, 2);

          // Retry after fixing succeeds.
          forge.fail = new Set();
          forge.failureCauseCode = undefined;
          const ok = yield* queues.resolveNeedsYou({
            maker: USER,
            id: itemId,
            chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
          });
          assert.strictEqual(ok.item.status, "resolved");
          assert.strictEqual(forge.merges.length, 1);
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
        }).pipe(Effect.provide(makeStack(forge, sent)));
      }),
  );

  it.effect(
    "treats a failed forge.merge as success when re-read shows merged and keeps item open when unknown",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const mergedId = yield* openMainApproval();
          forge.onMerge = () =>
            Effect.suspend(() => {
              forge.pr = { ...forge.pr, state: "merged" };
              return Effect.fail(
                new GovernanceOperationError({ operation: "forge.merge", detail: "timeout" }),
              );
            });
          const result = yield* queues.resolveNeedsYou({
            maker: USER,
            id: mergeApprovalNeedsYouId(mergedId),
            chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
          });
          assert.strictEqual(result.item.status, "resolved");
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);

          // When re-read also fails, keep the item open with an unknown-result cause.
          forge.pr = { ...forge.pr, state: "open", prUrl: PR_URL_2, number: 8 };
          forge.onMerge = undefined;
          const unknownId = yield* openMainApproval(PR_URL_2);
          forge.onMerge = () =>
            Effect.suspend(() => {
              forge.fail = new Set(["readPullRequest"]);
              return Effect.fail(
                new GovernanceOperationError({ operation: "forge.merge", detail: "timeout" }),
              );
            });
          const err = yield* Effect.flip(
            queues.resolveNeedsYou({
              maker: USER,
              id: mergeApprovalNeedsYouId(unknownId),
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          assert.strictEqual(err._tag, "CoordinatorQueueConflictError");
          assert.include(err.message, "could not read GitHub again to confirm the result");
          const [stillOpen] = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(stillOpen?.id, mergeApprovalNeedsYouId(unknownId));
          assert.include(
            stillOpen?.summary ?? "",
            "could not read GitHub again to confirm the result",
          );
          assert.strictEqual(stillOpen?.mergeApproval?.lastErrorCode, "merge_outcome_unknown");

          // If the PR merged at a different head commit, expire the approval and fail.
          forge.fail = new Set();
          forge.onMerge = undefined;
          const pr3 = "https://github.com/acme/widgets/pull/9";
          forge.pr = { ...forge.pr, state: "open", prUrl: pr3, number: 9, headSha: HEAD_SHA };
          const otherHeadId = yield* openMainApproval(pr3);
          const newerSha = "d".repeat(40);
          forge.onMerge = () =>
            Effect.suspend(() => {
              forge.pr = { ...forge.pr, state: "merged", headSha: newerSha };
              return Effect.fail(
                new GovernanceOperationError({ operation: "forge.merge", detail: "conflict" }),
              );
            });
          const otherHeadErr = yield* Effect.flip(
            queues.resolveNeedsYou({
              maker: USER,
              id: mergeApprovalNeedsYouId(otherHeadId),
              chosenOptionId: MERGE_APPROVAL_APPROVE_OPTION_ID,
            }),
          );
          assert.strictEqual(otherHeadErr._tag, "CoordinatorQueueConflictError");
          assert.include(otherHeadErr.message, newerSha.slice(0, 7));
          assert.include(otherHeadErr.message, "instead of the approved commit");
          const openAfter = yield* queues.listNeedsYou({ status: "open" });
          assert.isFalse(
            openAfter.some((item) => item.id === mergeApprovalNeedsYouId(otherHeadId)),
          );
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect("releases the daily cap slot when both forge.merge and the follow-up read fail", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      return yield* Effect.gen(function* () {
        const governance = yield* ThreadGovernanceService;
        const gate = yield* MainMergeGateService;
        yield* updateRole({
          threadId: OWNER,
          threadRole: "owner",
          mainMergeGrant: { preset: "strict", allowedCheckAppIds: [CHECK_APP_ID] },
        });
        forge.onMerge = () =>
          Effect.suspend(() => {
            forge.fail = new Set(["readPullRequest"]);
            return Effect.fail(
              new GovernanceOperationError({ operation: "forge.merge", detail: "network down" }),
            );
          });
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(
              governance.executeMerge(agent(OWNER), {
                threadId: OWNER,
                prUrl: PR_URL,
                headSha: HEAD_SHA,
              }),
            ),
          ),
        );
        assert.strictEqual(yield* gate.mergesToday(OWNER), 0);
      }).pipe(Effect.provide(makeStack(forge)));
    }),
  );

  it.effect(
    "post-merge decision persistence failure logs and still returns merged and continues later merges",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const firstId = yield* openMainApproval(PR_URL);
          forge.pr = { ...forge.pr, prUrl: PR_URL_2, number: 8 };
          const secondId = yield* openMainApproval(PR_URL_2);

          // Force coordinator_decisions inserts to fail after the merge succeeds.
          yield* sql`
            CREATE TRIGGER fail_decision_insert
            BEFORE INSERT ON coordinator_decisions
            BEGIN
              SELECT RAISE(ABORT, 'simulated decision write failure');
            END
          `;
          const batch = yield* queues.answerNeedsYouBatch({
            maker: USER,
            threadId: OWNER,
            items: [
              {
                id: mergeApprovalNeedsYouId(firstId),
                answers: [
                  {
                    questionId: mergeApprovalNeedsYouId(firstId),
                    optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID],
                  },
                ],
              },
              {
                id: mergeApprovalNeedsYouId(secondId),
                answers: [
                  {
                    questionId: mergeApprovalNeedsYouId(secondId),
                    optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID],
                  },
                ],
              },
            ],
          });
          yield* sql`DROP TRIGGER fail_decision_insert`;
          assert.strictEqual(forge.merges.length, 2);
          assert.strictEqual(batch.items.length, 2);
          assert.strictEqual(batch.items[0]?.status, "resolved");
          assert.strictEqual(batch.items[1]?.status, "resolved");
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "handles mixed batches: rejects invalid whole batch, keeps normal answer on failed merge, and retries cleanly",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;
          const normal = yield* queues.addNeedsYou({
            threadId: OWNER,
            title: "Pick cache size",
            summary: "Choose limit",
            category: "architecture",
            options: [{ id: "small", label: "Small" }],
          });
          const approvalId = yield* openMainApproval();
          const mergeId = mergeApprovalNeedsYouId(approvalId);

          // An invalid merge answer in a mixed batch saves nothing.
          assert.isTrue(
            Exit.isFailure(
              yield* Effect.exit(
                queues.answerNeedsYouBatch({
                  maker: USER,
                  threadId: OWNER,
                  items: [
                    {
                      id: normal.id,
                      answers: [{ questionId: normal.id, optionIds: ["small"] }],
                    },
                    {
                      id: mergeId,
                      answers: [
                        {
                          questionId: mergeId,
                          optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID],
                          customText: "bad",
                        },
                      ],
                    },
                  ],
                }),
              ),
            ),
          );
          assert.strictEqual((yield* queues.listNeedsYou({ status: "open" })).length, 2);

          // With a paused gate, the normal answer commits and the failed merge stays open.
          yield* governance.setKillSwitch(USER, { paused: true });
          const mixed = yield* queues.answerNeedsYouBatch({
            maker: USER,
            threadId: OWNER,
            items: [
              {
                id: normal.id,
                answers: [{ questionId: normal.id, optionIds: ["small"] }],
              },
              {
                id: mergeId,
                answers: [{ questionId: mergeId, optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID] }],
              },
            ],
          });
          assert.strictEqual(mixed.items[0]?.status, "resolved");
          assert.strictEqual(mixed.items[1]?.status, "open");
          assert.include(mixed.items[1]?.summary ?? "", "NOT MERGED:");
          assert.strictEqual(mixed.decisions.length, 1);

          // Unpausing and retrying only the merge item succeeds without duplicating the normal decision.
          yield* governance.setKillSwitch(USER, { paused: false });
          const retry = yield* queues.answerNeedsYouBatch({
            maker: USER,
            threadId: OWNER,
            items: [
              {
                id: mergeId,
                answers: [{ questionId: mergeId, optionIds: [MERGE_APPROVAL_APPROVE_OPTION_ID] }],
              },
            ],
          });
          assert.strictEqual(retry.items[0]?.status, "resolved");
          assert.strictEqual((yield* queues.listDecisions({ threadId: OWNER })).length, 2);
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "shows Orch approvals with no Owner and hides Orch approvals with a capping Owner",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        forge.pr = { ...forge.pr, baseRef: "integration" };
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;

          // Capped Orch approval stays out of Needs You and uses capping-Owner error text.
          yield* updateRole({
            threadId: ORCH,
            threadRole: "orch",
            stakeholders: [{ ownerThreadId: OWNER_B, orchMergeMode: "report_to_owner" }],
          });
          const cappedError = expectApprovalRequired(
            yield* Effect.flip(
              governance.executeMerge(agent(ORCH), {
                threadId: ORCH,
                prUrl: PR_URL,
                headSha: HEAD_SHA,
              }),
            ),
          );
          assert.strictEqual(cappedError.inNeedsYou, false);
          assert.include(cappedError.message, "Stakeholder Owner approval request");
          assert.notInclude(cappedError.message, "Needs You");
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
          assert.strictEqual((yield* queues.getSnapshot()).counts.openNeedsYou, 0);

          // Unowned Orch approval shows in Needs You with details, Needs You text, and without mainRequest.
          forge.pr = { ...forge.pr, prUrl: PR_URL_2, number: 8 };
          yield* updateRole({ threadId: ORCH, threadRole: "orch", stakeholders: [] });
          const unownedError = expectApprovalRequired(
            yield* Effect.flip(
              governance.executeMerge(agent(ORCH), {
                threadId: ORCH,
                prUrl: PR_URL_2,
                headSha: HEAD_SHA,
              }),
            ),
          );
          assert.strictEqual(unownedError.inNeedsYou, true);
          assert.include(unownedError.message, "in Needs You");
          assert.include(unownedError.message, "Do not add a deva_needs_you card");
          const unownedId = unownedError.approvalId;
          const open = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(open.length, 1);
          assert.strictEqual(open[0]?.id, mergeApprovalNeedsYouId(unownedId));
          assert.strictEqual(open[0]?.title, "Merge #8 into integration, widgets");
          assert.include(open[0]?.summary ?? "", "50 lines, 1 of 1 checks");
          const rows = yield* governance.listApprovals({ threadId: ORCH, status: "pending" });
          const unownedRow = rows.find((row) => row.id === unownedId);
          assert.isUndefined(unownedRow?.mainRequest);
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect("shows pre-upgrade open approvals after restart and decodes on old clients", () =>
    Effect.gen(function* () {
      const forge = makeFakeForge();
      return yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
        const legacyMainNote = JSON.stringify({
          prNumber: 7,
          prTitle: "Legacy PR",
          changedLines: 12,
          checksPassed: 2,
          checksTotal: 2,
          reasons: ["Human only"],
        });
        yield* sql`
          INSERT INTO governance_merge_approvals (
            id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
            owner_decisions_json, status, created_at, decision_note
          ) VALUES
            ('legacy-main', ${OWNER}, ${PR_URL}, ${HEAD_SHA}, 'main', '[]', '{}', 'pending', '2026-12-20T00:00:00.000Z', ${legacyMainNote}),
            ('legacy-orch', ${ORCH}, ${PR_URL_2}, ${HEAD_SHA}, 'integration', '[]', '{}', 'pending', '2026-12-20T00:01:00.000Z', NULL)
        `;

        const snap = yield* queues.getSnapshot();
        assert.strictEqual(snap.counts.openNeedsYou, 2);
        assert.deepStrictEqual(
          snap.needsYou.map((item) => item.id).toSorted(),
          [
            mergeApprovalNeedsYouId("legacy-main"),
            mergeApprovalNeedsYouId("legacy-orch"),
          ].toSorted(),
        );

        // Pre-PR1 client schema without mergeApproval decodes the snapshot cleanly.
        const wire = JSON.parse(JSON.stringify(snap)) as unknown;
        const decoded = yield* decodeLegacySnapshot(wire);
        assert.strictEqual(decoded.needsYou.length, 2);
        assert.strictEqual(decoded.needsYou[0]?.options.length, 2);
      }).pipe(Effect.provide(makeStack(forge)));
    }),
  );

  it.effect(
    "reconciles external PR close/merge/head move via PullRequestWatchReactor without expiring on cached old heads",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        let fpState: "open" | "closed" | "merged" = "open";
        let fpHead = HEAD_SHA;
        let detailCalls = 0;

        const stack = makeStack(forge);
        const makeReactorLayer = Layer.mergeAll(
          PullRequestWatchStateStore.layer,
          Layer.succeed(Orchestrator.OrchestratorV2, {
            botAuthority: ordinaryThreadAuthority,
            streamDomainEvents: Stream.empty,
            dispatch: () => Effect.void,
          } as unknown as Orchestrator.OrchestratorV2["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            botAuthority: ordinaryThreadAuthority,
            getThreadsWithPullRequests: () => Effect.succeed([]),
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed({ ...liveThreadShell(threadId), projectId: PROJECT_ID }),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        ).pipe(Layer.provideMerge(stack));

        const layerWatch = PullRequestWatchReactor.makeWithSource({
          detail: () =>
            Effect.sync(() => {
              detailCalls += 1;
              return { state: fpState, headSha: fpHead, baseBranch: "main" } as PullRequestDetail;
            }),
          activity: () => Effect.die("unused"),
          threadComments: () => Effect.die("unused"),
          checks: () => Effect.succeed(null),
          pollsChecks: () => false,
          watchFingerprint: () =>
            Effect.succeed({
              status: `${fpState} ${fpHead}`,
              remarks: "0",
              state: fpState,
              headSha: fpHead,
            }),
          invalidate: () => Effect.void,
          changes: () => Effect.succeed(Stream.empty),
          withSharedProjectReads: (effect) => effect,
        });

        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const governance = yield* ThreadGovernanceService;
          const reactor = yield* layerWatch;

          // Approval opened at newHead while cached fingerprint still reports the old HEAD_SHA.
          const newHead = "d".repeat(40);
          forge.pr = { ...forge.pr, headSha: newHead };
          const approvalId = yield* openMainApproval(PR_URL, newHead);
          const readsBeforeSweep = forge.prReads;

          // Cached old head in fingerprint triggers uncached forge confirm and keeps the new approval open.
          fpState = "open";
          fpHead = HEAD_SHA;
          yield* reactor.sweep;
          assert.strictEqual(detailCalls, 0);
          assert.strictEqual(forge.prReads, readsBeforeSweep + 1);
          const openAfterCachedHint = yield* queues.listNeedsYou({ status: "open" });
          assert.strictEqual(openAfterCachedHint.length, 1);
          assert.strictEqual(openAfterCachedHint[0]?.id, mergeApprovalNeedsYouId(approvalId));

          // When fingerprint agrees with the open approval, zero forge reads happen.
          fpHead = newHead;
          yield* reactor.sweep;
          assert.strictEqual(forge.prReads, readsBeforeSweep + 1);

          // An older uncached forge read whose readAt predates a newer approval never expires the newer row.
          const newerHead = "e".repeat(40);
          forge.pr = { ...forge.pr, state: "closed", headSha: HEAD_SHA };
          let insertedNewer = false;
          const sql = yield* SqlClient.SqlClient;
          forge.afterRead = Effect.gen(function* () {
            if (insertedNewer) return;
            insertedNewer = true;
            const later = DateTime.formatIso(DateTime.add(yield* DateTime.now, { seconds: 10 }));
            yield* sql`
              INSERT INTO governance_merge_approvals (
                id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
                owner_decisions_json, status, created_at
              ) VALUES (
                'newer-after-read', ${OWNER}, ${PR_URL}, ${newerHead}, 'main', '[]', '{}', 'pending', ${later}
              )
            `;
          }).pipe(Effect.orDie);
          yield* governance.reconcilePullRequestFromForge(PR_URL);
          forge.afterRead = undefined;
          const afterOldRead = yield* queues.listNeedsYou({ status: "open" });
          assert.deepStrictEqual(
            afterOldRead.map((item) => item.id),
            [mergeApprovalNeedsYouId("newer-after-read")],
          );

          // External merge confirmed by uncached forge closes the item via sweep with zero detail calls.
          yield* TestClock.adjust("20 seconds");
          forge.pr = { ...forge.pr, state: "merged", headSha: newerHead };
          fpState = "merged";
          fpHead = newerHead;
          yield* reactor.sweep;
          assert.strictEqual(detailCalls, 0);
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);

          // Webhook hint starts a fresh read and expires on a real new commit.
          forge.pr = { ...forge.pr, state: "open", headSha: HEAD_SHA };
          fpState = "open";
          fpHead = HEAD_SHA;
          yield* openMainApproval(PR_URL, HEAD_SHA);
          assert.strictEqual((yield* queues.listNeedsYou({ status: "open" })).length, 1);
          const syncHead = "f".repeat(40);
          forge.pr = { ...forge.pr, state: "open", headSha: syncHead };
          fpHead = syncHead;
          yield* reactor.ingestGitHubWebhook({
            host: "github.com",
            repository: "acme/widgets",
            eventName: "pull_request",
            deliveryKey: "delivery-sync-1",
            payload: {
              action: "synchronize",
              repository: { full_name: "acme/widgets" },
              pull_request: { number: 7, head: { sha: syncHead } },
            },
          });
          yield* reactor.drain;
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);
        }).pipe(Effect.provide(makeReactorLayer));
      }),
  );

  it.effect(
    "NeedsYouGateService does not ask for a second card when a merge approval opened or refreshed",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        return yield* Effect.gen(function* () {
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;
          const constitutions = yield* ThreadConstitutionService;
          const governance = yield* ThreadGovernanceService;

          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T10:00:05.000Z")),
          );
          yield* openMainApproval();

          const run1: NeedsYouGateService.CompletedRun = {
            id: RunId.make("run-gate-1"),
            ordinal: 1,
            requestedAt: DateTime.makeUnsafe("2026-12-24T10:00:00.000Z"),
            startedAt: DateTime.makeUnsafe("2026-12-24T10:00:01.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-24T10:00:10.000Z"),
          };

          const gate = yield* NeedsYouGateService.make.pipe(
            Effect.provide(
              Layer.mergeAll(
                Layer.succeed(CoordinatorQueueService.CoordinatorQueueService, queues),
                Layer.succeed(ThreadConstitutionService, constitutions),
                Layer.succeed(Orchestrator.OrchestratorV2, {
                  botAuthority: ordinaryThreadAuthority,
                  streamDomainEvents: Stream.empty,
                } as unknown as Orchestrator.OrchestratorV2["Service"]),
                Layer.succeed(ProjectionStore.ProjectionStoreV2, {
                  botAuthority: ordinaryThreadAuthority,
                  getThreadShell: () =>
                    Effect.succeed({ ...liveThreadShell(OWNER), projectId: PROJECT_ID }),
                  getThreadRecords: () =>
                    Effect.succeed({
                      runs: [],
                      messages: [
                        {
                          id: MessageId.make("m1"),
                          threadId: OWNER,
                          runId: run1.id,
                          nodeId: null,
                          role: "assistant",
                          text: "PR #7 is ready. Please approve the merge.",
                          attachments: [],
                          streaming: false,
                          createdBy: "agent",
                          creationSource: "provider",
                          createdAt: DateTime.makeUnsafe("2026-12-24T10:00:09.000Z"),
                          updatedAt: DateTime.makeUnsafe("2026-12-24T10:00:09.000Z"),
                        },
                      ],
                      turnItems: [],
                    }),
                } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
              ),
            ),
          );

          assert.strictEqual(yield* gate.review(OWNER, run1), "needs you called");

          // Same head asked again in a later run refreshes updatedAt so gate still skips.
          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T10:05:05.000Z")),
          );
          yield* Effect.flip(
            governance.executeMerge(agent(OWNER), {
              threadId: OWNER,
              prUrl: PR_URL,
              headSha: HEAD_SHA,
            }),
          );
          const run2: NeedsYouGateService.CompletedRun = {
            id: RunId.make("run-gate-2"),
            ordinal: 2,
            requestedAt: DateTime.makeUnsafe("2026-12-24T10:05:00.000Z"),
            startedAt: DateTime.makeUnsafe("2026-12-24T10:05:01.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-24T10:05:10.000Z"),
          };
          assert.strictEqual(yield* gate.review(OWNER, run2), "needs you called");
        }).pipe(Effect.provide(makeStack(forge)));
      }),
  );

  it.effect(
    "emits one alert with link and no action button per new head and zero alerts for stale rows at startup",
    () =>
      Effect.gen(function* () {
        const forge = makeFakeForge();
        const base = makeStack(forge);
        const alertLayer = Layer.mergeAll(
          HumanPresenceService.layer,
          AwayAlertOverlay.layer,
          AlertEventIds.layer.pipe(
            Layer.provide(ServerSecretStore.layer),
            Layer.provide(NodeCrypto.layer),
          ),
          Layer.succeed(EventSink.EventSinkV2, {
            latestSequence: () => Effect.succeed(0),
            stream: () => Stream.empty,
          } as unknown as EventSink.EventSinkV2["Service"]),
          Layer.succeed(ProjectionStore.ProjectionStoreV2, {
            botAuthority: ordinaryThreadAuthority,
            getThreadShell: (threadId: ThreadId) =>
              Effect.succeed({ ...liveThreadShell(threadId), projectId: PROJECT_ID }),
            getThreadsWithPullRequests: () => Effect.succeed([]),
          } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
          PullRequestWatchStateStore.layer,
          Layer.succeed(Orchestrator.OrchestratorV2, {
            botAuthority: ordinaryThreadAuthority,
            streamDomainEvents: Stream.empty,
            dispatch: () => Effect.void,
          } as unknown as Orchestrator.OrchestratorV2["Service"]),
        ).pipe(Layer.provideMerge(base));

        return yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const presence = yield* HumanPresenceService.HumanPresence;
          const governance = yield* ThreadGovernanceService;
          const queues = yield* CoordinatorQueueService.CoordinatorQueueService;

          // Seed two pre-restart approvals for already-merged PRs to test both startup orderings.
          yield* TestClock.setTime(
            DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-24T12:00:00.000Z")),
          );
          const pr3 = "https://github.com/acme/widgets/pull/9";
          yield* sql`
            INSERT INTO governance_merge_approvals (
              id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
              owner_decisions_json, status, created_at, decision_note
            ) VALUES (
              'old-merged-before-alerts', ${OWNER}, ${pr3}, ${HEAD_SHA}, 'main', '[]', '{}', 'pending',
              '2026-12-20T00:00:00.000Z', NULL
            )
          `;
          yield* presence.start();
          yield* presence.setPresence({ mode: "away" });

          const reactor = yield* PullRequestWatchReactor.makeWithSource({
            detail: () => Effect.die("unused"),
            activity: () => Effect.die("unused"),
            threadComments: () => Effect.die("unused"),
            checks: () => Effect.succeed(null),
            pollsChecks: () => false,
            watchFingerprint: () =>
              Effect.succeed({
                status: "MERGED",
                remarks: "0",
                state: "merged",
                headSha: HEAD_SHA,
              }),
            invalidate: () => Effect.void,
            changes: () => Effect.succeed(Stream.empty),
            withSharedProjectReads: (effect) => effect,
          });

          // Ordering 1: startup sweep finishes before AwayAlertService builds.
          forge.pr = { ...forge.pr, state: "merged", prUrl: pr3, number: 9 };
          yield* reactor.sweep;
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);

          // Ordering 2: AwayAlertService builds before startup sweep finishes.
          yield* sql`
            INSERT INTO governance_merge_approvals (
              id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
              owner_decisions_json, status, created_at, decision_note
            ) VALUES (
              'old-merged', ${OWNER}, ${PR_URL_2}, ${HEAD_SHA}, 'main', '[]', '{}', 'pending',
              '2026-12-20T00:00:00.000Z', NULL
            )
          `;
          const builtAlerts = yield* Layer.build(AwayAlertService.layer);
          const alerts = Context.get(builtAlerts, AwayAlertService.AwayAlertService);
          const batches: Array<AwayAlertBatch> = [];
          const subFiber = yield* alerts.subscribe().pipe(
            Stream.runForEach((batch) =>
              Effect.sync(() => {
                batches.push(batch);
              }),
            ),
            Effect.forkScoped({ startImmediately: true }),
          );

          // Startup sweep expires the already-merged old row with zero phone alerts.
          forge.pr = { ...forge.pr, state: "merged", prUrl: PR_URL_2, number: 8 };
          yield* reactor.sweep;
          yield* TestClock.adjust("6 seconds");
          assert.strictEqual(batches.length, 0);
          assert.deepStrictEqual(yield* queues.listNeedsYou({ status: "open" }), []);

          // Opening a new approval emits one alert with deepLink.needsYouId and no action buttons.
          forge.pr = { ...forge.pr, state: "open", prUrl: PR_URL, number: 7 };
          yield* TestClock.adjust("1 second");
          const firstId = yield* openMainApproval();
          yield* TestClock.adjust("6 seconds");
          assert.strictEqual(batches.length, 1);
          const batch1 = batches[0]!;
          assert.strictEqual(batch1.items.length, 1);
          assert.strictEqual(batch1.items[0]?.kind, "needs-you");
          assert.strictEqual(batch1.items[0]?.title, "Merge #7 into main, widgets");
          assert.strictEqual(
            batch1.items[0]?.deepLink.needsYouId,
            mergeApprovalNeedsYouId(firstId),
          );
          assert.isFalse("actions" in batch1.items[0]!);

          // Asking the same head again gives no second item and no second alert.
          yield* TestClock.adjust("1 second");
          yield* Effect.flip(
            governance.executeMerge(agent(OWNER), {
              threadId: OWNER,
              prUrl: PR_URL,
              headSha: HEAD_SHA,
            }),
          );
          yield* TestClock.adjust("6 seconds");
          assert.strictEqual(batches.length, 1);

          // A new head expires the old item and creates one new item and one new alert.
          const newHead = "e".repeat(40);
          forge.pr = { ...forge.pr, headSha: newHead };
          yield* TestClock.adjust("1 second");
          const secondId = yield* openMainApproval(PR_URL, newHead);
          assert.notStrictEqual(secondId, firstId);
          yield* TestClock.adjust("6 seconds");
          assert.strictEqual(batches.length, 2);
          const batch2 = batches[1]!;
          assert.strictEqual(batch2.items.length, 1);
          assert.strictEqual(
            batch2.items[0]?.deepLink.needsYouId,
            mergeApprovalNeedsYouId(secondId),
          );
          assert.strictEqual((yield* queues.listNeedsYou({ status: "open" })).length, 1);

          yield* Fiber.interrupt(subFiber);
        }).pipe(Effect.provide(alertLayer), Effect.scoped);
      }),
  );
});
