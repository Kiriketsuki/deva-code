// oxlint-disable effecttsgo/node-builtin-import -- Test fixture creates a temporary T3 Code SQLite file with node:sqlite and node:fs.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as PeerNameLookup from "../peer/PeerNameLookup.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as ExternalThreadImportService from "./ExternalThreadImportService.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "./T3ProjectFileLoader.ts";

const timestamp = "2026-12-10T10:00:00.000Z";
const peerEnvId = EnvironmentId.make("env-peer-laptop");
const repoKeyA = "github.com/test/repo-a";

const makeServerProvider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<string>,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: timestamp,
  models: models.map((slug, index) => ({
    slug,
    name: slug,
    isCustom: false,
    isDefault: index === 0,
    capabilities: null,
  })),
  slashCommands: [],
  skills: [],
});

const testProviders: ReadonlyArray<ServerProvider> = [
  makeServerProvider("codex", "codex", ["gpt-6.3-astra"]),
  makeServerProvider("claudeAgent", "claudeAgent", ["claude-opus-5-5"]),
  makeServerProvider("antigravity", "antigravity", ["gemini-pro-orchestrator-neon"]),
];

const createTempFixture = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-ext-import-"));
  const workspaceA = NodePath.join(root, "repo-a");
  const workspaceNew = NodePath.join(root, "repo-new");
  NodeFS.mkdirSync(workspaceA, { recursive: true });
  NodeFS.mkdirSync(workspaceNew, { recursive: true });

  const dbPath = NodePath.join(root, "t3-statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE effect_sql_migrations (
      migration_id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      name TEXT NOT NULL
    );
    INSERT INTO effect_sql_migrations (migration_id, created_at, name) VALUES
      (149, '${timestamp}', 'HomeWidgetInlineWorkOutput'),
      (160, '${timestamp}', 'ProjectSettledThreadsIndex');

    CREATE TABLE projection_projects (
      project_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      scripts_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deleted_at TEXT,
      default_model_selection_json TEXT
    );

    CREATE TABLE orchestration_v2_projection_threads (
      thread_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      default_provider TEXT,
      runtime_mode TEXT NOT NULL,
      interaction_mode TEXT NOT NULL,
      active_provider_thread_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived_at TEXT,
      deleted_at TEXT,
      payload_json TEXT NOT NULL,
      provider_instance_id TEXT
    );

    CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      run_id TEXT,
      node_id TEXT,
      role TEXT NOT NULL,
      streaming INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    );
  `);

  const insertProject = db.prepare(`
    INSERT INTO projection_projects (project_id, title, workspace_root, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, NULL)
  `);
  insertProject.run(
    "proj-a",
    "Repo A",
    workspaceA,
    "2026-12-01T00:00:00.000Z",
    "2026-12-10T09:00:00.000Z",
  );
  insertProject.run(
    "proj-new",
    "Repo New",
    workspaceNew,
    "2026-12-02T00:00:00.000Z",
    "2026-12-10T08:00:00.000Z",
  );

  const insertThread = db.prepare(`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, runtime_mode, interaction_mode,
      created_at, updated_at, archived_at, deleted_at, payload_json, provider_instance_id
    ) VALUES (?, ?, ?, 'full-access', 'default', ?, ?, ?, ?, ?, ?)
  `);

  insertThread.run(
    "t-anti",
    "proj-a",
    "Antigravity plan thread",
    "2026-12-10T01:00:00.000Z",
    "2026-12-10T09:30:00.000Z",
    null,
    null,
    JSON.stringify({
      providerInstanceId: "antigravity",
      modelSelection: { instanceId: "antigravity", model: "gemini-pro-orchestrator-neon" },
      branch: "main",
      settledOverride: "settled",
      settledAt: "2026-12-10T09:30:00.000Z",
      pinnedAt: "2026-12-10T09:30:00.000Z",
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t-anti" },
    }),
    "antigravity",
  );

  insertThread.run(
    "t-claude-work",
    "proj-new",
    "Work Claude refactor",
    "2026-12-10T02:00:00.000Z",
    "2026-12-10T09:00:00.000Z",
    null,
    null,
    JSON.stringify({
      providerInstanceId: "claudeAgent_claude_work",
      modelSelection: { instanceId: "claudeAgent_claude_work", model: "claude-opus-5-5" },
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t-claude-work" },
    }),
    "claudeAgent_claude_work",
  );

  insertThread.run(
    "t-subagent",
    "proj-a",
    "Hidden subagent",
    "2026-12-10T03:00:00.000Z",
    "2026-12-10T09:40:00.000Z",
    null,
    null,
    JSON.stringify({
      providerInstanceId: "codex",
      lineage: {
        parentThreadId: "t-anti",
        relationshipToParent: "subagent",
        rootThreadId: "t-anti",
      },
    }),
    "codex",
  );

  insertThread.run(
    "t-sidechat",
    "proj-a",
    "Hidden sidechat",
    "2026-12-10T03:05:00.000Z",
    "2026-12-10T09:41:00.000Z",
    null,
    null,
    JSON.stringify({
      providerInstanceId: "codex",
      lineage: {
        parentThreadId: "t-anti",
        relationshipToParent: "fork",
        sideChat: true,
        rootThreadId: "t-anti",
      },
    }),
    "codex",
  );

  insertThread.run(
    "t-archived",
    "proj-a",
    "Old archived thread",
    "2026-12-09T01:00:00.000Z",
    "2026-12-09T02:00:00.000Z",
    "2026-12-09T03:00:00.000Z",
    null,
    JSON.stringify({
      providerInstanceId: "codex",
      modelSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t-archived" },
    }),
    "codex",
  );

  insertThread.run(
    "t-deleted",
    "proj-a",
    "Deleted thread",
    "2026-12-09T01:00:00.000Z",
    "2026-12-09T02:00:00.000Z",
    null,
    "2026-12-09T04:00:00.000Z",
    JSON.stringify({ providerInstanceId: "codex" }),
    "codex",
  );

  const insertMessage = db.prepare(`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, role, created_at, updated_at, payload_json
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertMessage.run(
    "m1",
    "t-anti",
    "user",
    "2026-12-10T01:00:00.000Z",
    "2026-12-10T01:00:00.000Z",
    JSON.stringify({ text: "Summarize the three papers." }),
  );
  insertMessage.run(
    "m2",
    "t-anti",
    "assistant",
    "2026-12-10T01:01:00.000Z",
    "2026-12-10T01:01:00.000Z",
    JSON.stringify({ text: "Here is the synthesis." }),
  );
  insertMessage.run(
    "m3",
    "t-claude-work",
    "user",
    "2026-12-10T02:00:00.000Z",
    "2026-12-10T02:00:00.000Z",
    JSON.stringify({ text: "Refactor worker pool." }),
  );
  db.close();

  return { root, workspaceA, workspaceNew, dbPath };
};

