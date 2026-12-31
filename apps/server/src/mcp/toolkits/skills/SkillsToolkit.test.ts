import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@deva/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as ProjectionStore from "../../../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as SkillFilter from "../../../skills/SkillFilter.ts";
import * as SkillsRegistryService from "../../../skills/SkillsRegistryService.ts";
import { DirectoryWatchBackend } from "../../../watchDirectoryReplacements.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const envId = EnvironmentId.make("env-test");

const localScope: McpInvocationContext.McpInvocationScope = {
  environmentId: envId,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test-local",
  thread: {
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
};

const remoteScope: McpInvocationContext.McpInvocationScope = {
  environmentId: envId,
  capabilities: new Set(["orchestration"]),
  issuedAt: 0,
  requestNamespace: "test-remote",
  thread: undefined,
  client: {
    sessionId: "client-session-1",
    label: "Outside Client",
    access: "read-only",
  },
};

const makeFakeWatchBackend = () => {
  const watchers: Array<{
    readonly directory: string;
    readonly listener: (event: string, filename: string | null) => void;
    closed: boolean;
  }> = [];
  const backend = {
    watch: (directory: string, listener: (event: string, filename: string | null) => void) => {
      const entry = { directory, listener, closed: false };
      watchers.push(entry);
      return {
        on: () => undefined,
        close: () => {
          entry.closed = true;
        },
      };
    },
    statIdentity: () => "1:1:1",
    realPath: (entry: string) => Effect.succeed(entry),
  };
  const emit = (directory: string) => {
    const normalized = directory.toLowerCase();
    for (const watcher of watchers) {
      if (!watcher.closed && watcher.directory.toLowerCase() === normalized) {
        watcher.listener("change", "SKILL.md");
      }
    }
  };
  return { backend, emit };
};

const testClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "test", version: "0.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "0.0.0" },
  },
  getClient: Effect.die("unused"),
});

const parseStructured = (result: McpSchema.CallToolResult) =>
  result.structuredContent as Record<string, unknown>;

