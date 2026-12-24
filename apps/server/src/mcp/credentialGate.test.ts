import * as NodeUtil from "node:util";

import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  type OrchestratorMcpRequestSecretResult,
  type RunId,
  ThreadId,
} from "@deva/contracts";
import { githubTokenChecksum } from "@deva/shared/credentials";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as SqlClient from "effect/sql/SqlClient";
import * as Tracer from "effect/Tracer";

import { call, instanceId, makeTestLayer, projectId } from "../../testkit/McpThreadHarness.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { credentialRefusal } from "./credentialGate.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as HierarchyHandlers from "./toolkits/hierarchy/handlers.ts";
import { HierarchyToolkit } from "./toolkits/hierarchy/tools.ts";

/** Made up here, checksum included, so that no complete token stands in this file. */
const body = "Zq7mK2xW9bN4vR1tY6cP8dF3gH5jLs";
const token = `ghp_${body}${githubTokenChecksum(body)}`;
const text = `Review the change. Push with ${token} if you must.`;

const agent = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:box"),
  requestNamespace: `session:${threadId}`,
  thread: { threadId, providerSessionId: `session:${threadId}`, providerInstanceId: instanceId },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
});

const createThread = (name: string, parentThreadId?: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threadId = ThreadId.make(`thread:credential-${name}`);
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make(`create:credential-${name}`),
      threadId,
      projectId,
      title: name,
      modelSelection: { instanceId, model: "gpt-5" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      ...(parentThreadId === undefined ? {} : { hierarchyParentThreadId: parentThreadId }),
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });

const personSends = (
  threadId: ThreadId,
  name: string,
  message: string,
  dispatchMode: "start_immediately" | "queue_after_active",
) =>
  Orchestrator.OrchestratorV2.pipe(
    Effect.flatMap((orchestrator) =>
      orchestrator.dispatch({
        type: "message.dispatch",
        createdBy: "user",
        creationSource: "web",
        commandId: CommandId.make(`message:${name}`),
        threadId,
        messageId: MessageId.make(`message:${name}`),
        text: message,
        attachments: [],
        dispatchMode: { type: dispatchMode },
      }),
    ),
  );

const messageTexts = (threadId: ThreadId) =>
  ProjectionStore.ProjectionStoreV2.pipe(
    Effect.flatMap((projections) => projections.getThreadProjection(threadId)),
    Effect.map(({ messages }) => messages.map((message) => message.text)),
  );

/** Every row of every table, so that a value cannot hide in a store this test does not name. */
const storedRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{
    readonly name: string;
  }>`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%'`;
  const rows = yield* Effect.forEach(tables, ({ name }) => sql`SELECT * FROM ${sql(name)}`);
  return rows.map((table, index) => `${tables[index]!.name} ${JSON.stringify(table)}`).join("\n");
});

const layerTest = McpHttpServer.toolkitRegistration(HierarchyToolkit, HierarchyHandlers.layer).pipe(
  Layer.provideMerge(makeTestLayer()),
);

