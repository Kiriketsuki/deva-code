import { expect, it } from "@effect/vitest";
import {
  ChatImageAttachment,
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  GitRefName,
  GovernanceMergeNotReadyError,
  GovernanceOperationError,
  MessageId,
  NodeId,
  OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2ThreadShell,
  type ScheduledTask,
} from "@deva/contracts";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import { htmlRenderFromToolItem } from "@deva/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../testkit/McpToolkitSupport.ts";
import { makeMessage, messageUpdatedEvent } from "../../../testkit/PersistenceFixtures.ts";
import { governanceFailure } from "./thread/handlers.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import * as ServerConfig from "../../config.ts";
import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as EffectWorker from "../../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as OrchestrationEventBus from "../../orchestration-v2/OrchestrationEventBus.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as PriorityQuotaService from "../../orchestration-v2/PriorityQuotaService.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadConstitutionService from "../../orchestration-v2/ThreadConstitutionService.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../../orchestration-v2/ThreadViewers.ts";
import * as PreviewBrowser from "../../preview/PreviewBrowser.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";
import { dispatchFailure } from "../threadAccess.ts";
import * as AttachmentHandlers from "./attachment/handlers.ts";
import { McpAttachmentInput } from "./attachment/input.ts";
import * as EnvironmentHandlers from "./environment/handlers.ts";

const environmentId = EnvironmentId.make("mcp-core-environment");
const threadId = ThreadId.make("mcp-core-thread");
const fullAccessThreadId = ThreadId.make("mcp-core-full-access-thread");

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const decodeMcpAttachmentInput = Schema.decodeUnknownEffect(McpAttachmentInput);
const decodeThreadReadResult = Schema.decodeUnknownEffect(OrchestratorMcpThreadReadResult);

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "mcp-core-session",
  thread: {
    threadId,
    providerSessionId: "mcp-core-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
  sessionId = "session-1",
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: { sessionId, label: "Claude Code", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
});

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

interface CoreSupportOptions {
  readonly adapterRegistry?: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2>;
  readonly prefix?: string;
  readonly seedThreads?: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly wrapThreads?: (
    real: ThreadManagement.ThreadManagementService["Service"],
  ) => Partial<ThreadManagement.ThreadManagementService["Service"]>;
  readonly wrapScheduledTasks?: (
    real: ScheduledTaskService.ScheduledTaskService["Service"],
  ) => Partial<ScheduledTaskService.ScheduledTaskService["Service"]>;
}

const seedThreadsLayer = (shells: ReadonlyArray<OrchestrationV2ThreadShell>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      if (shells.length === 0) return;
      const eventSink = yield* EventSink.EventSinkV2;
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = shells.flatMap((shell, index) => {
        const threadEvent: OrchestrationV2DomainEvent = {
          id: EventId.make(`seed:core:thread:${index}`),
          type: "thread.created",
          threadId: shell.id,
          occurredAt: shell.createdAt,
          payload: McpToolAccessTestkit.idleThreadProjection(shell).thread,
        };
        if (shell.activeRunId === null) return [threadEvent];
        const runEvent: OrchestrationV2DomainEvent = {
          id: EventId.make(`seed:core:run:${index}`),
          type: "run.created",
          threadId: shell.id,
          runId: shell.activeRunId,
          occurredAt: shell.createdAt,
          payload: {
            id: shell.activeRunId,
            threadId: shell.id,
            ordinal: 1,
            providerInstanceId: shell.providerInstanceId,
            modelSelection: shell.modelSelection,
            providerThreadId: null,
            userMessageId: MessageId.make(`msg:core:${index}`),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: shell.createdAt,
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        };
        return [threadEvent, runEvent];
      });
      yield* eventSink.write({ events });
    }),
  );

const layerCoreSupport = (options: CoreSupportOptions = {}) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    ...(options.adapterRegistry ? { adapterRegistry: options.adapterRegistry } : {}),
    prefix: options.prefix ?? "t3-mcp-core-",
    name: "mcp-core",
    settings: { threadGroupsEnabled: true },
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSupport = seedThreadsLayer(options.seedThreads ?? []).pipe(
    Layer.provideMerge(layerBase),
  );
  const layerThreads =
    options.wrapThreads === undefined
      ? Layer.empty
      : Layer.effect(
          ThreadManagement.ThreadManagementService,
          Effect.map(ThreadManagement.ThreadManagementService, (real) =>
            ThreadManagement.ThreadManagementService.of({
              ...real,
              ...options.wrapThreads!(real),
            }),
          ),
        ).pipe(Layer.provide(layerSupport));
  const layerScheduledTasks =
    options.wrapScheduledTasks === undefined
      ? Layer.empty
      : Layer.effect(
          ScheduledTaskService.ScheduledTaskService,
          Effect.map(ScheduledTaskService.ScheduledTaskService, (real) =>
            ScheduledTaskService.ScheduledTaskService.of({
              ...real,
              ...options.wrapScheduledTasks!(real),
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

  return Layer.mergeAll(
    layerSupport,
    layerThreads,
    layerScheduledTasks,
    DocumentText.layer.pipe(Layer.provide(layerSupport)),
    FetchHttpClient.layer,
  );
};

const layerThreadServer = (options: CoreSupportOptions = {}) =>
  McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerCoreSupport(options)),
  );

const layerOrchestratorServer = (options: CoreSupportOptions = {}) =>
  McpHttpServer.layerOrchestratorToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerCoreSupport(options)),
  );

it.effect("checks capability through the production registration", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    expect(server.tools.some(({ tool }) => tool.name === "deva_thread_organize")).toBe(true);
    const result = yield* server
      .callTool({ name: "deva_thread_organize", arguments: { action: "pin" } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...scope,
          capabilities: new Set<never>(),
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(declaredFailure(result)).toMatchObject({ code: "capability_denied" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
  }).pipe(
    Effect.provide(
      layerThreadServer({ seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId)] }),
    ),
  ),
);

