import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ThreadId,
  type OrchestrationV2Run,
} from "@deva/contracts";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as CoordinatorQueueService from "./CoordinatorQueueService.ts";
import * as EventSink from "./EventSink.ts";
import { needsYouGateMessageId } from "./NeedsYouGate.ts";
import * as NeedsYouGateService from "./NeedsYouGateService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadConstitutionService from "./ThreadConstitutionService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for the gate"),
} as ProviderAdapter.ProviderAdapter["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "needs-you-gate" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const projectId = ProjectId.make("project:gate");
const REPLY = "PR #57 is green. Should I merge it?";

/** Where a Stop lands while the gate reviews a completed run. */
type StopAt = "none" | "before review" | "during review" | "before send";

/** Makes a thread whose first run completed with a reply that asks the user. */
const completedThread = (name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const sink = yield* EventSink.EventSinkV2;
    const threadId = ThreadId.make(`thread:${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:${name}`),
      threadId,
      projectId,
      title: name,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    yield* orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`ask:${name}`),
      threadId,
      messageId: MessageId.make(`ask:${name}`),
      text: "Where is PR #57?",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    });
    const started = (yield* orchestrator.getThreadProjection(threadId)).runs[0]!;
    const now = yield* DateTime.now;
    const run: OrchestrationV2Run = {
      ...started,
      providerThreadId: started.providerThreadId ?? ProviderThreadId.make(`provider:${name}`),
      status: "completed",
      startedAt: started.startedAt ?? now,
      completedAt: now,
    };
    yield* sink.write({
      events: [
        {
          type: "run.updated",
          id: EventId.make(`completed:${name}`),
          threadId,
          occurredAt: now,
          payload: run,
        },
      ],
    });
    return { threadId, run };
  });

const stopThread = (threadId: ThreadId, key: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.dispatch({
      type: "thread.stop",
      commandId: CommandId.make(`stop:${key}`),
      threadId,
    });
  });

const threadRuns = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return (yield* orchestrator.getThreadProjection(threadId)).runs;
  });

/**
 * Builds the gate over the real orchestrator and projections. The send forwards to the
 * orchestrator like a queued send, and `stopAt` lands a Stop at one point of the review.
 */
const makeGate = (threadId: ThreadId, stopAt: StopAt) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const stopHere = (point: StopAt) =>
      point === stopAt ? stopThread(threadId, point).pipe(Effect.orDie) : Effect.void;
    const dispatches: Array<Orchestrator.OrchestratorV2DispatchResult> = [];
    const layer = Layer.mergeAll(
      Layer.succeed(Orchestrator.OrchestratorV2, orchestrator),
      Layer.succeed(
        ProjectionStore.ProjectionStoreV2,
        ProjectionStore.ProjectionStoreV2.of({
          ...projections,
          // The reply read. Run reads stay real.
          getThreadRecords: ((id, kinds, filter) =>
            (kinds as ReadonlyArray<string>).includes("turnItems")
              ? Effect.succeed({
                  messages: [
                    {
                      id: MessageId.make("reply"),
                      role: "assistant",
                      text: REPLY,
                      createdAt: DateTime.makeUnsafe("2026-12-22T00:00:50.000Z"),
                    },
                  ],
                  turnItems: [],
                })
              : projections.getThreadRecords(
                  id,
                  kinds,
                  filter,
                )) as typeof projections.getThreadRecords,
        }),
      ),
      Layer.succeed(
        ThreadConstitutionService.ThreadConstitutionService,
        ThreadConstitutionService.ThreadConstitutionService.of({
          get: () => Effect.succeed({ threadRole: "owner" }),
        } as unknown as ThreadConstitutionService.ThreadConstitutionService["Service"]),
      ),
      Layer.succeed(
        CoordinatorQueueService.CoordinatorQueueService,
        CoordinatorQueueService.CoordinatorQueueService.of({
          listNeedsYou: () => stopHere("during review").pipe(Effect.as([])),
        } as unknown as CoordinatorQueueService.CoordinatorQueueService["Service"]),
      ),
      Layer.succeed(
        ThreadManagementService.ThreadManagementService,
        ThreadManagementService.ThreadManagementService.of({
          botAuthority: orchestrator.botAuthority,
          sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
            Effect.gen(function* () {
              yield* stopHere("before send");
              const dispatch = yield* orchestrator.dispatch({
                type: "message.dispatch",
                commandId: input.commandId,
                threadId: input.threadId,
                messageId: input.messageId,
                ...(input.envelope === undefined ? {} : { envelope: input.envelope }),
                ...(input.requiresIdleAfterRunId === undefined
                  ? {}
                  : { requiresIdleAfterRunId: input.requiresIdleAfterRunId }),
                text: input.text,
                attachments: [],
                dispatchMode: { type: "queue_after_active" },
                explicitQueue: true,
                createdBy: input.createdBy,
                creationSource: input.creationSource,
              });
              dispatches.push(dispatch);
              const { runs } = yield* orchestrator.getThreadProjection(input.threadId);
              const run = runs.find((candidate) => candidate.userMessageId === input.messageId)!;
              return { dispatch, run, delivery: "queued" };
            }),
        } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
      ),
      ServerSettings.layerTest({ needsYouGateEnabled: true }),
    );
    const gate = yield* NeedsYouGateService.make.pipe(Effect.provide(layer));
    return { review: gate.review, dispatches };
  });

