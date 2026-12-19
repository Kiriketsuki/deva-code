// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests isolate Kioku storage in temp directories.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
} from "@deva/contracts";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, McpServer } from "effect/ai";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const environmentId = EnvironmentId.make("mcp-memory-environment");
const threadId = ThreadId.make("mcp-memory-thread");
const isInvalidParams = Schema.is(McpSchema.InvalidParams);

const makeTempDir = (prefix: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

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

const makeScope = (kiokuMemoryEnabled: boolean): McpInvocationContext.McpInvocationScope => ({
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
});

const declaredFailure = (result: McpSchema.CallToolResult) => {
  const text = result.content[0];
  return result.isError === true && text?.type === "text" ? JSON.parse(text.text) : undefined;
};

const seedLiveThreadLayer = (shell: OrchestrationV2ThreadShell) =>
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

const makeMemoryMcpLayer = (options: {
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

const callTool = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope,
) =>
  McpServer.McpServer.pipe(
    Effect.flatMap((server) => server.callTool({ name, arguments: args })),
    Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
    Effect.provideService(McpSchema.McpServerClient, client),
  );

it.effect("runs fact add/update/search/list/retire/link/unlink via MCP calls", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-memory-facts-");
    try {
      const scope = makeScope(true);
      yield* Effect.gen(function* () {
        const addedA = yield* callTool(
          "deva_fact_add",
          {
            type: "project",
            name: "Prefer Effect services",
            body: "Keep WS RPC handlers thin and delegate to Effect services.",
            account: "personal",
            repo: "deva-code",
          },
          scope,
        );
        expect(addedA.isError).toBe(false);
        const factA = (addedA.structuredContent as { readonly fact: { readonly id: string } }).fact;

        const addedB = yield* callTool(
          "deva_fact_add",
          {
            type: "decision",
            name: "Kioku deferred MCP tools",
            body: "Keep all 20 Kioku tools behind tool_search.",
            account: "personal",
            repo: "deva-code",
          },
          scope,
        );
        expect(addedB.isError).toBe(false);
        const factB = (addedB.structuredContent as { readonly fact: { readonly id: string } }).fact;

        const updatedA = yield* callTool(
          "deva_fact_update",
          {
            id: factA.id,
            type: "project",
            name: "Prefer Effect services v2",
            body: "Updated body for FTS verification.",
            account: "personal",
            repo: "deva-code",
          },
          scope,
        );
        expect(updatedA.isError).toBe(false);
        expect(
          (updatedA.structuredContent as { readonly fact: { readonly name: string } }).fact.name,
        ).toBe("Prefer Effect services v2");

        const searched = yield* callTool(
          "deva_fact_search",
          { query: "FTS verification", account: "personal", repo: "deva-code" },
          scope,
        );
        expect(searched.isError).toBe(false);
        const searchHits = (
          searched.structuredContent as { readonly facts: ReadonlyArray<{ readonly id: string }> }
        ).facts;
        expect(searchHits.map((fact) => fact.id)).toContain(factA.id);

        const listed = yield* callTool(
          "deva_fact_list",
          { account: "personal", repo: "deva-code" },
          scope,
        );
        expect(listed.isError).toBe(false);
        expect(
          (listed.structuredContent as { readonly facts: ReadonlyArray<{ readonly id: string }> })
            .facts.length,
        ).toBe(2);

        const linked = yield* callTool(
          "deva_fact_link",
          {
            fromId: factA.id,
            toId: factB.id,
            edgeType: "relates_to",
            note: "Both enforce lean server architecture",
          },
          scope,
        );
        expect(linked.isError).toBe(false);
        expect(
          (linked.structuredContent as { readonly link: { readonly edgeType: string } }).link
            .edgeType,
        ).toBe("relates_to");

        const unlinked = yield* callTool(
          "deva_fact_unlink",
          {
            fromId: factA.id,
            toId: factB.id,
            edgeType: "relates_to",
            reason: "Cleanup after verification",
          },
          scope,
        );
        expect(unlinked.isError).toBe(false);
        expect(unlinked.structuredContent).toEqual({
          removed: true,
          fromId: factA.id,
          toId: factB.id,
          edgeType: "relates_to",
        });

        const retired = yield* callTool(
          "deva_fact_retire",
          { id: factB.id, reason: "Superseded" },
          scope,
        );
        expect(retired.isError).toBe(false);
        expect(
          (retired.structuredContent as { readonly fact: { readonly status: string } }).fact.status,
        ).toBe("retired");

        const listedActive = yield* callTool(
          "deva_fact_list",
          { account: "personal", repo: "deva-code" },
          scope,
        );
        expect(
          (
            listedActive.structuredContent as {
              readonly facts: ReadonlyArray<{ readonly id: string }>;
            }
          ).facts.map((fact) => fact.id),
        ).toEqual([factA.id]);
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect(
  "runs SIM predict/observe (rejecting self-judging)/pending/cite/search/merge via MCP",
  () =>
    Effect.gen(function* () {
      const repoDir = makeTempDir("deva-mcp-memory-sim-");
      try {
        const scope = makeScope(true);
        yield* Effect.gen(function* () {
          const pred1 = yield* callTool(
            "deva_sim_predict",
            {
              problem: "ws-reconnect-drop",
              newProblemName: "WebSocket reconnect drops frames",
              author: "worker@host",
              what: "Buffer outbound frames during reconnect handshake",
              files: ["apps/server/src/ws.ts"],
              account: "personal",
              repo: "deva-code",
            },
            scope,
          );
          expect(pred1.isError).toBe(false);
          const attempt1 = (
            pred1.structuredContent as {
              readonly attempt: { readonly id: string; readonly problem: string };
            }
          ).attempt;

          const pendingBefore = yield* callTool(
            "deva_sim_pending",
            { problemId: attempt1.problem, account: "personal", repo: "deva-code" },
            scope,
          );
          expect(pendingBefore.isError).toBe(false);
          expect(
            (
              pendingBefore.structuredContent as {
                readonly attempts: ReadonlyArray<{ readonly id: string }>;
              }
            ).attempts.map((attempt) => attempt.id),
          ).toEqual([attempt1.id]);

          // Independent judge invariant: judge === author must be rejected cleanly.
          const selfObserved = yield* callTool(
            "deva_sim_observe",
            {
              attempt: attempt1.id,
              judge: "worker@host",
              evidence: "Ran reconnect test locally",
              passed: 1,
              total: 1,
            },
            scope,
          );
          expect(selfObserved.isError).toBe(true);
          expect(declaredFailure(selfObserved)).toMatchObject({
            code: "invalid_request",
          });
          expect(declaredFailure(selfObserved)?.message).toContain("gate_refused");

          const observed = yield* callTool(
            "deva_sim_observe",
            {
              attempt: attempt1.id,
              judge: "reviewer@host",
              evidence: "vp test run apps/server/src/ws.test.ts passed 12/12",
              passed: 12,
              total: 12,
            },
            scope,
          );
          expect(observed.isError).toBe(false);
          expect(
            (observed.structuredContent as { readonly attempt: { readonly status: string } })
              .attempt.status,
          ).toBe("observed");

          const pendingAfter = yield* callTool(
            "deva_sim_pending",
            { problemId: attempt1.problem, account: "personal", repo: "deva-code" },
            scope,
          );
          expect(
            (pendingAfter.structuredContent as { readonly attempts: ReadonlyArray<unknown> })
              .attempts,
          ).toEqual([]);

          const cited = yield* callTool(
            "deva_sim_cite",
            {
              problem: attempt1.problem,
              note: "Seen again on mobile reconnect",
              account: "personal",
              repo: "deva-code",
            },
            scope,
          );
          expect(cited.isError).toBe(false);
          expect(
            (cited.structuredContent as { readonly problem: { readonly cites: number } }).problem
              .cites,
          ).toBe(1);

          const searched = yield* callTool(
            "deva_sim_search",
            { query: "reconnect", account: "personal", repo: "deva-code" },
            scope,
          );
          expect(searched.isError).toBe(false);
          expect(
            (
              searched.structuredContent as {
                readonly problems: ReadonlyArray<{ readonly id: string }>;
              }
            ).problems.map((problem) => problem.id),
          ).toContain(attempt1.problem);

          const pred2 = yield* callTool(
            "deva_sim_predict",
            {
              problem: "ws-reconnect-dup",
              newProblemName: "Duplicate reconnect problem",
              author: "worker@host",
              what: "Check duplicate problem merge",
              account: "personal",
              repo: "deva-code",
            },
            scope,
          );
          const attempt2 = (
            pred2.structuredContent as { readonly attempt: { readonly problem: string } }
          ).attempt;

          const merged = yield* callTool(
            "deva_sim_merge",
            { from: attempt2.problem, into: attempt1.problem },
            scope,
          );
          expect(merged.isError).toBe(false);
          expect(
            (merged.structuredContent as { readonly problem: { readonly id: string } }).problem.id,
          ).toBe(attempt1.problem);
        }).pipe(
          Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
        );
      } finally {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
      }
    }),
);

it.effect(
  "runs Sirke open/verdict/spoke (rejecting duplicate axis)/compare/decide/escalate/status via MCP",
  () =>
    Effect.gen(function* () {
      const repoDir = makeTempDir("deva-mcp-memory-sirke-");
      try {
        const scope = makeScope(true);
        yield* Effect.gen(function* () {
          const opened = yield* callTool(
            "deva_sirke_open",
            {
              title: "Harden reconnect state machine",
              author: "orch@host",
              summary: "Explore orthogonal fixes for reconnect drop",
              budget: 6,
              maxDepth: 3,
              account: "personal",
              repo: "deva-code",
            },
            scope,
          );
          expect(opened.isError).toBe(false);
          const loop = (
            opened.structuredContent as {
              readonly loop: { readonly sirkeId: string; readonly threadId: string | null };
            }
          ).loop;
          expect(loop.threadId).toBe(threadId);

          const verdict = yield* callTool(
            "deva_sirke_verdict",
            {
              sirkeId: loop.sirkeId,
              status: "no-go",
              depth: 0,
              author: "reviewer@host",
              summary: "Spoke 0 still drops on rapid reconnect",
              findings: ["Reconnect queue clears early"],
              evidence: ["vp test run ws.test.ts failed case 3"],
            },
            scope,
          );
          expect(verdict.isError).toBe(false);

          const spokeA = yield* callTool(
            "deva_sirke_spoke",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              axis: "A",
              status: "passed",
              author: "worker-a@host",
              summary: "Axis A: preserve sequence cursor across reconnect",
              branch: "sirke/spoke-a",
            },
            scope,
          );
          expect(spokeA.isError).toBe(false);
          const spokeARecord = (
            spokeA.structuredContent as { readonly record: { readonly id: string } }
          ).record;

          // Duplicate axis A at depth 1 must fail cleanly with sirke_invariant.
          const dupAxis = yield* callTool(
            "deva_sirke_spoke",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              axis: "A",
              status: "running",
              author: "worker-a2@host",
              summary: "Duplicate axis A should fail",
            },
            scope,
          );
          expect(dupAxis.isError).toBe(true);
          expect(declaredFailure(dupAxis)).toMatchObject({ code: "invalid_request" });
          expect(declaredFailure(dupAxis)?.message).toContain("sirke_invariant");

          const spokeB = yield* callTool(
            "deva_sirke_spoke",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              axis: "B",
              status: "failed",
              author: "worker-b@host",
              summary: "Axis B: retry ack timer",
              branch: "sirke/spoke-b",
            },
            scope,
          );
          expect(spokeB.isError).toBe(false);

          const compared = yield* callTool(
            "deva_sirke_compare",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              author: "judge@host",
              summary: "Spoke A passes all reconnect cases",
              evidence: ["fixed-suite: A=12/12 B=9/12"],
              scores: { A: 12, B: 9 },
            },
            scope,
          );
          expect(compared.isError).toBe(false);

          const decided = yield* callTool(
            "deva_sirke_decide",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              status: "winner",
              author: "orch@host",
              summary: "Keep Spoke A",
              winnerRecordId: spokeARecord.id,
              evidence: ["fixed-suite: A=12/12"],
            },
            scope,
          );
          expect(decided.isError).toBe(false);

          const escalated = yield* callTool(
            "deva_sirke_escalate",
            {
              sirkeId: loop.sirkeId,
              depth: 1,
              author: "orch@host",
              summary: "Verify escalation record path",
              bestRecordId: spokeARecord.id,
              evidence: ["escalation check"],
            },
            scope,
          );
          expect(escalated.isError).toBe(false);

          const singleStatus = yield* callTool(
            "deva_sirke_status",
            { sirkeId: loop.sirkeId },
            scope,
          );
          expect(singleStatus.isError).toBe(false);
          const statusBody = singleStatus.structuredContent as {
            readonly loop: { readonly sirkeId: string; readonly winnerRecordId: string | null };
            readonly records: ReadonlyArray<unknown>;
          };
          expect(statusBody.loop.sirkeId).toBe(loop.sirkeId);
          expect(statusBody.loop.winnerRecordId).toBe(spokeARecord.id);
          expect(statusBody.records.length).toBeGreaterThanOrEqual(6);

          const listStatus = yield* callTool(
            "deva_sirke_status",
            { account: "personal", repo: "deva-code" },
            scope,
          );
          expect(listStatus.isError).toBe(false);
          expect(
            (
              listStatus.structuredContent as {
                readonly loops: ReadonlyArray<{ readonly sirkeId: string }>;
              }
            ).loops.map((item) => item.sirkeId),
          ).toContain(loop.sirkeId);
        }).pipe(
          Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: true })),
        );
      } finally {
        NodeFS.rmSync(repoDir, { recursive: true, force: true });
      }
    }),
);