// M2: the production thread registration runs the governance gate over the real constitution
// service, so a refactor that drops the service from the MCP layer fails here.
it.effect("runs the governance gate through the production registration", () => {
  const otherThreadId = ThreadId.make("mcp-core-other-thread");
  return Effect.gen(function* () {
    const constitutions = yield* ThreadConstitutionService.ThreadConstitutionService;
    yield* constitutions.update({ threadId, threadRole: "reviewer" }, { kind: "user" });
    const server = yield* McpServer.McpServer;
    const organize = (args: Record<string, unknown>) =>
      server
        .callTool({ name: "deva_thread_organize", arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const other = yield* organize({ action: "pin", threadId: otherThreadId });
    expect(declaredFailure(other)).toMatchObject({
      code: "capability_denied",
      message: expect.stringContaining("only its own thread"),
    });
    // The gate lets a reviewer organize its own thread.
    const self = yield* organize({ action: "pin" });
    expect(declaredFailure(self)?.message ?? "").not.toContain("read-only");
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(
          layerCoreSupport({
            seedThreads: [
              McpToolAccessTestkit.liveThreadShell(threadId),
              McpToolAccessTestkit.liveThreadShell(otherThreadId),
            ],
          }),
        ),
      ),
    ),
  );
});

it("shows only sanitized governance merge details and keeps internal failures opaque", () => {
  const cause = new Error("private stack and database details");
  const failure = governanceFailure(
    new GovernanceOperationError({
      operation: "forge.merge",
      detail: "HTTP 403 Forbidden\nBearer private ghp_secret " + "x".repeat(600),
      cause,
    }),
  );
  expect(failure.code).toBe("orchestration_error");
  expect(failure.message).toContain("HTTP 403 Forbidden");
  expect(failure.message).not.toMatch(/private|secret|\n/);
  expect(failure.message.length).toBeLessThanOrEqual(500);
  for (const detail of [undefined, " \n "]) {
    expect(
      governanceFailure(new GovernanceOperationError({ operation: "sql", cause, detail })),
    ).toMatchObject({
      code: "orchestration_error",
      message: "The operation could not be completed.",
    });
  }
});

it("maps a not-ready merge to a retryable code that names the reason", () => {
  const failure = governanceFailure(
    new GovernanceMergeNotReadyError({
      threadId: ThreadId.make("thread-owner"),
      prUrl: "https://github.com/acme/widgets/pull/7",
      reasons: [
        "GitHub still computes whether this pull request can merge cleanly. Wait a few seconds, then try the merge again.",
      ],
      causes: [{ code: "pr_mergeability_unknown", kind: "wait" }],
    }),
  );
  expect(failure.code).toBe("not_ready");
  expect(failure.message).toContain(
    "GitHub still computes whether this pull request can merge cleanly.",
  );
  expect(failure.message).toContain("Wait a few seconds, then try the merge again.");
});

it("bounds public command rejections and redacts internal dispatch causes", () => {
  const command = { commandId: CommandId.make("mcp-core-command"), commandType: "thread.settle" };
  expect(
    dispatchFailure(
      new Orchestrator.OrchestratorDispatchError({ ...command, cause: "🙂".repeat(1001) }),
    ).message,
  ).toBe("🙂".repeat(1000));
  expect(
    dispatchFailure(
      new Orchestrator.OrchestratorCommandRejectedError({
        ...command,
        cause: "Run is not queued.",
      }),
    ).message,
  ).toBe("Run is not queued.");
  const busy = new Orchestrator.OrchestratorProviderSelectionBusyError({
    commandId: command.commandId,
    threadId,
  });
  expect(dispatchFailure(busy)).toMatchObject({ code: "invalid_request", message: busy.message });
  for (const cause of [
    undefined,
    "",
    new Error("private-storage-path"),
    { message: "private-storage-path" },
  ]) {
    expect(
      dispatchFailure(new Orchestrator.OrchestratorDispatchError({ ...command, cause })),
    ).toMatchObject({
      code: "orchestration_error",
      message: "The operation could not be completed.",
    });
    expect(
      dispatchFailure(new Orchestrator.OrchestratorCommandRejectedError({ ...command, cause })),
    ).toMatchObject({
      code: "orchestration_error",
      message: "The operation could not be completed.",
    });
  }
  expect(
    dispatchFailure(
      new Orchestrator.OrchestratorProjectionError({ threadId, cause: "private-storage-path" }),
    ),
  ).toMatchObject({
    code: "orchestration_error",
    message: "The operation could not be completed.",
  });
});

it.effect("returns an HTML render reference that Codex and Claude tool rows both carry", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({
        name: "html_render",
        arguments: { html: "<p>Revenue</p>", title: "Revenue", height: 240 },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const reference = htmlRenderFromToolItem({
      toolName: "deva-code.html_render",
      output: result.structuredContent,
    });
    expect(reference).toMatchObject({ title: "Revenue", height: 240 });
    expect(
      htmlRenderFromToolItem({ toolName: "mcp__deva-code__html_render", output: result.content }),
    ).toEqual(reference);
    // Only a full-access thread may have the server read a file for it.
    const byPath = (name: string, caller: McpInvocationContext.McpInvocationScope) =>
      server
        .callTool({
          name,
          arguments: {
            path: "/t3-missing-dir/revenue.html",
            ...(name === "html_render" ? { title: "Revenue", height: 240 } : {}),
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
          Effect.provideService(McpSchema.McpServerClient, client),
          // html_preview reports failures as plain text, html_render as a declared failure.
          Effect.map((result) => (result.isError ? JSON.stringify(result.content) : undefined)),
        );
    const fullAccess = { ...scope, thread: { ...scope.thread!, threadId: fullAccessThreadId } };
    for (const name of ["html_preview", "html_render"]) {
      expect(yield* byPath(name, scope), name).toContain("only full-access threads");
      expect(yield* byPath(name, fullAccess), name).toContain("does not exist");
    }
    // Inlining a local image is a read the server does for the caller as well, however the
    // reference is spelled.
    const withLocalImage = (
      name: string,
      caller: McpInvocationContext.McpInvocationScope,
      html: string,
    ) =>
      server
        .callTool({
          name,
          arguments: {
            html,
            ...(name === "html_render" ? { title: "Revenue", height: 240 } : {}),
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.map((result) => (result.isError ? JSON.stringify(result.content) : undefined)),
        );
    const localImagePages = [
      '<img src="/t3-missing-dir/private.png">',
      '<p title="<head>">"/t3-missing-dir/private.png"</p>',
    ];
    for (const name of ["html_preview", "html_render"]) {
      for (const html of localImagePages) {
        expect(yield* withLocalImage(name, scope, html), `${name}: ${html}`).toContain(
          "Only full-access threads may pass a local image path",
        );
      }
    }
    expect(yield* withLocalImage("html_render", fullAccess, localImagePages[0]!)).toContain(
      "could not be read: /t3-missing-dir/private.png",
    );
  }).pipe(
    Effect.provide(
      McpHttpServer.layerHtmlToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(McpProviderSessions.layer),
        Layer.provide(ThreadViewers.layer),
        Layer.provide(PreviewBrowser.layer),
        Layer.provide(
          layerCoreSupport({
            prefix: "t3-mcp-html-render-",
            seedThreads: [
              McpToolAccessTestkit.liveThreadShell(threadId, {
                runtimeMode: "approval-required",
                activeRunId: RunId.make("mcp-core-run"),
              }),
              McpToolAccessTestkit.liveThreadShell(fullAccessThreadId, {
                runtimeMode: "full-access",
                activeRunId: RunId.make("mcp-core-full-run"),
              }),
            ],
          }),
        ),
      ),
    ),
  ),
);

it.effect("captures send_to_user results for providers that drop MCP outputs", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const draft = "### Status\n\nAll checks passed.";
    const result = yield* server
      .callTool({ name: "send_to_user", arguments: { message: draft } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.isError).not.toBe(true);
    expect(yield* mcpSessions.takeToolResult(threadId, "send_to_user", { message: draft })).toEqual(
      { sentMessage: draft },
    );
    expect(yield* mcpSessions.takeToolResult(threadId, "send_to_user", { message: draft })).toBe(
      undefined,
    );

    const invalid = yield* server
      .callTool({ name: "send_to_user", arguments: { message: "" } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
        Effect.flip,
      );
    expect(invalid).toMatchObject({ _tag: "InvalidParams" });
    expect(yield* mcpSessions.takeToolResult(threadId, "send_to_user", { message: "" })).toEqual({
      isError: true,
    });
  }).pipe(
    Effect.provide(
      McpHttpServer.layerMessageToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(McpProviderSessions.layer),
        Layer.provide(
          layerCoreSupport({ seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId)] }),
        ),
      ),
    ),
  ),
);

it.effect("rejects an unknown organize target instead of archiving the calling thread", () => {
  const dispatched: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const outcome = yield* server
      .callTool({
        name: "deva_thread_organize",
        arguments: { action: "archive", threadIds: ["other-thread"] },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
        Effect.result,
      );
    expect(dispatched).toEqual([]);
    expect(outcome).toMatchObject({
      _tag: "Failure",
      failure: { message: expect.stringContaining('Unknown argument "threadIds"') },
    });
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId)],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }).pipe(Effect.andThen(real.dispatch(command))),
        }),
      }),
    ),
  );
});

