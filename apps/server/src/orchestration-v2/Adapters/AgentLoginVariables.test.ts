import {
  ClaudeSettings,
  CodexSettings,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderProjectLogin,
  ThreadId,
} from "@deva/contracts";
import { makeAcpRegistryAdapter } from "@deva/provider-acp-registry/server";
import * as AcpRegistrySupport from "@deva/provider-acp-registry/server/AcpRegistrySupport";
import { AcpRegistrySettings } from "@deva/provider-acp-registry/settings";
import { AcpScript, makeFakeAcpRuntime } from "@deva/provider-acp/testing";
import type { ProviderInstance } from "@deva/provider-core/server/driver";
import * as IdAllocator from "@deva/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@deva/provider-core/server/ProviderEventLoggers";
import { OpenCodeAdapterDriver } from "@deva/provider-opencode/server";
import * as OpenCodeRuntime from "@deva/provider-opencode/server/OpenCodeRuntime";
import { OpenCodeSettings } from "@deva/provider-opencode/settings";
import { PiAdapterDriver } from "@deva/provider-pi/server";
import { PiSettings } from "@deva/provider-pi/settings";
import * as AdapterHarness from "@deva/provider-testing/adapterHarness";
import * as HostProcess from "@deva/shared/HostProcess";
import { resolveSelfInvocation } from "@deva/shared/nodeRuntime";
import { assert, describe, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { instanceHostEnvironment } from "../../../testkit/InstanceHostEnvironment.ts";
import * as ServerConfig from "../../config.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as AgentSourceControlEnvironment from "../../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "../ProjectStore.ts";
import * as RuntimePolicy from "../RuntimePolicy.ts";
import { makeAntigravityAdapter } from "./AntigravityAdapter.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { makeFakeCodexClient } from "./CodexFakeClient.ts";

const SERVER = "made-up-server";
const CHOSEN = "made-up-chosen";
const WITHHELD = "withheld-by-deva-code";
const NAMES = ["GH_TOKEN", "GITHUB_TOKEN"] as const;

const decodeAcpSettings = Schema.decodeSync(AcpRegistrySettings);
const ACP_SETTINGS = decodeAcpSettings({ source: "local", commandPath: "agent" });
// Devin runs its commands in terminals of the client.
const DEVIN_SETTINGS = decodeAcpSettings({ agentId: "devin" });
const CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const OPENCODE_SETTINGS = Schema.decodeSync(OpenCodeSettings)({});
const PI_SETTINGS = Schema.decodeSync(PiSettings)({});

type Variables = Readonly<Record<string, string | undefined>>;
interface Start {
  readonly instanceId: ProviderInstanceId;
  /** What the registry gives this driver. */
  readonly environment: Effect.Success<ReturnType<typeof instanceHostEnvironment>>;
  readonly policy: ProviderAdapter.ProviderAdapterRuntimePolicy;
}

const plainVariables = (environment: ChildProcess.CommandOptions["env"]): Variables =>
  Object.fromEntries(
    Object.entries(environment ?? {}).flatMap(([name, value]) =>
      typeof value === "string" ? [[name, value]] : [],
    ),
  );

const open = Effect.fn("AgentLoginVariables.open")(function* (
  adapter: ProviderAdapter.ProviderAdapter["Service"],
  { instanceId, policy }: Start,
) {
  const harness = yield* AdapterHarness.open(adapter, {
    modelSelection: { instanceId, model: "test-model" },
    runtimePolicy: policy,
  });
  return yield* harness.ensureThread({ runtimePolicy: policy });
});

const emptyCatalog = AcpRegistrySupport.layerFromHost.pipe(
  Layer.provide(
    Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(() => Effect.die("unexpected registry request")),
    ),
  ),
);

const startOutside = Effect.fn("AgentLoginVariables.startOutside")(function* (input: Start) {
  const fake = yield* makeFakeAcpRuntime();
  let started: Variables = {};
  const adapter = yield* makeAcpRegistryAdapter({
    instanceId: input.instanceId,
    settings: ACP_SETTINGS,
    environment: input.environment.process,
    selfInvocation: yield* resolveSelfInvocation(),
    makeRuntime: (runtime) =>
      Effect.sync(() => {
        started = { ...input.environment.process, ...runtime.processEnvironment };
        return fake.attach(runtime);
      }),
  }).pipe(Effect.provide(emptyCatalog));
  yield* open(adapter, input);
  return started;
}, Effect.orDie);

