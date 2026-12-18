import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type RuntimeMode,
} from "@deva/contracts";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { resolveAttachmentPathById } from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as CoordinatorQueueService from "../../../orchestration-v2/CoordinatorQueueService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../../../orchestration-v2/ThreadViewers.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as PreviewBrowser from "../../../preview/PreviewBrowser.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as CoordinatorQueuesHandlers from "./handlers.ts";
import { CoordinatorQueuesToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env:coord-queues-test");
const fullAccessThreadId = ThreadId.make("thread:coord-full");
const autoModeThreadId = ThreadId.make("thread:coord-auto");
const projectId = ProjectId.make("project:coord-queues");

// Minimal valid 1x1 PNG (67 bytes).
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const makeStubSendResult = (
  input: ThreadManagementService.ThreadManagementSendInput,
): ThreadManagementService.ThreadManagementSendResult => {
  const now = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  const runId = RunId.make("run:mcp-steer:1");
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
    dispatch: { sequence: 1, storedEvents: [] },
    message,
    run,
    turnItem: null,
    delivery: "steered",
  };
};

const makeTestLayer = () => {
  const threadModes = new Map<ThreadId, RuntimeMode>([
    [fullAccessThreadId, "full-access"],
    [autoModeThreadId, "auto"],
  ]);

  const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    getThreadShell: (threadId: ThreadId) => {
      const runtimeMode = threadModes.get(threadId);
      if (runtimeMode === undefined) return Effect.succeed(null);
      return Effect.succeed({ ...liveThreadShell(threadId, { runtimeMode }), projectId });
    },
    sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
      Effect.succeed(makeStubSendResult(input)),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);

  const layerPreviewBrowser = Layer.succeed(PreviewBrowser.PreviewBrowser, {
    installed: Effect.succeedNone,
  } as unknown as PreviewBrowser.PreviewBrowser["Service"]);

  const layerBase = Layer.mergeAll(
    NodeCrypto.layerSecureRandom,
    Sqlite.layerMemory,
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-coord-mcp-" }),
    McpProviderSessions.layer,
    ThreadViewers.layer,
    layerPreviewBrowser,
    layerThreads,
  ).pipe(Layer.provideMerge(NodeServices.layer));

  const layerServices = Layer.mergeAll(CoordinatorQueueService.layer, HtmlRender.layer).pipe(
    Layer.provideMerge(layerBase),
  );

  return McpToolAccess.HandlersLayer.layer(CoordinatorQueuesHandlers.layer).pipe(
    Layer.provideMerge(layerServices),
  );
};

const threadScope = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `provider:${threadId}`,
  capabilities: new Set(["orchestration"]),
  thread: {
    threadId,
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerSessionId: `session:${threadId}`,
  },
  client: undefined,
  issuedAt: 0,
});

const readOnlyClientScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:read-only",
  capabilities: new Set(["orchestration"]),
  thread: undefined,
  client: {
    sessionId: "client:read-only",
    label: "Read-only test client",
    access: "read-only",
  },
  issuedAt: 0,
};

const callTool = <Name extends keyof typeof CoordinatorQueuesToolkit.tools>(
  name: Name,
  params: (typeof CoordinatorQueuesToolkit.tools)[Name]["parametersSchema"]["Type"],
  scope: McpInvocationContext.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const built = yield* CoordinatorQueuesToolkit;
    const chunks = yield* built
      .handle(name as never, params as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    const last = chunks.at(-1);
    if (last === undefined) throw new Error(`Tool ${String(name)} yielded no result`);
    return last as {
      readonly isFailure: boolean;
      readonly result: unknown;
    };
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));