it.effect("refuses an agent settle or policy lift on an Owner thread", () => {
  const dispatched: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const organize = (args: Record<string, unknown>) =>
      server
        .callTool({ name: "deva_thread_organize", arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const settle = yield* organize({ action: "settle" });
    expect(declaredFailure(settle)).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("immune to agent settlement"),
    });
    const missing = yield* organize({ action: "set_settle_policy" });
    expect(declaredFailure(missing)?.message).toContain("settlePolicy");
    const lift = yield* organize({ action: "set_settle_policy", settlePolicy: "auto" });
    expect(declaredFailure(lift)?.message).toContain("Only the user can change");
    yield* organize({ action: "set_settle_policy", settlePolicy: "immune" });
    expect(dispatched).toMatchObject([
      { type: "thread.settle-policy.set", settlePolicy: "immune" },
    ]);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [
          { ...McpToolAccessTestkit.liveThreadShell(threadId), hierarchyRole: "owner" },
        ],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }).pipe(Effect.andThen(real.dispatch(command))),
        }),
      }),
    ),
  );
});

it.effect("sets and clears thread priority through organize", () => {
  const dispatched: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    for (const priority of ["P0", null]) {
      const result = yield* server
        .callTool({
          name: "deva_thread_organize",
          arguments: { action: "priority", priority },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(result.isError).toBe(false);
    }
    expect(dispatched).toMatchObject([
      { type: "thread.metadata.update", priority: "P0" },
      { type: "thread.metadata.update", priority: null },
    ]);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId)],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }).pipe(Effect.andThen(real.dispatch(command))),
        }),
      }),
    ),
  );
});

it.effect("organize edits priorities on the current group and subgroup", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const quota = yield* PriorityQuotaService.PriorityQuotaService;
    const assigned = yield* server
      .callTool({
        name: "deva_thread_group",
        arguments: {
          action: "group",
          group: { id: "child", name: "Child", parentGroupId: "parent" },
        },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...scope,
          threadGroups: true,
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(assigned.isError).toBe(false);
    for (const priority of ["P1", null]) {
      for (const action of ["group_priority", "subgroup_priority"]) {
        const result = yield* server
          .callTool({ name: "deva_thread_organize", arguments: { action, priority } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, {
              ...scope,
              threadGroups: true,
            }),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
        expect(result.isError).toBe(false);
      }
      expect(yield* quota.listGroupPriorities()).toMatchObject(
        priority
          ? [
              { scopeKind: "group", scopeId: "parent", priority },
              { scopeKind: "subgroup", scopeId: "child", parentGroupId: "parent", priority },
            ]
          : [],
      );
    }
  }).pipe(
    Effect.provide(
      McpHttpServer.layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provideMerge(
          layerCoreSupport({
            seedThreads: [
              McpToolAccessTestkit.liveThreadShell(threadId),
              {
                ...McpToolAccessTestkit.liveThreadShell(ThreadId.make("parent-member"), {
                  activeRunId: null,
                }),
                group: { id: "parent", name: "Parent" },
              },
            ],
          }),
        ),
      ),
    ),
  ),
);

it.effect.each([false, true])(
  "checks group settings and all member modes with groups enabled %s",
  (threadGroups) =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: "deva_thread_organize",
          arguments: { action: "group_priority", priority: "hold" },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...scope,
            threadGroups,
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result).code).toBe(
        threadGroups ? "runtime_mode_escalation_denied" : "capability_denied",
      );
    }).pipe(
      Effect.provide(
        layerThreadServer({
          seedThreads: [
            {
              ...McpToolAccessTestkit.liveThreadShell(threadId, {
                runtimeMode: "approval-required",
              }),
              group: { id: "group", name: "Group" },
            },
            {
              ...McpToolAccessTestkit.liveThreadShell(ThreadId.make("higher"), {
                activeRunId: null,
              }),
              group: { id: "sub", parentGroupId: "group", name: "Sub" },
            },
          ],
        }),
      ),
    ),
);

it.effect("refuses a delegated child changing a sibling group's priority", () => {
  const sibling = ThreadId.make("sibling");
  const parent = ThreadId.make("parent");
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({
        name: "deva_thread_organize",
        arguments: { threadId: sibling, action: "group_priority", priority: "hold" },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...scope,
          threadGroups: true,
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(declaredFailure(result)).toMatchObject({ code: "capability_denied" });
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [
          {
            ...McpToolAccessTestkit.liveThreadShell(threadId),
            lineage: {
              rootThreadId: parent,
              parentThreadId: parent,
              relationshipToParent: "subagent",
            },
          },
          {
            ...McpToolAccessTestkit.liveThreadShell(sibling, { activeRunId: null }),
            group: { id: "sibling-group", name: "Sibling" },
          },
        ],
      }),
    ),
  );
});

it.effect("snoozes a thread indefinitely when an agent gives no wake time", () => {
  const dispatched: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "deva_thread_organize", arguments: { action: "snooze" } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.content).toEqual([
      { type: "text", text: expect.not.stringContaining("snooze requires snoozedUntil") },
    ]);
    expect(dispatched).toMatchObject([
      { type: "thread.snooze", snoozedUntil: "9999-12-31T23:59:59.000Z" },
    ]);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId)],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
            }).pipe(Effect.andThen(real.dispatch(command))),
        }),
      }),
    ),
  );
});

it.effect("keeps unexpected handler defects private through the production registration", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "deva_thread_organize", arguments: { action: "pin" } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    expect(result.content).toEqual([
      { type: "text", text: "Tool execution failed due to an internal server error." },
    ]);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        wrapThreads: () => ({
          getThreadShell: () => Effect.die(new Error("private-storage-path")),
        }),
      }),
    ),
  ),
);

