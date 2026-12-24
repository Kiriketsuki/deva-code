import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EventId,
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ServerSettingsError,
  ThreadId,
} from "@deva/contracts";
import type { ProviderInstance } from "@deva/provider-core/server/driver";
import * as FeatureFlags from "@deva/shared/FeatureFlags";
import * as HostProcess from "@deva/shared/HostProcess";
import { applyServerSettingsPatch } from "@deva/shared/serverSettings";
import * as SourceControlHost from "@deva/source-control-core/server/SourceControlHost";
import * as SourceControlRateLimit from "@deva/source-control-core/server/SourceControlRateLimit";
import * as GitHubDriver from "@deva/source-control-github/server/driver";
import * as TestSourceControlHost from "@deva/source-control-testing/TestSourceControlHost";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as ProviderAdapter from "@deva/provider-core/server/ProviderAdapter";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BuiltInDrivers from "../sourceControl/builtInDrivers.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    // `acpRegistry_work` is an instance of `acpRegistry`.
    driverKind: ProviderDriverKind.make(instanceId.split("_")[0]!),
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

// The registry does not hold an instance while it rebuilds it.
const rebuildingInstanceId = ProviderInstanceId.make("rebuilding");

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = (onLookup?: () => void) =>
  Layer.succeed(
    WorkspaceFolders.WorkspaceFolders,
    WorkspaceFolders.WorkspaceFolders.of({
      forThread(input) {
        onLookup?.();
        return Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace);
      },
      submodules: () => Effect.succeed([]),
      list: () => Effect.succeed({ folders: [] }),
      scan: () =>
        Effect.succeed({
          workspaceRoot: "/project-root",
          isGitRepository: false,
          codeWorkspaceFile: null,
          folders: [],
        }),
    }),
  );

function seededProjectStoreLayer(
  trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }> = [],
) {
  const database = SqlitePersistence.layerMemory;
  const store = ProjectStore.layer.pipe(Layer.provide(database));
  return Layer.effect(
    ProjectStore.ProjectStoreV2,
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make("event:runtime-policy:project"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-06-21T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot: "/project-root",
          defaultModelSelection: null,
          scripts: [],
          trackedFolders: [...trackedFolders],
          createdAt: "2026-06-21T00:00:00.000Z",
          updatedAt: "2026-06-21T00:00:00.000Z",
        },
      });
      return projects;
    }),
  ).pipe(Layer.provide(store), Layer.provideMerge(database), Layer.orDie);
}

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  options?: {
    readonly workspaceFolders?: Layer.Layer<WorkspaceFolders.WorkspaceFolders>;
    readonly agentEnvironment?: Layer.Layer<AgentSourceControlEnvironment.AgentSourceControlEnvironment>;
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly trackedFolders?: ReadonlyArray<{ readonly name: string; readonly path: string }>;
    readonly settingsUnreadable?: true;
  },
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(
      options?.settingsUnreadable === true
        ? Layer.effect(
            ServerSettings.ServerSettingsService,
            Effect.map(ServerSettings.ServerSettingsService, (service) =>
              ServerSettings.ServerSettingsService.of({
                ...service,
                getSettings: Effect.fail(
                  new ServerSettingsError({
                    settingsPath: "/test/settings.json",
                    operation: "read-file",
                    cause: "made-up failure",
                  }),
                ),
              }),
            ),
          ).pipe(Layer.provide(ServerSettings.layerTest(options.settings ?? {}, policy)))
        : ServerSettings.layerTest(options?.settings ?? {}, policy),
    ),
    Layer.provide(options?.agentEnvironment ?? AgentSourceControlEnvironment.layerNone),
    Layer.provide(options?.workspaceFolders ?? layerWorkspaceFoldersTest()),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) =>
          Effect.succeed(
            instanceId === rebuildingInstanceId ? undefined : providerInstanceFor(instanceId),
          ),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(seededProjectStoreLayer(options?.trackedFolders)),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderDb = seededProjectStoreLayer([{ name: "api", path: "/tracked/api" }]);
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(layerTaskFolderDb),
  Layer.provide(NodeServices.layer),
);
const layerRealGitDriver = GitVcsDriver.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "runtime-policy-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);
const layerTaskFolderPolicy = layerWithPolicy(undefined, {
  trackedFolders: [{ name: "api", path: "/tracked/api" }],
  workspaceFolders: WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.mergeAll(layerTaskFolderStore, layerRealGitDriver, layerTaskFolderDb)),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
}).pipe(Layer.provideMerge(layerTaskFolderStore));

it.effect("resolves the checkpoint root without walking the workspace until turn start", () => {
  let lookups = 0;
  const workspaceFolders = layerWorkspaceFoldersTest(() => {
    lookups++;
  });
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
    assert.equal(lookups, 0);
    assert.equal(checkpoint.cwd, "/project-root");
    assert.isUndefined(checkpoint.workspace);
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.equal(lookups, 1);
    assert.equal(turn.cwd, checkpoint.cwd);
    assert.deepEqual(turn.workspace, trackedWorkspace);
  }).pipe(Effect.provide(layerWithPolicy(undefined, { workspaceFolders })));
});

