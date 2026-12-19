// oxlint-disable effecttsgo/node-builtin-import -- Deterministic tests use temp directories for Kioku storage and a project root.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId, ProviderInstanceId } from "@deva/contracts";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import * as HostProcess from "@deva/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";
import * as Layer from "effect/Layer";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as KiokuMemoryService from "../../../memory/KiokuMemoryService.ts";
import * as SirkeEngineService from "../../../memory/SirkeEngineService.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpSessionRegistry from "../../McpSessionRegistry.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { environmentId, makeTempDir, seedLiveThreadLayer, threadId } from "./memory.testkit.ts";

const projectId = ProjectId.make("project:mcp-test");

const seedProjectRoot = (workspaceRoot: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      const at = "2026-10-18T00:00:00.000Z";
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:memory-scope-http"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: at,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "scope-http",
          workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: at,
          updatedAt: at,
        },
      });
    }),
  );

it.effect(
  "R2: a thread with no worktree scopes memory tools by its project root over real HTTP",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const root = makeTempDir("deva-mcp-scope-http-");
        try {
          const repoDir = NodePath.join(root, "store");
          const aurrigoRoot = NodePath.join(root, "work", "aurrigo-app");
          NodeFS.mkdirSync(NodePath.join(repoDir, "config"), { recursive: true });
          NodeFS.mkdirSync(aurrigoRoot, { recursive: true });
          NodeFS.writeFileSync(
            NodePath.join(repoDir, "config", "accounts.json"),
            JSON.stringify({
              personal: { paths: [NodePath.join(root, "play")] },
              aurrigo: { paths: [NodePath.join(root, "work")] },
            }),
          );

          const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "t3-mcp-memory-scope-http-",
            name: "mcp-memory-scope-http",
            environmentDescriptor: {
              environmentId,
              label: "Test",
              platform: { os: "linux", arch: "x64" },
              serverVersion: "0.0.0",
              capabilities: { repositoryIdentity: false },
            },
            settings: { kiokuMemoryEnabled: true, kiokuRepoDir: repoDir },
          });
          const layerSupport = SirkeEngineService.layer.pipe(
            Layer.provideMerge(KiokuMemoryService.layer),
            Layer.provideMerge(seedProjectRoot(aurrigoRoot)),
            Layer.provideMerge(seedLiveThreadLayer(McpToolAccessTestkit.liveThreadShell(threadId))),
            Layer.provideMerge(layerBase),
            Layer.provideMerge(McpProviderSessions.layer),
          );
          const supportContext = yield* Layer.build(layerSupport);
          const registryContext = yield* Layer.build(
            McpSessionRegistry.layer.pipe(Layer.provide(Layer.succeedContext(supportContext))),
          );
          const registry = Context.get(registryContext, McpSessionRegistry.McpSessionRegistry);
          const token = yield* registry
            .issue({
              threadId,
              providerInstanceId: ProviderInstanceId.make("antigravity"),
              capabilities: new Set(["orchestration"]),
            })
            .pipe(
              Effect.map((issued) => issued.config.authorizationHeader.slice("Bearer ".length)),
            );

          // The dev machine may set KIOKU_ACCOUNT. An empty host environment keeps the path rule in charge.
          const serverLayer = McpHttpServer.layerMcpTransport(
            McpHttpServer.layerMemoryToolkit,
          ).pipe(
            Layer.provide(Layer.succeed(HostProcess.Environment, {})),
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
          };
          const initialize = yield* httpClient.post("/mcp", {
            headers,
            body: HttpBody.text(
              `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
              "application/json",
            ),
          });
          const call = (name: string, args: object) =>
            httpClient
              .post("/mcp", {
                headers: {
                  ...headers,
                  "mcp-session-id": initialize.headers["mcp-session-id"]!,
                  "mcp-protocol-version": "2025-06-18",
                },
                body: HttpBody.text(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: 2,
                    method: "tools/call",
                    params: { name, arguments: args },
                  }),
                  "application/json",
                ),
              })
              .pipe(
                Effect.flatMap((response) => response.text),
                Effect.map(
                  (text) =>
                    text
                      .split("\n")
                      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                      .map(
                        (line) =>
                          JSON.parse(line.replace(/^data: /u, "")) as {
                            id?: number;
                            result?: {
                              isError?: boolean;
                              structuredContent?: {
                                facts?: ReadonlyArray<{ name: string; account: string }>;
                              };
                            };
                          },
                      )
                      .find((message) => message.id === 2)?.result,
                ),
              );

          // Write tools need an active provider run, so the facts go in through the service.
          const memory = Context.get(supportContext, KiokuMemoryService.KiokuMemoryService);
          for (const account of ["personal", "aurrigo"]) {
            yield* memory.upsertFact({
              type: "project",
              name: `Fact of ${account}`,
              body: "b",
              account,
              repo: "*",
            });
          }

          const listed = yield* call("deva_fact_list", {});
          expect(listed?.isError).toBe(false);
          expect(listed?.structuredContent?.facts?.map((fact) => fact.account)).toEqual([
            "aurrigo",
          ]);
          const everything = yield* call("deva_fact_list", { allScopes: true });
          expect(everything?.structuredContent?.facts).toHaveLength(2);
        } finally {
          NodeFS.rmSync(root, { recursive: true, force: true });
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer))),
    ),
);