it("keeps MCP preference output allowlisted and Unicode-bounded", () => {
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    privateCredential: "must-not-escape",
    sourceControlWritingStyle: {
      ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
      customInstructions: "🙂".repeat(4001),
    },
  };
  const result = EnvironmentHandlers.preferences(settings);
  expect(result).not.toHaveProperty("privateCredential");
  expect(result).not.toHaveProperty("providers");
  expect(result.sourceControlWritingStyle).toMatchObject({
    customInstructions: "🙂".repeat(4000),
    truncated: true,
  });
});

it.effect("resolves reused attachment references from stored metadata", () =>
  Effect.gen(function* () {
    const stored = ChatImageAttachment.make({
      type: "image",
      id: "owned-image",
      name: "original.png",
      mimeType: "image/png",
      sizeBytes: 12,
    });
    const forged = yield* decodeMcpAttachmentInput({
      type: "image",
      id: stored.id,
      name: "changed.jpg",
      mimeType: "image/jpeg",
      sizeBytes: 99,
    });
    const result = yield* AttachmentHandlers.resolveAttachmentReferences([forged], [stored]);
    expect(result).toEqual([stored]);
    const failure = yield* AttachmentHandlers.resolveAttachmentReferences(
      [{ ...forged, id: "other-image" }],
      [stored],
    ).pipe(Effect.flip);
    expect(failure.code).toBe("invalid_request");
  }),
);

it.effect(
  "a client caller targets any thread within its ceiling and cannot act as a thread",
  () => {
    const otherThreadId = ThreadId.make("other-project-thread");
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (
        name: string,
        args: Record<string, unknown>,
        invocation: McpInvocationContext.McpInvocationScope,
      ) =>
        server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
            Effect.provideService(McpSchema.McpServerClient, client),
          );

      const untargeted = yield* call(
        "deva_thread_organize",
        { action: "pin" },
        clientScope("auto"),
      );
      expect(declaredFailure(untargeted)).toMatchObject({ code: "target_required" });

      const pinned = yield* call(
        "deva_thread_organize",
        { action: "pin", threadId: otherThreadId },
        clientScope("auto"),
      );
      expect(pinned.isError).toBe(false);
      expect(pinned.structuredContent).toMatchObject({ sequence: expect.any(Number) });

      const aboveCeiling = yield* call(
        "deva_thread_organize",
        { action: "pin", threadId: otherThreadId },
        clientScope("approval-required"),
      );
      expect(declaredFailure(aboveCeiling)).toMatchObject({
        code: "runtime_mode_escalation_denied",
      });

      const forked = yield* call(
        "deva_thread_transfer",
        { action: "fork", sourcePoint: { type: "latest_stable" } },
        clientScope("auto"),
      );
      expect(declaredFailure(forked)).toMatchObject({ code: "target_required" });
    }).pipe(
      Effect.provide(
        layerThreadServer({
          seedThreads: [
            {
              ...McpToolAccessTestkit.liveThreadShell(otherThreadId, { runtimeMode: "auto" }),
              projectId: ProjectId.make("other-project"),
            },
          ],
        }),
      ),
    );
  },
);

it.effect("a read-only client reads threads and is refused every write before it runs", () => {
  const otherThreadId = ThreadId.make("other-project-thread");
  const dispatched: Array<string> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const call = (name: string, args: Record<string, unknown>) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            clientScope("read-only"),
          ),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    const configuration = yield* call("deva_thread_configure", {
      threadId: otherThreadId,
    });
    expect(configuration.isError).toBe(false);
    expect(configuration.structuredContent).toMatchObject({ runtimeMode: "auto" });

    const pinned = yield* call("deva_thread_organize", {
      action: "pin",
      threadId: otherThreadId,
    });
    expect(declaredFailure(pinned)).toMatchObject({ code: "capability_denied" });
    expect(dispatched).toEqual([]);

    const configure = yield* call("deva_thread_configure", {
      threadId: otherThreadId,
      modelSelection: { instanceId: "codex", model: "gpt-5" },
    });
    expect(declaredFailure(configure)).toMatchObject({ code: "capability_denied" });
    expect(dispatched).toEqual([]);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [
          {
            ...McpToolAccessTestkit.liveThreadShell(otherThreadId, { runtimeMode: "auto" }),
            projectId: ProjectId.make("other-project"),
          },
        ],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command.type);
            }).pipe(Effect.andThen(real.dispatch(command))),
        }),
      }),
    ),
  );
});

it.effect("only a full-access client may change a thread's own agent mode", () => {
  const agentThreadId = ThreadId.make("agent-thread");
  const picks: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const configure = (access: "approval-required" | "full-access", mode: string) =>
      server
        .callTool({
          name: "deva_thread_configure",
          arguments: {
            threadId: agentThreadId,
            modelSelection: {
              instanceId: "acp-agent",
              model: "default",
              options: [{ id: "_t3/session-mode", value: mode }],
            },
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope(access)),
          Effect.provideService(McpSchema.McpServerClient, client),
        );

    expect(declaredFailure(yield* configure("approval-required", "yolo"))).toMatchObject({
      code: "runtime_mode_escalation_denied",
    });
    expect(picks).toEqual([]);

    // The mode the thread already runs in can be sent again.
    expect((yield* configure("approval-required", "ask")).isError).toBe(false);
    expect((yield* configure("full-access", "yolo")).isError).toBe(false);
    expect(picks).toHaveLength(2);
  }).pipe(
    Effect.provide(
      layerThreadServer({
        seedThreads: [
          {
            ...McpToolAccessTestkit.liveThreadShell(agentThreadId, {
              runtimeMode: "approval-required",
              interactionMode: "default",
              activeRunId: null,
            }),
            projectId: ProjectId.make("project"),
            providerInstanceId: ProviderInstanceId.make("acp-agent"),
            modelSelection: {
              instanceId: ProviderInstanceId.make("acp-agent"),
              model: "default",
              options: [{ id: "_t3/session-mode", value: "ask" }],
            },
          },
        ],
        wrapThreads: (real) => ({
          dispatch: (command) =>
            "modelSelection" in command
              ? Effect.sync(() => {
                  picks.push(command.modelSelection);
                  return { sequence: 7, storedEvents: [] };
                })
              : real.dispatch(command),
        }),
      }),
    ),
  );
});

it.effect("hides act-as-caller tools from a client caller", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const error = yield* server
      .callTool({
        name: "delegate_task",
        arguments: { task: "Review", mode: "async" },
      })
      .pipe(
        Effect.flip,
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          clientScope("full-access"),
        ),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(error.message).toContain("Tool 'delegate_task' not found");
  }).pipe(Effect.provide(layerOrchestratorServer())),
);

function scheduledTask(id: string, runtimeMode: "auto" | "full-access"): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title: id,
    prompt: "Check the build",
    enabled: true,
    projectId: ProjectId.make("project-a"),
    threadId: null,
    sendMode: "queue",
    schedule: { type: "interval", everyMs: 3_600_000 },
    workspaceStrategy: {
      type: "worktree",
      baseRef: GitRefName.make("main"),
      startFromOrigin: true,
    },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode,
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    nextRunAt: null,
    lastRunStatus: "never",
    lastRunAt: null,
    lastRunError: null,
    runCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
  };
}