it.effect("refuses read-only outside clients on all mutating tools while allowing list reads", () =>
  Effect.gen(function* () {
    const writeCalls = yield* Effect.all([
      callTool(
        "deva_wait_add",
        { threadId: fullAccessThreadId, label: "PR", kind: "pr", targetKey: "o/r#1" },
        readOnlyClientScope,
      ),
      callTool(
        "deva_needs_you_add",
        {
          threadId: fullAccessThreadId,
          title: "Decide",
          summary: "Pick one",
          category: "product",
        },
        readOnlyClientScope,
      ),
      callTool(
        "deva_decision_record",
        {
          threadId: fullAccessThreadId,
          title: "Choice",
          chosenOption: "A",
          rationale: "Because",
        },
        readOnlyClientScope,
      ),
    ]);
    for (const outcome of writeCalls) {
      assert.isTrue(outcome.isFailure);
      expect(outcome.result).toMatchObject({ code: "capability_denied" });
    }

    const listOutcome = yield* callTool("deva_wait_list", {}, readOnlyClientScope);
    assert.isFalse(listOutcome.isFailure);
    expect(listOutcome.result).toEqual({ waits: [] });
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("refuses local HTML and image file paths from non-full-access threads", () =>
  Effect.gen(function* () {
    const scope = threadScope(autoModeThreadId);
    const htmlPathOutcome = yield* callTool(
      "deva_needs_you_add",
      {
        title: "UI mockup",
        summary: "Pick variant",
        category: "ui",
        visualArtifact: {
          kind: "html",
          path: "/tmp/mockup.html",
          title: "Mockup",
          height: 300,
        },
      },
      scope,
    );
    assert.isTrue(htmlPathOutcome.isFailure);
    expect(htmlPathOutcome.result).toMatchObject({ code: "capability_denied" });

    const imagePathOutcome = yield* callTool(
      "deva_needs_you_add",
      {
        title: "UI screenshot",
        summary: "Pick variant",
        category: "ui",
        visualArtifact: {
          kind: "image",
          path: "/tmp/mockup.png",
        },
      },
      scope,
    );
    assert.isTrue(imagePathOutcome.isFailure);
    expect(imagePathOutcome.result).toMatchObject({ code: "capability_denied" });
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "rejects category ui without visualArtifact and ingests inline HTML without recordHtmlRender",
  () =>
    Effect.gen(function* () {
      const scope = threadScope(fullAccessThreadId);
      const config = yield* ServerConfig.ServerConfig;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId,
        threadId: fullAccessThreadId,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerSessionId: `session:${fullAccessThreadId}`,
        endpoint: "http://127.0.0.1/mcp",
        authorizationHeader: "Bearer test",
        browserToolsAvailable: false,
      });

      const missingVisual = yield* callTool(
        "deva_needs_you_add",
        {
          title: "Button alignment",
          summary: "Left or right?",
          category: "ui",
        },
        scope,
      );
      assert.isTrue(missingVisual.isFailure);
      expect(missingVisual.result).toMatchObject({ code: "invalid_request" });

      const html = "<!doctype html><html><body><p>Option A vs Option B</p></body></html>";
      const created = yield* callTool(
        "deva_needs_you_add",
        {
          title: "Button alignment",
          summary: "Left or right?",
          category: "ui",
          options: [
            { id: "left", label: "Left aligned" },
            { id: "right", label: "Right aligned", recommended: true },
          ],
          visualArtifact: {
            kind: "html",
            html,
            title: "Alignment Mockup",
            height: 280,
          },
        },
        scope,
      );
      assert.isFalse(created.isFailure);
      const { item } = created.result as {
        readonly item: {
          readonly visualArtifact: { readonly kind: string; readonly attachmentId: string } | null;
        };
      };
      assert.strictEqual(item.visualArtifact?.kind, "html");
      const attachmentId = item.visualArtifact!.attachmentId;
      const storedPath = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId,
      });
      assert.isNotNull(storedPath);

      // publishAttachment must NOT register the HTML into McpProviderSessions.recordHtmlRender.
      const recorded = yield* mcpSessions.takeHtmlRender(fullAccessThreadId, {
        html,
        title: "Alignment Mockup",
        height: 280,
      });
      assert.isUndefined(recorded);
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect(
  "completes full CRUD round-trips for waits, needs_you, decisions, and local image ingestion",
  () =>
    Effect.gen(function* () {
      const scope = threadScope(fullAccessThreadId);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;

      // Waits round-trip
      const addedWait = yield* callTool(
        "deva_wait_add",
        { label: "CI build", kind: "pr", targetKey: "deva/repo#29", wakeOnResolve: false },
        scope,
      );
      assert.isFalse(addedWait.isFailure);
      const waitId = (addedWait.result as { readonly wait: { readonly id: string } }).wait.id;

      const listedWaits = yield* callTool("deva_wait_list", { status: "open" }, scope);
      assert.isFalse(listedWaits.isFailure);
      assert.strictEqual(
        (listedWaits.result as { readonly waits: ReadonlyArray<unknown> }).waits.length,
        1,
      );

      const resolvedWait = yield* callTool(
        "deva_wait_resolve",
        { id: waitId as never, resolutionSummary: "Green" },
        scope,
      );
      assert.isFalse(resolvedWait.isFailure);
      expect(resolvedWait.result).toMatchObject({ wait: { id: waitId, status: "resolved" } });

      // Needs-you resolve + dismiss round-trip
      const ny1 = yield* callTool(
        "deva_needs_you_add",
        {
          title: "API shape",
          summary: "REST or RPC?",
          category: "architecture",
          options: [
            { id: "rpc", label: "WS RPC" },
            { id: "rest", label: "REST" },
          ],
        },
        scope,
      );
      const ny1Id = (ny1.result as { readonly item: { readonly id: string } }).item.id;
      const ny1Resolved = yield* callTool(
        "deva_needs_you_resolve",
        { id: ny1Id as never, optionId: "rpc", humanNote: "Consistent with app" },
        scope,
      );
      assert.isFalse(ny1Resolved.isFailure);
      expect(ny1Resolved.result).toMatchObject({
        item: { id: ny1Id, status: "resolved", chosenOptionId: "rpc", steerStatus: "sent" },
        decision: { sourceNeedsYouId: ny1Id, chosenOption: "WS RPC" },
      });

      const ny2 = yield* callTool(
        "deva_needs_you_add",
        { title: "Optional polish", summary: "Skip?", category: "other" },
        scope,
      );
      const ny2Id = (ny2.result as { readonly item: { readonly id: string } }).item.id;
      const ny2Dismissed = yield* callTool(
        "deva_needs_you_resolve",
        { id: ny2Id as never, status: "dismissed", humanNote: "Handled already" },
        scope,
      );
      assert.isFalse(ny2Dismissed.isFailure);
      expect(ny2Dismissed.result).toMatchObject({ item: { id: ny2Id, status: "dismissed" } });

      const nyList = yield* callTool("deva_needs_you_list", { status: "open" }, scope);
      expect(nyList.result).toEqual({ items: [] });

      // Decision record with local image ingestion + override round-trip
      const tempDir = yield* fs.makeTempDirectory({ prefix: "t3-coord-img-" });
      const imgPath = path.join(tempDir, "preview.png");
      yield* fs.writeFile(imgPath, TINY_PNG);

      const recordedDecision = yield* callTool(
        "deva_decision_record",
        {
          title: "Card density",
          chosenOption: "Compact",
          rationale: "Fits 3 columns",
          category: "ui",
          visualArtifact: { kind: "image", path: imgPath, caption: "Compact card" },
        },
        scope,
      );
      assert.isFalse(recordedDecision.isFailure);
      const decision = (
        recordedDecision.result as {
          readonly decision: {
            readonly id: string;
            readonly version: number;
            readonly visualArtifact: {
              readonly kind: string;
              readonly attachmentId: string;
              readonly mimeType: string;
              readonly width?: number;
              readonly height?: number;
            } | null;
          };
        }
      ).decision;
      assert.strictEqual(decision.visualArtifact?.kind, "image");
      assert.strictEqual(decision.visualArtifact?.mimeType, "image/png");
      assert.strictEqual(decision.visualArtifact?.width, 1);
      assert.strictEqual(decision.visualArtifact?.height, 1);
      assert.isNotNull(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: decision.visualArtifact!.attachmentId,
        }),
      );

      const overridden = yield* callTool(
        "deva_decision_override",
        {
          id: decision.id as never,
          expectedVersion: decision.version,
          overrideChoice: "Comfortable",
          overrideNote: "More breathing room",
        },
        scope,
      );
      assert.isFalse(overridden.isFailure);
      expect(overridden.result).toMatchObject({
        decision: {
          id: decision.id,
          status: "overridden",
          version: 2,
          overrideChoice: "Comfortable",
          steerStatus: "sent",
        },
      });

      const decisionsList = yield* callTool(
        "deva_decision_list",
        { threadId: fullAccessThreadId },
        scope,
      );
      assert.isFalse(decisionsList.isFailure);
      assert.strictEqual(
        (decisionsList.result as { readonly decisions: ReadonlyArray<unknown> }).decisions.length,
        2,
      );
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("keeps all 9 coordinator queue tools deferred and discoverable via tool_search", () =>
  Effect.gen(function* () {
    const searchable = Object.values(CoordinatorQueuesToolkit.tools).map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: advertisedJsonSchema(tool),
    }));
    const exposure = McpToolExposure.make(
      () => searchable,
      () => Effect.void,
    );
    const sessionId = "session:search-test";

    for (const tool of searchable) {
      assert.isFalse(exposure.isListed(sessionId, tool.name, "deferred"));
      assert.isFalse(exposure.isListed(sessionId, tool.name, "deferred-proxy"));
    }

    for (const [query, expectedPrefix] of [
      ["wait", "deva_wait_"],
      ["needs_you", "deva_needs_you_"],
      ["decision", "deva_decision_"],
      ["coordinator", "deva_"],
      ["queue", "deva_"],
    ] as const) {
      const results = yield* exposure.search(sessionId, query, { mode: "deferred-proxy" });
      assert.isTrue(
        results.some((tool) => tool.name.startsWith(expectedPrefix)),
        `Expected query "${query}" to find tools starting with "${expectedPrefix}"`,
      );
    }
  }),
);
