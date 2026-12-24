import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironment,
} from "@deva/contracts";
import * as AcpRegistrySupport from "@deva/provider-acp-registry/server/AcpRegistrySupport";
import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@deva/provider-acp-registry/server/driver";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@deva/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@deva/provider-core/server/ProviderEventLoggers";
import { DeepSeekHarnessDriver } from "@deva/provider-deepseek-harness/server";
import * as AdapterHarness from "@deva/provider-testing/adapterHarness";
import { writeFakeCli } from "@deva/provider-testing/fakeCli";
import * as TestProviderHost from "@deva/provider-testing/TestProviderHost";
import * as SecretResolver from "@deva/secret-provider-core/server/SecretResolver";
import * as HostProcess from "@deva/shared/HostProcess";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import { instanceHostEnvironment } from "../../testkit/InstanceHostEnvironment.ts";
import { makeProviderInstanceRegistry } from "./ProviderInstanceRegistry.ts";

const WITHHELD = "withheld-by-deva-code";
const withheldBoth = { GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD };
const server = { PATH: "/bin", GH_TOKEN: "made-up-server-a", GITHUB_TOKEN: "made-up-server-b" };
const own = (name: string, value = "made-up-own"): ProviderInstanceEnvironment => [
  { name, value, sensitive: true },
];
const loginOf = (environment: NodeJS.ProcessEnv) =>
  Object.fromEntries(
    Object.entries(environment).filter(([name]) => /^(?:GH|GITHUB)_TOKEN$/iu.test(name)),
  );

describe("the server environment of a provider instance", () => {
  it.effect.each([
    { name: "the server has both", server, environment: [], login: withheldBoth },
    { name: "the server has none", server: { PATH: "/bin" }, environment: [], login: withheldBoth },
    {
      name: "the instance has its own GH_TOKEN",
      server,
      environment: own("GH_TOKEN"),
      login: { GH_TOKEN: "made-up-own" },
    },
    {
      // `gh` reads GH_TOKEN first, so the fixed text there would hide this one.
      name: "the instance has its own GITHUB_TOKEN",
      server,
      environment: own("GITHUB_TOKEN"),
      login: { GITHUB_TOKEN: "made-up-own" },
    },
    {
      name: "Windows spells the names in lower case",
      platform: "win32" as const,
      server: { PATH: "C:\\bin", gh_token: "made-up-server-a", GitHub_Token: "made-up-server-b" },
      environment: [],
      login: withheldBoth,
    },
    {
      name: "Windows has an own token in lower case",
      platform: "win32" as const,
      server,
      environment: own("gh_token"),
      login: { GH_TOKEN: "made-up-own" },
    },
  ])("withholds the login from an outside provider when $name", (row) =>
    Effect.gen(function* () {
      for (const driver of ["acpRegistry", "deepseekHarness"]) {
        const seen = yield* instanceHostEnvironment(
          { driver: ProviderDriverKind.make(driver), environment: row.environment },
          row.server,
          row.platform,
        );
        expect(loginOf(seen.process), driver).toEqual(row.login);
        expect(seen.process.PATH, driver).toBe(row.server.PATH);
      }
    }).pipe(Effect.scoped),
  );

  it.effect.each(["claudeAgent", "codex", "antigravity", "opencode", "pi"])(
    "leaves the server environment of %s untouched",
    (driver) =>
      Effect.gen(function* () {
        const seen = yield* instanceHostEnvironment(
          { driver: ProviderDriverKind.make(driver) },
          server,
        );
        expect(seen.host).toBe(server);
      }).pipe(Effect.scoped),
  );
});

// Writes the login variables it was started with, then answers as a small ACP agent.
const agentSource = `
import {createInterface} from "node:readline";
import {appendFileSync} from "node:fs";
const {GH_TOKEN, GITHUB_TOKEN, LOGIN_LOG} = process.env;
appendFileSync(LOGIN_LOG, JSON.stringify({GH_TOKEN, GITHUB_TOKEN}) + "\\n");
if (process.argv.includes("--version")) { console.log("dsh 1.2.3"); process.exit(0); }
const send = (message) => console.log(JSON.stringify({jsonrpc: "2.0", ...message}));
createInterface({input: process.stdin}).on("line", (line) => {
  const {id, method, params} = JSON.parse(line);
  if (id === undefined) return;
  if (method === "session/prompt") send({method: "session/update", params: {
    sessionId: params.sessionId,
    update: {sessionUpdate: "agent_message_chunk", content: {type: "text", text: '{"title":"A title"}'}},
  }});
  const results = {
    initialize: {
      protocolVersion: 1,
      agentCapabilities: {loadSession: true, sessionCapabilities: {list: {}}},
      authMethods: [{id: "login", name: "Login"}],
    },
    "session/new": {sessionId: "session-1"},
    "session/load": {},
    "session/list": {sessions: []},
    "session/prompt": {stopReason: "end_turn"},
  };
  send({id, result: results[method] ?? {}});
});
`;