it.effect("a caller cannot rewrite a scheduled task that runs above its own modes", () => {
  const upserts: Array<unknown> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const call = (name: string, args: Record<string, unknown>) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope("auto")),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const update = yield* call("deva_schedule", {
      action: "update",
      scheduledTaskId: "task-full-access",
      prompt: "Run something else",
    });
    expect(declaredFailure(update)).toMatchObject({ code: "runtime_mode_escalation_denied" });
    const remove = yield* call("deva_schedule", {
      action: "delete",
      scheduledTaskId: "task-full-access",
    });
    expect(declaredFailure(remove)).toMatchObject({ code: "runtime_mode_escalation_denied" });
    const allowed = yield* call("deva_schedule", {
      action: "update",
      scheduledTaskId: "task-auto",
      enabled: false,
    });
    expect(allowed.isError).toBe(false);
    const fresh = yield* call("deva_schedule", {
      action: "update",
      scheduledTaskId: "task-auto",
      freshSession: true,
    });
    expect(fresh.structuredContent).toMatchObject({ freshSession: true });
    const steering = yield* call("deva_schedule", {
      action: "update",
      scheduledTaskId: "task-auto",
      sendMode: "auto",
    });
    // Stored for when the task binds a thread; a new thread per run has no turn to steer.
    expect(upserts.at(-1)).toMatchObject({ sendMode: "auto" });
    expect(steering.structuredContent).toMatchObject({ sendMode: "queue" });
    const incomplete = yield* call("deva_schedule", { action: "create", prompt: "Run nightly" });
    expect(declaredFailure(incomplete)).toMatchObject({ code: "invalid_request" });
    const unnamed = yield* call("deva_schedule", { action: "delete" });
    expect(declaredFailure(unnamed)).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("`scheduledTaskId`"),
    });
    const named = yield* call("deva_schedule", {
      action: "create",
      scheduledTaskId: "task-auto",
      prompt: "Run nightly",
    });
    expect(declaredFailure(named)).toMatchObject({ code: "invalid_request" });
  }).pipe(
    Effect.provide(
      layerOrchestratorServer({
        wrapScheduledTasks: () => ({
          list: () =>
            Effect.succeed({
              tasks: [
                scheduledTask("task-full-access", "full-access"),
                scheduledTask("task-auto", "auto"),
              ],
            }),
          upsert: (input) =>
            Effect.sync(() => {
              upserts.push(input);
              const base = scheduledTask(input.id ?? "task-auto", "auto");
              return {
                task: {
                  ...base,
                  ...(input.title === undefined ? {} : { title: input.title }),
                  ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
                  ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
                  ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
                  ...(input.threadMode === undefined ? {} : { threadMode: input.threadMode }),
                  ...(input.sendMode === undefined ? {} : { sendMode: input.sendMode }),
                  ...(input.workspaceStrategy === undefined
                    ? {}
                    : { workspaceStrategy: input.workspaceStrategy }),
                  ...(input.modelSelection === undefined
                    ? {}
                    : { modelSelection: input.modelSelection }),
                  ...(input.runtimeMode === undefined ? {} : { runtimeMode: input.runtimeMode }),
                  ...(input.interactionMode === undefined
                    ? {}
                    : { interactionMode: input.interactionMode }),
                },
              };
            }),
        }),
      }),
    ),
  );
});

it.effect.each([
  { toolName: "deva_thread_interrupt", args: {} },
  { toolName: "deva_thread_force_stop", args: { runId: "run:active" } },
  { toolName: "deva_workflow_stop", args: { subagentId: "workflow-coordinator" } },
])(
  "a caller cannot use $toolName on a thread that runs above its own modes",
  ({ toolName, args }) => {
    const targetThreadId = ThreadId.make("full-access-thread");
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const result = yield* server
        .callTool({
          name: toolName,
          arguments: {
            threadId: targetThreadId,
            ...args,
          },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, clientScope("auto")),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      expect(declaredFailure(result)).toMatchObject({ code: "runtime_mode_escalation_denied" });
    }).pipe(
      Effect.provide(
        layerOrchestratorServer({
          seedThreads: [
            {
              ...McpToolAccessTestkit.liveThreadShell(targetThreadId, {
                runtimeMode: "full-access",
                interactionMode: "default",
                activeRunId: null,
              }),
              projectId: ProjectId.make("project-a"),
            },
          ],
          wrapThreads: () => ({
            stopWorkflow: () => Effect.die("workflow stop must not dispatch above the ceiling"),
            interruptThread: () => Effect.die("interrupt must not dispatch above the ceiling"),
            forceStopThread: () => Effect.die("force stop must not dispatch above the ceiling"),
          }),
        }),
      ),
    );
  },
);

it.effect(
  "deva_background_wait marks work from a turn Claude started before T3 started its run and reports unmatched tasks as task_not_found",
  () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const callWait = (taskIds: ReadonlyArray<string>) =>
        server.callTool({ name: "deva_background_wait", arguments: { taskIds } }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...scope,
            capabilities: new Set<McpInvocationContext.McpCapability>([
              "orchestration",
              "background-wait",
            ]),
          }),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
      const result = yield* callWait(["checks"]);
      expect(result.structuredContent).toEqual({ matched: ["checks"], unmatched: [] });
      const missing = yield* callWait(["missing"]);
      expect(declaredFailure(missing)).toMatchObject({ code: "task_not_found" });
      const finished = yield* callWait(["finished"]);
      expect(declaredFailure(finished)).toEqual(declaredFailure(missing));
    }).pipe(
      Effect.provide(
        layerOrchestratorServer({
          seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId, { activeRunId: null })],
          wrapThreads: () => ({
            awaitBackgroundTasks: ({ threadId, taskIds }) =>
              taskIds.includes("checks")
                ? Effect.succeed({ matched: taskIds, unmatched: [] })
                : Effect.fail(
                    new ThreadManagement.ThreadManagementBackgroundWaitError({
                      threadId,
                      reason: "unmatched",
                      ...(taskIds.includes("finished")
                        ? { unmatchedKind: "finished" as const }
                        : {}),
                    }),
                  ),
          }),
        }),
      ),
    ),
);

