// oxlint-disable effecttsgo/node-builtin-import -- Test fixture creates a temporary T3 Code SQLite file and home directory with node:sqlite and node:fs.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { expect, it } from "@effect/vitest";
import {
  type AuthMcpClientAccess,
  CommandId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ProjectionMaintenance from "../../../orchestration-v2/ProjectionMaintenance.ts";
import * as PeerMcpClient from "../../../peer/PeerMcpClient.ts";
import * as ProviderSessionRuntime from "../../../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionImporter from "../../../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../../../project/AgentSessionScanner.ts";
import * as ExternalThreadImportService from "../../../project/ExternalThreadImportService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ExternalImportHandlers from "./handlers.ts";
import { ExternalImportToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment");
const peerEnvId = EnvironmentId.make("env-peer-laptop");
const timestamp = "2026-12-10T10:00:00.000Z";

const testProviders: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("antigravity"),
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: timestamp,
    models: [
      {
        slug: "gemini-pro-orchestrator-neon",
        name: "gemini-pro-orchestrator-neon",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: timestamp,
    models: [
      {
        slug: "claude-opus-5-5",
        name: "claude-opus-5-5",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

interface Fixture {
  readonly root: string;
  readonly homeDir: string;
  readonly workspaceA: string;
  readonly dbPath: string;
}

const createFixture = (): Fixture => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "deva-mcp-ext-import-"));
  const homeDir = NodePath.join(root, "home");
  const workspaceA = NodePath.join(root, "repo-a");
  NodeFS.mkdirSync(homeDir, { recursive: true });
  NodeFS.mkdirSync(workspaceA, { recursive: true });

  const dbPath = NodePath.join(root, "t3-statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE effect_sql_migrations (
      migration_id INTEGER PRIMARY KEY,
      created_at TEXT NOT NULL,
      name TEXT NOT NULL
    );
    INSERT INTO effect_sql_migrations (migration_id, created_at, name) VALUES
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

  db.prepare(
    `
    INSERT INTO projection_projects (project_id, title, workspace_root, created_at, updated_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, NULL)
  `,
  ).run("proj-a", "Repo A", workspaceA, "2026-12-01T00:00:00.000Z", "2026-12-10T09:00:00.000Z");

  db.prepare(
    `
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, runtime_mode, interaction_mode,
      created_at, updated_at, archived_at, deleted_at, payload_json, provider_instance_id
    ) VALUES (?, ?, ?, 'full-access', 'default', ?, ?, NULL, NULL, ?, ?)
  `,
  ).run(
    "t-anti",
    "proj-a",
    "Antigravity plan thread",
    "2026-12-10T01:00:00.000Z",
    "2026-12-10T09:30:00.000Z",
    JSON.stringify({
      providerInstanceId: "antigravity",
      modelSelection: { instanceId: "antigravity", model: "gemini-pro-orchestrator-neon" },
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: "t-anti" },
    }),
    "antigravity",
  );

  const insertMessage = db.prepare(`
    INSERT INTO orchestration_v2_projection_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (?, ?, NULL, NULL, ?, 0, ?, ?, ?)
  `);
  insertMessage.run(
    "m-user",
    "t-anti",
    "user",
    "2026-12-10T01:01:00.000Z",
    "2026-12-10T01:01:00.000Z",
    JSON.stringify({ text: "Summarize the papers." }),
  );
  insertMessage.run(
    "m-assistant",
    "t-anti",
    "assistant",
    "2026-12-10T01:02:00.000Z",
    "2026-12-10T01:02:00.000Z",
    JSON.stringify({ text: "Synthesis complete." }),
  );

  db.close();
  return { root, homeDir, workspaceA, dbPath };
};

const makeHarness = Effect.fn("externalImport.test.makeHarness")(function* (
  fixture: Fixture,
  input: {
    readonly access: AuthMcpClientAccess;
    readonly linked?: true;
  },
) {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "deva-mcp-ext-import-base-",
    name: "mcp-external-import-test",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });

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
    branch: null,
    worktreePath: null,
    parentThreadId: null,
    relationshipToParent: null,
    readOnly: undefined,
    runCount: 0,
    itemCount: 1,
    pendingRequestCount: 0,
    archived: false,
    settled: false,
    settledAt: null,
    snoozed: false,
    snoozedUntil: null,
    pinned: false,
    createdAt: "2026-12-10T05:00:00.000Z",
    updatedAt: "2026-12-10T06:00:00.000Z",
  };

  const layerFakePeerMcp = Layer.succeed(
    PeerMcpClient.PeerMcpClient,
    PeerMcpClient.PeerMcpClient.of({
      call: (callInput) =>
        Effect.sync(() => {
          if (callInput.tool === "deva_project_list") {
            return {
              projects: [
                {
                  id: "remote-proj-a",
                  title: "Remote Repo A",
                  workspaceRoot: fixture.workspaceA,
                  repositoryIdentity: null,
                },
              ],
              nextCursor: null,
            } as never;
          }
          if (callInput.tool === "deva_thread_list") {
            return {
              projectId: callInput.arguments.projectId ?? null,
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
                  activeRunId: null,
                  providerInstanceId: "claudeAgent",
                  model: "claude-opus-5-5",
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  linkedPullRequest: null,
                  titleRegeneration: null,
                  branch: null,
                  worktreePath: null,
                  parentThreadId: null,
                  relationshipToParent: null,
                  itemCount: 1,
                  archived: false,
                  settled: false,
                  snoozed: false,
                  pinned: false,
                  createdAt: "2026-12-10T05:00:00.000Z",
                  updatedAt: "2026-12-10T06:00:00.000Z",
                },
              ],
              nextCursor: null,
              total: 1,
            } as never;
          }
          if (callInput.tool === "deva_thread_read") {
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
                  text: "Hello from peer",
                  textTruncated: false,
                  updatedAt: "2026-12-10T05:00:00.000Z",
                },
              ],
              nextPosition: null,
              hasMore: false,
            } as never;
          }
          throw new Error(`Unexpected peer MCP tool: ${callInput.tool}`);
        }),
    }),
  );

  const layerOverrides = Layer.mergeAll(
    layerFakePeerMcp,
    Layer.succeed(HostProcess.HomeDirectory, fixture.homeDir),
    ProviderRegistryMock.layer(testProviders),
  ).pipe(Layer.provideMerge(layerBase));

  const layerPersistenceExtras = Layer.mergeAll(
    ProviderSessionRuntime.layer,
    ProjectionMaintenance.layer,
  ).pipe(Layer.provideMerge(layerOverrides));

  const layerScannerAndExternal = Layer.mergeAll(
    AgentSessionScanner.layer,
    ExternalThreadImportService.layer,
  ).pipe(Layer.provideMerge(layerPersistenceExtras));

  const layerAllServices = AgentSessionImporter.layer.pipe(
    Layer.provideMerge(layerScannerAndExternal),
  );

  const layerContext = Layer.succeed(McpInvocationContext.McpInvocationContext, {
    environmentId,
    requestNamespace: "client:session-1",
    thread: undefined,
    client: {
      sessionId: "session-1",
      label: "Test Agent",
      access: input.access,
      ...(input.linked === undefined ? {} : { linked: input.linked }),
    },
    issuedAt: 0,
    capabilities: new Set(["orchestration" as const]),
  });

  const layerDependencies = Layer.mergeAll(layerAllServices, layerContext);
  const built = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(ExternalImportHandlers.layer).pipe(
      Layer.provideMerge(layerDependencies),
    ),
  );
  const toolkit = yield* ExternalImportToolkit.pipe(Effect.provideContext(built));
  const call = <Name extends keyof typeof ExternalImportToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map((result) => result.at(-1)?.result),
      Effect.provideContext(built),
    );

  return { built, call };
});