it.effect("refuses memory MCP tool calls and hides discovery when kiokuMemoryEnabled is off", () =>
  Effect.gen(function* () {
    const repoDir = makeTempDir("deva-mcp-memory-off-");
    try {
      yield* Effect.gen(function* () {
        const offScope = makeScope(false);
        const onScope = makeScope(true);
        const server = yield* McpServer.McpServer;

        expect(server.tools.length).toBe(20);
        for (const entry of server.tools) {
          expect(entry.tool._meta?.["anthropic/alwaysLoad"]).toBeUndefined();
          const enabledWhen = Context.getOrUndefined(entry.annotations, McpSchema.EnabledWhen);
          expect(enabledWhen).toBe(McpInvocationContext.hiddenWhileKiokuMemoryOff);
        }

        const offEnabled = yield* Effect.sync(() =>
          McpInvocationContext.hiddenWhileKiokuMemoryOff(),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, offScope));
        const onEnabled = yield* Effect.sync(() =>
          McpInvocationContext.hiddenWhileKiokuMemoryOff(),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, onScope));
        expect(offEnabled).toBe(false);
        expect(onEnabled).toBe(true);

        const refused = yield* callTool("deva_fact_list", {}, offScope).pipe(Effect.flip);
        expect(isInvalidParams(refused)).toBe(true);
        expect(refused.message).toContain("deva_fact_list");
      }).pipe(
        Effect.provide(makeMemoryMcpLayer({ kiokuRepoDir: repoDir, kiokuMemoryEnabled: false })),
      );
    } finally {
      NodeFS.rmSync(repoDir, { recursive: true, force: true });
    }
  }),
);