it.effect("discovers workflow stop targets and requires orchestration capability", () => {
  const workflowThreadId = ThreadId.make("workflow-parent");
  const shell = McpToolAccessTestkit.liveThreadShell(workflowThreadId);
  const subagentId = NodeId.make("workflow-coordinator");
  const itemId = TurnItemId.make("workflow-coordinator-activity");
  const row: OrchestrationV2ProjectedTurnItem = {
    position: 0,
    visibility: "local",
    sourceThreadId: workflowThreadId,
    sourceItemId: itemId,
    item: {
      id: itemId,
      threadId: workflowThreadId,
      runId: shell.activeRunId,
      nodeId: subagentId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: "running",
      title: "Workflow: checkout review",
      startedAt: shell.createdAt,
      completedAt: null,
      updatedAt: shell.updatedAt,
      type: "subagent",
      subagentId,
      origin: "provider_native",
      driver: ProviderDriverKind.make("claudeAgent"),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      childThreadId: ThreadId.make("workflow-child"),
      prompt: "Review checkout",
      result: null,
    },
  };
  const stopped: Array<{ readonly threadId: ThreadId; readonly subagentId: string }> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const callerScope = clientScope("full-access");
    const read = yield* server
      .callTool({
        name: "deva_thread_read",
        arguments: { threadId: workflowThreadId, view: "activity" },
      })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, callerScope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(read.isError).toBe(false);
    const result = yield* decodeThreadReadResult(read.structuredContent);
    expect(result.items[0]?.subagentId).toBe(subagentId);
    const call = (invocation: McpInvocationContext.McpInvocationScope) =>
      server
        .callTool({
          name: "deva_workflow_stop",
          arguments: { threadId: workflowThreadId, subagentId: result.items[0]?.subagentId },
        })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const denied = yield* call({ ...callerScope, capabilities: new Set(["worktree"]) });
    expect(declaredFailure(denied)).toMatchObject({ code: "capability_denied" });
    expect(stopped).toEqual([]);
    const allowed = yield* call(callerScope);
    expect(allowed.isError).toBe(false);
    expect(stopped).toEqual([{ threadId: "workflow-parent", subagentId: "workflow-coordinator" }]);
  }).pipe(
    Effect.provide(
      layerOrchestratorServer({
        seedThreads: [shell],
        wrapThreads: () => ({
          getRunCount: () => Effect.succeed(1),
          getTimelinePage: () =>
            Effect.succeed({ items: [row], totalItems: 1, hasMore: false, hasEarlier: false }),
          stopWorkflow: (input) =>
            Effect.sync(() => {
              stopped.push(input);
            }),
        }),
      }),
    ),
  );
});

it.effect("only the caller that prepared a pending upload can discard it", () => {
  const otherThreadId = ThreadId.make("other-thread");
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const call = (
      name: string,
      args: Record<string, unknown>,
      invocation: McpInvocationContext.McpInvocationScope,
    ) =>
      server.callTool({ name, arguments: args }).pipe(
        // Attachment tools reach a thread only through the extended tool group.
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          ...invocation,
          toolGroups: new Set(["extended"]),
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    const prepared = yield* call(
      "deva_attachment_prepare_upload",
      { upload: { name: "shot.png", mimeType: "image/png", sizeBytes: 4 } },
      scope,
    );
    const { attachmentId } = prepared.structuredContent as { readonly attachmentId: string };
    const otherThread = {
      ...scope,
      requestNamespace: "other-session",
      thread: { ...scope.thread!, threadId: otherThreadId },
    };

    const refused = yield* call("deva_attachment_discard", { attachmentId }, otherThread);
    expect(declaredFailure(refused)).toMatchObject({ code: "invalid_request" });

    yield* TestClock.adjust(24 * 60 * 60 * 1000 + 5 * 60_000);
    yield* call(
      "deva_attachment_prepare_upload",
      { upload: { name: "later.png", mimeType: "image/png", sizeBytes: 4 } },
      scope,
    );

    const discarded = yield* call(
      "deva_attachment_discard",
      { attachmentId },
      { ...scope, requestNamespace: "mcp-core-session-2" },
    );
    expect(discarded.isError).toBe(false);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerAttachmentToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(AssetSigner.layer),
        Layer.provide(
          layerCoreSupport({
            prefix: "t3-mcp-attachment-",
            seedThreads: [
              McpToolAccessTestkit.liveThreadShell(threadId, {
                activeRunId: RunId.make("run:mcp-core-attachment-1"),
              }),
              McpToolAccessTestkit.liveThreadShell(otherThreadId, {
                activeRunId: RunId.make("run:mcp-core-attachment-2"),
              }),
            ],
          }),
        ),
      ),
    ),
  );
});

it.effect("replays an attachment send after the client loses the reply", () => {
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const call = (
      name: string,
      args: Record<string, unknown>,
      invocation = clientScope("full-access"),
    ) =>
      server
        .callTool({ name, arguments: args })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const upload = { type: "image", name: "shot.png", mimeType: "image/png", sizeBytes: 4 };
    const prepared = yield* call("deva_attachment_prepare_upload", { upload });
    const { attachmentId } = prepared.structuredContent as { readonly attachmentId: string };
    yield* fs.writeFile(path.join(config.attachmentsDir, `${attachmentId}.png`), new Uint8Array(4));
    const input = {
      threadId,
      clientRequestId: "lost-reply",
      message: "Check this",
      attachments: [{ ...upload, id: attachmentId }],
    };
    const send = (args: Record<string, unknown>, caller = clientScope("full-access")) =>
      call("deva_thread_send_attachments", args, caller);
    const [original, concurrent] = yield* Effect.all([send(input), send(input)], {
      concurrency: 2,
    });
    expect(original.isError).toBe(false);
    expect(concurrent.structuredContent).toEqual(original.structuredContent);
    expect((yield* call("deva_attachment_discard", { attachmentId })).isError).toBe(false);

    const retry = yield* send(input);
    expect(retry.structuredContent).toEqual(original.structuredContent);
    expect(declaredFailure(yield* send(input, clientScope("approval-required")))).toMatchObject({
      code: "runtime_mode_escalation_denied",
    });
    expect(declaredFailure(yield* send({ ...input, message: "Different" }))).toMatchObject({
      code: "invalid_request",
    });
    expect(
      declaredFailure(
        yield* send({
          ...input,
          attachments: [{ ...upload, id: attachmentId, name: "other.png" }],
        }),
      ),
    ).toMatchObject({ code: "invalid_request" });
    const records = yield* threads.getThreadRecords(threadId, ["messages", "runs"]);
    expect(records.messages).toHaveLength(1);
    expect(records.runs).toHaveLength(1);
    expect(retry.structuredContent).toMatchObject({
      threadId,
      messageId: records.messages[0]!.id,
      runId: records.runs[0]!.id,
    });
    expect(yield* fs.readDirectory(config.attachmentsDir)).toHaveLength(1);

    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* worker.drain();
    expect(turns).toHaveLength(1);
    expect(turns[0]!.turn).toMatchObject({
      runId: records.runs[0]!.id,
      message: {
        messageId: records.messages[0]!.id,
        attachments: records.messages[0]!.attachments,
      },
    });

    const fresh = {
      threadId,
      message: input.message,
      attachments: records.messages[0]!.attachments,
    };
    const other = clientScope("full-access", "other");
    expect((yield* send({ ...fresh, clientRequestId: input.clientRequestId }, other)).isError).toBe(
      false,
    );
    expect((yield* send({ ...fresh, clientRequestId: "next" })).isError).toBe(false);
    expect((yield* send(fresh)).isError).toBe(false);
    expect((yield* send(fresh)).isError).toBe(false);
    const after = yield* threads.getThreadRecords(threadId, ["messages"]);
    expect(after.messages.filter((message) => message.createdBy === "agent")).toHaveLength(5);
  }).pipe(
    Effect.provide(
      McpHttpServer.layerAttachmentToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(AssetSigner.layer),
        Layer.provideMerge(
          layerCoreSupport({
            seedThreads: [McpToolAccessTestkit.liveThreadShell(threadId, { activeRunId: null })],
            adapterRegistry: ProviderAdapterRegistry.layerSingle(
              McpToolkitSupport.makeScriptedProviderAdapter({
                instanceId: ProviderInstanceId.make("codex"),
                driver: ProviderDriverKind.make("codex"),
                model: "gpt-5",
                cwd: process.cwd(),
                capabilities: CodexProviderCapabilities,
                turns,
              }),
            ),
          }),
        ),
      ),
    ),
  );
});