it.effect("gates read-only and linked callers while letting full-access clients migrate", () =>
  Effect.acquireUseRelease(
    Effect.sync(createFixture),
    (fixture) =>
      Effect.gen(function* () {
        const projectAId = ProjectId.make("local-proj-a");

        // Read-only client can scan/list, but is denied writes.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { call } = yield* makeHarness(fixture, { access: "read-only" });

            expect(
              yield* call("deva_import_local_t3_scan", { databasePath: fixture.dbPath }),
            ).toMatchObject({
              available: true,
              migrationHead: 160,
            });
            expect(yield* call("deva_import_cli_scan", {})).toMatchObject({
              candidates: [],
            });

            for (const writeFailure of [
              yield* call("deva_import_local_t3_run", {
                databasePath: fixture.dbPath,
                threadIds: [ThreadId.make("t-anti")],
              }),
              yield* call("deva_import_peer_pull", {
                peerEnvironmentId: peerEnvId,
                threadIds: [ThreadId.make("remote-thread-1")],
              }),
              yield* call("deva_import_cli_run", {
                projectId: projectAId,
              }),
            ]) {
              expect(writeFailure).toMatchObject({ code: "capability_denied" });
            }
          }),
        );

        // Fenced linked client (below full-access) is refused write imports on this environment.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { call } = yield* makeHarness(fixture, {
              access: "approval-required",
              linked: true,
            });

            for (const linkedFailure of [
              yield* call("deva_import_local_t3_run", {
                databasePath: fixture.dbPath,
                threadIds: [ThreadId.make("t-anti")],
              }),
              yield* call("deva_import_peer_pull", {
                peerEnvironmentId: peerEnvId,
                threadIds: [ThreadId.make("remote-thread-1")],
              }),
              yield* call("deva_import_cli_run", {
                projectId: projectAId,
              }),
            ]) {
              expect(linkedFailure).toMatchObject({
                code: "capability_denied",
                message: expect.stringContaining("import threads into this environment"),
              });
            }
          }),
        );

        // Full-access local client imports from local T3 SQLite and linked peer, and maps CLI errors.
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { built, call } = yield* makeHarness(fixture, { access: "full-access" });
            yield* Effect.gen(function* () {
              const projects = yield* ProjectService.ProjectService;
              const sql = yield* SqlClient.SqlClient;
              yield* projects.create({
                projectId: projectAId,
                commandId: CommandId.make("seed:local-proj-a"),
                title: "Local Repo A",
                workspaceRoot: fixture.workspaceA,
                createWorkspaceRootIfMissing: false,
                defaultModelSelection: null,
              });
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
            }).pipe(Effect.provideContext(built));

            const listedLocal = yield* call("deva_import_local_t3_list", {
              databasePath: fixture.dbPath,
            });
            expect(listedLocal).toMatchObject({
              total: 1,
              threads: [{ threadId: "t-anti", alreadyImported: false }],
            });

            const importedLocal = yield* call("deva_import_local_t3_run", {
              databasePath: fixture.dbPath,
              threadIds: [ThreadId.make("t-anti")],
              targetProjectId: projectAId,
            });
            expect(importedLocal).toMatchObject({
              imported: [{ sourceThreadId: "t-anti", projectId: projectAId, created: true }],
              skipped: [],
            });

            const peerProjects = yield* call("deva_import_peer_projects", {
              peerEnvironmentId: peerEnvId,
            });
            expect(peerProjects).toMatchObject({
              projects: [{ projectId: "remote-proj-a", localProjectId: projectAId }],
            });

            const peerThreads = yield* call("deva_import_peer_list", {
              peerEnvironmentId: peerEnvId,
              projectId: ProjectId.make("remote-proj-a"),
            });
            expect(peerThreads).toMatchObject({
              threads: [{ threadId: "remote-thread-1", alreadyImported: false }],
            });

            const pulledPeer = yield* call("deva_import_peer_pull", {
              peerEnvironmentId: peerEnvId,
              threadIds: [ThreadId.make("remote-thread-1")],
              targetProjectId: projectAId,
            });
            expect(pulledPeer).toMatchObject({
              imported: [
                { sourceThreadId: "remote-thread-1", projectId: projectAId, created: true },
              ],
              skipped: [],
            });

            const missingCliProject = yield* call("deva_import_cli_run", {
              projectId: ProjectId.make("missing-project"),
            });
            expect(missingCliProject).toMatchObject({
              code: "invalid_request",
            });
          }),
        );
      }),
    (fixture) =>
      Effect.sync(() => {
        NodeFS.rmSync(fixture.root, { recursive: true, force: true });
      }),
  ),
);