const starts = {
  claudeAgent: Effect.fn("AgentLoginVariables.claude")(function* (input: Start) {
    const fileSystem = yield* FileSystem.FileSystem;
    const fake = yield* makeFakeClaudeQueryRunner();
    const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
      instanceId: input.instanceId,
      settings: CLAUDE_SETTINGS,
      environment: input.environment.process,
      attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "login-claude-" }),
      fileSystem,
      path: yield* Path.Path,
      random: yield* SecureRandom.SecureRandom,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      queryRunner: fake.runner,
    });
    // Claude starts its process with the first turn.
    yield* (yield* open(adapter, input)).startTurn("go");
    return fake.controller.latestOptions()?.env ?? {};
  }, Effect.orDie),
  codex: Effect.fn("AgentLoginVariables.codex")(function* (input: Start) {
    const fake = yield* makeFakeCodexClient();
    const adapter = yield* CodexAdapter.createCodexAdapter({
      instanceId: input.instanceId,
      displayName: undefined,
      environment: input.environment.variables,
      enabled: true,
      config: CODEX_SETTINGS,
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          fake.factoryLayer,
          ServerSettings.layerTest(),
          PortScanner.layerTest,
          ServerConfig.layerTest(process.cwd(), { prefix: "login-codex-" }),
        ),
      ),
      Effect.provideService(HostProcess.Environment, input.environment.host),
    );
    yield* open(adapter, input);
    const start = fake.controller.requests().find(({ method }) => method === "thread/start");
    const config = (start?.params as { readonly config?: Record<string, string> } | undefined)
      ?.config;
    // One app-server serves many threads, so the policy's variables go into the shell of a thread.
    return {
      ...input.environment.process,
      ...Object.fromEntries(
        NAMES.flatMap((name) => {
          const value = config?.[`shell_environment_policy.set.${name}`];
          return value === undefined ? [] : [[name, value]];
        }),
      ),
    };
  }, Effect.orDie),
  antigravity: Effect.fn("AgentLoginVariables.antigravity")(function* (input: Start) {
    const fake = yield* makeFakeAcpRuntime({
      configOptions: [AcpScript.selectOption("model", "model", "test-model", ["test-model"])],
    });
    let started: Variables = {};
    const adapter = yield* makeAntigravityAdapter({
      instanceId: input.instanceId,
      selfInvocation: yield* resolveSelfInvocation(),
      environment: input.environment.process,
      makeRuntime: (runtime) =>
        Effect.sync(() => {
          started = { ...input.environment.process, ...runtime.processEnvironment };
          return fake.attach(runtime);
        }),
      withProcess: (_stop, task) => task,
      defaultModel: Effect.succeed("test-model"),
    });
    yield* open(adapter, input);
    return started;
  }, Effect.orDie),
  opencode: Effect.fn("AgentLoginVariables.opencode")(function* (input: Start) {
    let started: Variables = {};
    const adapter = yield* OpenCodeAdapterDriver.create({
      instanceId: input.instanceId,
      displayName: undefined,
      environment: input.environment.variables,
      enabled: true,
      config: OPENCODE_SETTINGS,
    }).pipe(
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
        connectToOpenCodeServer: ({ environment }: { readonly environment: Variables }) =>
          Effect.suspend(() => {
            started = environment;
            return Effect.die("The test ends at the process start.");
          }),
      } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
      Effect.provideService(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
      Effect.provideService(HostProcess.Environment, input.environment.host),
    );
    yield* open(adapter, input).pipe(Effect.exit);
    return started;
  }, Effect.orDie),
  pi: Effect.fn("AgentLoginVariables.pi")(function* (input: Start) {
    let started: Variables = {};
    const adapter = yield* PiAdapterDriver.create({
      instanceId: input.instanceId,
      displayName: undefined,
      environment: input.environment.variables,
      enabled: true,
      config: PI_SETTINGS,
    }).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) => {
          if (ChildProcess.isStandardCommand(command)) {
            started = plainVariables(command.options.env);
          }
          return Effect.die("The test ends at the process start.");
        }),
      ),
      Effect.provideService(HostProcess.Environment, input.environment.host),
    );
    yield* open(adapter, input).pipe(Effect.exit);
    return started;
  }, Effect.orDie),
  acpRegistry: startOutside,
  deepseekHarness: startOutside,
};

const now = DateTime.makeUnsafe("2026-06-21T00:00:00.000Z");
const threadId = ThreadId.make("thread:agent-login");

const policyFor = (
  driver: string,
  instanceId: ProviderInstanceId,
  projectLogin?: ProviderProjectLogin,
) =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    return yield* policy.resolve({
      thread: {
        createdBy: "user",
        creationSource: "web",
        id: threadId,
        projectId: ProjectId.make("project:agent-login"),
        title: "Agent login",
        providerInstanceId: instanceId,
        modelSelection: { instanceId, model: "test-model" },
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: process.cwd(),
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
      modelSelection: { instanceId, model: "test-model" },
    });
  }).pipe(
    Effect.provide(
      RuntimePolicy.layerFromProjectStore.pipe(
        Layer.provide(
          ServerSettings.layerTest({
            providerInstances: {
              [instanceId]: {
                driver: ProviderDriverKind.make(driver),
                ...(projectLogin === undefined ? {} : { projectLogin }),
              },
            },
          }),
        ),
        Layer.provide(
          Layer.succeed(AgentSourceControlEnvironment.AgentSourceControlEnvironment, {
            forCheckout: () => Effect.succeed({ GH_TOKEN: Redacted.make(CHOSEN) }),
          }),
        ),
        Layer.provide(
          Layer.succeed(WorkspaceFolders.WorkspaceFolders, {
            forThread: () => Effect.succeed({ folders: [], extraRoots: [] }),
          } as unknown as WorkspaceFolders.WorkspaceFolders["Service"]),
        ),
        // The thread has a worktree, so no project is read.
        Layer.provide(
          Layer.succeed(ProjectStore.ProjectStoreV2, {} as ProjectStore.ProjectStoreV2["Service"]),
        ),
        Layer.provide(
          Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
            getInstance: () =>
              Effect.succeed({
                driverKind: ProviderDriverKind.make(driver),
                snapshot: { getSnapshot: Effect.succeed({}) },
              } as unknown as ProviderInstance),
            listInstances: Effect.succeed([]),
            listUnavailable: Effect.succeed([]),
            streamChanges: Stream.empty,
            subscribeChanges: Effect.never,
          }),
        ),
      ),
    ),
  );