it.effect(
  "defers memory tools behind tool_search and hides them over HTTP when kiokuMemoryEnabled is off",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const repoDir = makeTempDir("deva-mcp-memory-http-");
        try {
          const runSessionCheck = (kiokuMemoryEnabled: boolean) =>
            Effect.scoped(
              Effect.gen(function* () {
                const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
                  prefix: "t3-mcp-memory-http-",
                  name: "mcp-memory-http",
                  environmentDescriptor: {
                    environmentId,
                    label: "Test",
                    platform: { os: "linux", arch: "x64" },
                    serverVersion: "0.0.0",
                    capabilities: { repositoryIdentity: false },
                  },
                  settings: {
                    kiokuMemoryEnabled,
                    kiokuRepoDir: repoDir,
                  },
                });
                const layerSupport = SirkeEngineService.layer.pipe(
                  Layer.provideMerge(KiokuMemoryService.layer),
                  Layer.provideMerge(
                    seedLiveThreadLayer(McpToolAccessTestkit.liveThreadShell(threadId)),
                  ),
                  Layer.provideMerge(layerBase),
                  Layer.provideMerge(McpProviderSessions.layer),
                );
                const supportContext = yield* Layer.build(layerSupport);
                const registryContext = yield* Layer.build(
                  McpSessionRegistry.layer.pipe(
                    Layer.provide(Layer.succeedContext(supportContext)),
                  ),
                );
                const registry = Context.get(
                  registryContext,
                  McpSessionRegistry.McpSessionRegistry,
                );
                const token = yield* registry
                  .issue({
                    threadId,
                    providerInstanceId: ProviderInstanceId.make("antigravity"),
                    capabilities: new Set(["orchestration"]),
                  })
                  .pipe(
                    Effect.map((issued) =>
                      issued.config.authorizationHeader.slice("Bearer ".length),
                    ),
                  );

                const serverLayer = McpHttpServer.layerMcpTransport(
                  Layer.mergeAll(McpHttpServer.layerMemoryToolkit, McpHttpServer.layerToolSearch),
                ).pipe(
                  Layer.provide(Layer.succeedContext(supportContext)),
                  Layer.provide(Layer.succeedContext(registryContext)),
                );
                yield* HttpRouter.serve(serverLayer, {
                  disableListenLog: true,
                  disableLogger: true,
                }).pipe(Layer.build);

                const httpClient = yield* HttpClient.HttpClient;
                const headers = {
                  accept: "application/json, text/event-stream",
                  authorization: `Bearer ${token}`,
                  "t3-tool-exposure": "deferred-proxy",
                };
                const initialize = yield* httpClient.post("/mcp", {
                  headers,
                  body: HttpBody.text(
                    `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                    "application/json",
                  ),
                });
                const rpc = (method: string, params: object) =>
                  httpClient
                    .post("/mcp", {
                      headers: {
                        ...headers,
                        "mcp-session-id": initialize.headers["mcp-session-id"]!,
                        "mcp-protocol-version": "2025-06-18",
                      },
                      body: HttpBody.text(
                        JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                        "application/json",
                      ),
                    })
                    .pipe(
                      Effect.flatMap((response) => response.text),
                      Effect.map((text) =>
                        text
                          .split("\n")
                          .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                          .map(
                            (line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number },
                          )
                          .find((message) => message.id === 2),
                      ),
                    );

                const listed = yield* rpc("tools/list", {}).pipe(
                  Effect.map((body) =>
                    (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                      .map((tool) => tool.name)
                      .toSorted(),
                  ),
                );
                const searched = yield* rpc("tools/call", {
                  name: "tool_search",
                  arguments: { query: "sirke" },
                }).pipe(
                  Effect.map(
                    (body) =>
                      (
                        body as {
                          result?: {
                            structuredContent?: { tools?: ReadonlyArray<{ name: string }> };
                          };
                        }
                      ).result?.structuredContent?.tools?.map((tool) => tool.name) ?? [],
                  ),
                );
                return { listed, searched };
              }).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer))),
            );

          const whenOff = yield* runSessionCheck(false);
          expect(whenOff.listed).toEqual(["tool_call", "tool_search"]);
          expect(whenOff.searched).toEqual([]);

          const whenOn = yield* runSessionCheck(true);
          // Still deferred: not listed eagerly in tools/list, but discovered via tool_search.
          expect(whenOn.listed).toEqual(["tool_call", "tool_search"]);
          expect(whenOn.searched).toContain("deva_sirke_open");
          expect(whenOn.searched).toContain("deva_sirke_status");
        } finally {
          NodeFS.rmSync(repoDir, { recursive: true, force: true });
        }
      }),
    ),
);