const makeHarness = (fixture: ReturnType<typeof createTempFixture>) => {
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerDb = SqlitePersistence.layerMemory;
  const layerConfig = ServerConfig.layerTest(fixture.workspaceA, {
    prefix: "deva-ext-import-test-",
  }).pipe(Layer.provide(layerNode));
  const layerSettings = ServerSettings.layerTest();

  const layerBase = ProviderReplayHarness.layerWithRegistry(
    { name: "external-thread-import" },
    ProviderAdapterRegistry.layerFromAdapters([]),
    { databaseLayer: layerDb, runEffectWorker: false },
  );

  const layerProjectStore = ProjectStore.layer.pipe(Layer.provide(layerDb));
  const layerIdAllocator = IdAllocator.layer.pipe(Layer.provide(layerNode));
  const layerLegacyImporter = LegacyV1ThreadImporter.layer.pipe(
    Layer.provide(layerBase),
    Layer.provide(layerDb),
    Layer.provide(layerNode),
  );
  const layerWorkspacePaths = WorkspacePaths.layer.pipe(Layer.provide(layerNode));
  const layerRepoIdentity = Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
    resolve: (workspaceRoot) =>
      Effect.succeed(
        workspaceRoot === fixture.workspaceA
          ? {
              canonicalKey: repoKeyA,
              locator: {
                source: "git-remote",
                remoteName: "origin" as never,
                remoteUrl: "https://github.com/test/repo-a.git",
              },
            }
          : null,
      ),
  });

  const layerFavicon = ProjectFaviconResolver.layer.pipe(
    Layer.provide(
      Layer.mergeAll(layerWorkspacePaths, T3ProjectFileLoader.layer.pipe(Layer.provide(layerNode))),
    ),
    Layer.provide(layerNode),
  );

  const layerProjectEnrichment = ProjectEnrichmentService.layer.pipe(
    Layer.provide(Layer.mergeAll(layerRepoIdentity, layerFavicon)),
    Layer.provide(layerNode),
  );

  const layerProjectService = ProjectService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerProjectStore,
        layerIdAllocator,
        layerLegacyImporter,
        layerWorkspacePaths,
        layerProjectEnrichment,
        layerBase,
        layerDb,
        layerSettings,
        layerConfig,
      ),
    ),
    Layer.provideMerge(layerNode),
  );

  const peerProjectsPayload = {
    projects: [
      {
        id: "remote-proj-a",
        title: "Remote Repo A",
        workspaceRoot: "/remote/machine/repo-a",
        repositoryIdentity: { canonicalKey: repoKeyA },
      },
    ],
    nextCursor: null,
  };

  const remoteThreadDetail = {
    threadId: "remote-thread-1",
    projectId: "remote-proj-a",
    title: "Remote peer thread",
    createdBy: "user",
    creationSource: "server",
    status: "idle",
    latestRunId: null,
    activeRunId: null,
    providerInstanceId: "claudeAgent",
    model: "claude-opus-5-5",
    runtimeMode: "full-access",
    interactionMode: "default",
    linkedPullRequest: null,
    titleRegeneration: null,
    branch: "feat/remote",
    worktreePath: "/remote/nonexistent/worktree",
    parentThreadId: null,
    relationshipToParent: null,
    readOnly: undefined,
    runCount: 1,
    itemCount: 3,
    pendingRequestCount: 0,
    archived: false,
    settled: true,
    settledAt: timestamp,
    snoozed: false,
    snoozedUntil: null,
    pinned: true,
    createdAt: "2026-12-10T05:00:00.000Z",
    updatedAt: "2026-12-10T06:00:00.000Z",
  };

  const fakePeerMcpClient = Layer.succeed(
    PeerMcpClient.PeerMcpClient,
    PeerMcpClient.PeerMcpClient.of({
      call: (input) =>
        Effect.sync(() => {
          if (input.tool === "deva_project_list") {
            return peerProjectsPayload as never;
          }
          if (input.tool === "deva_thread_list") {
            return {
              projectId: input.arguments.projectId ?? null,
              currentThreadId: null,
              threads: [
                {
                  threadId: "remote-thread-1",
                  projectId: "remote-proj-a",
                  title: "Remote peer thread",
                  createdBy: "user",
                  creationSource: "server",
                  status: "idle",
                  latestRunId: null,
                  providerInstanceId: "claudeAgent",
                  model: "claude-opus-5-5",
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  linkedPullRequest: null,
                  settled: true,
                  settledAt: timestamp,
                  snoozed: false,
                  snoozedUntil: null,
                  pinned: true,
                  parentThreadId: null,
                  relationshipToParent: null,
                  readOnly: undefined,
                  itemCount: 3,
                  createdAt: "2026-12-10T05:00:00.000Z",
                  updatedAt: "2026-12-10T06:00:00.000Z",
                },
              ],
              nextCursor: null,
              total: 1,
            } as never;
          }
          if (input.tool === "deva_thread_read") {
            const args = input.arguments;
            if (args.itemId === "item-user-1" && args.textOffset === 6) {
              return {
                thread: remoteThreadDetail,
                recentRuns: [],
                items: [
                  {
                    position: 0,
                    visibility: "local",
                    sourceThreadId: "remote-thread-1",
                    itemId: "item-user-1",
                    runId: null,
                    messageId: "msg-u1",
                    createdBy: "user",
                    creationSource: "server",
                    type: "user_message",
                    status: "completed",
                    title: null,
                    text: " peer!",
                    textTruncated: false,
                    updatedAt: "2026-12-10T05:00:00.000Z",
                  },
                ],
                nextPosition: null,
                hasMore: false,
              } as never;
            }
            if (args.afterPosition === -1) {
              return {
                thread: remoteThreadDetail,
                recentRuns: [],
                items: [
                  {
                    position: 0,
                    visibility: "local",
                    sourceThreadId: "remote-thread-1",
                    itemId: "item-user-1",
                    runId: null,
                    messageId: "msg-u1",
                    createdBy: "user",
                    creationSource: "server",
                    type: "user_message",
                    status: "completed",
                    title: null,
                    text: "Hello ",
                    textTruncated: true,
                    nextTextOffset: 6,
                    updatedAt: "2026-12-10T05:00:00.000Z",
                  },
                ],
                nextPosition: 1,
                hasMore: true,
              } as never;
            }
            return {
              thread: remoteThreadDetail,
              recentRuns: [],
              items: [
                {
                  position: 1,
                  visibility: "local",
                  sourceThreadId: "remote-thread-1",
                  itemId: "item-draft-cancelled",
                  runId: null,
                  messageId: null,
                  createdBy: "agent",
                  creationSource: "server",
                  type: "assistant_message",
                  status: "cancelled",
                  title: null,
                  text: "",
                  textTruncated: false,
                  updatedAt: "2026-12-10T05:00:30.000Z",
                },
                {
                  position: 2,
                  visibility: "local",
                  sourceThreadId: "remote-thread-1",
                  itemId: "item-assistant-1",
                  runId: null,
                  messageId: "msg-a1",
                  createdBy: "agent",
                  creationSource: "server",
                  type: "assistant_message",
                  status: "completed",
                  title: null,
                  text: "Reply from laptop.",
                  textTruncated: false,
                  updatedAt: "2026-12-10T05:01:00.000Z",
                },
              ],
              nextPosition: null,
              hasMore: false,
            } as never;
          }
          throw new Error(`Unexpected tool ${input.tool}`);
        }),
    }),
  );

  const localDescriptor = descriptorOf("env-local", "Local");
  const layerSecrets = ServerSecretStore.layer.pipe(
    Layer.provide(layerConfig),
    Layer.provide(layerNode),
  );
  const layerPeerLinks = PeerLinks.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerSecrets,
        FetchHttpClient.layer,
        Layer.succeed(ServerEnvironment.ServerEnvironment, {
          getEnvironmentId: Effect.succeed(localDescriptor.environmentId),
          getDescriptor: Effect.succeed(localDescriptor),
        }),
        Layer.succeed(PeerNameLookup.Resolver, {
          lookup: () => Promise.resolve([]),
          concurrent: 1,
        }),
      ),
    ),
    Layer.provide(layerDb),
    Layer.provide(layerSettings),
    Layer.provide(layerNode),
  );

  const appLayer = ExternalThreadImportService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerBase,
        layerProjectService,
        ThreadImportService.layer.pipe(Layer.provide(layerBase), Layer.provide(layerNode)),
        fakePeerMcpClient,
        layerPeerLinks,
        ProviderRegistryMock.layer(testProviders),
      ),
    ),
    Layer.provideMerge(layerDb),
    Layer.provideMerge(layerSettings),
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(layerNode),
  );

  return appLayer;
};