it.effect(
  "hands a turn its checkout's forge variables, kept secret until an adapter reads them",
  () => {
    const checkouts: Array<string> = [];
    const agentEnvironment = Layer.succeed(
      AgentSourceControlEnvironment.AgentSourceControlEnvironment,
      AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
        forCheckout: (cwd) =>
          Effect.sync(() => {
            checkouts.push(cwd);
            return { GH_TOKEN: Redacted.make("work-token") };
          }),
      }),
    );
    return Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
      assert.isUndefined(checkpoint.environment);
      const turn = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(checkouts, ["/project-root"]);
      assert.notInclude(JSON.stringify(turn), "work-token");
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(turn), { GH_TOKEN: "work-token" });
    }).pipe(Effect.provide(layerWithPolicy(undefined, { agentEnvironment })));
  },
);

it.effect("leaves the chosen login out of each turn that an outside provider runs", () => {
  let token = "work-token";
  const agentEnvironment = Layer.succeed(
    AgentSourceControlEnvironment.AgentSourceControlEnvironment,
    AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
      forCheckout: () => Effect.sync(() => ({ GH_TOKEN: Redacted.make(token) })),
    }),
  );
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const parent = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const child: OrchestrationV2AppThread = {
      ...parent,
      id: ThreadId.make("thread:runtime-policy:child"),
      lineage: {
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
        rootThreadId: parent.id,
      },
    };
    const variablesOf = (thread: OrchestrationV2AppThread, instanceId: string) =>
      policy
        .resolve({
          thread,
          modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: "test-model" },
        })
        .pipe(Effect.map(ProviderAdapter.runtimePolicyEnvironment));

    // A thread that changes its provider, and changes back.
    assert.deepEqual(yield* variablesOf(parent, "codex"), { GH_TOKEN: "work-token" });
    assert.deepEqual(yield* variablesOf(parent, "acpRegistry_work"), {});
    assert.deepEqual(yield* variablesOf(parent, "deepseekHarness"), {});
    assert.deepEqual(yield* variablesOf(parent, "codex"), { GH_TOKEN: "work-token" });
    assert.deepEqual(yield* variablesOf(parent, rebuildingInstanceId), {});
    // A child that a first-party parent delegates to an outside provider.
    assert.deepEqual(yield* variablesOf(child, "deepseekHarness"), {});

    // A new token starts a first-party process again, but never the one of an outside provider.
    const keyOf = (instanceId: string) =>
      policy
        .resolve({
          thread: parent,
          modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model: "test-model" },
        })
        .pipe(Effect.map(ProviderAdapter.runtimePolicyEnvironmentKey));
    const before = { outside: yield* keyOf("acpRegistry"), firstParty: yield* keyOf("codex") };
    token = "next-work-token";
    assert.equal(yield* keyOf("acpRegistry"), before.outside);
    assert.notEqual(yield* keyOf("codex"), before.firstParty);
  }).pipe(
    Effect.provide(
      layerWithPolicy(undefined, {
        agentEnvironment,
        settings: { providerInstances: { [rebuildingInstanceId]: { driver: "acpRegistry" } } },
      }),
    ),
  );
});

it.effect("leaves a provider instance's own GitHub token in charge of its agents", () =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.isUndefined(turn.environment);
  }).pipe(
    Effect.provide(
      layerWithPolicy(undefined, {
        agentEnvironment: Layer.succeed(
          AgentSourceControlEnvironment.AgentSourceControlEnvironment,
          AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
            forCheckout: Effect.fn("test.forCheckout")(function* () {
              return yield* Effect.succeed({ GH_TOKEN: Redacted.make("work-token") });
            }),
          }),
        ),
        settings: {
          providerInstances: {
            [modelSelection.instanceId]: {
              driver: "codex",
              environment: [{ name: "GH_TOKEN", value: "instance-token", sensitive: true }],
            },
          },
        },
      }),
    ),
  ),
);