it.effect(
  "serves all 4 skills MCP tools, resources, redaction, filtering, and list_changed notifications",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "deva-skills-mcp-" });
      const baseDir = path.join(temp, "home");
      const builtIn = path.join(baseDir, "skills");
      const alphaDir = path.join(builtIn, "alpha");
      yield* fs.makeDirectory(path.join(alphaDir, "references"), { recursive: true });
      yield* fs.writeFileString(
        path.join(alphaDir, "SKILL.md"),
        "---\nname: alpha\ndescription: Alpha helper\ntags: [ops]\n---\n# Alpha Doc",
      );
      yield* fs.writeFileString(path.join(alphaDir, "references", "guide.md"), "Guide text");

      const hiddenDir = path.join(builtIn, "secret-skill");
      yield* fs.makeDirectory(hiddenDir, { recursive: true });
      yield* fs.writeFileString(
        path.join(hiddenDir, "SKILL.md"),
        "---\nname: secret-skill\ndescription: Hidden\n---\n# Secret",
      );
      yield* fs.writeFileString(path.join(temp, "outside.txt"), "nope");

      const watchBackend = makeFakeWatchBackend();
      const listChangedNotifications: Array<unknown> = [];
      const listChangedReceived = yield* Deferred.make<void>();

      const layerCore = Layer.mergeAll(
        ServerConfig.layerTest(temp, baseDir),
        ServerSettings.layerTest(),
        ProjectionStore.layer.pipe(
          Layer.provide(Sqlite.layerMemory),
          Layer.provide(NodeCrypto.layer),
        ),
        Layer.succeed(
          SkillFilter.SkillSessionFilter,
          SkillFilter.SkillSessionFilter.of({
            resolveFilter: () => Effect.succeed({ deny: ["secret-skill"] }),
          }),
        ),
        Layer.succeed(DirectoryWatchBackend, watchBackend.backend),
      ).pipe(Layer.provideMerge(NodeServices.layer));

      const layerRegistry = SkillsRegistryService.layerWithOptions({
        disableNativeFsWatch: true,
      }).pipe(Layer.provideMerge(layerCore));

      const layerServer = McpHttpServer.layerInProcessMcpServer.pipe(
        Layer.provideMerge(layerRegistry),
      );

      yield* Effect.gen(function* () {
        const server = yield* McpServer.McpServer;
        const originalNotify = server.notifications["notifications/resources/list_changed"];
        const spyServer = McpServer.McpServer.of({
          ...server,
          notifications: {
            ...server.notifications,
            "notifications/resources/list_changed": (params) => {
              listChangedNotifications.push(params);
              return Deferred.succeed(listChangedReceived, undefined).pipe(
                Effect.andThen(originalNotify(params)),
              );
            },
          },
        });

        yield* Effect.gen(function* () {
          yield* Layer.build(
            Layer.mergeAll(McpHttpServer.layerSkillsToolkit, McpHttpServer.layerSkillsResources),
          ).pipe(Effect.map((ctx) => ctx as Context.Context<never>));

          const call = (
            name: string,
            args: Record<string, unknown>,
            scope: McpInvocationContext.McpInvocationScope,
          ) =>
            server
              .callTool({ name, arguments: args })
              .pipe(
                Effect.provideService(McpSchema.McpServerClient, testClient),
                Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
              );

          // deva_skill list hides filtered skills.
          const listResult = parseStructured(
            yield* call("deva_skill", { action: "list" }, localScope),
          );
          const listedSkills = listResult.skills as Array<{ id: string; name: string }>;
          expect(listedSkills.map((skill) => skill.id)).toEqual(["alpha"]);

          // deva_skill search returns matching skill.
          const searchResult = parseStructured(
            yield* call("deva_skill", { action: "search", query: "ops" }, localScope),
          );
          expect((searchResult.skills as Array<{ id: string }>).map((s) => s.id)).toEqual([
            "alpha",
          ]);

          // Same-host read includes localRootPath and companionFilesReadOnly: false.
          const localRead = parseStructured(
            yield* call("deva_skill", { action: "read", id: "alpha" }, localScope),
          );
          expect(localRead.localRootPath).toBe(yield* fs.realPath(alphaDir));
          expect(localRead.companionFilesReadOnly).toBe(false);

          // Remote read omits localRootPath and sets companionFilesReadOnly: true.
          const remoteRead = parseStructured(
            yield* call("deva_skill", { action: "read", id: "alpha" }, remoteScope),
          );
          expect("localRootPath" in remoteRead).toBe(false);
          expect(remoteRead.companionFilesReadOnly).toBe(true);

          // deva_skill read_file reads companion file and sets readOnly flag per caller.
          const fileRead = parseStructured(
            yield* call(
              "deva_skill",
              { action: "read_file", id: "alpha", relativePath: "references/guide.md" },
              remoteScope,
            ),
          );
          expect(fileRead.content).toBe("Guide text");
          expect(fileRead.readOnly).toBe(true);

          // deva_skill fails closed when the action misses a required field.
          const missingId = yield* call("deva_skill", { action: "read" }, localScope);
          expect(missingId.isError).toBe(true);
          const missingPath = yield* call(
            "deva_skill",
            { action: "read_file", id: "alpha" },
            localScope,
          );
          expect(missingPath.isError).toBe(true);
          const missingQuery = yield* call("deva_skill", { action: "search" }, localScope);
          expect(missingQuery.isError).toBe(true);

          // The four skill actions fold into one deferred tool.
          expect(
            server.tools
              .filter(({ tool }) => tool.name.startsWith("deva_skill"))
              .map(({ tool }) => tool.name),
          ).toEqual(["deva_skill"]);

          // Filtered skill is blocked on read and on skill:// resource before JIT human unlock.
          const filteredRead = yield* call(
            "deva_skill",
            { action: "read", id: "secret-skill" },
            localScope,
          );
          expect(filteredRead.isError).toBe(true);
          const filteredResource = yield* server
            .findResource("skill://secret-skill/SKILL.md")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, localScope),
              Effect.exit,
            );
          expect(Exit.isFailure(filteredResource)).toBe(true);

          // MCP server exposes zero unlock tools so agents cannot self-unlock filtered skills.
          expect(server.tools.some(({ tool }) => tool.name.includes("unlock"))).toBe(false);

          // Server-verified human JIT unlock exposes the filtered skill to deva_skill read and skill:// resource.
          const registry = yield* SkillsRegistryService.SkillsRegistryService;
          yield* registry.grantJitSkillUnlock({
            target: { threadId: localScope.thread!.threadId },
            skillNames: ["secret-skill"],
            scope: "turn",
            provenance: "human",
          });
          const unlockedToolRead = yield* call(
            "deva_skill",
            { action: "read", id: "secret-skill" },
            localScope,
          );
          expect(unlockedToolRead.isError).toBe(false);
          expect(parseStructured(unlockedToolRead).content).toContain("# Secret");
          const unlockedResource = yield* server
            .findResource("skill://secret-skill/SKILL.md")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, localScope),
            );
          expect((unlockedResource.contents[0] as McpSchema.TextResourceContents).text).toContain(
            "# Secret",
          );

          // Turn-scoped unlock expires cleanly once the turn finishes.
          yield* registry.clearTurnJitSkillUnlocks({ threadId: localScope.thread!.threadId });
          const expiredRead = yield* call(
            "deva_skill",
            { action: "read", id: "secret-skill" },
            localScope,
          );
          expect(expiredRead.isError).toBe(true);
          const expiredResource = yield* server
            .findResource("skill://secret-skill/SKILL.md")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, localScope),
              Effect.exit,
            );
          expect(Exit.isFailure(expiredResource)).toBe(true);

          // Resource templates: SKILL.md and companion file.
          const docResource = yield* server
            .findResource("skill://alpha/SKILL.md")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, localScope),
            );
          expect((docResource.contents[0] as McpSchema.TextResourceContents).text).toContain(
            "# Alpha Doc",
          );

          const guideResource = yield* server
            .findResource("skill://alpha/references/guide.md")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, remoteScope),
            );
          expect((guideResource.contents[0] as McpSchema.TextResourceContents).text).toBe(
            "Guide text",
          );

          // Traversal via MCP resource URI is rejected with InvalidParams.
          const traversalExit = yield* server
            .findResource("skill://alpha/%2e%2e/%2e%2e/outside.txt")
            .pipe(
              Effect.provideService(McpSchema.McpServerClient, testClient),
              Effect.provideService(McpInvocationContext.McpInvocationContext, remoteScope),
              Effect.exit,
            );
          expect(Exit.isFailure(traversalExit)).toBe(true);

          // Hot-reload triggers notifications/resources/list_changed.
          const beforeCount = listChangedNotifications.length;
          yield* fs.writeFileString(
            path.join(alphaDir, "SKILL.md"),
            "---\nname: alpha\ndescription: Alpha updated\ntags: [ops]\n---\n# Alpha Doc v2",
          );
          watchBackend.emit(builtIn);
          yield* TestClock.adjust("0 millis");
          yield* TestClock.adjust("150 millis");
          yield* Deferred.await(listChangedReceived);
          expect(listChangedNotifications.length).toBeGreaterThan(beforeCount);
        }).pipe(Effect.provideService(McpServer.McpServer, spyServer));
      }).pipe(Effect.provide(layerServer));
    }).pipe(Effect.provide(NodeServices.layer)),
);