const settleBusTime = DateTime.makeUnsafe("2026-12-24T10:00:00.000Z");

const makeSettleBusHarness = () => {
  const parentId = ThreadId.make("mcp-settle-parent");
  const childId = ThreadId.make("mcp-settle-child");
  const observerId = ThreadId.make("mcp-settle-observer");
  const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
  const childShell: OrchestrationV2ThreadShell = {
    ...McpToolAccessTestkit.liveThreadShell(childId, { activeRunId: null }),
    hierarchyParentThreadId: parentId,
  };
  const layerSupport = layerCoreSupport({
    seedThreads: [
      McpToolAccessTestkit.liveThreadShell(parentId, { activeRunId: null }),
      childShell,
      McpToolAccessTestkit.liveThreadShell(observerId, { activeRunId: null }),
    ],
    adapterRegistry: ProviderAdapterRegistry.layerSingle(
      McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        model: "gpt-5",
        cwd: process.cwd(),
        capabilities: CodexProviderCapabilities,
        turns,
      }),
    ),
  });
  const layerFull = McpHttpServer.layerThreadToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerSupport),
  );

  const scopeFor = (callerId: ThreadId): McpInvocationContext.McpInvocationScope => ({
    ...scope,
    requestNamespace: `mcp-settle:${callerId}`,
    thread: {
      threadId: callerId,
      providerSessionId: `mcp-settle-session:${callerId}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
  });

  const run = <A, E, R>(
    body: (helpers: {
      readonly parentId: ThreadId;
      readonly childId: ThreadId;
      readonly observerId: ThreadId;
      readonly childShell: OrchestrationV2ThreadShell;
      readonly organize: (
        callerId: ThreadId,
        args: Record<string, unknown>,
      ) => Effect.Effect<McpSchema.CallToolResult, never>;
      readonly flush: Effect.Effect<void>;
      readonly systemWakes: (targetId: ThreadId) => Effect.Effect<ReadonlyArray<string>>;
      readonly settleWakes: (targetId: ThreadId) => Effect.Effect<ReadonlyArray<string>>;
      readonly settleSelf: (ordinal: number) => Effect.Effect<void>;
    }) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      // Advance the test clock before building support layers so periodic fibers start at settleBusTime.
      yield* TestClock.setTime(DateTime.toEpochMillis(settleBusTime));
      return yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        const eventSink = yield* EventSink.EventSinkV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threads = yield* ThreadManagement.ThreadManagementService;
        // Start a real active run on the parent so it can both call MCP tools and queue bus wakes.
        yield* orchestrator
          .dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("cmd:mcp-settle-parent-turn"),
            threadId: parentId,
            messageId: MessageId.make("msg:mcp-settle-parent-turn"),
            text: "Parent active turn",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
            envelope: { origin: "human", channel: "web" },
          })
          .pipe(Effect.orDie);
        const organize = (callerId: ThreadId, args: Record<string, unknown>) =>
          server
            .callTool({ name: "deva_thread_organize", arguments: args })
            .pipe(
              Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(callerId)),
              Effect.provideService(McpSchema.McpServerClient, client),
              Effect.orDie,
            );
        const flush = Effect.gen(function* () {
          yield* bus.drain;
          yield* TestClock.adjust(Duration.millis(300));
          yield* bus.drain;
        }).pipe(Effect.orDie);
        const systemWakes = (targetId: ThreadId) =>
          threads.getThreadRecords(targetId, ["messages"]).pipe(
            Effect.map(({ messages }) =>
              messages
                .filter((message) => message.envelope?.origin === "system_event")
                .map((message) => message.text),
            ),
            Effect.orDie,
          );
        const settleWakes = (targetId: ThreadId) =>
          systemWakes(targetId).pipe(
            Effect.map((texts) => texts.filter((text) => text.includes("[thread.settled]"))),
          );
        const settleSelf = (ordinal: number) =>
          Effect.gen(function* () {
            const runId = RunId.make(`run:mcp-settle-self:${ordinal}`);
            const startAt = yield* DateTime.now;
            const run = {
              id: runId,
              threadId: childId,
              ordinal,
              providerInstanceId: childShell.providerInstanceId,
              modelSelection: childShell.modelSelection,
              providerThreadId: null,
              userMessageId: MessageId.make(`msg:mcp-settle-self:${ordinal}`),
              rootNodeId: null,
              activeAttemptId: null,
              status: "running" as const,
              requestedAt: startAt,
              startedAt: startAt,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            };
            yield* eventSink.write({
              commandId: CommandId.make(`cmd:mcp-settle-self-start:${ordinal}`),
              events: [
                {
                  id: EventId.make(`event:mcp-settle-self-start:${ordinal}`),
                  type: "run.created",
                  threadId: childId,
                  runId,
                  occurredAt: startAt,
                  payload: run,
                },
              ],
            });
            const afterSequence = yield* orchestrator.getThreadEventSequence(childId);
            const settledEvent = yield* orchestrator
              .streamStoredEventsFrom({
                threadId: childId,
                afterSequence,
                eventType: "thread.settled",
              })
              .pipe(Stream.runHead, Effect.forkChild);
            const requested = yield* organize(childId, { action: "settle" });
            expect(requested.isError).toBe(false);
            expect(requested.structuredContent).toEqual({ settlesWhenTurnEnds: true });
            const endAt = yield* DateTime.now;
            yield* eventSink.write({
              commandId: CommandId.make(`cmd:mcp-settle-self-end:${ordinal}`),
              events: [
                messageUpdatedEvent(
                  `event:mcp-settle-answer:${ordinal}`,
                  makeMessage(childId, MessageId.make(`msg:mcp-settle-answer:${ordinal}`), endAt, {
                    runId,
                    text: "All checks passed.",
                  }),
                ),
                {
                  id: EventId.make(`event:mcp-settle-self-end:${ordinal}`),
                  type: "run.updated",
                  threadId: childId,
                  runId,
                  occurredAt: endAt,
                  payload: { ...run, status: "completed", completedAt: endAt },
                },
              ],
            });
            yield* Fiber.join(settledEvent);
          }).pipe(Effect.orDie);
        return yield* body({
          parentId,
          childId,
          observerId,
          childShell,
          organize,
          flush,
          systemWakes,
          settleWakes,
          settleSelf,
        });
      }).pipe(Effect.scoped, Effect.provide(layerFull));
    });

  return { run };
};

it.effect(
  "sends no settle wake to the parent that settled its child through deva_thread_organize, while another subscriber receives it",
  () =>
    makeSettleBusHarness().run(({ parentId, childId, observerId, organize, flush, settleWakes }) =>
      Effect.gen(function* () {
        const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
        const eventStore = yield* EventStore.EventStoreV2;
        yield* bus.start();
        yield* bus.subscribe({
          subscriberThreadId: observerId,
          sourceThreadId: childId,
          eventTypes: ["thread.settled"],
        });

        const settled = yield* organize(parentId, { action: "settle", threadId: childId });
        expect(settled.isError).toBe(false);
        yield* flush;

        expect(yield* settleWakes(parentId)).toHaveLength(0);
        expect(yield* settleWakes(observerId)).toHaveLength(1);

        // Confirm the stored event carries settledByThreadId after a SQLite round trip.
        const storedEvents = yield* eventStore
          .read({ threadId: childId, eventType: "thread.settled" })
          .pipe(Stream.runCollect);
        expect(storedEvents).toHaveLength(1);
        expect(storedEvents[0]!.event).toMatchObject({
          type: "thread.settled",
          settledByThreadId: parentId,
        });
      }),
    ),
);

it.effect(
  "skips the parent's own one-shot subscription when the parent settles its child and keeps that subscription active",
  () =>
    makeSettleBusHarness().run(
      ({ parentId, childId, observerId, organize, flush, settleWakes, settleSelf }) =>
        Effect.gen(function* () {
          const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
          yield* bus.start();
          const parentSub = yield* bus.subscribe({
            subscriberThreadId: parentId,
            sourceThreadId: childId,
            eventTypes: ["thread.settled"],
            oneShot: true,
          });
          yield* bus.subscribe({
            subscriberThreadId: observerId,
            sourceThreadId: childId,
            eventTypes: ["thread.settled"],
          });

          const firstSettle = yield* organize(parentId, { action: "settle", threadId: childId });
          expect(firstSettle.isError).toBe(false);
          yield* flush;

          expect(yield* settleWakes(parentId)).toHaveLength(0);
          expect(yield* settleWakes(observerId)).toHaveLength(1);
          const subsAfterParentSettle = yield* bus.listSubscriptions({
            subscriberThreadId: parentId,
          });
          expect(
            subsAfterParentSettle.find((sub) => sub.subscriptionId === parentSub.subscriptionId)
              ?.status,
          ).toBe("active");

          // Reopen the child and have it settle itself. The preserved one-shot subscription now fires.
          yield* TestClock.adjust(Duration.seconds(1));
          expect(
            (yield* organize(parentId, { action: "unsettle", threadId: childId })).isError,
          ).toBe(false);
          yield* TestClock.adjust(Duration.seconds(1));
          yield* settleSelf(1);
          yield* flush;

          expect(yield* settleWakes(parentId)).toHaveLength(1);
          const subsAfterChildSettle = yield* bus.listSubscriptions({
            subscriberThreadId: parentId,
          });
          expect(
            subsAfterChildSettle.find((sub) => sub.subscriptionId === parentSub.subscriptionId)
              ?.status,
          ).toBe("fired");
        }),
    ),
);

it.effect("delivers one result when a child settles itself through deva_thread_organize", () =>
  makeSettleBusHarness().run(({ parentId, childId, flush, systemWakes, settleSelf }) =>
    Effect.gen(function* () {
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      yield* bus.start();

      yield* settleSelf(1);
      yield* flush;
      expect(yield* systemWakes(parentId)).toHaveLength(0);
      yield* TestClock.adjust(Duration.minutes(3));
      yield* flush;
      const results = yield* systemWakes(parentId);
      expect(results).toHaveLength(1);
      expect(results[0]).toContain(childId);
      expect(results[0]).toContain("completed.\n\nAll checks passed.");
      expect(results[0]).not.toContain("[thread.settled]");
      yield* TestClock.adjust(Duration.minutes(3));
      yield* flush;
      expect(yield* systemWakes(parentId)).toEqual(results);
    }),
  ),
);

it.effect("ignores a spoofed settledByThreadId sent by a WebSocket client command", () =>
  makeSettleBusHarness().run(({ parentId, childId, flush, systemWakes }) =>
    Effect.gen(function* () {
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      yield* bus.start();

      const clientCommand: Extract<OrchestrationV2Command, { readonly type: "thread.settle" }> = {
        type: "thread.settle",
        commandId: CommandId.make("cmd:ws-spoof-settle"),
        threadId: childId,
        settledByThreadId: parentId,
      };
      const sanitized = ThreadManagement.withCreationProvenance(clientCommand, {
        createdBy: "user",
        creationSource: "web",
        envelope: { origin: "human", channel: "web" },
      });
      expect(sanitized.type).toBe("thread.settle");
      if (sanitized.type !== "thread.settle") return;
      expect(sanitized.settledByThreadId).toBeUndefined();

      yield* orchestrator.dispatch(sanitized);
      yield* flush;

      const wakes = yield* systemWakes(parentId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toContain("[thread.settled]");
      yield* TestClock.adjust(Duration.minutes(6));
      yield* flush;
      expect(yield* systemWakes(parentId)).toEqual(wakes);
    }),
  ),
);

it.effect("delivers an old stored thread.settled event with no settledByThreadId as before", () =>
  makeSettleBusHarness().run(({ parentId, childId, childShell, flush, systemWakes }) =>
    Effect.gen(function* () {
      const bus = yield* OrchestrationEventBus.OrchestrationEventBus;
      const sql = yield* SqlClient.SqlClient;
      // Record the bus cursor after seeded thread.created events, then stop the bus.
      yield* Effect.scoped(bus.start());

      const settledIso = DateTime.formatIso(settleBusTime);
      const oldThreadPayload = {
        ...McpToolAccessTestkit.idleThreadProjection(childShell).thread,
        createdAt: DateTime.formatIso(childShell.createdAt),
        updatedAt: settledIso,
        settledOverride: "settled",
        settledAt: settledIso,
      };
      // Insert a legacy SQLite row whose metadata_json has no settledByThreadId.
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type,
          occurred_at, command_id, causation_event_id, correlation_id,
          actor_kind, payload_json, metadata_json, application_event_version
        ) VALUES (
          'event:legacy-settled', 'thread', ${childId}, 99, 'thread.settled',
          ${settledIso}, 'cmd:legacy-settled', NULL, 'cmd:legacy-settled',
          'server', ${JSON.stringify(oldThreadPayload)}, '{}', 2
        )
      `;

      // Restart the bus so it replays the old stored row through OrchestrationEventStore.
      yield* bus.start();
      yield* flush;

      const wakes = yield* systemWakes(parentId);
      expect(wakes).toHaveLength(1);
      expect(wakes[0]).toContain("[thread.settled]");
      yield* TestClock.adjust(Duration.minutes(6));
      yield* flush;
      expect(yield* systemWakes(parentId)).toEqual(wakes);
    }),
  ),
);