it.layer(layerTest)("a tool call that holds a live credential", (it) => {
  it.effect("is refused by each tool that sends text, and nothing is stored", () =>
    Effect.gen(function* () {
      const sender = yield* createThread("sender");
      const receiver = yield* createThread("receiver", sender);
      yield* personSends(sender, "go", "Go.", "start_immediately");
      yield* personSends(receiver, "work", "Work.", "start_immediately");
      yield* personSends(receiver, "later", "Do this later.", "queue_after_active");
      const { runs } = yield* (yield* ProjectionStore.ProjectionStoreV2).getThreadProjection(
        receiver,
      );
      const queuedRunId: RunId = runs.find((run) => run.status === "queued")!.id;
      const before = yield* storedRows;
      const messagesBefore = yield* messageTexts(receiver);

      const calls: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
        ["deva_thread_send", { threadId: receiver, message: text }, "message"],
        [
          "deva_thread_launch",
          {
            projectId,
            title: "Review",
            message: text,
            modelSelection: { instanceId, model: "gpt-5" },
          },
          "message",
        ],
        [
          "deva_thread_launch",
          { clientRequestId: "batch", threads: [{ prompt: "Fine." }, { prompt: text }] },
          "threads.1.prompt",
        ],
        ["delegate_task", { task: text }, "task"],
        [
          "deva_hierarchy_broadcast",
          {
            action: "send",
            scope: "all_descendants",
            delivery: "queue_next_turn",
            broadcastId: "credential",
            text,
          },
          "text",
        ],
        ["deva_queue", { action: "edit", threadId: receiver, queuedRunId, text }, "text"],
        [
          "deva_schedule",
          { action: "create", prompt: text, schedule: { type: "interval", everyMs: 3_600_000 } },
          "prompt",
        ],
        // The one tool here that writes to GitHub.
        [
          "deva_governance_merge_execute",
          {
            prUrl: `https://x-access-token:${token}@github.com/acme/app/pull/1`,
            headSha: "98ea2abe7f5d3c1b0a9f8e7d6c5b4a3928170655",
          },
          "prUrl",
        ],
      ];
      for (const [tool, args, field] of calls) {
        const result = yield* call(agent(sender), tool, args);
        const answer = JSON.stringify(result);
        assert.isTrue(result.isError, `${tool}: ${answer}`);
        assert.include(
          answer,
          `The field \`${field}\` holds a live credential (GitHub token)`,
          tool,
        );
        assert.include(answer, "`request_secret`");
        assert.include(answer, "a file that only the command reads");
        assert.notInclude(answer, body, tool);
      }

      assert.equal(yield* storedRows, before);
      assert.deepEqual(yield* messageTexts(receiver), messagesBefore);
    }),
  );

  it.effect("leaves no value in the logs or the spans", () =>
    Effect.gen(function* () {
      const sender = yield* createThread("traced");
      yield* personSends(sender, "traced", "Go.", "start_immediately");
      const recorded: Array<unknown> = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          recorded.push(span);
          return span;
        },
      });
      const logger = Logger.make((entry) => {
        recorded.push([entry.message, entry.cause]);
      });
      yield* Effect.forEach(
        [
          { threadId: sender, message: text },
          { threadId: sender, message: "Go.", environmentId: token },
          // An unknown argument fails before the gate.
          { threadId: sender, message: "Go.", [token]: "" },
        ],
        (args) =>
          call(agent(sender), "deva_thread_send", args).pipe(
            Effect.exit,
            Effect.tap((exit) => Effect.sync(() => recorded.push(exit))),
          ),
      ).pipe(
        Effect.withTracer(tracer),
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
        Effect.provideService(References.MinimumLogLevel, "All"),
      );
      const everything = NodeUtil.inspect(recorded, { depth: 8, maxStringLength: null });
      assert.include(everything, "McpToolAccess.gate");
      assert.include(everything, "The field `message` holds a live credential");
      assert.include(everything, "The field `environmentId` holds a live credential");
      assert.include(everything, "Unknown argument (a live credential)");
      assert.notInclude(everything, body);
    }),
  );

  it.effect("still saves a pasted secret through request_secret", () =>
    Effect.gen(function* () {
      const threadId = yield* createThread("pasted");
      yield* personSends(threadId, "pasted", "Go.", "start_immediately");
      const result = yield* call(agent(threadId), "request_secret", {
        label: "GitHub token",
        reason: "For the push.",
        value: token,
      });
      assert.isFalse(result.isError, JSON.stringify(result.content));
      const saved = result.structuredContent as OrchestratorMcpRequestSecretResult;
      assert.isTrue("file" in saved);
      if (!("file" in saved)) return;
      const files = yield* FileSystem.FileSystem;
      assert.equal(yield* files.readFileString(saved.file), token);

      const refused = yield* call(agent(threadId), "request_secret", {
        label: "GitHub token",
        reason: `Replaces ${token}`,
      });
      assert.include(JSON.stringify(refused), "The field `reason` holds a live credential");
    }),
  );

  it.effect("stores a message with the same text when a person types it", () =>
    Effect.gen(function* () {
      const threadId = yield* createThread("typed");
      yield* personSends(threadId, "typed", text, "start_immediately");
      assert.deepEqual(yield* messageTexts(threadId), [text]);
    }),
  );
});

it("reads nested fields and key names, and keeps a key with a value out of the error", () => {
  const refusal = (params: unknown) => credentialRefusal("deva_mcp_server_update", params)?.message;
  assert.include(
    refusal({ server: { env: { GITHUB_TOKEN: token } } })!,
    "The field `server.env.GITHUB_TOKEN` holds",
  );
  const byKey = refusal({ server: { env: { [token]: "" } } })!;
  assert.include(byKey, "A key name in `server.env` holds");
  assert.notInclude(byKey, body);
  // Only the top-level field takes a secret on purpose.
  assert.isUndefined(credentialRefusal("request_secret", { value: token }));
  assert.isDefined(credentialRefusal("request_secret", { fields: [{ value: token }] }));
  assert.isUndefined(refusal({ server: { env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } } }));
});
