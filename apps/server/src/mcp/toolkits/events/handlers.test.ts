import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  type EventSubscriptionRecord,
  NonNegativeInt,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadShell,
} from "@deva/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema } from "effect/ai";

import { ordinaryThreadAuthority } from "../../../../testkit/OrdinaryThreadAuthority.ts";
import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../../../testkit/PersistenceFixtures.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../../orchestration-v2/EventStore.ts";
import * as OrchestrationEventBus from "../../../orchestration-v2/OrchestrationEventBus.ts";
import * as Orchestrator from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ProjectHandlers from "../project/handlers.ts";
import { ProjectToolkit } from "../project/tools.ts";
import * as EventHandlers from "./handlers.ts";
import { EventToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env:event-toolkit-test");
const projectId = ProjectId.make("project:event-toolkit-test");
const baseTime = DateTime.makeUnsafe("2026-12-19T12:00:00.000Z");
const defaultInstanceId = ProviderInstanceId.make("codex");

type DispatchedMessageCommand = Extract<
  OrchestrationV2Command,
  { readonly type: "message.dispatch" }
>;

const makeRecordingOrchestrator = () => {
  const dispatched: Array<DispatchedMessageCommand> = [];
  const service = {
    botAuthority: ordinaryThreadAuthority,
    dispatch: (command: OrchestrationV2Command) =>
      Effect.sync(() => {
        if (command.type === "message.dispatch") {
          dispatched.push(command);
        }
        return {
          receipt: {
            commandId: command.commandId,
            threadId: "threadId" in command ? command.threadId : ThreadId.make("unknown"),
            commandType: command.type,
            status: "accepted" as const,
            acceptedAt: baseTime,
            error: null,
          },
          events: [],
        };
      }),
  } as unknown as Orchestrator.OrchestratorV2["Service"];

  return {
    dispatched,
    layer: Layer.succeed(Orchestrator.OrchestratorV2, service),
  };
};

const makeThreadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `thread:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `session:${threadId}`,
    providerInstanceId: defaultInstanceId,
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration" as const]),
});

function expectToolSuccess<R>(item: {
  readonly isFailure: boolean;
  readonly result: R;
}): Exclude<
  R,
  { readonly _tag: string } | { readonly type: "execution-denied" | "execution-interrupted" }
> {
  if (
    item.isFailure ||
    (typeof item.result === "object" &&
      item.result !== null &&
      ("_tag" in item.result ||
        ("type" in item.result &&
          (item.result.type === "execution-denied" ||
            item.result.type === "execution-interrupted"))))
  ) {
    throw new Error(`Expected tool success, got failure: ${JSON.stringify(item.result)}`);
  }
  return item.result as Exclude<
    R,
    { readonly _tag: string } | { readonly type: "execution-denied" | "execution-interrupted" }
  >;
}

type EventsResult =
  | { readonly subscription: EventSubscriptionRecord }
  | {
      readonly subscriptions: ReadonlyArray<EventSubscriptionRecord>;
    }
  | { readonly subscriptionId: string; readonly unsubscribed: boolean };

const subscribed = (result: EventsResult) => {
  if (!("subscription" in result)) throw new Error("Expected a subscribe result.");
  return result.subscription;
};
const listed = (result: EventsResult) => {
  if (!("subscriptions" in result)) throw new Error("Expected a list result.");
  return result.subscriptions;
};
const unsubscribed = (result: EventsResult) => {
  if (!("unsubscribed" in result)) throw new Error("Expected an unsubscribe result.");
  return result.unsubscribed;
};

describe("EventToolkit handlers", () => {
  it("exposes one action-based deva_events tool hidden from outside clients", () => {
    const toolNames = Object.keys(EventToolkit.tools).toSorted();
    assert.deepStrictEqual(toolNames, ["deva_events"]);
    for (const tool of Object.values(EventToolkit.tools)) {
      const enabledWhen = Context.getOrUndefined(tool.annotations, McpSchema.EnabledWhen);
      assert.strictEqual(enabledWhen, McpInvocationContext.hiddenFromOutsideClients);
    }
  });

  it.effect("subscribes, lists, and unsubscribes scoped strictly to the calling thread", () =>
    Effect.gen(function* () {
      const callerA = ThreadId.make("thread:caller-a");
      const callerB = ThreadId.make("thread:caller-b");
      const sourceThread = ThreadId.make("thread:source-1");
      const recorder = makeRecordingOrchestrator();

      const layerDb = SqlitePersistence.layerMemory;
      const layerStores = Layer.merge(
        EventStore.layer,
        ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ).pipe(Layer.provideMerge(layerDb));
      const layerSink = EventSink.layer.pipe(Layer.provideMerge(layerStores));
      const layerBus = OrchestrationEventBus.layer.pipe(
        Layer.provideMerge(layerSink),
        Layer.provideMerge(recorder.layer),
      );
      const layerThreads = Layer.succeed(ThreadManagement.ThreadManagementService, {
        botAuthority: ordinaryThreadAuthority,
        getThreadShell: (id: ThreadId) => Effect.succeed(liveThreadShell(id)),
      } as unknown as ThreadManagement.ThreadManagementService["Service"]);

      const layerDependencies = Layer.mergeAll(layerBus, layerThreads);
      const built = yield* Layer.build(
        McpToolAccess.HandlersLayer.layer(EventHandlers.layer).pipe(
          Layer.provideMerge(layerDependencies),
        ),
      );
      const toolkit = yield* EventToolkit.pipe(Effect.provideContext(built));
      const callAs = <Name extends keyof typeof EventToolkit.tools>(
        callerId: ThreadId,
        name: Name,
        params: Parameters<typeof toolkit.handle<Name>>[1],
      ) =>
        toolkit.handle(name, params).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.provideContext(built),
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            makeThreadScope(callerId),
          ),
          Effect.map((items) => items[0]!),
        );

      const createdA = subscribed(
        expectToolSuccess(
          yield* callAs(callerA, "deva_events", {
            action: "subscribe",
            eventTypes: ["thread.settled", "thread.failed"],
            sourceThreadId: sourceThread,
            oneShot: true,
            coalesceWindowMs: NonNegativeInt.make(100),
          }),
        ),
      );
      assert.strictEqual(createdA.subscriberThreadId, callerA);
      assert.strictEqual(createdA.sourceThreadId, sourceThread);
      assert.isTrue(createdA.oneShot);

      // Caller B cannot see caller A's subscriptions.
      const listedB = listed(
        expectToolSuccess(yield* callAs(callerB, "deva_events", { action: "list" })),
      );
      assert.deepStrictEqual(listedB, []);

      // Caller B cannot cancel caller A's subscription.
      const wrongCancel = unsubscribed(
        expectToolSuccess(
          yield* callAs(callerB, "deva_events", {
            action: "unsubscribe",
            subscriptionId: createdA.subscriptionId,
          }),
        ),
      );
      assert.isFalse(wrongCancel);

      const listedA = listed(
        expectToolSuccess(
          yield* callAs(callerA, "deva_events", { action: "list", status: "active" }),
        ),
      );
      assert.strictEqual(listedA.length, 1);
      assert.strictEqual(listedA[0]!.subscriptionId, createdA.subscriptionId);

      const cancelledA = unsubscribed(
        expectToolSuccess(
          yield* callAs(callerA, "deva_events", {
            action: "unsubscribe",
            subscriptionId: createdA.subscriptionId,
          }),
        ),
      );
      assert.isTrue(cancelledA);

      const activeAfter = listed(
        expectToolSuccess(
          yield* callAs(callerA, "deva_events", { action: "list", status: "active" }),
        ),
      );
      assert.deepStrictEqual(activeAfter, []);

      // Each write action names the field it is missing.
      const missingEventTypes = yield* callAs(callerA, "deva_events", { action: "subscribe" });
      assert.isTrue(missingEventTypes.isFailure);
      assert.include(missingEventTypes.result, {
        code: "invalid_request",
        message: "Action subscribe needs `eventTypes`.",
      });
      const missingSubscriptionId = yield* callAs(callerA, "deva_events", {
        action: "unsubscribe",
      });
      assert.isTrue(missingSubscriptionId.isFailure);
      assert.include(missingSubscriptionId.result, {
        code: "invalid_request",
        message: "Action unsubscribe needs `subscriptionId`.",
      });
    }),
  );

  it.effect(
    "durable notifyOnCompletion registers a one-shot bus subscription that survives server restart",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(DateTime.toEpochMillis(baseTime));

        const callerId = ThreadId.make("thread:orch-caller");
        const callerShell: OrchestrationV2ThreadShell = {
          ...liveThreadShell(callerId),
          projectId,
          title: "Orch: bus · coordinator",
        };
        const modelSelection = {
          instanceId: defaultInstanceId,
          model: "claude-opus",
        };
        const recorder = makeRecordingOrchestrator();
        const launchedInputs: Array<ThreadLaunch.ThreadLaunchInput> = [];

        const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "deva-durable-notify-",
          name: "durable-notify",
          environmentDescriptor: {
            environmentId,
            label: "Test",
            platform: { os: "linux", arch: "x64" },
            serverVersion: "0.0.0",
            capabilities: { repositoryIdentity: false },
          },
        });
        const layerSeed = Layer.effectDiscard(
          Effect.gen(function* () {
            const projectStore = yield* ProjectStore.ProjectStoreV2;
            yield* projectStore.apply({
              sequence: 1,
              eventId: EventId.make("seed:project:durable-notify"),
              aggregateKind: "project",
              aggregateId: projectId,
              occurredAt: "2026-12-19T12:00:00.000Z",
              commandId: null,
              causationEventId: null,
              correlationId: null,
              metadata: {},
              type: "project.created",
              payload: {
                projectId,
                title: "durable-notify",
                workspaceRoot: "/projects/durable-notify",
                defaultModelSelection: modelSelection,
                scripts: [],
                createdAt: "2026-12-19T12:00:00.000Z",
                updatedAt: "2026-12-19T12:00:00.000Z",
              },
            });
          }),
        );
        const layerSupport = layerSeed.pipe(Layer.provideMerge(layerBase));

        const layerWrappedThreads = Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, (real) =>
            ThreadManagement.ThreadManagementService.of({
              ...real,
              getThreadShell: (id) =>
                id === callerId ? Effect.succeed(callerShell) : Effect.succeed(null),
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

        const layerWrappedLaunch = Layer.effect(
          ThreadLaunch.ThreadLaunchService,
          Effect.map(ThreadLaunch.ThreadLaunchService, (real) =>
            ThreadLaunch.ThreadLaunchService.of({
              ...real,
              checkWorktreeBase: () => Effect.void,
              launch: (launch) => {
                launchedInputs.push(launch);
                const threadId = launch.threadId ?? ThreadId.make("thread:launched-child");
                const runId = RunId.make("run:launched-1");
                const run = makeRun(threadId, runId, baseTime, {
                  userMessageId: launch.initialMessage!.messageId!,
                  status: "running",
                });
                const baseProjection = idleThreadProjection({
                  ...liveThreadShell(threadId),
                  projectId: launch.projectId,
                  title: launch.title,
                  modelSelection: launch.modelSelection,
                });
                return Effect.succeed({
                  threadId,
                  projection: {
                    ...baseProjection,
                    runs: [run],
                  },
                  resumed: false,
                });
              },
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

        const layerWrappedProjects = Layer.effect(
          Project.ProjectService,
          Effect.map(Project.ProjectService, (real) =>
            Project.ProjectService.of({
              ...real,
              workspaceScanDirectory: Effect.succeed,
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

        const layerBus1 = OrchestrationEventBus.layer.pipe(
          Layer.provideMerge(layerSupport),
          Layer.provideMerge(recorder.layer),
        );

        const layerDependencies = Layer.mergeAll(
          layerSupport,
          layerBus1,
          ProviderRegistryMock.layer([]),
          layerWrappedThreads,
          layerWrappedLaunch,
          layerWrappedProjects,
          Layer.succeed(McpInvocationContext.McpInvocationContext, makeThreadScope(callerId)),
          DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
          // deva_thread_launch sends a `threads` batch through this service.
          OrchestratorMcpService.layer.pipe(
            Layer.provide(DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer))),
            Layer.provide(layerSupport),
          ),
        );

        const built = yield* Layer.build(
          McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
            Layer.provideMerge(layerDependencies),
          ),
        );

        const eventSink = Context.get(built, EventSink.EventSinkV2);
        const bus1 = Context.get(built, OrchestrationEventBus.OrchestrationEventBus);
        const projectToolkit = yield* ProjectToolkit.pipe(Effect.provideContext(built));

        const scope1 = yield* Scope.make();
        yield* bus1.start().pipe(Scope.provide(scope1));

        const launchResults = yield* projectToolkit
          .handle("deva_thread_launch", {
            projectId,
            title: "Build: bus · worker",
            message: "Run the worker task",
            notifyOnCompletion: true,
            clientRequestId: "durable-notify-req-1",
          })
          .pipe(Stream.unwrap, Stream.runCollect, Effect.provideContext(built));
        const launched = expectToolSuccess(launchResults[0]!);
        if (!("threadId" in launched)) return yield* Effect.die("expected a single launch");
        const childThreadId = launched.threadId;

        // Verify initialMessage carries typed inter_thread envelope with senderRole "orch".
        assert.strictEqual(launchedInputs.length, 1);
        assert.deepStrictEqual(launchedInputs[0]!.initialMessage?.envelope, {
          origin: "inter_thread",
          relation: "parent",
          senderThreadId: callerId,
          senderTitle: "Orch: bus · coordinator",
          senderRole: "orch",
        });

        // Verify one-shot durable subscription was persisted in SQLite.
        const subsBefore = yield* bus1.listSubscriptions({
          subscriberThreadId: callerId,
          sourceThreadId: childThreadId,
          status: "active",
        });
        assert.strictEqual(subsBefore.length, 1);
        assert.isTrue(subsBefore[0]!.oneShot);
        assert.deepStrictEqual(subsBefore[0]!.eventTypes, [
          "thread.run_completed",
          "thread.settled",
          "thread.failed",
        ]);

        // Simulate server restart: shut down bus1 and boot a fresh bus2 on the same SQLite DB.
        yield* Scope.close(scope1, Exit.void);

        // Seed caller and child threads in ProjectionStore so bus2 can deliver to callerId.
        const callerThread = { ...makeThread(callerId, baseTime), projectId, title: "Orch: bus" };
        const childThread = {
          ...makeThread(childThreadId, baseTime),
          projectId,
          title: "Build: bus · worker",
        };
        yield* eventSink.write({
          events: [
            threadCreatedEvent("evt:caller", callerThread),
            threadCreatedEvent("evt:child", childThread),
          ],
        });

        yield* Effect.gen(function* () {
          const bus2 = yield* OrchestrationEventBus.OrchestrationEventBus;
          yield* bus2.start();

          // Emit completed first run without settling after restart -> caller wakes ONCE durably.
          const completedAt = DateTime.makeUnsafe("2026-12-19T12:04:00.000Z");
          yield* TestClock.setTime(DateTime.toEpochMillis(completedAt));
          const completedRun = makeRun(childThreadId, launched.runId!, baseTime, {
            ordinal: 1,
            userMessageId: launchedInputs[0]!.initialMessage!.messageId!,
            status: "completed",
            completedAt,
          });
          yield* eventSink.write({
            events: [runEvent("evt:child-run-completed", "run.updated", completedRun)],
          });
          yield* bus2.drain;
          yield* TestClock.adjust(Duration.millis(500));
          yield* bus2.drain;

          assert.strictEqual(recorder.dispatched.length, 1);
          assert.strictEqual(recorder.dispatched[0]!.threadId, callerId);
          assert.strictEqual(recorder.dispatched[0]!.envelope?.origin, "system_event");
          if (recorder.dispatched[0]!.envelope?.origin === "system_event") {
            assert.strictEqual(recorder.dispatched[0]!.envelope.eventType, "thread.run_completed");
          }

          const subsAfter = yield* bus2.listSubscriptions({
            subscriberThreadId: callerId,
            sourceThreadId: childThreadId,
          });
          assert.strictEqual(subsAfter.length, 1);
          assert.strictEqual(subsAfter[0]!.status, "fired");

          // If the launched thread later settles, the already-fired one-shot subscription MUST NOT double-wake.
          const settledAt = DateTime.makeUnsafe("2026-12-19T12:05:00.000Z");
          yield* TestClock.setTime(DateTime.toEpochMillis(settledAt));
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("evt:child-settled"),
                type: "thread.settled",
                threadId: childThreadId,
                occurredAt: settledAt,
                payload: {
                  ...childThread,
                  settledOverride: "settled",
                  settledAt,
                  updatedAt: settledAt,
                },
              },
            ],
          });
          yield* bus2.drain;
          yield* TestClock.adjust(Duration.millis(500));
          yield* bus2.drain;

          assert.strictEqual(recorder.dispatched.length, 1);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            OrchestrationEventBus.layer.pipe(
              Layer.provide(
                Layer.succeed(SqlClient.SqlClient, Context.get(built, SqlClient.SqlClient)),
              ),
              Layer.provide(Layer.succeed(EventSink.EventSinkV2, eventSink)),
              Layer.provide(
                Layer.succeed(
                  ProjectionStore.ProjectionStoreV2,
                  Context.get(built, ProjectionStore.ProjectionStoreV2),
                ),
              ),
              Layer.provide(recorder.layer),
            ),
          ),
        );
      }),
  );
});