it.effect("scans, lists, and imports from a migration-160 local T3 SQLite database", () =>
  Effect.gen(function* () {
    const fixture = createTempFixture();
    const initialStat = NodeFS.statSync(fixture.dbPath);

    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const importer = yield* ExternalThreadImportService.ExternalThreadImportService;
      const projections = yield* ProjectionStore.ProjectionStoreV2;

      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at, last_reached_at, last_error, fenced
        ) VALUES (
          ${peerEnvId},
          ${"peer-secret-laptop"},
          ${"Laptop"},
          ${JSON.stringify(["https://laptop.ts.net"])},
          ${"full-access"},
          ${timestamp},
          ${"2027-12-10T10:00:00.000Z"},
          ${timestamp},
          ${null},
          ${1}
        )
      `;

      const projectAId = ProjectId.make("local-proj-a");
      yield* projects.create({
        projectId: projectAId,
        commandId: CommandId.make("seed:proj-a"),
        title: "Local Repo A",
        workspaceRoot: fixture.workspaceA,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      });

      const scanned = yield* importer.scanLocalT3({ databasePath: fixture.dbPath });
      expect(scanned.available).toBe(true);
      expect(scanned.migrationHead).toBe(160);
      expect(scanned.projects).toHaveLength(2);
      const scannedA = scanned.projects.find((p) => p.projectId === "proj-a");
      expect(scannedA?.threadCount).toBe(1);
      expect(scannedA?.localProjectId).toBe(projectAId);

      const listed = yield* importer.listLocalT3Threads({ databasePath: fixture.dbPath });
      expect(listed.total).toBe(2);
      expect(listed.threads.map((t) => t.threadId)).toEqual(["t-anti", "t-claude-work"]);
      expect(listed.threads.every((t) => !t.alreadyImported)).toBe(true);

      const withArchived = yield* importer.listLocalT3Threads({
        databasePath: fixture.dbPath,
        includeArchived: true,
      });
      expect(withArchived.total).toBe(3);

      const batch = yield* importer.importLocalT3Threads({
        databasePath: fixture.dbPath,
        threadIds: [ThreadId.make("t-anti"), ThreadId.make("t-claude-work")],
        createMissingProjects: true,
      });
      expect(batch.skipped).toEqual([]);
      expect(batch.imported).toHaveLength(2);
      expect(batch.imported.every((item) => item.created)).toBe(true);

      const antiImported = batch.imported.find((i) => i.sourceThreadId === "t-anti")!;
      expect(antiImported.projectId).toBe(projectAId);
      const antiProj = yield* projections.getThreadProjection(antiImported.threadId);
      expect(antiProj.thread.modelSelection).toEqual({
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-pro-orchestrator-neon",
      });
      expect(antiProj.thread.settledOverride).toBe("settled");
      expect(antiProj.thread.pinnedAt).not.toBeNull();
      expect(antiProj.runs).toEqual([]);
      expect(antiProj.messages.map((m) => [m.role, m.text])).toEqual([
        ["user", "Summarize the three papers."],
        ["assistant", "Here is the synthesis."],
      ]);

      const claudeImported = batch.imported.find((i) => i.sourceThreadId === "t-claude-work")!;
      expect(claudeImported.projectId).not.toBe(projectAId);
      const claudeProj = yield* projections.getThreadProjection(claudeImported.threadId);
      expect(claudeProj.thread.modelSelection).toEqual({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
      });

      const listedAfter = yield* importer.listLocalT3Threads({ databasePath: fixture.dbPath });
      expect(listedAfter.threads.every((t) => t.alreadyImported)).toBe(true);

      const retry = yield* importer.importLocalT3Threads({
        databasePath: fixture.dbPath,
        threadIds: [ThreadId.make("t-anti")],
      });
      expect(retry.imported[0]?.created).toBe(false);
    }).pipe(
      Effect.provide(makeHarness(fixture)),
      Effect.ensuring(
        Effect.sync(() => {
          const finalStat = NodeFS.statSync(fixture.dbPath);
          expect(finalStat.size).toBe(initialStat.size);
          NodeFS.rmSync(fixture.root, { recursive: true, force: true });
        }),
      ),
    );
  }),
);

it.effect("lists and pulls peer threads over MCP with pagination and chunk stitching", () =>
  Effect.gen(function* () {
    const fixture = createTempFixture();
    yield* Effect.gen(function* () {
      const projects = yield* ProjectService.ProjectService;
      const importer = yield* ExternalThreadImportService.ExternalThreadImportService;
      const projections = yield* ProjectionStore.ProjectionStoreV2;

      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO peer_environment_links (
          environment_id, secret_name, label, urls_json, access, linked_at, expires_at, last_reached_at, last_error, fenced
        ) VALUES (
          ${peerEnvId},
          ${"peer-secret-laptop"},
          ${"Laptop"},
          ${JSON.stringify(["https://laptop.ts.net"])},
          ${"full-access"},
          ${timestamp},
          ${"2027-12-10T10:00:00.000Z"},
          ${timestamp},
          ${null},
          ${1}
        )
      `;

      const projectAId = ProjectId.make("local-proj-a");
      yield* projects.create({
        projectId: projectAId,
        commandId: CommandId.make("seed:proj-a-peer"),
        title: "Local Repo A",
        workspaceRoot: fixture.workspaceA,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      });

      const peerProjects = yield* importer.listPeerProjects({ peerEnvironmentId: peerEnvId });
      expect(peerProjects.projects).toHaveLength(1);
      expect(peerProjects.projects[0]?.localProjectId).toBe(projectAId);

      const peerThreads = yield* importer.listPeerThreads({ peerEnvironmentId: peerEnvId });
      expect(peerThreads.threads).toHaveLength(1);
      expect(peerThreads.threads[0]?.alreadyImported).toBe(false);

      const batch = yield* importer.importPeerThreads({
        peerEnvironmentId: peerEnvId,
        threadIds: [ThreadId.make("remote-thread-1")],
      });
      expect(batch.skipped).toEqual([]);
      expect(batch.imported).toHaveLength(1);
      expect(batch.imported[0]?.projectId).toBe(projectAId);
      expect(batch.imported[0]?.created).toBe(true);

      const importedThread = yield* projections.getThreadProjection(batch.imported[0]!.threadId);
      expect(importedThread.runs).toEqual([]);
      expect(importedThread.thread.historyOrigin).toBe("v1_import");
      expect(importedThread.thread.worktreePath).toBeNull();
      expect(importedThread.thread.branch).toBe("feat/remote");
      expect(importedThread.thread.pinnedAt).not.toBeNull();
      expect(importedThread.thread.settledOverride).toBe("settled");
      expect(importedThread.messages.map((m) => [m.role, m.text])).toEqual([
        ["user", "Hello  peer!"],
        ["assistant", "Reply from laptop."],
      ]);

      const peerThreadsAfter = yield* importer.listPeerThreads({ peerEnvironmentId: peerEnvId });
      expect(peerThreadsAfter.threads[0]?.alreadyImported).toBe(true);

      const retry = yield* importer.importPeerThreads({
        peerEnvironmentId: peerEnvId,
        threadIds: [ThreadId.make("remote-thread-1")],
      });
      expect(retry.imported[0]?.created).toBe(false);
    }).pipe(
      Effect.provide(makeHarness(fixture)),
      Effect.ensuring(
        Effect.sync(() => {
          NodeFS.rmSync(fixture.root, { recursive: true, force: true });
        }),
      ),
    );
  }),
);