describe("the login variables of an agent session", () => {
  it.effect.each([
    // The project has a chosen login, and the server itself started with both variables.
    { driver: "claudeAgent", projectLogin: undefined, GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "codex", projectLogin: undefined, GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "antigravity", projectLogin: undefined, GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "opencode", projectLogin: undefined, GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "pi", projectLogin: undefined, GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "acpRegistry", projectLogin: undefined, GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    {
      driver: "deepseekHarness",
      projectLogin: undefined,
      GH_TOKEN: WITHHELD,
      GITHUB_TOKEN: WITHHELD,
    },
    // The switch of the instance turns each result around.
    { driver: "claudeAgent", projectLogin: "withheld", GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    { driver: "codex", projectLogin: "withheld", GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    { driver: "antigravity", projectLogin: "withheld", GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    { driver: "opencode", projectLogin: "withheld", GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    { driver: "pi", projectLogin: "withheld", GH_TOKEN: WITHHELD, GITHUB_TOKEN: WITHHELD },
    { driver: "acpRegistry", projectLogin: "given", GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
    { driver: "deepseekHarness", projectLogin: "given", GH_TOKEN: CHOSEN, GITHUB_TOKEN: SERVER },
  ] as const)(
    "$driver with the switch $projectLogin gets GH_TOKEN=$GH_TOKEN and GITHUB_TOKEN=$GITHUB_TOKEN",
    ({ driver, projectLogin, ...expected }) =>
      Effect.gen(function* () {
        const instanceId = ProviderInstanceId.make(driver);
        const environment = yield* instanceHostEnvironment(
          {
            driver: ProviderDriverKind.make(driver),
            ...(projectLogin === undefined ? {} : { projectLogin }),
          },
          { PATH: (yield* HostProcess.Environment).PATH, GH_TOKEN: SERVER, GITHUB_TOKEN: SERVER },
        );
        const start: (
          input: Start,
        ) => Effect.Effect<Variables, never, AdapterHarness.TestServices | Scope.Scope> =
          starts[driver];
        const variables = yield* start({
          instanceId,
          environment,
          policy: yield* policyFor(driver, instanceId, projectLogin),
        });
        assert.deepEqual(
          Object.fromEntries(NAMES.map((name) => [name, variables[name]])),
          expected,
        );
      }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );

  it.live("reach a terminal that an outside agent asks for as the fixed text", () =>
    Effect.gen(function* () {
      const driver = "acpRegistry";
      const instanceId = ProviderInstanceId.make(driver);
      const environment = yield* instanceHostEnvironment(
        { driver: ProviderDriverKind.make(driver) },
        { PATH: (yield* HostProcess.Environment).PATH, GH_TOKEN: SERVER, GITHUB_TOKEN: SERVER },
        yield* HostProcess.Platform,
      );
      const fake = yield* makeFakeAcpRuntime();
      const adapter = yield* makeAcpRegistryAdapter({
        instanceId,
        settings: DEVIN_SETTINGS,
        environment: environment.process,
        selfInvocation: yield* resolveSelfInvocation(),
        makeRuntime: (runtime) => Effect.succeed(fake.attach(runtime)),
      }).pipe(Effect.provide(emptyCatalog));
      yield* open(adapter, {
        instanceId,
        environment,
        policy: yield* policyFor(driver, instanceId),
      });

      const { sessionId } = fake.controller;
      const { terminalId } = yield* fake.controller.createTerminal({
        sessionId,
        command: process.execPath,
        args: ["-p", "[process.env.GH_TOKEN, process.env.GITHUB_TOKEN].join()"],
      });
      yield* fake.controller.terminalWaitForExit({ sessionId, terminalId });
      const { output } = yield* fake.controller.terminalOutput({ sessionId, terminalId });
      assert.equal(output.trim(), `${WITHHELD},${WITHHELD}`);
    }).pipe(Effect.scoped, Effect.provide(AdapterHarness.testLayer())),
  );
});