const layerAgents = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("unexpected registry request")),
    ),
  ),
  Layer.provideMerge(TestProviderHost.layer({ runBackgroundWork: false })),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(McpProviderSessions.layer),
  Layer.provideMerge(
    Layer.succeed(
      ProviderEventLoggers.ProviderEventLoggers,
      ProviderEventLoggers.NoOpProviderEventLoggers,
    ),
  ),
  Layer.provideMerge(SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

type Instance = Effect.Success<ReturnType<typeof startInstance>>["instance"];

const startInstance = Effect.fn("OutsideProviderLogin.startInstance")(function* (driver: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "outside-login-" });
  const log = path.join(directory, "login.ndjson");
  yield* fs.writeFileString(log, "");
  const binaryPath = writeFakeCli({ directory, name: "agent", source: agentSource });
  const instanceId = ProviderInstanceId.make(`${driver}_login`);
  const entry: ProviderInstanceConfig = {
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    environment: [{ name: "LOGIN_LOG", value: log, sensitive: false }],
    config:
      driver === "acpRegistry"
        ? {
            source: "local",
            commandPath: process.execPath,
            commandArgs: [path.join(directory, "agent-stub.mjs")],
          }
        : { binaryPath },
  };
  const { registry } = yield* makeProviderInstanceRegistry<AcpRegistryDriverEnv>({
    drivers: [AcpRegistryDriver, DeepSeekHarnessDriver],
    configMap: { [instanceId]: entry },
  }).pipe(
    Effect.provideService(HostProcess.Environment, {
      ...process.env,
      GH_TOKEN: server.GH_TOKEN,
      GITHUB_TOKEN: server.GITHUB_TOKEN,
    }),
  );
  const instance = yield* registry.getInstance(instanceId);
  if (instance === undefined) return yield* Effect.die("The instance did not start.");
  return {
    instance,
    logins: fs.readFileString(log).pipe(
      Effect.map((text) =>
        text
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      ),
    ),
  };
});

const cwd = process.cwd();
// The agent answers just enough to start, so a later step can fail. Only the process start counts.
const untilStarted = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.exit, Effect.asVoid);
const startPaths: ReadonlyArray<{
  readonly path: string;
  readonly start: (instance: Instance) => Effect.Effect<void>;
}> = [
  {
    path: "a session",
    start: (instance) =>
      Effect.gen(function* () {
        const harness = yield* AdapterHarness.open(instance.orchestrationAdapter, { cwd });
        yield* harness.ensureThread();
      }).pipe(Effect.scoped, untilStarted),
  },
  {
    // The importer opens with a policy of its own that holds no environment.
    path: "an import of a native history",
    start: (instance) =>
      Effect.gen(function* () {
        const harness = yield* AdapterHarness.open(instance.orchestrationAdapter, {
          cwd,
          initialNativeThreadId: "session-1",
        });
        yield* harness.ensureThread();
      }).pipe(Effect.scoped, untilStarted),
  },
  {
    path: "a generated title",
    start: (instance) =>
      instance.textGeneration
        .generateThreadTitle({
          cwd,
          message: "Name this",
          modelSelection: { instanceId: instance.instanceId, model: "default" },
        })
        .pipe(untilStarted),
  },
  { path: "a status probe", start: (instance) => untilStarted(instance.snapshot.refresh) },
  {
    path: "a list of native sessions",
    start: (instance) => untilStarted(instance.acpSessionManagement!.listSessions({ cwd })),
  },
  {
    path: "a sign-in",
    start: (instance) =>
      untilStarted(
        instance
          .auth!.start("owner", Effect.void, "login")
          .pipe(
            Effect.andThen(
              instance
                .auth!.subscribe("owner")
                .pipe(
                  Stream.filter(({ phase }) => phase === "succeeded" || phase === "failed"),
                  Stream.runHead,
                ),
            ),
          ),
      ),
  },
  {
    path: "a sign-out",
    start: (instance) => untilStarted(instance.auth!.logout(Effect.void)),
  },
  {
    path: "the discovery of sign-in methods",
    start: (instance) => untilStarted(instance.auth!.refreshMethods!),
  },
];

describe.each(["acpRegistry", "deepseekHarness"])("the processes of %s", (driver) => {
  it.live.each(startPaths)("get the fixed text for $path", ({ start }) =>
    Effect.gen(function* () {
      const { instance, logins } = yield* startInstance(driver);
      const before = (yield* logins).length;
      yield* start(instance);
      const started = (yield* logins).slice(before);
      expect(started.length).toBeGreaterThan(0);
      expect(started).toEqual(started.map(() => withheldBoth));
    }).pipe(Effect.scoped, Effect.provide(layerAgents)),
  );
});