const gateRuns = (threadId: ThreadId, runId: OrchestrationV2Run["id"]) =>
  threadRuns(threadId).pipe(
    Effect.map((runs) =>
      runs.filter((run) => run.userMessageId === needsYouGateMessageId(threadId, runId)),
    ),
  );

const notQueued = (run: OrchestrationV2Run) =>
  run.status !== "queued" && run.status !== "cancelled";

it.effect.each(["before review", "during review", "before send"] as const)(
  "starts no gate turn when Stop lands %s",
  (stopAt) =>
    Effect.gen(function* () {
      const { threadId, run } = yield* completedThread(stopAt.replaceAll(" ", "-"));
      if (stopAt === "before review") yield* stopThread(threadId, stopAt);
      const gate = yield* makeGate(threadId, stopAt === "before review" ? "none" : stopAt);
      assert.equal(yield* gate.review(threadId, run), "refused");
      assert.deepEqual((yield* gateRuns(threadId, run.id)).filter(notQueued), []);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a Stop after the gate turn starts interrupts it like any other turn", () =>
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { threadId, run } = yield* completedThread("stop-after-accept");
    const gate = yield* makeGate(threadId, "none");
    assert.equal(yield* gate.review(threadId, run), "steered");
    const [started] = yield* gateRuns(threadId, run.id);
    assert.isDefined(started);
    assert.isTrue(notQueued(started!));
    yield* stopThread(threadId, "after-accept");
    assert.isTrue(yield* projections.hasRunInterruptRequest(threadId, started!.id));
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a review after a restart replays the stored receipt and starts no second turn", () =>
  Effect.gen(function* () {
    const { threadId, run } = yield* completedThread("restart");
    const first = yield* makeGate(threadId, "none");
    assert.equal(yield* first.review(threadId, run), "steered");
    const before = yield* gateRuns(threadId, run.id);
    assert.lengthOf(before, 1);
    // A new gate has no memory of the run, like one after a server restart.
    const restarted = yield* makeGate(threadId, "none");
    assert.equal(yield* restarted.review(threadId, run), "steered");
    assert.deepInclude(restarted.dispatches[0], { replayed: true });
    const after = yield* gateRuns(threadId, run.id);
    assert.deepEqual(
      after.map((candidate) => candidate.id),
      before.map((candidate) => candidate.id),
    );
    assert.lengthOf(yield* threadRuns(threadId), 2);
  }).pipe(Effect.provide(layerTest)),
);
