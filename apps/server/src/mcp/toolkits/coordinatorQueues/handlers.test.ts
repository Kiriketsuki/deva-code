import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import {
  type CoordinatorNeedsYouItem,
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
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import { ordinaryThreadAuthority } from "../../../../testkit/OrdinaryThreadAuthority.ts";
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
import { mergeApprovalNeedsYouId } from "../../../orchestration-v2/mergeApprovalNeedsYou.ts";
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

const makeTestLayer = (sent: ThreadManagementService.ThreadManagementSendInput[] = []) => {
  const threadModes = new Map<ThreadId, RuntimeMode>([
    [fullAccessThreadId, "full-access"],
    [autoModeThreadId, "auto"],
  ]);

  const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    botAuthority: ordinaryThreadAuthority,
    getThreadShell: (threadId: ThreadId) => {
      const runtimeMode = threadModes.get(threadId);
      if (runtimeMode === undefined) return Effect.succeed(null);
      const shell = liveThreadShell(threadId, { runtimeMode });
      return Effect.succeed({
        ...shell,
        projectId,
        lineage:
          threadId === autoModeThreadId
            ? {
                rootThreadId: fullAccessThreadId,
                parentThreadId: fullAccessThreadId,
                relationshipToParent: "subagent",
              }
            : shell.lineage,
      });
    },
    sendToThread: (input: ThreadManagementService.ThreadManagementSendInput) =>
      Effect.sync(() => {
        sent.push(input);
        return makeStubSendResult(input);
      }),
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

it.effect.each([
  ["self", autoModeThreadId, autoModeThreadId],
  ["parent", autoModeThreadId, fullAccessThreadId],
  ["denied", fullAccessThreadId, autoModeThreadId],
] as const)("checks queue item owners for %s writes", ([relation, owner, caller]) => {
  const sent: ThreadManagementService.ThreadManagementSendInput[] = [];
  return Effect.gen(function* () {
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    const scope = threadScope(caller);
    const decision = yield* service.recordDecision({
      threadId: owner,
      title: "Pick",
      chosenOption: "A",
      rationale: "Default",
    });
    const item = yield* service.addNeedsYou({
      threadId: owner,
      title: "Pick",
      summary: "Choose",
      category: "architecture",
    });
    const wait = yield* service.addWait({
      threadId: owner,
      label: "Build",
      kind: "pr",
      targetKey: "sample-org/app#12",
      wakeOnResolve: false,
    });
    const results = [
      yield* callTool(
        "deva_decision",
        { action: "override", threadId: caller, id: decision.id, overrideChoice: "B" },
        scope,
      ),
      yield* callTool(
        "deva_needs_you",
        { action: "dismiss", threadId: caller, id: item.id },
        scope,
      ),
      yield* callTool("deva_wait", { action: "resolve", threadId: caller, id: wait.id }, scope),
    ];
    expect(results.map((result) => result.isFailure)).toEqual(Array(3).fill(relation === "denied"));
    if (relation === "denied") {
      expect(sent).toHaveLength(0);
    } else {
      expect(sent[0]).toMatchObject({
        createdBy: "system",
        creationSource: "server",
        text: expect.stringContaining(caller),
      });
    }
  }).pipe(Effect.provide(makeTestLayer(sent)));
});

it.effect("rejects a user actor and logs MCP decisions as agent", () =>
  Effect.gen(function* () {
    const result = yield* callTool(
      "deva_decision",
      {
        action: "log",
        actor: "user" as never,
        title: "Pick",
        chosenOption: "A",
        rationale: "Default",
      },
      threadScope(autoModeThreadId),
    );
    assert.isTrue(result.isFailure);
    const service = yield* CoordinatorQueueService.CoordinatorQueueService;
    assert.deepStrictEqual(yield* service.listDecisions(), []);
    const logged = yield* callTool(
      "deva_decision",
      { action: "log", title: "Pick", chosenOption: "A", rationale: "Default" },
      threadScope(autoModeThreadId),
    );
    expect(logged.result).toMatchObject({ decision: { actor: "agent" } });
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("refuses read-only outside clients on every write action while allowing list reads", () =>
  Effect.gen(function* () {
    const writeCalls = yield* Effect.all([
      callTool(
        "deva_wait",
        {
          action: "add",
          threadId: fullAccessThreadId,
          label: "PR",
          kind: "pr",
          targetKey: "o/r#1",
        },
        readOnlyClientScope,
      ),
      callTool("deva_wait", { action: "resolve", id: "wait:x" as never }, readOnlyClientScope),
      callTool(
        "deva_needs_you",
        {
          action: "add",
          threadId: fullAccessThreadId,
          title: "Decide",
          summary: "Pick one",
          category: "product",
        },
        readOnlyClientScope,
      ),
      callTool("deva_needs_you", { action: "dismiss", id: "ny:x" as never }, readOnlyClientScope),
      callTool(
        "deva_decision",
        {
          action: "log",
          threadId: fullAccessThreadId,
          title: "Choice",
          chosenOption: "A",
          rationale: "Because",
        },
        readOnlyClientScope,
      ),
      callTool(
        "deva_decision",
        { action: "override", id: "dec:x" as never, overrideChoice: "B" },
        readOnlyClientScope,
      ),
    ]);
    for (const outcome of writeCalls) {
      assert.isTrue(outcome.isFailure);
      expect(outcome.result).toMatchObject({ code: "capability_denied" });
    }

    const lists = yield* Effect.all([
      callTool("deva_wait", { action: "list" }, readOnlyClientScope),
      callTool("deva_needs_you", { action: "list" }, readOnlyClientScope),
      callTool("deva_decision", { action: "list" }, readOnlyClientScope),
    ]);
    for (const outcome of lists) assert.isFalse(outcome.isFailure);
    expect(lists.map((outcome) => outcome.result)).toEqual([
      { waits: [] },
      { items: [] },
      { decisions: [] },
    ]);
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("rejects a write action that omits its required fields", () =>
  Effect.gen(function* () {
    const scope = threadScope(fullAccessThreadId);
    const outcomes = yield* Effect.all([
      callTool("deva_wait", { action: "add", label: "CI" }, scope),
      callTool(
        "deva_wait",
        { action: "add", label: "Merge", kind: "pr", targetKey: "build" },
        scope,
      ),
      callTool("deva_wait", { action: "resolve" }, scope),
      callTool("deva_needs_you", { action: "add", title: "Pick" }, scope),
      callTool("deva_needs_you", { action: "dismiss" }, scope),
      callTool("deva_decision", { action: "log", title: "Choice" }, scope),
      callTool("deva_decision", { action: "override", id: "dec:x" as never }, scope),
    ]);
    for (const outcome of outcomes) {
      assert.isTrue(outcome.isFailure);
      expect(outcome.result).toMatchObject({ code: "invalid_request" });
    }

    const added = yield* callTool(
      "deva_wait",
      { action: "add", label: "CI", kind: "pr", targetKey: "o/r#2" },
      scope,
    );
    const waitId = (added.result as { readonly wait: { readonly id: string } }).wait.id;
    const reopened = yield* callTool(
      "deva_wait",
      { action: "resolve", id: waitId as never, status: "open" },
      scope,
    );
    assert.isTrue(reopened.isFailure);
    expect(reopened.result).toMatchObject({ code: "invalid_request" });
  }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("refuses local HTML and image file paths from non-full-access threads", () =>
  Effect.gen(function* () {
    const scope = threadScope(autoModeThreadId);
    const htmlPathOutcome = yield* callTool(
      "deva_needs_you",
      {
        action: "add",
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
      "deva_needs_you",
      {
        action: "add",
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
    const nested = yield* callTool(
      "deva_needs_you",
      {
        action: "add",
        title: "Layout",
        summary: "Choose one.",
        category: "ui",
        questions: [
          {
            id: "layout",
            prompt: "Which layout?",
            options: [{ id: "list", label: "List", image: "sample.png" }],
          },
        ],
      },
      scope,
    );
    expect(nested.result).toMatchObject({ code: "capability_denied" });
    const tooMany = yield* callTool(
      "deva_needs_you",
      {
        action: "add",
        category: "ui",
        title: "Layout",
        summary: "Choose one.",
        questions: [
          {
            id: "layout",
            prompt: "Which layout?",
            image: "sample.png",
            options: Array.from({ length: 20 }, (_, i) => ({
              id: String(i),
              label: String(i),
              image: "sample.png",
            })),
          },
        ],
      },
      scope,
    );
    expect(tooMany.result).toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("20"),
    });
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

      const question = {
        action: "add" as const,
        category: "product" as const,
        title: "Choose a layout",
        summary: "Use Docker image A, add a screenshot button or edit app.ts?",
      };
      for (const [index, change] of [
        { title: "Picture A?" },
        { summary: "Compare picture A and B." },
        { summary: "See preview.png" },
        { summary: "See the attached screenshot." },
        { summary: "See the screenshot." },
        { options: [{ id: "a", label: "Image 1" }] },
        {
          questions: [
            {
              id: "q",
              prompt: "Use this?",
              options: [{ id: "x", label: "Yes", description: "Picture B" }],
            },
          ],
        },
      ].entries()) {
        const request = { ...question, ...change, dedupeKey: "picture-" + index };
        const result = yield* callTool("deva_needs_you", request, scope);
        assert.isFalse(result.isFailure);
        expect(result.result).toMatchObject({
          item: { status: "open", revision: 1, dedupeKey: request.dedupeKey },
          guidance: expect.stringMatching(/attachmentId.*dedupeKey.*no action/),
        });
        const repeated = yield* callTool("deva_needs_you", request, scope);
        expect(repeated.result).toMatchObject({
          item: { status: "open", revision: 1 },
          guidance: expect.not.stringContaining("attachmentId"),
        });
      }
      for (const summary of [
        "Move the image above the header?",
        "Put the photo below the title?",
        "Should we add an image A/B test?",
        "Keep the screenshot attached to the bug report?",
        "Use the attached v1.2rc1?",
        "Should users see the photo?",
        "Users see images in dark mode.",
        "We attached 2.0.",
        "Use the attached v1.2?",
      ]) {
        const result = yield* callTool("deva_needs_you", { ...question, summary }, scope);
        assert.isFalse(result.isFailure, summary);
      }
      const links = [{ kind: "file" as const, target: "src/app.ts" }];
      const linked = yield* callTool("deva_needs_you", { ...question, links }, scope);
      expect(linked.result).toMatchObject({ item: { links } });
      const missingVisual = yield* callTool(
        "deva_needs_you",
        {
          action: "add",
          title: "Button alignment",
          summary: "Left or right?",
          category: "ui",
        },
        scope,
      );
      assert.isTrue(missingVisual.isFailure);
      expect(missingVisual.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("UI questions need an image or HTML preview."),
      });

      const html = "<!doctype html><html><body><p>Option A vs Option B</p></body></html>";
      const created = yield* callTool(
        "deva_needs_you",
        {
          action: "add",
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
  "completes round-trips for waits, needs-you items, decisions, and local image ingestion",
  () =>
    Effect.gen(function* () {
      const scope = threadScope(fullAccessThreadId);
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;

      const addedWait = yield* callTool(
        "deva_wait",
        {
          action: "add",
          label: "CI build",
          kind: "pr",
          targetKey: "deva/repo#29",
          wakeOnResolve: false,
        },
        scope,
      );
      assert.isFalse(addedWait.isFailure);
      const waitId = (addedWait.result as { readonly wait: { readonly id: string } }).wait.id;

      const listedWaits = yield* callTool("deva_wait", { action: "list", status: "open" }, scope);
      assert.isFalse(listedWaits.isFailure);
      assert.strictEqual(
        (listedWaits.result as { readonly waits: ReadonlyArray<unknown> }).waits.length,
        1,
      );

      const resolvedWait = yield* callTool(
        "deva_wait",
        { action: "resolve", id: waitId as never, resolutionSummary: "Green" },
        scope,
      );
      assert.isFalse(resolvedWait.isFailure);
      expect(resolvedWait.result).toMatchObject({ wait: { id: waitId, status: "resolved" } });

      const tempDir = yield* fs.makeTempDirectory({ prefix: "t3-coord-img-" });
      const imgPath = path.join(tempDir, "preview.png");
      yield* fs.writeFile(imgPath, TINY_PNG);
      const rejected = yield* callTool(
        "deva_needs_you",
        {
          action: "add",
          category: "ui",
          title: "Layout",
          summary: "Choose one.",
          options: [
            { id: "first", label: "Cards", image: imgPath },
            { id: "second", label: "List", image: path.join(tempDir, "absent.png") },
          ],
        },
        scope,
      );
      assert.isTrue(rejected.isFailure);
      assert.isEmpty(yield* fs.readDirectory(config.attachmentsDir));
      const ny = yield* callTool(
        "deva_needs_you",
        {
          action: "add",
          title: "API shape",
          dedupeKey: "api shape",
          summary: "REST or RPC?",
          category: "ui",
          options: [
            { id: "rpc", label: "WS RPC", image: imgPath },
            { id: "rest", label: "REST" },
          ],
        },
        scope,
      );
      assert.isFalse(ny.isFailure);
      const { id: nyId, options } = (ny.result as { item: CoordinatorNeedsYouItem }).item;
      expect(options[0]?.image).toMatchObject({ kind: "image", mimeType: "image/png", width: 1 });
      const attachmentId = options[0]!.image!.attachmentId;
      const update = yield* callTool(
        "deva_needs_you",
        {
          action: "add",
          title: "Protocol",
          summary: "Choose one",
          category: "architecture",
          dedupeKey: "api shape",
          questions: [
            {
              id: "protocol",
              prompt: "Picture A or picture B?",
              image: imgPath,
              options: [{ id: "rpc", label: "RPC", image: attachmentId }],
            },
          ],
        },
        scope,
      );
      expect(update.result).toMatchObject({
        item: {
          id: nyId,
          revision: 2,
          status: "open",
          questions: [
            {
              id: "protocol",
              image: { kind: "image", width: 1 },
              options: [{ image: { kind: "image", attachmentId, mimeType: "image/png" } }],
            },
          ],
        },
        guidance: expect.stringMatching(/never repeat/i),
      });
      expect(JSON.stringify(update.result)).not.toContain(imgPath);
      const openItems = yield* callTool(
        "deva_needs_you",
        { action: "list", status: "open" },
        scope,
      );
      expect(openItems.result).toEqual({ items: [{ id: nyId, title: "Protocol", revision: 2 }] });

      const nyDismissed = yield* callTool(
        "deva_needs_you",
        { action: "dismiss", id: nyId as never, humanNote: "Handled already" },
        scope,
      );
      assert.isFalse(nyDismissed.isFailure);
      expect(nyDismissed.result).toMatchObject({
        item: { id: nyId, status: "dismissed", humanNote: null },
      });

      const nyList = yield* callTool("deva_needs_you", { action: "list", status: "open" }, scope);
      expect(nyList.result).toEqual({ items: [] });

      const loggedDecision = yield* callTool(
        "deva_decision",
        {
          action: "log",
          title: "Card density",
          chosenOption: "Compact",
          rationale: "Fits 3 columns",
          category: "ui",
          visualArtifact: { kind: "image", path: imgPath, caption: "Compact card" },
        },
        scope,
      );
      assert.isFalse(loggedDecision.isFailure);
      const decision = (
        loggedDecision.result as {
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
        "deva_decision",
        {
          action: "override",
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
        "deva_decision",
        { action: "list", threadId: fullAccessThreadId },
        scope,
      );
      assert.isFalse(decisionsList.isFailure);
      expect(decisionsList.result).toMatchObject({
        decisions: [{ id: decision.id, status: "overridden" }],
      });
    }).pipe(Effect.provide(makeTestLayer())),
);

it.effect("keeps the three coordinator queue tools deferred and discoverable by search", () =>
  Effect.gen(function* () {
    const searchable = Object.values(CoordinatorQueuesToolkit.tools).map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: advertisedJsonSchema(tool),
    }));
    expect(searchable.map((tool) => tool.name)).toEqual([
      "deva_wait",
      "deva_needs_you",
      "deva_decision",
    ]);
    const exposure = McpToolExposure.make(
      () => searchable,
      () => Effect.void,
    );
    const sessionId = "session:search-test";

    for (const tool of searchable) {
      assert.isFalse(exposure.isListed(sessionId, tool.name, "deferred"));
      assert.isFalse(exposure.isListed(sessionId, tool.name, "deferred-proxy"));
    }

    for (const [query, expected] of [
      ["wait", "deva_wait"],
      ["needs_you", "deva_needs_you"],
      ["decision", "deva_decision"],
    ] as const) {
      const results = yield* exposure.search(sessionId, query, { mode: "deferred-proxy" });
      assert.isTrue(
        results.some((tool) => tool.name === expected),
        `Expected query "${query}" to find "${expected}"`,
      );
    }
  }),
);

it.effect("refuses deva_needs_you dismiss on a pending merge approval and leaves it open", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO governance_merge_approvals (
        id, thread_id, pr_url, head_sha, base_ref, capping_owner_thread_ids_json,
        owner_decisions_json, status, created_at
      ) VALUES (
        'mcp-approval-1', ${fullAccessThreadId}, 'https://github.com/acme/app/pull/9',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'main', '[]', '{}', 'pending',
        '2026-12-24T00:00:00.000Z'
      )
    `;
    const scope = threadScope(fullAccessThreadId);
    const response = yield* callTool(
      "deva_needs_you",
      { action: "dismiss", id: mergeApprovalNeedsYouId("mcp-approval-1") },
      scope,
    );
    assert.isTrue(response.isFailure);
    expect(response.result).toMatchObject({
      code: "invalid_request",
    });
    const rows = yield* sql<{ readonly status: string }>`
      SELECT status FROM governance_merge_approvals WHERE id = 'mcp-approval-1'
    `;
    assert.strictEqual(rows[0]?.status, "pending");
  }).pipe(Effect.provide(makeTestLayer())),
);