it.effect.each([
  {
    instanceId: "codex",
    login: "a chosen login",
    variables: { GH_TOKEN: Redacted.make("work-token") },
    given: 2,
  },
  { instanceId: "codex", login: "no chosen login", variables: {}, given: 0 },
  {
    instanceId: "acpRegistry",
    login: "a chosen login",
    variables: AgentSourceControlEnvironment.UNREADABLE_LOGIN,
    given: 2,
  },
  { instanceId: "acpRegistry", login: "no chosen login", variables: {}, given: 0 },
])(
  "hands out no real token while the settings are unreadable ($instanceId, $login)",
  ({ instanceId, variables, given }) =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const turn = yield* policy.resolve({
        thread,
        modelSelection: {
          instanceId: ProviderInstanceId.make(instanceId),
          model: "test-model",
        },
      });
      const values = Object.values(ProviderAdapter.runtimePolicyEnvironment(turn));
      assert.deepEqual(
        values,
        Array.from({ length: given }, () => "withheld-by-deva-code"),
      );
    }).pipe(
      Effect.provide(
        layerWithPolicy(undefined, {
          settingsUnreadable: true,
          agentEnvironment: Layer.succeed(
            AgentSourceControlEnvironment.AgentSourceControlEnvironment,
            AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
              forCheckout: () => Effect.succeed(variables),
            }),
          ),
        }),
      ),
    ),
);

it.effect(
  "hands out the fixed text when a choice changes and the driver's settings read fails",
  () => {
    const state = {
      owners: { acme: "work" } as Record<string, string>,
      failRead: null as number | null,
      reads: 0,
    };
    const readSettings = Effect.gen(function* () {
      state.reads++;
      if (state.failRead === state.reads) {
        return yield* new ServerSettingsError({
          settingsPath: "/test/settings.json",
          operation: "read-file",
          cause: "made-up failure",
        });
      }
      return applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, {
        sourceControlHosts: {
          github: { hosts: { "github.com": { enabled: true, owners: state.owners } } },
        },
      });
    });
    const layerSettings = Layer.effect(
      ServerSettings.ServerSettingsService,
      Effect.map(ServerSettings.ServerSettingsService, (service) =>
        ServerSettings.ServerSettingsService.of({
          ...service,
          getSettings: readSettings,
        }),
      ),
    ).pipe(Layer.provide(ServerSettings.layerTest({})));
    const layerHost = Layer.effect(
      SourceControlHost.SourceControlHost,
      Effect.map(SourceControlHost.SourceControlHost, (host) =>
        SourceControlHost.SourceControlHost.of({
          ...host,
          settings: {
            ...host.settings,
            get: readSettings,
            getWithSecrets: () => readSettings,
          },
        }),
      ),
    ).pipe(
      Layer.provide(
        TestSourceControlHost.layer({
          process: {
            run: (run) => {
              if (run.command === "git") {
                return Effect.succeed(
                  TestSourceControlHost.processOutput(
                    run.args[0] === "remote"
                      ? "origin\thttps://github.com/acme/web.git (fetch)\n"
                      : "",
                    { exitCode: ChildProcessSpawner.ExitCode(run.args[0] === "config" ? 1 : 0) },
                  ),
                );
              }
              const userIndex = run.args.indexOf("--user");
              const user = userIndex >= 0 ? run.args[userIndex + 1] : undefined;
              return Effect.succeed(
                TestSourceControlHost.processOutput(
                  user === "work" ? "work-token\n" : user === "other" ? "other-token\n" : "",
                ),
              );
            },
          },
        }),
      ),
    );
    const layerDrivers = Layer.effect(
      BuiltInDrivers.SourceControlDrivers,
      GitHubDriver.driver.make.pipe(Effect.map((driver) => BuiltInDrivers.fromInstances([driver]))),
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          layerHost,
          SourceControlRateLimit.layer,
          FeatureFlags.layerTest(),
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.succeed(HostProcess.Environment, {}),
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(() => Effect.die("unexpected http")),
          ),
        ),
      ),
    );
    const layerAgentEnvironment = AgentSourceControlEnvironment.layer.pipe(
      Layer.provide(layerDrivers),
      Layer.provide(
        Layer.succeed(
          RepositoryIdentityResolver.RepositoryIdentityResolver,
          RepositoryIdentityResolver.RepositoryIdentityResolver.of({
            resolve: () => Effect.succeed(null),
          }),
        ),
      ),
    );
    const layer = RuntimePolicy.layerFromProjectStore.pipe(
      Layer.provide(layerSettings),
      Layer.provide(layerAgentEnvironment),
      Layer.provide(layerWorkspaceFoldersTest()),
      Layer.provide(
        Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
          getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
          listInstances: Effect.succeed([]),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.empty,
          subscribeChanges: Effect.never,
        }),
      ),
      Layer.provide(seededProjectStoreLayer()),
    );
    return Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const first = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(first), { GH_TOKEN: "work-token" });

      // First settings read passes in RuntimePolicy and the second fails in the GitHub driver.
      state.owners = { acme: "other" };
      state.reads = 0;
      state.failRead = 2;
      const second = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(second), {
        GH_TOKEN: "withheld-by-deva-code",
        GITHUB_TOKEN: "withheld-by-deva-code",
      });

      state.failRead = null;
      const third = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(third), {
        GH_TOKEN: "other-token",
      });
    }).pipe(Effect.provide(layer));
  },
);

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );
});

it.layer(layerTaskFolderPolicy)("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});
