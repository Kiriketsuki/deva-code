// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests isolate Kioku storage in temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  EnvironmentId,
  EventId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@deva/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
// oxlint-disable-next-line deva/no-raw-mcp-registration -- the testkit calls tools McpHttpServer registered and registers none.
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

export const environmentId = EnvironmentId.make("mcp-memory-environment");
export const threadId = ThreadId.make("mcp-memory-thread");

export const makeTempDir = (prefix: string) =>
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-memory-test", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-memory-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});

/** A thread caller. `kiokuSession` stands for what `McpHttpServer` reads from its thread and instance. */
export const makeScope = (
  kiokuMemoryEnabled: boolean,
  kiokuSession?: McpInvocationContext.McpKiokuSession,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "mcp-memory-session",
  thread: {
    threadId,
    providerSessionId: "mcp-memory-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
  kiokuMemoryEnabled,
  ...(kiokuSession === undefined ? {} : { kiokuSession }),
});

/** A session whose `KIOKU_ACCOUNT` is `personal`, for tests that call tools by id. */
export const makePersonalScope = () =>
  makeScope(true, { cwd: null, configDir: null, envAccount: "personal" });

export const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

export const seedLiveThreadLayer = (shell: OrchestrationV2ThreadShell) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const threadEvent: OrchestrationV2DomainEvent = {
        id: EventId.make("seed:memory:thread:0"),
        type: "thread.created",
        threadId: shell.id,
        occurredAt: shell.createdAt,
        payload: McpToolAccessTestkit.idleThreadProjection(shell).thread,
      };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> =
        shell.activeRunId === null
          ? [threadEvent]
          : [
              threadEvent,
              {
                id: EventId.make("seed:memory:run:0"),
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
                  userMessageId: MessageId.make("msg:memory:0"),
                  rootNodeId: null,
                  activeAttemptId: null,
                  status: "running",
                  requestedAt: shell.createdAt,
                  startedAt: null,
                  completedAt: null,
                  checkpointId: null,
                  contextHandoffId: null,
                },
              },
            ];
      yield* eventSink.write({ events });
    }),
  );

export const makeMemoryMcpLayer = (options: {
  readonly kiokuRepoDir: string;
  readonly kiokuMemoryEnabled: boolean;
}) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-memory-",
    name: "mcp-memory",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    settings: {
      kiokuMemoryEnabled: options.kiokuMemoryEnabled,
      kiokuRepoDir: options.kiokuRepoDir,
    },
  });
  const layerSeeded = seedLiveThreadLayer(McpToolAccessTestkit.liveThreadShell(threadId)).pipe(
    Layer.provideMerge(layerBase),
  );
  const layerMemory = SirkeEngineService.layer.pipe(
    Layer.provideMerge(KiokuMemoryService.layer),
    Layer.provideMerge(layerSeeded),
  );
  return McpHttpServer.layerMemoryToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(layerMemory),
  );
};

export const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );
