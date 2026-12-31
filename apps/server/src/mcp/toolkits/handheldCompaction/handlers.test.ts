import { assert, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  HandheldCompactionId,
  HandheldCompactionSession,
  ProviderInstanceId,
  ThreadId,
} from "@deva/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { ordinaryThreadAuthority } from "../../../../testkit/OrdinaryThreadAuthority.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import * as HandheldCompactionMcpService from "../../HandheldCompactionMcpService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as McpToolExposure from "../../McpToolExposure.ts";
import * as HandheldCompactionHandlers from "./handlers.ts";
import { HandheldCompactionToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env:handheld-compaction-test");
const threadId = ThreadId.make("thread:handheld-compaction");

const session = Schema.decodeSync(HandheldCompactionSession)({
  id: HandheldCompactionId.make("hc:1"),
  threadId,
  providerThreadId: null,
  status: "paused_for_compaction",
  triggerReason: "manual",
  awayModePaused: false,
  usage: {
    usedTokens: 10,
    maxTokens: 100,
    autoCompactThreshold: 90,
    triggerThresholdTokens: 76,
    source: "provider_turn",
  },
  items: [],
  sections: [],
  userNotes: "",
  estimatedReseedTokens: 0,
  extractionError: null,
  reseedRunId: null,
  reseedError: null,
  createdAt: DateTime.formatIso(DateTime.makeUnsafe("2026-12-19T00:00:00.000Z")),
  updatedAt: DateTime.formatIso(DateTime.makeUnsafe("2026-12-19T00:00:00.000Z")),
});

const makeTestLayer = (calls: Array<{ readonly method: string; readonly input: unknown }>) => {
  const record =
    <A>(method: string, result: A) =>
    (_scope: unknown, input: unknown) =>
      Effect.sync(() => {
        calls.push({ method, input });
        return result;
      });
  const layerService = Layer.succeed(HandheldCompactionMcpService.HandheldCompactionMcpService, {
    status: record("status", { session }),
    start: record("start", { session }),
    mutate: record("mutate", { session }),
    confirm: record("confirm", { session }),
    cancel: record("cancel", { threadId, cancelled: true, resumedQueuedRuns: true }),
  } as unknown as HandheldCompactionMcpService.HandheldCompactionMcpService["Service"]);
  const layerThreads = Layer.succeed(ThreadManagementService.ThreadManagementService, {
    botAuthority: ordinaryThreadAuthority,
    getThreadShell: (id: ThreadId) =>
      Effect.succeed(liveThreadShell(id, { runtimeMode: "full-access" })),
  } as unknown as ThreadManagementService.ThreadManagementService["Service"]);
  return McpToolAccess.HandlersLayer.layer(HandheldCompactionHandlers.layer).pipe(
    Layer.provideMerge(Layer.merge(layerService, layerThreads)),
  );
};

const threadScope: McpInvocationContext.McpInvocationScope = {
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
};

const readOnlyClientScope: McpInvocationContext.McpInvocationScope = {
  environmentId,
  requestNamespace: "client:read-only",
  capabilities: new Set(["orchestration"]),
  thread: undefined,
  client: { sessionId: "client:read-only", label: "Read-only client", access: "read-only" },
  issuedAt: 0,
};

const callCompaction = (
  params: (typeof HandheldCompactionToolkit.tools.deva_compaction)["parametersSchema"]["Type"],
  scope: McpInvocationContext.McpInvocationScope,
) =>
  Effect.gen(function* () {
    const built = yield* HandheldCompactionToolkit;
    const chunks = yield* built
      .handle("deva_compaction", params as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    const last = chunks.at(-1);
    if (last === undefined) throw new Error("deva_compaction yielded no result");
    return last as { readonly isFailure: boolean; readonly result: unknown };
  }).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));

it("replaces the five compaction tools with one action tool", () => {
  assert.deepStrictEqual(Object.keys(HandheldCompactionToolkit.tools), ["deva_compaction"]);
  const schema = advertisedJsonSchema(HandheldCompactionToolkit.tools.deva_compaction) as {
    properties: { action: { enum: ReadonlyArray<string> } };
  };
  assert.deepStrictEqual(schema.properties.action.enum, [
    "status",
    "start",
    "mutate",
    "confirm",
    "cancel",
  ]);
});

it.effect("routes each action of deva_compaction to its service method", () => {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  return Effect.gen(function* () {
    const status = yield* callCompaction({ action: "status" }, threadScope);
    assert.isFalse(status.isFailure);
    expect(status.result).toMatchObject({ session: { id: "hc:1" } });

    const start = yield* callCompaction({ action: "start", triggerReason: "manual" }, threadScope);
    assert.isFalse(start.isFailure);
    expect(start.result).toMatchObject({ session: { id: "hc:1" } });

    const mutate = yield* callCompaction(
      {
        action: "mutate",
        pauseId: HandheldCompactionId.make("hc:1"),
        mutation: { type: "setUserNotes", userNotes: "Keep the migration." },
      },
      threadScope,
    );
    assert.isFalse(mutate.isFailure);

    const confirm = yield* callCompaction(
      { action: "confirm", followUpPrompt: "Continue." },
      threadScope,
    );
    assert.isFalse(confirm.isFailure);

    const cancel = yield* callCompaction(
      { action: "cancel", resumeQueuedRuns: false },
      threadScope,
    );
    assert.isFalse(cancel.isFailure);
    expect(cancel.result).toMatchObject({ cancelled: true, resumedQueuedRuns: true });

    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["status", "start", "mutate", "confirm", "cancel"],
    );
    expect(calls[1]?.input).toMatchObject({ triggerReason: "manual" });
    expect(calls[2]?.input).toMatchObject({
      pauseId: "hc:1",
      mutation: { type: "setUserNotes" },
    });
    expect(calls[3]?.input).toMatchObject({ followUpPrompt: "Continue." });
    expect(calls[4]?.input).toMatchObject({ resumeQueuedRuns: false });
  }).pipe(Effect.provide(makeTestLayer(calls)));
});

it.effect("refuses a mutate call that carries no mutation", () => {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  return Effect.gen(function* () {
    const outcome = yield* callCompaction({ action: "mutate" }, threadScope);
    assert.isTrue(outcome.isFailure);
    expect(outcome.result).toMatchObject({ code: "invalid_request" });
    assert.deepStrictEqual(calls, []);
  }).pipe(Effect.provide(makeTestLayer(calls)));
});

it.effect("lets a read-only client read the status but not change the pause", () => {
  const calls: Array<{ readonly method: string; readonly input: unknown }> = [];
  return Effect.gen(function* () {
    const read = yield* callCompaction({ action: "status", threadId }, readOnlyClientScope);
    assert.isFalse(read.isFailure);
    for (const action of ["start", "confirm", "cancel"] as const) {
      const write = yield* callCompaction({ action, threadId }, readOnlyClientScope);
      assert.isTrue(write.isFailure, action);
      expect(write.result, action).toMatchObject({ code: "capability_denied" });
    }
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["status"],
    );
  }).pipe(Effect.provide(makeTestLayer(calls)));
});

it.effect("keeps deva_compaction deferred and discoverable through tool_search", () =>
  Effect.gen(function* () {
    const searchable = Object.values(HandheldCompactionToolkit.tools).map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: advertisedJsonSchema(tool),
    }));
    const exposure = McpToolExposure.make(
      () => searchable,
      () => Effect.void,
    );
    const sessionId = "session:compaction-search";

    assert.isFalse(exposure.isListed(sessionId, "deva_compaction", "deferred"));
    assert.isFalse(exposure.isListed(sessionId, "deva_compaction", "deferred-proxy"));

    for (const query of ["compaction", "handheld", "deva_compaction"]) {
      const results = yield* exposure.search(sessionId, query, { mode: "deferred-proxy" });
      assert.isTrue(
        results.some((tool) => tool.name === "deva_compaction"),
        `Expected query "${query}" to find deva_compaction`,
      );
    }

    yield* exposure.search(sessionId, "compaction", { mode: "deferred" });
    assert.isTrue(exposure.isListed(sessionId, "deva_compaction", "deferred"));
  }),
);
