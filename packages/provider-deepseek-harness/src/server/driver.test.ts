import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId, secretSettingsFields } from "@deva/contracts";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@deva/provider-core/server/ProviderEventLoggers";
import * as TestProviderHost from "@deva/provider-testing/TestProviderHost";
import { writeFakeCli } from "@deva/provider-testing/fakeCli";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ProviderHost from "@deva/provider-core/server/ProviderHost";
import { deepSeekUsageReader, makeTurnUsageReader } from "./usage.ts";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as AcpRegistrySupport from "@deva/provider-acp-registry/server/AcpRegistrySupport";
import { DeepSeekHarnessDriver } from "./driver.ts";
import { DeepSeekHarnessSettings } from "../settings.ts";

const fakeAgentSource = `
import {createInterface} from "node:readline";
import {existsSync} from "node:fs";
if (process.argv[2] === "--version") {
 console.log("dsh 1.2.3");
 process.exit(0);
}
if(process.argv[2]!=="acp" || !existsSync(process.argv[process.argv.indexOf("--patch")+1]) || process.env.DEEPSEEK_API_KEY !== "fixture") process.exit(2);
createInterface({input:process.stdin}).on("line",line=>{
 const {id,method}=JSON.parse(line);
 if (id===undefined)return;
 const result=method==="initialize"?{protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[]}:method==="session/new"?{sessionId:"probe",models:{currentModelId:"test",availableModels:[{modelId:"test",name:"Test"}]}}:{};
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});
`;
const driverLayer = TestProviderHost.layer({ runBackgroundWork: false }).pipe(
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const catalog = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("unexpected registry request")),
    ),
  ),
  Layer.provideMerge(driverLayer),
);
it.layer(catalog, { excludeTestServices: true })("DeepSeek Harness", (it) => {
  it.effect("reads only the current turn after usage consent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const host = yield* ProviderHost.ProviderHost;
      const root = host.paths.baseDir;
      const folder = path.join(root, "sessions", "--repo--", "session-1");
      yield* fs.makeDirectory(folder, { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "session.v2.jsonl"),
        `{"type":"assistant/message","time":10,"data":{"usage":{"inputTokens":1,"outputTokens":2}}}
{"type":"assistant/message","time":30,"data":{"usage":{"inputTokens":10,"outputTokens":7,"cacheReadTokens":5,"reasoningTokens":3}}}
`,
      );
      const instanceId = ProviderInstanceId.make("harness-test");
      const config = DeepSeekHarnessDriver.defaultConfig();
      let allowed = false;
      const read = yield* makeTurnUsageReader({
        instanceId,
        config,
        displayName: undefined,
        environment: [{ name: "DSH_HOME", value: root, sensitive: false }],
        enabled: true,
        usageAccess: Effect.sync(() => allowed),
      });
      const turn = {
        cwd: "/repo",
        sessionId: "session-1",
        model: "deepseek-chat",
        startedAtMs: 20,
        usage: undefined,
      };
      expect(yield* read(turn)).toBeUndefined();
      allowed = true;
      expect(yield* read(turn)).toMatchObject({
        totalTokens: 22,
        thoughtTokens: 3,
        cachedReadTokens: 5,
      });
      if (deepSeekUsageReader.kind !== "transcripts")
        return yield* Effect.die("Expected transcripts");
      const dirs = yield* deepSeekUsageReader.directories(
        { instanceId, config, environment: {}, configured: true },
        { stateDir: host.paths.stateDir, awaitRefresh: true },
      );
      const line = yield* fs.readFileString(path.join(dirs[0]!.dir, "turns.jsonl"));
      expect(deepSeekUsageReader.format.parseLine(line, undefined)).toMatchObject([
        {
          model: "deepseek-chat",
          totals: {
            uncachedInputTokens: 10,
            cachedInputTokens: 5,
            outputTokens: 7,
            reasoningTokens: 3,
          },
        },
      ]);
    }),
  );
  it.effect("probes the CLI with isolated history and merges the catalog", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const binaryPath = writeFakeCli({ directory, name: "dsh", source: fakeAgentSource });
      expect(secretSettingsFields(DeepSeekHarnessSettings)).toContain("apiKey");
      const instance = yield* DeepSeekHarnessDriver.create({
        instanceId: ProviderInstanceId.make("deepseekHarness"),
        displayName: undefined,
        enabled: true,
        environment: [],
        config: {
          ...DeepSeekHarnessDriver.defaultConfig(),
          enabled: true,
          binaryPath,
          apiKey: "fixture",
          customModels: ["openrouter/org/model"],
        },
      });
      const snapshot = yield* instance.snapshot.refresh;
      expect(snapshot).toMatchObject({
        driver: "deepseekHarness",
        installed: true,
        version: "1.2.3",
        status: "ready",
      });
      expect(snapshot.models.map((m) => m.slug)).toEqual(
        expect.arrayContaining([
          "test",
          "deepseek-chat",
          "deepseek-reasoner",
          "openrouter/org/model",
        ]),
      );
    }),
  );
});
